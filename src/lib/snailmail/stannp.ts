// The Stannp client (SHA-5896, GH #53 § 3). SERVER-ONLY.
//
// Three calls — list the account's templates, create a letter, read a letter
// back — and five properties that are the reason this is a module rather than
// three fetches at the call sites:
//
//   1. The base URL is a CONSTANT. A Stannp key authenticates against one
//      region, so a wrong host reads as a wrong key; and an operator-supplied
//      base URL would be a place this app sends its API key that an operator
//      gets to choose. Choosing it once, in code, is the whole mitigation
//      (GH #53 § "What to build" 3, and § "Out of scope").
//   2. The key travels in the HTTP Basic *header*, as the username with an
//      empty password. Stannp also accepts `?api_key=`, and this module never
//      uses it: a URL ends up in proxy logs, in error messages, and in stack
//      traces, none of which this app controls. `stannpUrl()` is the only
//      place a URL is built and it takes no credential.
//   3. `letters/create` is NEVER RETRIED. A create whose response was lost
//      may well have posted a letter, so a retry risks posting a second one
//      at the operator's expense — and a letter cannot be un-posted. On a
//      timeout or a network failure it returns `kind: "unknown"`, which says
//      "check Stannp" rather than guessing, so #54 can surface that state.
//      `listTemplates`/`getLetter` are reads and do retry, once.
//   4. Every message that leaves here goes through redactSecrets() with the
//      RESOLVED key in `extraSecrets`. redactSecrets() is synchronous and can
//      only see process.env on its own, so a STORED key would otherwise be
//      invisible to it — and Stannp's own 401 body is exactly the kind of
//      provider output that quotes credentials back at a caller.
//   5. Responses are parsed with zod. Stannp's envelope is
//      `{ success, data }` / `{ success: false, error }`, and ids come back as
//      numbers or as strings depending on the endpoint; a hand-rolled cast
//      would make a shape change read as a successful call with undefined
//      fields.
//
// Failures are DATA, never exceptions (architecture principle 5, the same
// contract src/lib/email's adapters keep). Nothing here throws for a Stannp
// problem, so no call site needs a try/catch to stay honest.
//
// No request body is ever logged. The bodies here carry recipient detail and
// merge data, and the one thing a letter log would be useful for — which
// letter went where — is Stannp's own id, which the result carries.

import "server-only";

import { z } from "zod";

import { redactSecrets } from "@/lib/email/redact";
import { resolveIntegrationKey } from "@/lib/secrets/integration";

/**
 * The US1 region, fixed.
 *
 * NOT an operator setting and NOT a database column — see property 1 above.
 * Other regions are explicitly out of scope for GH #53; adding one later is a
 * code change with a review, which is the point.
 */
export const STANNP_BASE_URL = "https://api-us1.stannp.com/v1";

/** Bounded, so a hung Stannp cannot hold a server action open indefinitely. */
export const STANNP_TIMEOUT_MS = 15_000;

/**
 * Retries for READ calls only, and only on a network-level failure.
 *
 * One, not three: a read that fails twice in fifteen seconds each is an
 * outage an operator should be told about, not something to sit through.
 * `letters/create` passes 0 and the type makes that explicit at the call.
 */
export const STANNP_READ_RETRIES = 1;

/** Stannp's own response envelope. */
const ENVELOPE = z.object({
  success: z.boolean().optional(),
  error: z.unknown().optional(),
  data: z.unknown().optional(),
});

/** An id that may arrive as a number or as a numeric string. */
const ID = z.union([z.number(), z.string()]).transform((v) => String(v));

const TEMPLATE = z.object({
  id: ID,
  template_name: z.string().optional(),
  size: z.string().optional(),
  duplex: z.unknown().optional(),
});

const TEMPLATE_LIST = z.array(TEMPLATE);

const LETTER = z.object({
  id: ID,
  /** Present in test mode: the sample PDF Stannp generated instead of posting. */
  pdf: z.string().optional(),
  status: z.string().optional(),
  cost: z.unknown().optional(),
});

/**
 * Stannp's `cost`, narrowed to a STRING, or undefined when it sent nothing
 * usable (SHA-6061 / GH #54 § B6).
 *
 * Kept `z.unknown()` in the schema ON PURPOSE: `createLetter` maps a parse
 * failure to the `unknown` outcome, and a letter that WAS posted must never
 * read as "unknown outcome, check Stannp" because the cost field changed
 * shape. So the narrowing is tolerant and happens here, after the letter
 * itself parsed.
 *
 * A number is stringified via String(), which renders the JSON literal
 * Stannp sent (JSON.parse("1.15") round-trips to "1.15") — the one float
 * this path cannot avoid is the one JSON.parse already made, and nothing
 * downstream does arithmetic on anything but the string (see ./cost.ts).
 * Anything else — an object, an empty string — is NOT a cost and resolves to
 * undefined rather than to "0": a missing cost renders "per Stannp pricing",
 * never a free letter.
 */
function costString(raw: unknown): string | undefined {
  if (typeof raw === "string") return raw.trim() === "" ? undefined : raw.trim();
  if (typeof raw === "number" && Number.isFinite(raw)) return String(raw);
  return undefined;
}

/** One template as this app uses it: a stable id and something to show a human. */
export interface StannpTemplate {
  readonly id: string;
  /** Stannp's `template_name`, or a fallback that still identifies the row. */
  readonly name: string;
  readonly size?: string;
}

/** One letter as this app uses it. */
export interface StannpLetter {
  readonly id: string;
  /** The sample PDF URL Stannp returns in test mode. Absent on a live letter. */
  readonly pdfUrl?: string;
  readonly status?: string;
  /**
   * Stannp's quoted cost, VERBATIM as a decimal string (SHA-6061 / GH #54
   * § B6). Never a float: this is a charge an operator reconciles against an
   * invoice, and it is summed as strings in ./cost.ts. Absent when Stannp
   * sent none — which renders as "per Stannp pricing", never as 0.
   */
  readonly cost?: string;
}

/**
 * Why a Stannp call did not succeed.
 *
 * `unknown` is the one that matters: it is produced ONLY by createLetter, and
 * only when the request may have been received. Every other kind means
 * nothing was posted.
 */
export type StannpFailureKind =
  /** No key is set at all, or a stored one will not decrypt (fails closed). */
  | "unconfigured"
  /** Stannp rejected the credential: 401/403. */
  | "auth"
  /** Stannp answered, and said no. */
  | "api"
  /** Stannp answered with an HTTP status this app cannot act on. */
  | "http"
  /** The connection failed, or the response never arrived. Nothing was posted. */
  | "network"
  /** The deadline passed. For a read, nothing was posted. */
  | "timeout"
  /** Stannp answered 200 with a body this app cannot parse. */
  | "malformed"
  /**
   * A create whose outcome cannot be known: the request went out and the
   * answer did not come back. A letter MAY have been posted. Never retried.
   */
  | "unknown";

export interface StannpFailure {
  readonly ok: false;
  readonly kind: StannpFailureKind;
  /** Operator-facing and already redacted. Safe to render and to log. */
  readonly message: string;
  readonly status?: number;
}

export type StannpResult<T> = { readonly ok: true; readonly value: T } | StannpFailure;

/** What a Stannp 401 means in practice, and it is not always the key. */
export const STANNP_AUTH_MESSAGE =
  "Stannp rejected this API key (HTTP 401). That is either the wrong key, or a key " +
  "for a different Stannp region — this install talks to the US region only.";

export const STANNP_UNKNOWN_OUTCOME_MESSAGE =
  "Unknown outcome — check Stannp. The letter request was sent but no answer came " +
  "back, so it may already have been created. This app will not retry it, because a " +
  "retry could post a second letter.";

type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<{ status: number; text(): Promise<string> }>;

/** What every call needs: how to reach Stannp, and how to redact its output. */
export interface StannpCallOptions {
  /** Injected in tests; defaults to the platform fetch. */
  readonly fetchImpl?: FetchLike;
  /**
   * Deadline for one attempt, in ms. Defaults to STANNP_TIMEOUT_MS and is
   * CLAMPED to it, so this can only ever shorten the wait — a caller cannot
   * use it to hold a server action open longer than the module's own bound.
   *
   * It exists because "the deadline fired" and "the connection failed" are
   * different outcomes in this module, and the only honest way to test the
   * first one is to let the real AbortController fire against a request that
   * never answers. A fetch stub cannot produce that state: dispatching
   * `abort` on a signal runs the listeners but leaves `signal.aborted` false,
   * so a stub that fakes it exercises the network branch instead — measured,
   * and the reason this parameter is here rather than a cleverer stub.
   */
  readonly timeoutMs?: number;
}

/**
 * The deadline for one attempt: the module's bound, or less. Never more.
 *
 * Exported so the clamp is asserted as a pure function. The alternative —
 * proving it through behaviour — means a test that waits out the real
 * fifteen-second bound to show that an hour was not honoured.
 */
export function deadlineMs(options: StannpCallOptions): number {
  const requested = options.timeoutMs;
  if (requested === undefined || !Number.isFinite(requested) || requested <= 0) {
    return STANNP_TIMEOUT_MS;
  }
  return Math.min(requested, STANNP_TIMEOUT_MS);
}

/**
 * The fetch to use: the caller's, or the platform's.
 *
 * The cast narrows the platform `fetch` to FetchLike, which is a structural
 * SUBSET of it — FetchLike requires `method` and `headers`, and uses only
 * `status` and `text()` off the response, all of which the real `fetch`
 * provides. One cast in one place rather than one per call site, and a
 * narrowing rather than an `any`: a stub that did not satisfy FetchLike would
 * still be a type error at its own call.
 */
function resolveFetch(options: StannpCallOptions): FetchLike {
  return options.fetchImpl ?? (globalThis.fetch as unknown as FetchLike);
}

/**
 * Build a Stannp URL.
 *
 * Takes no credential and has no query-parameter path for one, which is how
 * property 2 is enforced rather than merely intended: there is no argument to
 * pass a key as. The leading slash is normalised so a caller cannot produce
 * `//path` or escape the version prefix.
 */
export function stannpUrl(path: string): string {
  return `${STANNP_BASE_URL}/${path.replace(/^\/+/, "")}`;
}

/**
 * The Authorization header value for a key.
 *
 * Basic, key as the username, EMPTY password — Stannp's documented `curl -u
 * KEY:` form. Exported so a test can assert the header a request really
 * carried rather than re-deriving it.
 */
export function stannpAuthHeader(key: string): string {
  return `Basic ${Buffer.from(`${key}:`).toString("base64")}`;
}

/** One attempt's outcome, before it is turned into a StannpResult. */
type Attempt =
  | { readonly kind: "response"; readonly status: number; readonly body: string }
  | { readonly kind: "network" | "timeout"; readonly detail: string };

async function attempt(
  url: string,
  init: { method: string; body?: string },
  key: string,
  fetchImpl: FetchLike,
  timeout: number,
): Promise<Attempt> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeout);
  try {
    const res = await fetchImpl(url, {
      method: init.method,
      headers: {
        // The ONLY place the key goes. Never a query parameter, never a body
        // field, and never a log line.
        Authorization: stannpAuthHeader(key),
        Accept: "application/json",
        ...(init.body === undefined
          ? {}
          : { "Content-Type": "application/x-www-form-urlencoded" }),
      },
      ...(init.body === undefined ? {} : { body: init.body }),
      signal: ac.signal,
    });
    const body = await res.text();
    return { kind: "response", status: res.status, body };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    // `aborted` separates "we gave up" from "the connection failed", and the
    // two mean different things to a create: both are unknown outcomes, but
    // only one of them is worth telling an operator to wait on.
    return ac.signal.aborted ? { kind: "timeout", detail } : { kind: "network", detail };
  } finally {
    clearTimeout(timer);
  }
}

/** Redact anything that leaves this module. The resolved key is passed in. */
function redact(message: string, key: string): string {
  return redactSecrets(message, [key]);
}

/** Stannp's `error` field, as a string, or null when it said nothing useful. */
function apiError(error: unknown): string | null {
  if (typeof error === "string" && error.trim() !== "") return error;
  if (Array.isArray(error)) {
    const parts = error.filter((e): e is string => typeof e === "string");
    if (parts.length > 0) return parts.join("; ");
  }
  if (error !== null && typeof error === "object") {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim() !== "") return message;
  }
  return null;
}

/**
 * Turn one HTTP response into either `data` or a failure.
 *
 * Status first, then the envelope: a 200 carrying `success: false` is a
 * refusal Stannp chose to express in the body, and treating it as a success
 * would hand an unparsable `data` to the schema and report "malformed" for
 * something Stannp explained perfectly well.
 */
function interpret(
  status: number,
  body: string,
  key: string,
): { readonly ok: true; readonly data: unknown } | StannpFailure {
  if (status === 401 || status === 403) {
    return { ok: false, kind: "auth", status, message: STANNP_AUTH_MESSAGE };
  }
  let envelope: z.infer<typeof ENVELOPE>;
  try {
    const parsed = ENVELOPE.safeParse(JSON.parse(body));
    if (!parsed.success) {
      return {
        ok: false,
        kind: "malformed",
        status,
        message: redact(
          `Stannp answered HTTP ${status} with a body this app does not recognise.`,
          key,
        ),
      };
    }
    envelope = parsed.data;
  } catch {
    return {
      ok: false,
      kind: status >= 200 && status < 300 ? "malformed" : "http",
      status,
      message: redact(`Stannp answered HTTP ${status} with a response that is not JSON.`, key),
    };
  }
  const stated = apiError(envelope.error);
  if (envelope.success === false || (stated !== null && envelope.data === undefined)) {
    return {
      ok: false,
      kind: status === 401 || status === 403 ? "auth" : "api",
      status,
      // Stannp's own sentence, redacted: it is the most useful thing an
      // operator can be shown, and it is also the string most likely to quote
      // a credential back at us.
      message: redact(stated ?? `Stannp refused the request (HTTP ${status}).`, key),
    };
  }
  if (status < 200 || status >= 300) {
    return {
      ok: false,
      kind: "http",
      status,
      message: redact(`Stannp answered HTTP ${status}.`, key),
    };
  }
  return { ok: true, data: envelope.data };
}

/** Resolve the key, or the fail-closed reason. */
async function stannpKey(): Promise<{ ok: true; key: string } | StannpFailure> {
  const resolved = await resolveIntegrationKey("stannp");
  if (resolved.ok) return { ok: true, key: resolved.key };
  // The reason already explains itself (no key set, or a stored row that will
  // not decrypt). It is built from names, never from a value, but it goes
  // through the redactor anyway — this is an error path, and the redactor's
  // whole value is that it runs on all of them.
  return { ok: false, kind: "unconfigured", message: redactSecrets(resolved.reason) };
}

/**
 * Run one call, with `retries` further attempts on a NETWORK-level failure.
 *
 * `retries` is a required parameter rather than a defaulted one: the whole
 * safety property of this module is that `letters/create` passes 0, and a
 * default would make the dangerous value the one you get by forgetting.
 */
async function call(
  path: string,
  init: { method: string; body?: string },
  key: string,
  retries: number,
  fetchImpl: FetchLike,
  timeout: number,
): Promise<{ readonly ok: true; readonly data: unknown } | StannpFailure> {
  const url = stannpUrl(path);
  let last: Attempt | null = null;
  for (let i = 0; i <= retries; i += 1) {
    last = await attempt(url, init, key, fetchImpl, timeout);
    if (last.kind === "response") return interpret(last.status, last.body, key);
  }
  const failed = last as Extract<Attempt, { kind: "network" | "timeout" }>;
  return {
    ok: false,
    kind: failed.kind,
    message: redact(
      failed.kind === "timeout"
        ? `Stannp did not answer within ${Math.round(timeout / 1000)} seconds.`
        : `Stannp could not be reached: ${failed.detail}`,
      key,
    ),
  };
}

/**
 * The account's letter templates.
 *
 * Doubles as the "is this key valid?" check the screen's Test connection
 * button uses — it is the cheapest call Stannp offers that needs the
 * credential, so a success proves the key and the region together.
 */
export async function listTemplates(
  options: StannpCallOptions = {},
): Promise<StannpResult<StannpTemplate[]>> {
  const resolved = await stannpKey();
  if (!resolved.ok) return resolved;
  const fetchImpl = resolveFetch(options);
  const outcome = await call(
    "templates/list",
    { method: "GET" },
    resolved.key,
    STANNP_READ_RETRIES,
    fetchImpl,
    deadlineMs(options),
  );
  if (!outcome.ok) return outcome;
  const parsed = TEMPLATE_LIST.safeParse(outcome.data);
  if (!parsed.success) {
    return {
      ok: false,
      kind: "malformed",
      message: redact("Stannp returned a template list this app cannot read.", resolved.key),
    };
  }
  return {
    ok: true,
    value: parsed.data.map((t) => ({
      id: t.id,
      // A template with no name still has to be selectable, so it is labelled
      // by its id rather than rendered as an empty option.
      name: t.template_name?.trim() ? t.template_name : `Template ${t.id}`,
      ...(t.size === undefined ? {} : { size: t.size }),
    })),
  };
}

/** What a letter needs. Address fields are Stannp's; the rest is merge data. */
export interface CreateLetterInput {
  readonly templateId: number | string;
  /**
   * Stannp's `recipient[...]` fields plus any custom merge field. Values are
   * form-encoded as `recipient[name]`; see src/lib/snailmail/mergeFields.ts
   * for the names a template may reference.
   */
  readonly recipient: Readonly<Record<string, string>>;
  /** Stannp's test flag: a sample PDF is returned, nothing is posted or charged. */
  readonly test: boolean;
  readonly tags?: string;
  readonly addons?: string;
}

/**
 * Create one letter.
 *
 * NEVER RETRIED — property 3 at the top of this file. A timeout or a network
 * failure yields `kind: "unknown"`, not a second attempt and not a reported
 * failure, because "we do not know" is the truth and either of the other two
 * would be a guess with a letter and a charge riding on it.
 */
export async function createLetter(
  input: CreateLetterInput,
  options: StannpCallOptions = {},
): Promise<StannpResult<StannpLetter>> {
  const resolved = await stannpKey();
  if (!resolved.ok) return resolved;
  const fetchImpl = resolveFetch(options);

  const form = new URLSearchParams();
  form.set("template", String(input.templateId));
  // Stannp's own switch: true means it renders a sample PDF and posts nothing.
  form.set("test", input.test ? "true" : "false");
  if (input.tags) form.set("tags", input.tags);
  if (input.addons) form.set("addons", input.addons);
  for (const [field, value] of Object.entries(input.recipient)) {
    form.set(`recipient[${field}]`, value);
  }

  const outcome = await call(
    "letters/create",
    { method: "POST", body: form.toString() },
    resolved.key,
    // Zero. Not STANNP_READ_RETRIES, not a default.
    0,
    fetchImpl,
    deadlineMs(options),
  );
  if (!outcome.ok) {
    // A create that never got an answer is an UNKNOWN outcome, not a failure:
    // the request left this process, so Stannp may already have the letter.
    return outcome.kind === "network" || outcome.kind === "timeout"
      ? { ok: false, kind: "unknown", message: STANNP_UNKNOWN_OUTCOME_MESSAGE }
      : outcome;
  }
  const parsed = LETTER.safeParse(outcome.data);
  if (!parsed.success) {
    // Stannp answered 2xx, so a letter probably exists; this app just cannot
    // read the receipt. Same reasoning as above: unknown, not failed.
    return { ok: false, kind: "unknown", message: STANNP_UNKNOWN_OUTCOME_MESSAGE };
  }
  const cost = costString(parsed.data.cost);
  return {
    ok: true,
    value: {
      id: parsed.data.id,
      ...(parsed.data.pdf === undefined ? {} : { pdfUrl: parsed.data.pdf }),
      ...(parsed.data.status === undefined ? {} : { status: parsed.data.status }),
      ...(cost === undefined ? {} : { cost }),
    },
  };
}

/** Read one letter's status and tracking back. A read, so it retries. */
export async function getLetter(
  id: number | string,
  options: StannpCallOptions = {},
): Promise<StannpResult<StannpLetter>> {
  const resolved = await stannpKey();
  if (!resolved.ok) return resolved;
  const fetchImpl = resolveFetch(options);
  const outcome = await call(
    `letters/get/${encodeURIComponent(String(id))}`,
    { method: "GET" },
    resolved.key,
    STANNP_READ_RETRIES,
    fetchImpl,
    deadlineMs(options),
  );
  if (!outcome.ok) return outcome;
  const parsed = LETTER.safeParse(outcome.data);
  if (!parsed.success) {
    return {
      ok: false,
      kind: "malformed",
      message: redact(`Stannp returned a letter record this app cannot read.`, resolved.key),
    };
  }
  const cost = costString(parsed.data.cost);
  return {
    ok: true,
    value: {
      id: parsed.data.id,
      ...(parsed.data.pdf === undefined ? {} : { pdfUrl: parsed.data.pdf }),
      ...(parsed.data.status === undefined ? {} : { status: parsed.data.status }),
      ...(cost === undefined ? {} : { cost }),
    },
  };
}
