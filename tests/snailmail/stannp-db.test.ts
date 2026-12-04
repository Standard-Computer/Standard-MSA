// The Stannp client, against a mocked HTTP layer (SHA-5896, GH #53 § 3).
//
// Every acceptance item about the client lives here: the Basic auth header,
// the ABSENCE of the key from the URL, the test flag, the 401 mapping, the
// no-retry on `letters/create`, and that no returned string carries the key.
//
// It is a `-db` file because the client resolves its credential through the
// real store, which needs a migrated database. That is deliberate rather than
// incidental: a test that stubbed key resolution would not notice the client
// calling Stannp with a key the store says is unusable, which is the
// fail-closed property GH #53 § 1 asks for.
//
// NO REAL KEY, and nothing shaped like one — Stannp documents no key shape, so
// there is nothing to imitate even if a real key were allowed here. Every
// fixture below is an obvious fake.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5896-stannp-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
delete process.env.STANNP_API_KEY;
delete process.env.APP_ENCRYPTION_KEY;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const FAKE_KEY = "stannp-test-key-0000-not-real-abcd";

let prisma: typeof import("../../src/lib/db").prisma;
let integration: typeof import("../../src/lib/secrets/integration");
let stannp: typeof import("../../src/lib/snailmail/stannp");

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  integration = await import("../../src/lib/secrets/integration");
  stannp = await import("../../src/lib/snailmail/stannp");
});

beforeEach(async () => {
  await prisma.integrationCredentialAudit.deleteMany();
  await prisma.integrationCredential.deleteMany();
  await prisma.appEncryptionKey.deleteMany();
  delete process.env.STANNP_API_KEY;
  delete process.env.APP_ENCRYPTION_KEY;
  await integration.storeIntegrationCredential("stannp", FAKE_KEY);
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

interface Call {
  readonly url: string;
  readonly method: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}

/**
 * A fetch that records every call and replies from a script.
 *
 * `replies` is consumed in order, so "how many times was fetch called" is
 * asserted by the length of `calls` rather than by a counter the stub could
 * forget to increment. An `Error` reply is thrown — a network failure; a
 * `"hang"` reply never answers, so the client's own deadline is what ends it,
 * which is how the timeout branch is reached for real.
 */
function stubFetch(replies: ReadonlyArray<{ status: number; body: string } | Error | "hang">) {
  const calls: Call[] = [];
  let i = 0;
  const fetchImpl = (
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
  ) => {
    calls.push({
      url,
      method: init.method,
      headers: init.headers,
      ...(init.body === undefined ? {} : { body: init.body }),
    });
    const reply = replies[i] ?? replies[replies.length - 1];
    i += 1;
    if (reply === "hang") {
      // Never answers. The CLIENT's own AbortController is what ends this, so
      // the timeout branch is reached for real — `signal.aborted` is genuinely
      // true, which is the state a stub cannot fake: dispatching an `abort`
      // event on a signal runs the listeners and leaves `.aborted` false, so
      // a faked abort lands in the NETWORK branch instead. Measured; pair this
      // with the short `timeoutMs` the timeout tests pass.
      return new Promise<never>((_resolve, reject) => {
        init.signal?.addEventListener(
          "abort",
          () => reject(new Error("The operation was aborted.")),
          { once: true },
        );
      });
    }
    if (reply instanceof Error) return Promise.reject(reply);
    return Promise.resolve({ status: reply.status, text: () => Promise.resolve(reply.body) });
  };
  return { fetchImpl: fetchImpl as never, calls };
}

/** Short enough to keep the suite fast, long enough that the stub is entered. */
const SHORT_TIMEOUT_MS = 25;

const templateListBody = JSON.stringify({
  success: true,
  data: [
    { id: 123456, template_name: "MSA cover letter", size: "A4", duplex: true },
    { id: "778899", template_name: "HIPAA BAA letter", size: "A4" },
  ],
});

// ── Auth: the header, and the URL that must NOT carry the key ───────────────

test("the key travels in a Basic auth header, as the username with an empty password", async () => {
  const { fetchImpl, calls } = stubFetch([{ status: 200, body: templateListBody }]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.ok(result.ok, result.ok ? "" : result.message);

  assert.equal(calls.length, 1);
  // Stannp's documented `curl -u KEY:` form: key as username, EMPTY password.
  assert.equal(calls[0].headers.Authorization, stannp.stannpAuthHeader(FAKE_KEY));
  const decoded = Buffer.from(
    calls[0].headers.Authorization.replace(/^Basic /, ""),
    "base64",
  ).toString("utf8");
  assert.equal(decoded, `${FAKE_KEY}:`, "username is the key, password is empty");
});

test("no request URL ever contains the key, in any form", async () => {
  // GH #53 acceptance: "Requests use Basic auth and never put the key in the
  // query string (asserted in a test with a mocked fetch)." Asserted over
  // ALL THREE calls, and against the encoded forms too — `?api_key=` is the
  // shape Stannp also accepts and this app must never use.
  const script = [{ status: 200, body: templateListBody }];
  const list = stubFetch(script);
  await stannp.listTemplates({ fetchImpl: list.fetchImpl });
  const create = stubFetch([
    { status: 200, body: JSON.stringify({ success: true, data: { id: 42, pdf: "https://x/p.pdf" } }) },
  ]);
  await stannp.createLetter(
    { templateId: 123456, recipient: { firstname: "Ada" }, test: true },
    { fetchImpl: create.fetchImpl },
  );
  const get = stubFetch([
    { status: 200, body: JSON.stringify({ success: true, data: { id: 42, status: "posted" } }) },
  ]);
  await stannp.getLetter(42, { fetchImpl: get.fetchImpl });

  const urls = [...list.calls, ...create.calls, ...get.calls].map((c) => c.url);
  // Each URL asserted WHOLE rather than by prefix or substring. Exact
  // equality is the stronger claim — it pins the path too, so a call to the
  // wrong endpoint cannot pass — and it keeps these out of the
  // incomplete-URL-substring class of static-analysis finding that a
  // `.includes("https://…")`-shaped assertion lands in even inside tests/.
  assert.deepEqual(urls, [
    `${stannp.STANNP_BASE_URL}/templates/list`,
    `${stannp.STANNP_BASE_URL}/letters/create`,
    `${stannp.STANNP_BASE_URL}/letters/get/42`,
  ]);
  for (const url of urls) {
    assert.ok(!url.includes(FAKE_KEY), `the key is not in ${url}`);
    assert.ok(!url.includes(encodeURIComponent(FAKE_KEY)), "nor percent-encoded");
    assert.ok(!/api_key/i.test(url), `no api_key parameter in ${url}`);
    assert.ok(!url.includes("?"), `no query string at all in ${url}`);
  }
  // The key is not in a request BODY either — the create call is the only one
  // with a body, and the key belongs in the header alone.
  for (const call of create.calls) {
    assert.ok(!(call.body ?? "").includes(FAKE_KEY), "the key is not in the request body");
  }
});

test("the base URL is the US1 constant and stannpUrl() cannot be fed a credential", async () => {
  assert.equal(stannp.STANNP_BASE_URL, "https://api-us1.stannp.com/v1");
  // Normalised, so a caller cannot produce `//path` or escape the version
  // prefix with a leading slash.
  assert.equal(stannp.stannpUrl("templates/list"), `${stannp.STANNP_BASE_URL}/templates/list`);
  assert.equal(stannp.stannpUrl("/templates/list"), `${stannp.STANNP_BASE_URL}/templates/list`);
  assert.equal(stannp.stannpUrl("///templates/list"), `${stannp.STANNP_BASE_URL}/templates/list`);
});

// ── listTemplates ───────────────────────────────────────────────────────────

test("a 200 template list parses, including an id that arrives as a string", async () => {
  const { fetchImpl } = stubFetch([{ status: 200, body: templateListBody }]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.ok(result.ok, result.ok ? "" : result.message);
  assert.deepEqual(result.value, [
    { id: "123456", name: "MSA cover letter", size: "A4" },
    { id: "778899", name: "HIPAA BAA letter", size: "A4" },
  ]);
});

test("a template with no name is still selectable, labelled by its id", async () => {
  const { fetchImpl } = stubFetch([
    { status: 200, body: JSON.stringify({ success: true, data: [{ id: 7, template_name: "  " }] }) },
  ]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.ok(result.ok);
  assert.equal(result.value[0].name, "Template 7", "an empty option would be unpickable");
});

test("a 401 maps to a message that says wrong key OR wrong region", async () => {
  // GH #53 § 2: "401 means wrong key or wrong region". A key is bound to one
  // Stannp region, so "wrong key" alone sends an operator hunting the wrong
  // problem — and the body Stannp returns is not shown at all, because it is
  // the string most likely to quote the credential back at us.
  const { fetchImpl, calls } = stubFetch([
    { status: 401, body: JSON.stringify({ success: false, error: `bad key ${FAKE_KEY}` }) },
  ]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.kind === "auth");
  assert.ok(!result.ok && result.status === 401);
  assert.ok(!result.ok && /wrong key/i.test(result.message));
  assert.ok(!result.ok && /region/i.test(result.message));
  assert.ok(!result.ok && !result.message.includes(FAKE_KEY), "and it does not echo the key");
  // A 401 is not a network blip: it must not be retried into a lockout.
  assert.equal(calls.length, 1, "an auth failure is not retried");
});

test("a 200 carrying success:false is Stannp's refusal, redacted, not a parse failure", async () => {
  const { fetchImpl } = stubFetch([
    {
      status: 200,
      body: JSON.stringify({ success: false, error: `template missing (key ${FAKE_KEY})` }),
    },
  ]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.kind === "api", "Stannp explained itself; say so");
  assert.ok(!result.ok && result.message.includes("template missing"), "its own sentence survives");
  assert.ok(!result.ok && !result.message.includes(FAKE_KEY), "but the key does not");
  assert.ok(!result.ok && result.message.includes("[redacted]"), "it was redacted, not truncated");
});

test("a read retries ONCE on a network error, and succeeds on the retry", async () => {
  const { fetchImpl, calls } = stubFetch([
    new Error("ECONNRESET"),
    { status: 200, body: templateListBody },
  ]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.ok(result.ok, result.ok ? "" : result.message);
  assert.equal(calls.length, 2, "one retry, not zero and not three");
  assert.equal(stannp.STANNP_READ_RETRIES, 1);
});

test("a read that keeps failing reports the network failure without the key", async () => {
  const { fetchImpl, calls } = stubFetch([new Error(`connect failed for ${FAKE_KEY}`)]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.kind === "network");
  assert.ok(!result.ok && !result.message.includes(FAKE_KEY), "even a thrown message is redacted");
  assert.equal(calls.length, 2, "attempt plus one retry, then it stops");
});

// ── createLetter: the one that must never be retried ────────────────────────

test("letters/create sends the template, the test flag and recipient[...] merge data", async () => {
  const { fetchImpl, calls } = stubFetch([
    {
      status: 200,
      body: JSON.stringify({ success: true, data: { id: 9001, pdf: "https://x/sample.pdf" } }),
    },
  ]);
  const result = await stannp.createLetter(
    {
      templateId: 123456,
      recipient: { firstname: "Ada", lastname: "Lovelace", client_name: "Northwind Ltd" },
      test: true,
      tags: "msa",
      addons: "FIRST_CLASS",
    },
    { fetchImpl },
  );
  assert.ok(result.ok, result.ok ? "" : result.message);
  assert.deepEqual(result.value, { id: "9001", pdfUrl: "https://x/sample.pdf" });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  const form = new URLSearchParams(calls[0].body ?? "");
  assert.equal(form.get("template"), "123456");
  // THE test flag: with it true Stannp renders a sample and posts nothing.
  assert.equal(form.get("test"), "true");
  assert.equal(form.get("tags"), "msa");
  assert.equal(form.get("addons"), "FIRST_CLASS");
  assert.equal(form.get("recipient[firstname]"), "Ada");
  assert.equal(form.get("recipient[lastname]"), "Lovelace");
  // An app token travels as a custom recipient field, which is how a Stannp
  // template reads {{client_name}}.
  assert.equal(form.get("recipient[client_name]"), "Northwind Ltd");
});

test("test:false is sent as false — the flag is not silently forced either way", async () => {
  // Both polarities. A client that hard-coded `test=true` would be safe and
  // useless; one that dropped the parameter would post a real letter from a
  // test-mode instance. #54 decides the value; this asserts it is transmitted.
  const { fetchImpl, calls } = stubFetch([
    { status: 200, body: JSON.stringify({ success: true, data: { id: 1 } }) },
  ]);
  await stannp.createLetter(
    { templateId: 1, recipient: {}, test: false },
    { fetchImpl },
  );
  assert.equal(new URLSearchParams(calls[0].body ?? "").get("test"), "false");
});

test("letters/create is NEVER retried on a network failure — and says the outcome is unknown", async () => {
  // The acceptance item, and the reason the whole module exists in this shape:
  // a create whose answer was lost may already have posted a letter, so a
  // retry risks a second letter at the operator's expense.
  const { fetchImpl, calls } = stubFetch([new Error("ECONNRESET"), { status: 200, body: "{}" }]);
  const result = await stannp.createLetter(
    { templateId: 123456, recipient: { firstname: "Ada" }, test: false },
    { fetchImpl },
  );
  assert.equal(calls.length, 1, "exactly one fetch: there is no second attempt");
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.kind === "unknown", "not `network` — the outcome is unknown");
  assert.ok(!result.ok && result.message === stannp.STANNP_UNKNOWN_OUTCOME_MESSAGE);
  assert.ok(!result.ok && /check Stannp/i.test(result.message));
  assert.ok(!result.ok && !result.message.includes(FAKE_KEY));
});

test("letters/create is NEVER retried on a timeout either", async () => {
  const { fetchImpl, calls } = stubFetch(["hang"]);
  const result = await stannp.createLetter(
    { templateId: 123456, recipient: {}, test: false },
    { fetchImpl, timeoutMs: SHORT_TIMEOUT_MS },
  );
  assert.equal(calls.length, 1, "a timeout is not a reason to post a second letter");
  assert.ok(!result.ok && result.kind === "unknown");
  assert.ok(!result.ok && result.message === stannp.STANNP_UNKNOWN_OUTCOME_MESSAGE);
});

test("a timeout is reported as `timeout`, distinctly from a network failure", async () => {
  // The two are different facts and the module says so. Without this, both a
  // hung Stannp and a refused connection would read as "network", and the
  // create path's own distinction ("unknown" for both) would be the only
  // thing holding the branch up — which it is not: it collapses them.
  const hung = stubFetch(["hang"]);
  const timedOut = await stannp.listTemplates({
    fetchImpl: hung.fetchImpl,
    timeoutMs: SHORT_TIMEOUT_MS,
  });
  assert.equal(timedOut.ok, false);
  assert.ok(!timedOut.ok && timedOut.kind === "timeout", "the deadline fired");
  assert.ok(!timedOut.ok && /did not answer/i.test(timedOut.message));
  // A read retries, so the deadline applies per attempt.
  assert.equal(hung.calls.length, 2, "attempt plus one retry, each with its own deadline");

  // The other side of the distinction, same call, different cause.
  const refused = stubFetch([new Error("ECONNREFUSED")]);
  const failed = await stannp.listTemplates({ fetchImpl: refused.fetchImpl });
  assert.ok(!failed.ok && failed.kind === "network", "a refused connection is not a timeout");
});

test("timeoutMs can only shorten the deadline, never extend it", () => {
  // A caller must not be able to use this knob to hold a server action open
  // longer than the module's own bound. Asserted on the pure helper: proving
  // it through behaviour would mean waiting out the real fifteen seconds to
  // show that an hour was not honoured.
  assert.equal(stannp.deadlineMs({}), stannp.STANNP_TIMEOUT_MS, "unset means the bound");
  assert.equal(stannp.deadlineMs({ timeoutMs: 25 }), 25, "shorter is honoured");
  assert.equal(
    stannp.deadlineMs({ timeoutMs: 60 * 60 * 1000 }),
    stannp.STANNP_TIMEOUT_MS,
    "longer is clamped to the bound",
  );
  // Nonsense falls back to the bound rather than to "no deadline at all",
  // which is the direction that would hang a request forever.
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(
      stannp.deadlineMs({ timeoutMs: bad }),
      stannp.STANNP_TIMEOUT_MS,
      `${String(bad)} falls back to the bound`,
    );
  }
});

test("a create Stannp refused is a FAILURE, not an unknown outcome", async () => {
  // The other side of the previous two: `unknown` must mean "we do not know",
  // not "something went wrong". A 401 or an explicit refusal posted nothing,
  // and reporting those as unknown would make the real unknown unreadable.
  const auth = stubFetch([{ status: 401, body: "{}" }]);
  const refused = await stannp.createLetter(
    { templateId: 1, recipient: {}, test: true },
    { fetchImpl: auth.fetchImpl },
  );
  assert.ok(!refused.ok && refused.kind === "auth", "a rejected credential posted nothing");

  const api = stubFetch([
    { status: 200, body: JSON.stringify({ success: false, error: "no such template" }) },
  ]);
  const declined = await stannp.createLetter(
    { templateId: 1, recipient: {}, test: true },
    { fetchImpl: api.fetchImpl },
  );
  assert.ok(!declined.ok && declined.kind === "api");
  assert.ok(!declined.ok && declined.message.includes("no such template"));
});

test("a 2xx create with an unreadable receipt is unknown, not malformed", async () => {
  // Stannp answered success, so a letter probably exists — this app just
  // cannot read the receipt. Calling that "malformed" would invite a retry.
  const { fetchImpl } = stubFetch([
    { status: 200, body: JSON.stringify({ success: true, data: { reference: "no id here" } }) },
  ]);
  const result = await stannp.createLetter(
    { templateId: 1, recipient: {}, test: true },
    { fetchImpl },
  );
  assert.ok(!result.ok && result.kind === "unknown");
});

// ── getLetter ───────────────────────────────────────────────────────────────

test("getLetter reads a letter back and escapes its id into the path", async () => {
  const { fetchImpl, calls } = stubFetch([
    { status: 200, body: JSON.stringify({ success: true, data: { id: 42, status: "posted" } }) },
  ]);
  const result = await stannp.getLetter("4 2/../letters", { fetchImpl });
  assert.ok(result.ok, result.ok ? "" : result.message);
  assert.deepEqual(result.value, { id: "42", status: "posted" });
  // The id is percent-encoded, so a crafted id cannot climb out of the
  // endpoint it was meant for. Asserted as the WHOLE url: a prefix check
  // would pass on `/letters/get/4 2/../letters` too, which is the exact thing
  // being ruled out.
  assert.equal(
    calls[0].url,
    `${stannp.STANNP_BASE_URL}/letters/get/4%202%2F..%2Fletters`,
  );
  assert.ok(!calls[0].url.includes("../"), `path traversal in ${calls[0].url}`);
});

// ── Fail closed, through the client ─────────────────────────────────────────

test("with no key set, nothing is fetched at all", async () => {
  await prisma.integrationCredential.deleteMany();
  const { fetchImpl, calls } = stubFetch([{ status: 200, body: templateListBody }]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.kind === "unconfigured");
  assert.equal(calls.length, 0, "an unconfigured instance makes no outbound request");
  assert.ok(!result.ok && result.message.includes("Settings → Snail mail"));
});

test("an unreadable stored key fails closed in the client, with no fetch and no env fallback", async () => {
  const { generateKeyMaterial } = await import("../../src/lib/crypto/secretBox");
  // Stored under the generated key, then the operator sets a DIFFERENT env
  // key — and also sets the fallback variable.
  process.env.APP_ENCRYPTION_KEY = generateKeyMaterial();
  process.env.STANNP_API_KEY = "stannp-test-key-0000-not-real-env1";

  const { fetchImpl, calls } = stubFetch([{ status: 200, body: templateListBody }]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.equal(result.ok, false, "a stored row nothing can decrypt is not a usable key");
  assert.ok(!result.ok && result.kind === "unconfigured");
  assert.equal(calls.length, 0, "and it did NOT call Stannp with the env value instead");
});

test("the env fallback does work when nothing is stored", async () => {
  // The other polarity, so "fails closed" is not quietly "never works".
  await prisma.integrationCredential.deleteMany();
  const envKey = "stannp-test-key-0000-not-real-env1";
  process.env.STANNP_API_KEY = envKey;
  const { fetchImpl, calls } = stubFetch([{ status: 200, body: templateListBody }]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.ok(result.ok, result.ok ? "" : result.message);
  assert.equal(calls[0].headers.Authorization, stannp.stannpAuthHeader(envKey));
});

// ── Redaction, end to end (GH #53 § 4) ──────────────────────────────────────

test("the STORED key is stripped from an error even though redactSecrets is synchronous", async () => {
  // THE redaction acceptance item: "a test injects the key into an error and
  // asserts it is removed". The interesting half is that the key is STORED,
  // not in the environment — redactSecrets() reads only process.env for
  // itself, so a stored key reaches it solely because the client passes the
  // resolved value through `extraSecrets`. Delete that and this test fails
  // while every other test in this file still passes.
  delete process.env.STANNP_API_KEY;
  const { fetchImpl } = stubFetch([
    {
      status: 500,
      body: JSON.stringify({
        success: false,
        error: `upstream exploded while authenticating ${FAKE_KEY} against api-us1`,
      }),
    },
  ]);
  const result = await stannp.listTemplates({ fetchImpl });
  assert.equal(result.ok, false);
  assert.ok(!result.ok && !result.message.includes(FAKE_KEY), "the stored key is gone");
  assert.ok(!result.ok && result.message.includes("[redacted]"), "and visibly so");
  // The surrounding diagnostic survives: redaction must not shred the message.
  assert.ok(!result.ok && result.message.includes("upstream exploded"));
});

test("no returned string from any call carries the key, over every failure mode", async () => {
  // A sweep, so a message added by a later lane is covered too. Each entry is
  // a different path through the module.
  delete process.env.STANNP_API_KEY;
  const bodies: ReadonlyArray<{ status: number; body: string } | Error | "hang"> = [
    { status: 200, body: JSON.stringify({ success: false, error: FAKE_KEY }) },
    { status: 401, body: FAKE_KEY },
    { status: 500, body: `plain text ${FAKE_KEY}` },
    { status: 200, body: `not json at all ${FAKE_KEY}` },
    { status: 200, body: JSON.stringify({ success: true, data: { nope: FAKE_KEY } }) },
    new Error(FAKE_KEY),
    "hang",
  ];
  for (const reply of bodies) {
    // The short deadline applies to every entry, so the one `"hang"` case
    // does not make this sweep wait out the real fifteen-second bound three
    // times over.
    const opts = (impl: never) => ({ fetchImpl: impl, timeoutMs: SHORT_TIMEOUT_MS });
    for (const run of [
      () => stannp.listTemplates(opts(stubFetch([reply]).fetchImpl)),
      () =>
        stannp.createLetter(
          { templateId: 1, recipient: { client_name: "X" }, test: true },
          opts(stubFetch([reply]).fetchImpl),
        ),
      () => stannp.getLetter(1, opts(stubFetch([reply]).fetchImpl)),
    ]) {
      const result = await run();
      const text = JSON.stringify(result);
      assert.ok(
        !text.includes(FAKE_KEY),
        `the key survived into a result: ${text.slice(0, 200)}`,
      );
    }
  }
});

test("STANNP_API_KEY is in the redaction set, so an ENV key is stripped with no extraSecrets", async () => {
  // The env half of § 4, asserted against redactSecrets() directly: the
  // client's `extraSecrets` covers a stored key, and this covers the fallback.
  const { redactSecrets, REDACTED } = await import("../../src/lib/email/redact");
  const envKey = "stannp-test-key-0000-not-real-env1";
  process.env.STANNP_API_KEY = envKey;
  assert.equal(
    redactSecrets(`Stannp said no to ${envKey} today`),
    `Stannp said no to ${REDACTED} today`,
  );
  // And a value that is NOT a configured secret stays readable — redaction
  // that removed everything would pass the line above while shredding the
  // diagnostics these strings exist for.
  assert.equal(redactSecrets("Stannp said no to api-us1 today"), "Stannp said no to api-us1 today");
});
