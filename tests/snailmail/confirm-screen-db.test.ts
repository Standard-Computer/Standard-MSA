// The Snail Mail operator surface, against a real database (SHA-6073 /
// GH #54 Part C): the /sends action in both states, the row badge, the
// confirm screen's pre-flight, the stale-attestation warning in both
// directions, the inline address editor, and the four server actions — with
// the live post's three refusals asserted as WRITES THAT NEVER HAPPENED, not
// just as sentences.
//
// Same stance and the same module aliases as tests/snailmail/screen-db.test.ts:
// the page components are CALLED and their rendered trees walked; function
// components are not invoked, which is why every sentence asserted here is
// rendered inline by the pages themselves.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha6073-confirm-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
const PUBLIC_BASE_URL = "https://msa.example.com";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = PUBLIC_BASE_URL;
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
delete process.env.STANNP_API_KEY;
delete process.env.APP_ENCRYPTION_KEY;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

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

const navigation = req(req.resolve("next/dist/client/components/navigation.react-server"));
aliasModule("next/navigation", navigation);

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

// A next/link stand-in that is never invoked (the walker does not call
// function components) — the same alias tests/sends/send-now-db.test.ts uses:
// the real module resolves to Next's CLIENT build, which needs createContext,
// unavailable under --conditions=react-server.
aliasModule("next/link", {
  __esModule: true,
  default: function Link(props: Record<string, unknown>) {
    return { type: "a", props };
  },
});

const FAKE_KEY = "stannp-test-key-0000-not-real-abcd";
const TEMPLATE_ID = 4242;

let prisma: typeof import("../../src/lib/db").prisma;
let integration: typeof import("../../src/lib/secrets/integration");
let settings: typeof import("../../src/lib/snailmail/settings");
let copy: typeof import("../../src/lib/snailmail/copy");
let screen: typeof import("../../src/lib/snailmail/screen");
let cost: typeof import("../../src/lib/snailmail/cost");
let selectionForm: typeof import("../../src/lib/sends/selectionForm");
let sends: typeof import("../../src/lib/sends/sends");
let sendsPage: typeof import("../../src/app/sends/page");
let confirmPage: typeof import("../../src/app/sends/snail-mail/page");
let detailPage: typeof import("../../src/app/sends/[id]/page");
let actions: typeof import("../../src/app/sends/snail-mail/actions");

interface Element {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

/** Every element in a rendered tree, plus its text. Function components are
 *  NOT invoked — see the header note. */
function walk(node: unknown): { elements: Element[]; text: string } {
  const elements: Element[] = [];
  const texts: string[] = [];
  const seen = new Set<unknown>();
  const visit = (n: unknown): void => {
    if (n === null || n === undefined || typeof n === "boolean") return;
    if (typeof n === "string" || typeof n === "number") {
      texts.push(String(n));
      return;
    }
    if (Array.isArray(n)) {
      n.forEach(visit);
      return;
    }
    if (typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    const candidate = n as { type?: unknown; props?: unknown };
    if (typeof candidate.props !== "object" || candidate.props === null) return;
    const props = candidate.props as Record<string, unknown>;
    elements.push({ type: candidate.type, props });
    visit(props.children);
  };
  visit(node);
  return { elements, text: texts.join(" ").replace(/\s+/g, " ") };
}

/** Every prop value in the tree, serialised — for "the key is nowhere" sweeps. */
function allProps(elements: Element[]): string {
  return JSON.stringify(
    elements.map((el) => el.props),
    (key, value) => (key === "children" ? undefined : value),
  );
}

type Query = Record<string, string | string[] | undefined>;

const renderSends = async (query: Query = {}) =>
  walk(await sendsPage.default({ searchParams: Promise.resolve(query) }));

const renderConfirm = async (query: Query) =>
  walk(await confirmPage.default({ searchParams: Promise.resolve(query) }));

const buttons = (elements: Element[]) => elements.filter((el) => el.type === "button");
const forms = (elements: Element[]) => elements.filter((el) => el.type === "form");

/** The one input (or select) named `name`, with its defaultValue. */
function fieldDefault(elements: Element[], name: string): unknown {
  const field = elements.find(
    (el) => (el.type === "input" || el.type === "select") && el.props.name === name,
  );
  assert.ok(field, `no field named ${name}`);
  return field.props.defaultValue;
}

/** The destination of a thrown Next redirect, or null. */
function redirectTarget(thrown: unknown): string | null {
  const digest = (thrown as { digest?: unknown } | null)?.digest;
  if (typeof digest !== "string") return null;
  const parts = digest.split(";");
  if (parts[0] !== "NEXT_REDIRECT") return null;
  assert.throws(
    () => navigation.unstable_rethrow(thrown),
    "Next must recognise this as its own redirect, not just look like one",
  );
  return parts[2] ?? null;
}

/** Drive a server action with REPEATED fields and return where it redirected. */
async function runAction(
  action: (formData: FormData) => Promise<void>,
  fields: [string, string][],
): Promise<string> {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);
  try {
    await action(form);
  } catch (thrown) {
    const target = redirectTarget(thrown);
    assert.ok(target !== null, `the action threw something that is not a redirect: ${thrown}`);
    return target;
  }
  throw new Error("the action returned without redirecting");
}

function message(target: string): string {
  const query = target.slice(target.indexOf("?") + 1);
  return decodeURIComponent(new URLSearchParams(query).get("msg") ?? "");
}

const succeeded = (target: string): boolean =>
  new URLSearchParams(target.slice(target.indexOf("?") + 1)).get("ok") === "1";

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  integration = await import("../../src/lib/secrets/integration");
  settings = await import("../../src/lib/snailmail/settings");
  copy = await import("../../src/lib/snailmail/copy");
  screen = await import("../../src/lib/snailmail/screen");
  cost = await import("../../src/lib/snailmail/cost");
  selectionForm = await import("../../src/lib/sends/selectionForm");
  sends = await import("../../src/lib/sends/sends");
  sendsPage = await import("../../src/app/sends/page");
  confirmPage = await import("../../src/app/sends/snail-mail/page");
  detailPage = await import("../../src/app/sends/[id]/page");
  actions = await import("../../src/app/sends/snail-mail/actions");
  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

let documentId = 0;
let v2Id = 0;

beforeEach(async () => {
  process.env.APP_BASE_URL = PUBLIC_BASE_URL;
  await prisma.snailMailLetter.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.acceptanceRecord.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
  await prisma.stannpTemplateMap.deleteMany();
  await prisma.stannpSettings.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();
  await prisma.integrationCredentialAudit.deleteMany();
  await prisma.integrationCredential.deleteMany();
  await prisma.appEncryptionKey.deleteMany();
  delete process.env.STANNP_API_KEY;

  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Services Agreement", kind: "msa" },
  });
  documentId = doc.id;
  await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 1,
      bodyMarkdown: "v1",
      variablesJson: "{}",
      publishedAt: new Date("2026-11-01T00:00:00.000Z"),
    },
  });
  const v2 = await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 2,
      bodyMarkdown: "v2",
      variablesJson: "{}",
      publishedAt: new Date("2026-12-01T00:00:00.000Z"),
    },
  });
  v2Id = v2.id;
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

/** Stannp configured (stored key), offered, attested current, LIVE mode off
 *  by default — each test flips what it is about. */
async function configureSnailMail(options: { testMode?: boolean; confirmedVersion?: number | null } = {}) {
  await integration.storeIntegrationCredential("stannp", FAKE_KEY);
  await settings.updateStannpSettings({
    enabled: true,
    testMode: options.testMode ?? true,
  });
  await settings.setStannpTemplateMapping({
    documentId,
    stannpTemplateId: TEMPLATE_ID,
    label: "MSA letter",
    confirmedVersion: options.confirmedVersion === undefined ? 2 : options.confirmedVersion,
  });
}

function mailable(email: string, name: string) {
  return {
    email,
    fullName: name,
    addressLine1: "100 Main St",
    city: "Lincoln",
    postalCode: "68502",
  };
}

async function sendFor(input: Record<string, string>): Promise<number> {
  const { send } = await sends.createSend(v2Id, input, "operator");
  return send.id;
}

/** A scripted global fetch for the actions, which take no injected client.
 *  Obvious fake values only; restored by the caller's finally. */
function stubGlobalFetch(replies: ReadonlyArray<{ status: number; body: string }>) {
  const calls: string[] = [];
  let i = 0;
  const original = globalThis.fetch;
  globalThis.fetch = ((url: unknown) => {
    calls.push(String(url));
    const reply = replies[Math.min(i, replies.length - 1)];
    i += 1;
    return Promise.resolve({ status: reply.status, text: () => Promise.resolve(reply.body) });
  }) as unknown as typeof fetch;
  return { calls, restore: () => void (globalThis.fetch = original) };
}

function createdLetterBody(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    success: true,
    data: { id: 987654, status: "received", cost: 1.15, ...overrides },
  });
}

const selectionOf = (ids: number[]): [string, string][] =>
  ids.map((id) => ["id", String(id)] as [string, string]);

const agreementField = (): [string, string] => ["agreement", String(documentId)];

// ── The /sends action (C1) ──────────────────────────────────────────────────

test("/sends, no key: Snail Mail is visible, DISABLED, and says why in the markup", async () => {
  await sendFor(mailable("a@client.example", "A One"));
  const { elements, text } = await renderSends();

  const disabled = buttons(elements).find(
    (el) => el.props.disabled === true && walk(el).text.includes("Snail Mail…"),
  );
  assert.ok(disabled, "the action must be rendered, disabled — not left out");
  assert.ok(
    text.includes(copy.SNAIL_MAIL_UNCONFIGURED),
    "the reason is visible text, not only a hover title",
  );
  assert.equal(
    elements.some((el) => el.props.formAction === selectionForm.SNAIL_MAIL_PATH),
    false,
    "nothing on the unconfigured screen may submit to the confirm route",
  );
});

test("/sends, key set but not offered: disabled with the offer-switch reason", async () => {
  await integration.storeIntegrationCredential("stannp", FAKE_KEY);
  await settings.updateStannpSettings({ enabled: false });
  await sendFor(mailable("a@client.example", "A One"));
  const { text } = await renderSends();
  assert.ok(text.includes(screen.SNAIL_MAIL_NOT_OFFERED));
});

test("/sends, configured and offered: a fifth submit to the confirm route; the default stays Copy emails", async () => {
  await configureSnailMail();
  await sendFor(mailable("a@client.example", "A One"));
  const { elements } = await renderSends();

  const submit = buttons(elements).find(
    (el) => el.props.formAction === selectionForm.SNAIL_MAIL_PATH,
  );
  assert.ok(submit, "the Snail Mail action submits the one selection form");
  assert.equal(submit.props.type, "submit");
  assert.ok(
    forms(elements).some((el) => el.props.action === selectionForm.COPY_EMAILS_PATH),
    "the form's default submit stays the harmless one — a stray Enter must not post letters",
  );
});

test("/sends: the Letter mailed row badge agrees with the chip's predicate", async () => {
  await configureSnailMail();
  const mailed = await sendFor(mailable("mailed@client.example", "May Led"));
  const testOnly = await sendFor(mailable("tested@client.example", "Tes Ted"));
  // Fixture rows shaped exactly as the writer writes them: a LIVE confirmed
  // letter (counts), and a TEST letter (never counts).
  await prisma.snailMailLetter.create({
    data: {
      sendId: mailed,
      documentId,
      stannpTemplateId: TEMPLATE_ID,
      status: "received",
      stannpLetterId: "555001",
      testMode: false,
      liveMailRound: 1,
    },
  });
  await prisma.snailMailLetter.create({
    data: {
      sendId: testOnly,
      documentId,
      stannpTemplateId: TEMPLATE_ID,
      status: "test",
      stannpLetterId: "555002",
      testMode: true,
      liveMailRound: null,
    },
  });

  const { elements } = await renderSends();
  // The chip also says "Letter mailed", so the badge is counted as ELEMENTS:
  // a div whose entire content is the badge text, one per qualifying row.
  const badges = elements.filter(
    (el) => el.type === "div" && el.props.children === "Letter mailed",
  );
  assert.equal(badges.length, 1, "one live letter, one badge — the test row shows none");
});

// ── The confirm screen (C2–C4) ──────────────────────────────────────────────

test("pre-flight: counts, every skip with the engine's own label, missing fields named", async () => {
  await configureSnailMail();
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));
  const incomplete = await sendFor({
    email: "incomplete@client.example",
    fullName: "Inco Mplete",
    address: "100 Main St, Springfield, IL 62701",
  });
  const signed = await sendFor(mailable("signed@client.example", "Sig Ned"));
  await prisma.acceptanceRecord.create({
    data: { sendId: signed, acceptedAt: new Date("2026-12-02T00:00:00.000Z") },
  });

  const { elements, text } = await renderConfirm({
    id: [String(ready), String(incomplete), String(signed)],
  });

  assert.ok(text.includes("3 recipients after dedupe"));
  assert.ok(text.includes("1 letter would be posted"));
  const labels = await import("../../src/lib/snailmail/preflight");
  assert.ok(text.includes(labels.SNAIL_MAIL_SKIP_LABEL.incomplete_address));
  assert.ok(text.includes(labels.SNAIL_MAIL_SKIP_LABEL.already_signed));
  // The missing parts, named with the form's own labels (GH #54 § 2).
  assert.ok(text.includes("Street address"));
  assert.ok(text.includes("ZIP / postal code"));

  // The inline editor pre-fills from the SUGGESTED split of the free text —
  // and never proposes a country (defaultValue is a prop, invisible to text).
  assert.equal(fieldDefault(elements, "addressLine1"), "100 Main St");
  assert.equal(fieldDefault(elements, "city"), "Springfield");
  assert.equal(fieldDefault(elements, "state"), "IL");
  assert.equal(fieldDefault(elements, "postalCode"), "62701");
  assert.equal(fieldDefault(elements, "country"), "");

  // The key reaches no prop on this screen, and no address reaches the
  // redirect-bearing ones — the whole tree's props are swept for the key.
  assert.ok(!allProps(elements).includes(FAKE_KEY), "the key must reach no React prop");
});

test("stale-version warning fires when published > attested, and not when current", async () => {
  await configureSnailMail({ confirmedVersion: 1 });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));

  const stale = await renderConfirm({ id: [String(ready)] });
  assert.ok(
    stale.text.includes("attested as version 1") && stale.text.includes("may be stale"),
    "published v2 over attested v1 must warn",
  );

  await settings.setStannpTemplateMapping({
    documentId,
    stannpTemplateId: TEMPLATE_ID,
    label: "MSA letter",
    confirmedVersion: 2,
  });
  const current = await renderConfirm({ id: [String(ready)] });
  assert.ok(!current.text.includes("may be stale"), "a current attestation must not warn");
});

test("test mode on: the live form is absent and says why; estimate still never \"$0\"", async () => {
  await configureSnailMail({ testMode: true });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));
  const { elements, text } = await renderConfirm({ id: [String(ready)] });

  assert.equal(
    forms(elements).some((el) => el.props.action === actions.postSnailMailBatchAction),
    false,
    "no live form while test mode is on",
  );
  assert.ok(text.includes("Test mode is on"));
  assert.ok(!text.includes("$0"), "an unquoted batch must never render $0");
});

test("live mode behind a loopback base URL: the refusal renders in place of the form", async () => {
  await configureSnailMail({ testMode: false });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));
  process.env.APP_BASE_URL = "http://localhost:3000";
  try {
    const { elements, text } = await renderConfirm({ id: [String(ready)] });
    assert.ok(text.includes(screen.SNAIL_MAIL_BASE_URL_REFUSAL));
    assert.equal(
      forms(elements).some((el) => el.props.action === actions.postSnailMailBatchAction),
      false,
    );
  } finally {
    process.env.APP_BASE_URL = PUBLIC_BASE_URL;
  }
});

test("live mode, public base: the confirm sentence, verbatim estimate, confirmation field", async () => {
  await configureSnailMail({ testMode: false });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));

  // No test quote anywhere: the estimate is the exact fallback wording.
  const unquoted = await renderConfirm({ id: [String(ready)] });
  assert.ok(
    forms(unquoted.elements).some((el) => el.props.action === actions.postSnailMailBatchAction),
    "the live form renders in live mode behind a public base URL",
  );
  assert.ok(unquoted.text.includes("1 letter"));
  assert.ok(unquoted.text.includes("live mode"));
  assert.ok(unquoted.text.includes(cost.PER_STANNP_PRICING));
  assert.ok(!unquoted.text.includes("$0"));
  assert.ok(
    unquoted.elements.some(
      (el) => el.type === "input" && el.props.name === copy.LIVE_MODE_CONFIRM_FIELD,
    ),
    "the explicit confirmation is the live form's own field",
  );
  assert.ok(unquoted.text.includes(copy.LIVE_MODE_CONFIRMATION));

  // With a test letter quoted, the estimate is the exact summed dollars.
  await prisma.snailMailLetter.create({
    data: {
      sendId: ready,
      documentId,
      stannpTemplateId: TEMPLATE_ID,
      status: "test",
      stannpLetterId: "555003",
      testMode: true,
      liveMailRound: null,
      cost: "1.15",
      pdfUrl: "https://stannp.example/sample.pdf",
    },
  });
  const quoted = await renderConfirm({ id: [String(ready)] });
  assert.ok(quoted.text.includes("$1.15"));
  assert.ok(quoted.text.includes("Sample PDF"), "the sample PDF link renders on the row");
});

// ── The live action's gates (C4): each refusal writes NO letter row ────────

test("live post without the confirmation: refused with the shared sentence, zero rows written", async () => {
  await configureSnailMail({ testMode: false });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));
  const eventsBefore = await prisma.sendEvent.count();

  const target = await runAction(actions.postSnailMailBatchAction, [
    ...selectionOf([ready]),
    agreementField(),
  ]);

  assert.equal(succeeded(target), false);
  assert.ok(message(target).includes(copy.LIVE_MODE_NOT_CONFIRMED));
  assert.equal(await prisma.snailMailLetter.count(), 0, "an unconfirmed post writes NO letter row");
  assert.equal(await prisma.sendEvent.count(), eventsBefore, "and no event");
});

test("live post while test mode is on: refused, zero rows written", async () => {
  await configureSnailMail({ testMode: true });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));

  const target = await runAction(actions.postSnailMailBatchAction, [
    ...selectionOf([ready]),
    agreementField(),
    [copy.LIVE_MODE_CONFIRM_FIELD, "on"],
  ]);

  assert.equal(succeeded(target), false);
  assert.ok(message(target).includes(screen.SNAIL_MAIL_TEST_MODE_REFUSAL));
  assert.equal(await prisma.snailMailLetter.count(), 0);
});

test("live post behind a loopback base URL: refused even when confirmed, zero rows written", async () => {
  await configureSnailMail({ testMode: false });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));
  process.env.APP_BASE_URL = "http://localhost:3000";
  try {
    const target = await runAction(actions.postSnailMailBatchAction, [
      ...selectionOf([ready]),
      agreementField(),
      [copy.LIVE_MODE_CONFIRM_FIELD, "on"],
    ]);
    assert.equal(succeeded(target), false);
    assert.ok(message(target).includes(screen.SNAIL_MAIL_BASE_URL_REFUSAL));
    assert.equal(await prisma.snailMailLetter.count(), 0);
  } finally {
    process.env.APP_BASE_URL = PUBLIC_BASE_URL;
  }
});

// The SHA-6075 review's own negative control, kept as a test (blocking 1):
// key stored, LIVE mode, confirmation ticked, public base URL — and the offer
// switch OFF, which is also `enabled`'s DEFAULT, so this is a fresh install's
// state, not only an operator's explicit choice. The disabled menu button is
// not a gate; the action body must refuse this post before anything touches
// Stannp, exactly as it refuses the other three live gates.
test("live post with the offer switch off: refused, zero rows, zero Stannp calls", async () => {
  await configureSnailMail({ testMode: false });
  await settings.updateStannpSettings({ enabled: false });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));
  const eventsBefore = await prisma.sendEvent.count();

  const stub = stubGlobalFetch([{ status: 200, body: createdLetterBody() }]);
  try {
    const target = await runAction(actions.postSnailMailBatchAction, [
      ...selectionOf([ready]),
      agreementField(),
      [copy.LIVE_MODE_CONFIRM_FIELD, "on"],
    ]);
    assert.equal(succeeded(target), false);
    assert.ok(message(target).includes(screen.SNAIL_MAIL_NOT_OFFERED));
    assert.equal(stub.calls.length, 0, "an install with Snail Mail off calls Stannp ZERO times");
    assert.equal(await prisma.snailMailLetter.count(), 0, "and writes NO letter row");
    assert.equal(await prisma.sendEvent.count(), eventsBefore, "and no event");
  } finally {
    stub.restore();
  }
});

// The same switch gates the test path too — the gate lives in the shared
// resolver, so preview/test (which cost nothing but still call Stannp) and
// the live post cannot disagree about availability. Unconfigured is the
// other not-offered reason, pinned here through the third action.
test("batch test with the offer switch off, and preview with no key: both refused, zero calls", async () => {
  await configureSnailMail({ testMode: false });
  await settings.updateStannpSettings({ enabled: false });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));

  const stub = stubGlobalFetch([{ status: 200, body: createdLetterBody() }]);
  try {
    const testTarget = await runAction(actions.testSnailMailBatchAction, [
      ...selectionOf([ready]),
      agreementField(),
    ]);
    assert.equal(succeeded(testTarget), false);
    assert.ok(message(testTarget).includes(screen.SNAIL_MAIL_NOT_OFFERED));

    await prisma.integrationCredential.deleteMany();
    const previewTarget = await runAction(actions.previewSnailMailLetterAction, [
      ...selectionOf([ready]),
      agreementField(),
      [screen.PREVIEW_SEND_FIELD, String(ready)],
    ]);
    assert.equal(succeeded(previewTarget), false);
    assert.ok(message(previewTarget).includes(copy.SNAIL_MAIL_UNCONFIGURED));

    assert.equal(stub.calls.length, 0);
    assert.equal(await prisma.snailMailLetter.count(), 0);
  } finally {
    stub.restore();
  }
});

test("live post, confirmed: posts once, appends letter_created, and a re-run mails nobody twice", async () => {
  await configureSnailMail({ testMode: false });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));
  const fetch1 = stubGlobalFetch([{ status: 200, body: createdLetterBody() }]);
  let target: string;
  try {
    target = await runAction(actions.postSnailMailBatchAction, [
      ...selectionOf([ready]),
      agreementField(),
      [copy.LIVE_MODE_CONFIRM_FIELD, "on"],
    ]);
  } finally {
    fetch1.restore();
  }

  assert.equal(succeeded(target), true);
  assert.ok(message(target).includes("1 letter posted"));
  const row = await prisma.snailMailLetter.findFirstOrThrow();
  assert.equal(row.testMode, false);
  assert.equal(row.liveMailRound, 1);
  assert.equal(row.stannpLetterId, "987654");
  const created = await prisma.sendEvent.findMany({ where: { type: "letter_created" } });
  assert.equal(created.length, 1, "a live letter appends exactly one letter_created");
  // No key and no postal address in the redirect the operator lands on.
  assert.ok(!target.includes(FAKE_KEY));
  assert.ok(!target.includes(encodeURIComponent("100 Main")));

  // The second run re-plans, reads the live row as already mailed, and posts
  // nothing — the double-post guard surfacing as a skip, not a charge.
  const fetch2 = stubGlobalFetch([{ status: 200, body: createdLetterBody({ id: 999999 }) }]);
  let second: string;
  try {
    second = await runAction(actions.postSnailMailBatchAction, [
      ...selectionOf([ready]),
      agreementField(),
      [copy.LIVE_MODE_CONFIRM_FIELD, "on"],
    ]);
  } finally {
    fetch2.restore();
  }
  assert.ok(message(second).includes("0 letters posted"));
  assert.equal(await prisma.snailMailLetter.count(), 1, "still one letter, one charge");
});

// ── Preview and batch test (C3): no SendEvent, nothing charged ──────────────

test("batch test: test rows only, NO SendEvent of any type, sample PDF renders after", async () => {
  await configureSnailMail({ testMode: true });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));
  const eventsBefore = await prisma.sendEvent.count();

  const stub = stubGlobalFetch([
    { status: 200, body: createdLetterBody({ status: "test", pdf: "https://stannp.example/sample.pdf" }) },
  ]);
  let target: string;
  try {
    target = await runAction(actions.testSnailMailBatchAction, [
      ...selectionOf([ready]),
      agreementField(),
    ]);
  } finally {
    stub.restore();
  }

  assert.equal(succeeded(target), true);
  assert.ok(message(target).includes("1 sample letter created"));
  const row = await prisma.snailMailLetter.findFirstOrThrow();
  assert.equal(row.testMode, true);
  assert.equal(row.liveMailRound, null);
  assert.equal(await prisma.sendEvent.count(), eventsBefore, "a test batch writes NO SendEvent");

  const { text } = await renderConfirm({ id: [String(ready)] });
  assert.ok(text.includes("Sample PDF"), "the returned sample PDF link renders on the row");
});

test("preview letter: one test row for the chosen recipient; a send outside the plan is refused", async () => {
  await configureSnailMail({ testMode: true });
  const ready = await sendFor(mailable("ready@client.example", "Red Dy"));
  const eventsBefore = await prisma.sendEvent.count();

  const stub = stubGlobalFetch([
    { status: 200, body: createdLetterBody({ status: "test", pdf: "https://stannp.example/sample.pdf" }) },
  ]);
  let target: string;
  try {
    target = await runAction(actions.previewSnailMailLetterAction, [
      ...selectionOf([ready]),
      agreementField(),
      ["previewSend", String(ready)],
    ]);
  } finally {
    stub.restore();
  }
  assert.equal(succeeded(target), true);
  assert.equal(await prisma.snailMailLetter.count({ where: { testMode: true } }), 1);
  assert.equal(await prisma.sendEvent.count(), eventsBefore, "a preview writes NO SendEvent");

  // A hand-made post naming a send the plan does not carry is refused.
  const refused = await runAction(actions.previewSnailMailLetterAction, [
    ...selectionOf([ready]),
    agreementField(),
    ["previewSend", "999999"],
  ]);
  assert.equal(succeeded(refused), false);
  assert.equal(await prisma.snailMailLetter.count(), 1, "the refusal wrote nothing");
});

// ── The send detail's Letters block (C6) ────────────────────────────────────

test("/sends/{id}: live, TEST and unknown letters are all visible — this is their one screen", async () => {
  await configureSnailMail();
  const sendId = await sendFor(mailable("ready@client.example", "Red Dy"));
  const shared = { sendId, documentId, stannpTemplateId: TEMPLATE_ID };
  await prisma.snailMailLetter.create({
    data: { ...shared, status: "received", stannpLetterId: "555001", testMode: false, liveMailRound: 1, cost: "1.15" },
  });
  await prisma.snailMailLetter.create({
    data: {
      ...shared,
      status: "test",
      stannpLetterId: "555002",
      testMode: true,
      liveMailRound: null,
      pdfUrl: "https://stannp.example/sample.pdf",
    },
  });
  await prisma.snailMailLetter.create({
    data: {
      ...shared,
      status: "unknown",
      testMode: false,
      liveMailRound: 2,
      lastError: "Unknown outcome — check Stannp.",
    },
  });

  const { elements, text } = walk(
    await detailPage.default({
      params: Promise.resolve({ id: String(sendId) }),
      searchParams: Promise.resolve({}),
    }),
  );

  assert.ok(text.includes("555001"), "the live letter's Stannp id is shown");
  assert.ok(text.includes("$1.15"), "and its cost");
  assert.ok(text.includes("555002"), "the TEST letter stays visible here");
  assert.ok(text.includes("Sample PDF"), "with its sample PDF link");
  assert.ok(text.includes("unknown"), "the unknown-outcome claim stays visible here");
  assert.ok(text.includes("MSA letter"), "the template is named via the mapping");
  assert.ok(!allProps(elements).includes(FAKE_KEY), "the key reaches no React prop");
});

// ── The inline address editor (C5) ──────────────────────────────────────────

test("address editor: structured columns only, free text untouched, still no letter", async () => {
  await configureSnailMail({ testMode: true });
  const FREE_TEXT = "100 Main St, Springfield, IL 62701";
  const incomplete = await sendFor({
    email: "incomplete@client.example",
    fullName: "Inco Mplete",
    address: FREE_TEXT,
  });
  const recipient = await prisma.recipient.findFirstOrThrow({
    where: { email: "incomplete@client.example" },
  });

  const target = await runAction(actions.updateLetterAddressAction, [
    ...selectionOf([incomplete]),
    agreementField(),
    ["recipientId", String(recipient.id)],
    ["addressLine1", "100 Main St"],
    ["addressLine2", ""],
    ["city", "  Springfield "],
    ["state", "IL"],
    ["postalCode", "62701"],
    ["country", ""],
  ]);

  assert.equal(succeeded(target), true);
  const updated = await prisma.recipient.findUniqueOrThrow({ where: { id: recipient.id } });
  assert.equal(updated.address, FREE_TEXT, "the free-text address is NEVER touched");
  assert.equal(updated.addressLine1, "100 Main St");
  assert.equal(updated.city, "Springfield", "normalised through the one intake (trimmed)");
  assert.equal(updated.state, "IL");
  assert.equal(updated.postalCode, "62701");
  assert.equal(updated.country, null, "no country was typed, so none is stored — never a default");
  assert.equal(await prisma.snailMailLetter.count(), 0, "saving an address posts nothing");

  // The fixed row now plans as a letter.
  const { text } = await renderConfirm({ id: [String(incomplete)] });
  assert.ok(text.includes("1 letter would be posted"));
});

test("address editor: a non-two-letter country is refused with the field named, row unchanged", async () => {
  await configureSnailMail({ testMode: true });
  const incomplete = await sendFor({
    email: "incomplete@client.example",
    fullName: "Inco Mplete",
    address: "1 Rue Test",
  });
  const recipient = await prisma.recipient.findFirstOrThrow({
    where: { email: "incomplete@client.example" },
  });

  const target = await runAction(actions.updateLetterAddressAction, [
    ...selectionOf([incomplete]),
    agreementField(),
    ["recipientId", String(recipient.id)],
    ["addressLine1", "1 Rue Test"],
    ["city", "Paris"],
    ["postalCode", "75001"],
    ["country", "Canada"],
  ]);

  assert.equal(succeeded(target), false);
  assert.ok(message(target).includes("two-letter country code"));
  const unchanged = await prisma.recipient.findUniqueOrThrow({ where: { id: recipient.id } });
  assert.equal(unchanged.addressLine1, null, "a refused edit writes none of the six columns");
  assert.equal(unchanged.country, null);
});

test("address editor: a row left incomplete is saved but still skipped — no letter path opens", async () => {
  await configureSnailMail({ testMode: true });
  const incomplete = await sendFor({
    email: "incomplete@client.example",
    fullName: "Inco Mplete",
  });
  const recipient = await prisma.recipient.findFirstOrThrow({
    where: { email: "incomplete@client.example" },
  });

  const target = await runAction(actions.updateLetterAddressAction, [
    ...selectionOf([incomplete]),
    agreementField(),
    ["recipientId", String(recipient.id)],
    ["city", "Springfield"],
  ]);
  assert.equal(succeeded(target), true);

  const { text } = await renderConfirm({ id: [String(incomplete)] });
  const labels = await import("../../src/lib/snailmail/preflight");
  assert.ok(
    text.includes(labels.SNAIL_MAIL_SKIP_LABEL.incomplete_address),
    "still incomplete, still skipped — the editor opens no posting path",
  );
  assert.ok(text.includes("0 letters would be posted"));
});
