// GH #37 acceptance 1/2/3, proved with zero real credentials (SHA-5815).
//
// The card forbids putting a live credential in the app to prove it, and
// "sends a test email successfully" as literally written implies a live send.
// So the proof runs against the harness this repo already has: an in-process
// SMTP sink speaking real RFC 5321 on a real socket (tests/email/smtp-live.ts's
// shape, extended with an AUTH exchange), and a real local HTTP server for the
// two API providers. Nothing here mocks our own code — the only substitution
// is the cookie TRANSPORT, so requireOperator()'s own logic runs.
//
// What this file asserts, end to end, per provider:
//
//   1. no SMTP_PASSWORD / SMTP2GO_API_KEY / SENDGRID_API_KEY in env;
//   2. the REAL saveEmailSettings() action takes an obvious fake credential
//      from a FormData, exactly as the browser posts it;
//   3. sendTestEmail() delivers, and the credential the PROVIDER received is
//      the stored one — so it travelled form → encryption → database →
//      decryption → adapter → wire;
//   4. the plaintext appears in NONE of: the rendered page tree, the redirect
//      Location, EmailOutbound.lastError after a forced 550, the delivery
//      event rows, or the error the action hands back.
//
// Fakes only, and kept clear of the `SG.x.y` / `api-<24+>` shapes redact.ts
// hunts for — gitleaks is a required check, and a test about plumbing must not
// depend on a pattern match to stay safe.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { createRequire, Module } from "node:module";
import { createServer as createHttpServer, type Server } from "node:http";
import { createServer as createTcpServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5815-e2e-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
// Acceptance precondition: a fresh deploy, with no credential and no app key
// in the environment. No test here sets a CREDENTIAL variable; the SHA-5828
// test sets APP_ENCRYPTION_KEY, because an operator doing exactly that is what
// makes a stale row unreadable — and `beforeEach` unsets it again, so the
// precondition holds per test rather than by everyone remembering to.
delete process.env.SMTP2GO_API_KEY;
delete process.env.SENDGRID_API_KEY;
delete process.env.SMTP_PASSWORD;
delete process.env.APP_ENCRYPTION_KEY;
// Non-secret settings must come from the DB row the action writes, not from
// env — env wins over them, which would hide a broken save.
delete process.env.EMAIL_PROVIDER;
delete process.env.EMAIL_FROM;
delete process.env.SMTP_HOST;
delete process.env.SMTP_PORT;
delete process.env.SMTP_USERNAME;
delete process.env.SMTP_SECURE;
// Env-configured operator gate, so signing in needs no stored credential.
const OPERATOR_PASSWORD = "an-operator-password-for-the-e2e-run";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

// The credentials under test. Obvious fakes, and distinct per provider so a
// cross-wired lookup cannot pass by coincidence.
const SMTP_PASSWORD = "not-a-real-password-0000";
const SMTP2GO_KEY = "not-a-real-smtp2go-key-1111";
const SENDGRID_KEY = "not-a-real-sendgrid-key-2222";

const req = createRequire(join(process.cwd(), "package.json"));

/** Replace a module in the require cache with `exports`. */
function aliasModule(specifier: string, exports: unknown): void {
  const resolved = req.resolve(specifier);
  const alias = new Module(resolved, undefined);
  alias.filename = resolved;
  alias.loaded = true;
  alias.exports = exports;
  req.cache[resolved] = alias;
}

// `next/navigation` resolves to its CLIENT build, which builds a React context
// at import time — and under `--conditions=react-server` (what `npm test`
// runs, and what a server component really loads under) `react` has no
// createContext. Next's own bundler aliases the specifier for server code;
// this is that same alias. The `redirect` the action calls is therefore Next's
// REAL one, re-exported unchanged by both builds — the same technique
// tests/auth/setup-screen-db.test.ts uses, and for the same reason.
const navigation = req(req.resolve("next/dist/client/components/navigation.react-server"));
aliasModule("next/navigation", navigation);
const unstableRethrow = navigation.unstable_rethrow as (error: unknown) => void;

// The ONE substitution: the cookie transport. next/headers needs a request
// scope that a test process does not have. Everything requireOperator()
// actually decides — resolving the gate, verifying the HMAC, checking the
// expiry — runs for real against the real signed session minted below.
let sessionCookie = "";
aliasModule("next/headers", {
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "msa_operator_session" && sessionCookie
          ? { name, value: sessionCookie }
          : undefined,
    }),
});

// ── Provider sinks ──────────────────────────────────────────────────────────

interface SmtpSink {
  port: number;
  /** Every line the client sent outside DATA, in order — including AUTH. */
  commands: string[];
  /** The message lines inside DATA. */
  data: string[];
  close: () => Promise<void>;
}

/**
 * Enough RFC 5321 to authenticate and accept (or reject) one message.
 *
 * Advertises AUTH PLAIN so nodemailer really performs the exchange — the
 * credential has to be on the wire for this test to mean anything. When
 * `rejectWith` is set the sink 550s the recipient with that text, which is how
 * a server that quotes the credential back at us is simulated: exactly the
 * case EmailOutbound.lastError must survive, because that column is durable
 * and the operator UI renders it.
 */
function startSmtpSink(rejectWith?: string): Promise<SmtpSink> {
  const commands: string[] = [];
  const data: string[] = [];
  const server = createTcpServer((socket: Socket) => {
    let inData = false;
    let buffer = "";
    socket.write("220 sink.local ESMTP test\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let idx: number;
      while ((idx = buffer.indexOf("\r\n")) !== -1) {
        const line = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            socket.write("250 OK queued\r\n");
          } else {
            data.push(line);
          }
          continue;
        }
        commands.push(line);
        const verb = line.split(" ")[0].toUpperCase();
        if (verb === "EHLO" || verb === "HELO") {
          socket.write("250-sink.local\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME\r\n");
        } else if (verb === "AUTH") {
          socket.write("235 2.7.0 authenticated\r\n");
        } else if (verb === "MAIL") {
          socket.write("250 OK\r\n");
        } else if (verb === "RCPT") {
          socket.write(rejectWith ? `550 5.7.1 ${rejectWith}\r\n` : "250 OK\r\n");
        } else if (verb === "DATA") {
          inData = true;
          socket.write("354 go ahead\r\n");
        } else if (verb === "QUIT") {
          socket.write("221 bye\r\n");
          socket.end();
        } else {
          socket.write("250 OK\r\n");
        }
      }
    });
    socket.on("error", () => {
      // A client hanging up mid-exchange is not this sink's problem.
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : 0,
        commands,
        data,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

/** The credential inside an `AUTH PLAIN <base64>` line the sink recorded. */
function smtpAuthPassword(commands: string[]): string | null {
  const line = commands.find((c) => /^AUTH PLAIN /i.test(c));
  if (!line) return null;
  // RFC 4616: authzid NUL authcid NUL passwd.
  const parts = Buffer.from(line.slice("AUTH PLAIN ".length), "base64")
    .toString("utf8")
    .split("\0");
  return parts[2] ?? null;
}

interface HttpSink {
  origin: string;
  requests: { path: string; headers: Record<string, string>; body: string }[];
  close: () => Promise<void>;
}

/** A real HTTP server standing in for a provider API, over a real socket. */
function startHttpSink(
  respond: (path: string) => { status: number; json: unknown },
): Promise<HttpSink> {
  const requests: HttpSink["requests"] = [];
  const server: Server = createHttpServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const path = request.url ?? "/";
      requests.push({
        path,
        headers: Object.fromEntries(
          Object.entries(request.headers).map(([k, v]) => [k, String(v)]),
        ),
        body: Buffer.concat(chunks).toString("utf8"),
      });
      const { status, json } = respond(path);
      response.writeHead(status, { "content-type": "application/json", "x-message-id": "sink-1" });
      response.end(JSON.stringify(json));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      const port = typeof address === "object" && address ? address.port : 0;
      resolve({
        origin: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((r) => server.close(() => r())),
      });
    });
  });
}

/**
 * Point the API adapters at a local sink.
 *
 * The provider URL is a module constant, so the host is swapped at the fetch
 * boundary and the request still crosses a real socket to a real HTTP server —
 * headers, body and status come back through Node's own client and server. The
 * adapter's own code, including which header carries the key, is untouched.
 */
const realFetch = globalThis.fetch;
function routeProviderFetchTo(origin: string): void {
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const target = new URL(url.pathname + url.search, origin);
    return realFetch(target, init);
  }) as typeof fetch;
}

// ── Modules under test (imported after DATABASE_URL and the aliases) ────────

let prisma: typeof import("../../src/lib/db").prisma;
let actions: typeof import("../../src/app/settings/email/actions");
let emailPage: typeof import("../../src/app/settings/email/page");
let verify: typeof import("../../src/lib/email/verify");
let config: typeof import("../../src/lib/email/config");
let credentials: typeof import("../../src/lib/email/credentials");
let setupGuide: typeof import("../../src/lib/email/setupGuide");
let secretBox: typeof import("../../src/lib/crypto/secretBox");

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  actions = await import("../../src/app/settings/email/actions");
  emailPage = await import("../../src/app/settings/email/page");
  verify = await import("../../src/lib/email/verify");
  config = await import("../../src/lib/email/config");
  credentials = await import("../../src/lib/email/credentials");
  setupGuide = await import("../../src/lib/email/setupGuide");
  secretBox = await import("../../src/lib/crypto/secretBox");
  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  globalThis.fetch = realFetch;
  // Restores the "fresh deploy, no app key in env" precondition for every
  // test, so the one that sets it cannot leak into the others by test order.
  delete process.env.APP_ENCRYPTION_KEY;
  await prisma.emailDeliveryEvent.deleteMany();
  await prisma.emailOutbound.deleteMany();
  await prisma.emailCredentialAudit.deleteMany();
  await prisma.emailCredential.deleteMany();
  await prisma.emailProviderConfig.deleteMany();
  await prisma.appEncryptionKey.deleteMany();
});

after(async () => {
  globalThis.fetch = realFetch;
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

/** The destination of a thrown Next redirect, cross-checked against Next itself. */
function redirectTarget(thrown: unknown): string {
  const digest = (thrown as { digest?: unknown } | null)?.digest;
  assert.equal(typeof digest, "string", `not a redirect: ${String(thrown)}`);
  const parts = String(digest).split(";");
  assert.equal(parts[0], "NEXT_REDIRECT");
  assert.throws(
    () => unstableRethrow(thrown),
    "Next must recognise this as its own redirect, not merely look like one",
  );
  return parts[2] ?? "";
}

/** Run a server action the way a form post does, and return where it redirected. */
async function post(
  action: (data: FormData) => Promise<void>,
  fields: Record<string, string>,
): Promise<string> {
  const form = new FormData();
  for (const [name, value] of Object.entries(fields)) form.append(name, value);
  try {
    await action(form);
  } catch (thrown) {
    return redirectTarget(thrown);
  }
  assert.fail("the action returned without redirecting");
}

/** Save non-secret settings plus one provider credential, as the form posts them. */
function saveFields(
  provider: string,
  credential: string,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    provider,
    fromAddress: "msa@example.com",
    [setupGuide.credentialFieldName(provider)]: credential,
    ...extra,
  };
}

interface Element {
  readonly props: Record<string, unknown>;
}

/** Every element in a rendered tree, so a value in ANY prop is visible. */
function* elements(node: unknown): Generator<Element> {
  if (Array.isArray(node)) {
    for (const child of node) yield* elements(child);
    return;
  }
  if (typeof node !== "object" || node === null) return;
  const candidate = node as { props?: unknown };
  if (typeof candidate.props !== "object" || candidate.props === null) return;
  const props = candidate.props as Record<string, unknown>;
  yield { props };
  yield* elements(props.children);
}

/**
 * Every string the tree carries, as text or as a prop.
 *
 * Deliberately exhaustive rather than "the children of an element whose
 * children is a string": a value sitting beside sibling elements —
 * `<dd>{presence}<span/></dd>`, which is exactly how the presence list is
 * built — is a plain string inside a children ARRAY, and a collector that
 * only reads string-valued `children` cannot see it. A leak assertion with
 * that hole in it would pass on a screen that renders the secret.
 */
function collect(node: unknown, parts: string[]): void {
  if (node === null || node === undefined || typeof node === "boolean") return;
  if (typeof node === "string" || typeof node === "number") {
    parts.push(String(node));
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) collect(child, parts);
    return;
  }
  if (typeof node !== "object") return;
  const props = (node as { props?: unknown }).props;
  if (typeof props !== "object" || props === null) return;
  for (const [name, value] of Object.entries(props as Record<string, unknown>)) {
    if (name === "children") continue;
    parts.push(`${name}=${typeof value === "object" ? JSON.stringify(value) : String(value)}`);
  }
  collect((props as Record<string, unknown>).children, parts);
}

/**
 * Everything the Email Delivery screen would put in front of a browser.
 *
 * The element tree rather than an HTML string on purpose: it exposes
 * defaultValue/value props that a serialiser could also reveal, plus every
 * other prop, so "the browser never sees the full secret" is checked against
 * what React was handed and not against one rendering of it.
 */
async function renderedScreen(searchParams: Record<string, string> = {}): Promise<string> {
  const parts: string[] = [];
  collect(await emailPage.default({ searchParams: Promise.resolve(searchParams) }), parts);
  return parts.join("\n");
}

// ── Acceptance: generic SMTP ────────────────────────────────────────────────

test("SMTP: pasted password reaches the wire, and nothing leaks (acceptance 2)", async () => {
  const sink = await startSmtpSink();
  try {
    // (1) The precondition the acceptance criteria name.
    assert.equal(process.env.SMTP_PASSWORD, undefined);
    assert.equal(process.env.APP_ENCRYPTION_KEY, undefined);
    assert.equal(await prisma.appEncryptionKey.count(), 0, "no app key before first save");

    // (2) The REAL action, driven as a form post.
    const location = await post(
      actions.saveEmailSettings,
      saveFields("smtp", SMTP_PASSWORD, {
        smtpHost: "127.0.0.1",
        smtpPort: String(sink.port),
        smtpUsername: "mailbox@example.com",
      }),
    );
    assert.match(location, /ok=1/, `save failed: ${location}`);
    assert.ok(!location.includes(SMTP_PASSWORD), "the redirect Location must not carry the value");
    // First boot generated the key with no env step — the point of the card.
    assert.equal(await prisma.appEncryptionKey.count(), 1);

    // (3) The test send, through the whole real stack.
    const result = await verify.sendTestEmail("rcpt@example.com");
    assert.ok(result.ok, `test send failed: ${result.ok ? "" : result.error}`);

    // The credential the SERVER received is the one the operator pasted — so
    // it survived encryption, the database, decryption and the adapter.
    assert.equal(
      smtpAuthPassword(sink.commands),
      SMTP_PASSWORD,
      "the AUTH exchange must carry the stored password",
    );
    // And resolution used the STORED value, not the environment — which is
    // asserted by value, since the env var is unset in this file entirely.
    const state = await config.getEmailConfig();
    assert.ok(state.configured);
    assert.equal(state.config.secrets.smtpPassword, SMTP_PASSWORD);

    // (4) No leak anywhere a browser or an operator can read.
    const screen = await renderedScreen({ ok: "1", msg: "Email settings saved." });
    assert.ok(!screen.includes(SMTP_PASSWORD), "the rendered screen must not carry the value");
    assert.match(screen, /••••0000/, "but it does show the last-4 presence hint");
    assert.ok(!screen.includes(`${SMTP_PASSWORD.length} chars`), "and never a length");
    for (const row of await prisma.emailDeliveryEvent.findMany()) {
      assert.ok(!JSON.stringify(row).includes(SMTP_PASSWORD), "a delivery event leaks the value");
    }
  } finally {
    await sink.close();
  }
});

test("SMTP: a 550 that quotes the credential back is redacted everywhere durable", async () => {
  // The realistic leak: a server whose rejection echoes the AUTH exchange.
  // lastError is durable AND rendered on Settings → Email, and the active
  // credential is a STORED one that redactSecrets() cannot find in env.
  const sink = await startSmtpSink(`credential ${SMTP_PASSWORD} not permitted for this recipient`);
  try {
    const saved = await post(
      actions.saveEmailSettings,
      saveFields("smtp", SMTP_PASSWORD, {
        smtpHost: "127.0.0.1",
        smtpPort: String(sink.port),
        smtpUsername: "mailbox@example.com",
      }),
    );
    assert.match(saved, /ok=1/);

    const result = await verify.sendTestEmail("rcpt@example.com");
    assert.equal(result.ok, false, "the sink rejected the recipient");
    assert.ok(!result.ok && !result.error.includes(SMTP_PASSWORD), "the returned error leaks it");
    assert.ok(!result.ok && result.error.includes("[redacted]"), "and says something was removed");

    const outbound = await prisma.emailOutbound.findFirstOrThrow({
      orderBy: { createdAt: "desc" },
    });
    assert.equal(outbound.status, "failed", "a 550 is permanent");
    assert.ok(outbound.lastError, "there is an error to check");
    assert.ok(!outbound.lastError.includes(SMTP_PASSWORD), "lastError leaks the value");
    for (const row of await prisma.emailDeliveryEvent.findMany()) {
      assert.ok(!JSON.stringify(row).includes(SMTP_PASSWORD), "a delivery event leaks the value");
    }
    // The operator UI renders lastError, so the screen must be clean too.
    const screen = await renderedScreen();
    assert.ok(!screen.includes(SMTP_PASSWORD), "the delivery log on screen leaks the value");

    // The redirect the failed send produces carries the same redacted text.
    const sendLocation = await post(actions.sendTestEmailAction, { to: "rcpt@example.com" });
    assert.match(sendLocation, /ok=0/);
    assert.ok(!decodeURIComponent(sendLocation).includes(SMTP_PASSWORD));
  } finally {
    await sink.close();
  }
});

// ── Acceptance: the two API providers ───────────────────────────────────────

test("SMTP2GO: pasted key reaches the provider as its own header (acceptance 1)", async () => {
  const sink = await startHttpSink(() => ({
    status: 200,
    json: { data: { succeeded: 1, failed: 0, email_id: "sink-smtp2go" } },
  }));
  try {
    assert.equal(process.env.SMTP2GO_API_KEY, undefined);
    const location = await post(actions.saveEmailSettings, saveFields("smtp2go", SMTP2GO_KEY));
    assert.match(location, /ok=1/, `save failed: ${location}`);
    assert.ok(!location.includes(SMTP2GO_KEY));

    routeProviderFetchTo(sink.origin);
    const result = await verify.sendTestEmail("rcpt@example.com");
    assert.ok(result.ok, `test send failed: ${result.ok ? "" : result.error}`);

    assert.equal(sink.requests.length, 1);
    const [request] = sink.requests;
    assert.equal(request.path, "/v3/email/send", "the adapter's own URL path, unchanged");
    assert.equal(
      request.headers["x-smtp2go-api-key"],
      SMTP2GO_KEY,
      "the provider received the stored key",
    );
    assert.ok(!request.body.includes(SMTP2GO_KEY), "and it is not duplicated into the body");

    const state = await config.getEmailConfig();
    assert.ok(state.configured && state.config.secrets.smtp2goApiKey === SMTP2GO_KEY);
    const screen = await renderedScreen();
    assert.ok(!screen.includes(SMTP2GO_KEY));
    assert.match(screen, /••••1111/);
  } finally {
    await sink.close();
  }
});

test("SendGrid: pasted key reaches the provider as a bearer token (acceptance 3)", async () => {
  const sink = await startHttpSink(() => ({ status: 202, json: {} }));
  try {
    assert.equal(process.env.SENDGRID_API_KEY, undefined);
    const location = await post(actions.saveEmailSettings, saveFields("sendgrid", SENDGRID_KEY));
    assert.match(location, /ok=1/, `save failed: ${location}`);
    assert.ok(!location.includes(SENDGRID_KEY));

    routeProviderFetchTo(sink.origin);
    const result = await verify.sendTestEmail("rcpt@example.com");
    assert.ok(result.ok, `test send failed: ${result.ok ? "" : result.error}`);

    assert.equal(sink.requests.length, 1);
    const [request] = sink.requests;
    assert.equal(request.path, "/v3/mail/send");
    assert.equal(request.headers.authorization, `Bearer ${SENDGRID_KEY}`);
    assert.ok(!request.body.includes(SENDGRID_KEY));

    const screen = await renderedScreen();
    assert.ok(!screen.includes(SENDGRID_KEY));
    assert.match(screen, /••••2222/);
  } finally {
    await sink.close();
  }
});

test("a provider error that quotes the API key back is redacted in the delivery log", async () => {
  const sink = await startHttpSink(() => ({
    status: 401,
    json: { data: { error: `key ${SMTP2GO_KEY} is not authorised` } },
  }));
  try {
    await post(actions.saveEmailSettings, saveFields("smtp2go", SMTP2GO_KEY));
    routeProviderFetchTo(sink.origin);
    const result = await verify.sendTestEmail("rcpt@example.com");
    assert.equal(result.ok, false);
    assert.ok(!result.ok && !result.error.includes(SMTP2GO_KEY));

    const outbound = await prisma.emailOutbound.findFirstOrThrow({ orderBy: { createdAt: "desc" } });
    assert.ok(outbound.lastError && !outbound.lastError.includes(SMTP2GO_KEY));
    assert.ok(outbound.lastError.includes("[redacted]"));
  } finally {
    await sink.close();
  }
});

// ── Write-only, replace and clear through the real actions ──────────────────

test("saving the from-address with a blank credential field keeps the stored one", async () => {
  // The failure this closes: EmailProviderConfig's save path deactivates the
  // old row and inserts a new one, so a credential carried on THAT row would
  // be erased by this exact sequence. It lives in its own table instead.
  await post(actions.saveEmailSettings, saveFields("smtp2go", SMTP2GO_KEY));
  const location = await post(actions.saveEmailSettings, {
    provider: "smtp2go",
    fromAddress: "changed@example.com",
    [setupGuide.credentialFieldName("smtp2go")]: "", // write-only ⇒ posted empty
  });
  assert.match(location, /ok=1/);

  const state = await config.getEmailConfig();
  assert.ok(state.configured);
  assert.equal(state.config.fromAddress, "changed@example.com", "the settings change applied");
  assert.equal(state.config.secrets.smtp2goApiKey, SMTP2GO_KEY, "the credential survived");
  assert.equal(await prisma.emailCredentialAudit.count(), 1, "and nothing was re-audited");
});

test("replace through the action rewrites the stored value and the last-4", async () => {
  await post(actions.saveEmailSettings, saveFields("smtp2go", SMTP2GO_KEY));
  const replacement = "not-a-real-smtp2go-key-3333";
  const location = await post(actions.saveEmailSettings, saveFields("smtp2go", replacement));
  assert.match(location, /ok=1/);

  const state = await config.getEmailConfig();
  assert.ok(state.configured);
  assert.equal(state.config.secrets.smtp2goApiKey, replacement);
  const screen = await renderedScreen();
  assert.match(screen, /••••3333/);
  assert.ok(!screen.includes("••••1111"), "the old last-4 is gone from the screen");
  assert.deepEqual(
    (await prisma.emailCredentialAudit.findMany({ orderBy: { id: "asc" } })).map((r) => r.action),
    ["set", "replace"],
  );
});

test("clear through the action removes the credential and reports the fallback", async () => {
  await post(actions.saveEmailSettings, saveFields("smtp2go", SMTP2GO_KEY));
  const location = await post(actions.clearEmailCredentialAction, { provider: "smtp2go" });
  assert.match(location, /ok=1/);
  assert.match(decodeURIComponent(location), /SMTP2GO_API_KEY/, "the message names the fallback");
  assert.equal(await prisma.emailCredential.count(), 0);

  const state = await config.getEmailConfig();
  assert.equal(state.configured, false, "no stored credential and no env var");
  const screen = await renderedScreen();
  assert.ok(!screen.includes("••••1111"), "presence is gone from the screen");
  assert.ok(!screen.includes(SMTP2GO_KEY));
});

// ── SHA-5828: an unused provider's stale row must not stop the mail ─────────

test("an unreadable credential for an UNUSED provider: mail still goes out, and the screen says which row is dead", async () => {
  const sink = await startSmtpSink();
  try {
    // (1) No env key: saving SendGrid generates and persists one, and the
    //     credential is sealed under it.
    await post(actions.saveEmailSettings, saveFields("sendgrid", SENDGRID_KEY));
    assert.equal(await prisma.appEncryptionKey.count(), 1);

    // (2) The operator then sets APP_ENCRYPTION_KEY for real at-rest
    //     separation — which ARCHITECTURE.md recommends, and which makes the
    //     row written under the generated key unreadable from here on.
    process.env.APP_ENCRYPTION_KEY = secretBox.generateKeyMaterial();

    // (3) They switch to SMTP and paste its password. Sealed under the env
    //     key, so it decrypts fine. SendGrid is never touched again.
    const location = await post(
      actions.saveEmailSettings,
      saveFields("smtp", SMTP_PASSWORD, {
        smtpHost: "127.0.0.1",
        smtpPort: String(sink.port),
        smtpUsername: "mailbox@example.com",
      }),
    );
    assert.match(location, /ok=1/, `save failed: ${location}`);

    // (4) THE FIX: the send goes through. Before SHA-5828 this returned
    //     `configured: false` naming the sendgrid row, so every MSA send,
    //     update notice and liveness mail on the instance was dead.
    const result = await verify.sendTestEmail("rcpt@example.com");
    assert.ok(result.ok, `an unused provider's stale row killed the send: ${
      result.ok ? "" : result.error
    }`);
    // And it carried the ACTIVE provider's real credential over the wire —
    // "configured" is not the claim, delivery under the right secret is.
    assert.equal(smtpAuthPassword(sink.commands), SMTP_PASSWORD);

    // The dead row is still named on the screen, and not as `set`: the
    // operator needs to know it is unreadable even though mail works.
    const screen = await renderedScreen();
    assert.match(screen, /UNREADABLE/, "the stale SendGrid row says so");
    assert.match(screen, /Clear it below/, "and points at the recovery");
    assert.ok(!screen.includes(SENDGRID_KEY), "never the value");
    assert.ok(!screen.includes(SMTP_PASSWORD), "nor the readable one's value");
    // Clear stays reachable for it — that path renders from the row list and
    // does not depend on the key. `\s+` because the label is its own JSX
    // child, so the tree walk puts a newline between the two text nodes.
    assert.match(screen, /Clear stored\s+SendGrid API key/);

    // The SMTP row, which reads fine, keeps its ordinary presence sentence.
    assert.match(screen, /••••0000/, "the active credential's last-4 still shows");

    // (5) And clearing the dead row through the REAL action recovers it.
    const cleared = await post(actions.clearEmailCredentialAction, { provider: "sendgrid" });
    assert.match(cleared, /ok=1/);
    const after = await renderedScreen();
    assert.doesNotMatch(after, /UNREADABLE/, "the fault is gone once the row is");
    assert.ok((await verify.sendTestEmail("rcpt@example.com")).ok, "and mail still flows");
  } finally {
    await sink.close();
  }
});

test("a credential field is never echoed back as a form default", async () => {
  await post(actions.saveEmailSettings, saveFields("smtp", SMTP_PASSWORD, { smtpHost: "h" }));
  const tree = await emailPage.default({ searchParams: Promise.resolve({}) });
  let credentialInputs = 0;
  for (const element of elements(tree)) {
    const name = element.props.name;
    if (typeof name !== "string" || !name.startsWith("secret_")) continue;
    credentialInputs += 1;
    // The structural guarantee, asserted on the props React was handed: a
    // write-only field has no value to echo, so there is nothing to leak even
    // if the presence copy above it changes.
    assert.equal(element.props.type, "password", `${name} must be a password input`);
    assert.equal(element.props.defaultValue, undefined, `${name} must have no defaultValue`);
    assert.equal(element.props.value, undefined, `${name} must have no value`);
    assert.equal(element.props.autoComplete, "new-password");
  }
  assert.equal(credentialInputs, credentials.credentialSlugs().length, "one field per provider");
});

test("the operator gate is on the page and on every write action", async () => {
  // The privilege boundary, asserted by CALLING rather than by matching source
  // (tests/auth/coverage.test.ts holds the source-level rule). With no cookie,
  // every surface must redirect to the login screen and write nothing.
  await post(actions.saveEmailSettings, saveFields("smtp2go", SMTP2GO_KEY));
  const real = sessionCookie;
  sessionCookie = "";
  try {
    await assert.rejects(
      () => emailPage.default({ searchParams: Promise.resolve({}) }),
      (thrown) => redirectTarget(thrown).startsWith("/login"),
      "the page must refuse an anonymous render",
    );
    for (const [label, action, fields] of [
      ["save", actions.saveEmailSettings, saveFields("smtp2go", "anonymous-paste-9999")],
      ["clear", actions.clearEmailCredentialAction, { provider: "smtp2go" }],
      ["test send", actions.sendTestEmailAction, { to: "rcpt@example.com" }],
    ] as const) {
      const target = await post(action, fields);
      assert.ok(target.startsWith("/login"), `${label} must refuse an anonymous post`);
    }
    // And the refused save changed nothing.
    const state = await config.getEmailConfig();
    assert.ok(state.configured && state.config.secrets.smtp2goApiKey === SMTP2GO_KEY);
  } finally {
    sessionCookie = real;
  }
});

test("the queue sweep redacts a stored credential out of an error no adapter pre-redacted", () => {
  // Why this shape. Every adapter already runs its own error through
  // redactSecrets(secretsFrom(config)), so for an error an adapter RETURNS,
  // queue.ts's own redaction in recordFailure is a second layer and no test
  // can tell the two apart. The sweep's catch is different: it handles an
  // error that ESCAPED the adapter, so it is the only thing standing between
  // a thrown message and a durable, operator-rendered column — and the
  // active credential there is a stored one that redactSecrets() cannot find
  // in process.env for itself.
  //
  // The throw is planted where smtp2go.ts has no try: it reads `res.ok`
  // outside both of its try blocks, so a Response whose `ok` getter throws
  // propagates out of send() exactly as a future adapter's unguarded bug
  // would.
  return (async () => {
    await post(actions.saveEmailSettings, saveFields("smtp2go", SMTP2GO_KEY));
    const queue = await import("../../src/lib/email/queue");

    const outbound = await prisma.emailOutbound.create({
      data: {
        toAddress: "rcpt@example.com",
        subject: "sweep",
        bodyText: "body",
        kind: "test",
        refJson: "{}",
        linksJson: "[]",
        status: "queued",
        nextAttemptAt: new Date(Date.now() - 1000), // due
      },
    });

    globalThis.fetch = (() =>
      Promise.resolve({
        json: () => Promise.resolve({ data: {} }),
        get ok(): boolean {
          throw new Error(`adapter blew up holding ${SMTP2GO_KEY}`);
        },
        status: 200,
        headers: new Headers(),
      } as unknown as Response)) as typeof fetch;

    const swept = await queue.processEmailQueue();
    assert.equal(swept.attempted, 1, "the sweep claimed the due row");

    const after = await prisma.emailOutbound.findUniqueOrThrow({ where: { id: outbound.id } });
    assert.ok(after.lastError, "the sweep recorded the escaped error");
    assert.match(after.lastError, /Sweep error/, "and it is the sweep's own path");
    assert.ok(!after.lastError.includes(SMTP2GO_KEY), "lastError leaks the stored credential");
    assert.ok(after.lastError.includes("[redacted]"), "and it says something was removed");
    // The row is requeued rather than stranded in "sending".
    assert.equal(after.status, "queued");

    // The operator UI renders lastError, so the screen must be clean too.
    const screen = await renderedScreen();
    assert.ok(!screen.includes(SMTP2GO_KEY), "the delivery log on screen leaks the credential");
  })();
});
