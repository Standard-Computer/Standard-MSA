// SHA-5875 / GH #45: SUPERSEDING AN MSA VOIDS ITS OUTSTANDING SIGNATURE
// LINKS, against a real database and through the real paths.
//
// Sean's ruling (mail 6125, 2026-12-04): "When an MSA is superseded, any
// signature links already sent for it should stop working. Someone opening a
// stale link should get a clear message that the agreement has been replaced
// and the link is no longer valid, not a signing page. Existing signed
// acceptances stay intact."
//
// EXECUTING, not absence checks. A test that asserts a guard exists proves
// nothing, so every arm below drives the real thing — the real
// `publishDraftAction` to supersede, the real `acceptAction` /
// `declineAction` / `resendAction` server actions as a form post drives them
// (redirect and all), the real route handlers, and the real page components
// — and then asserts the real outcome in the database.
//
// The refusals are asserted TWICE over: the message the caller is given, AND
// that no row was written. #44's review caught the same bypass class twice on
// `createSend()`: a server action is a POST endpoint on its page's path, so a
// guard on the viewer page would leave the write wide open to anyone who can
// derive an action id, and this repo is public so that build is
// reproducible. That is why the rule lives in `acceptSend` / `declineSend`
// and why criterion 3's arm posts to the action rather than reading the page.
//
// Every arm has a positive control in the same test or the same file. A
// refusal suite where every assertion is "it did not happen" passes just as
// well against a product that does nothing at all.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5875-superseded-links-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
// No provider: `dispatchSend` then reports "not configured" without dialling
// anything, which is all the re-send arms need — the supersede refusal
// happens BEFORE dispatch, so the two outcomes are told apart by their
// message rather than by a shared ok=0.
delete process.env.EMAIL_PROVIDER;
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

// The same aliases tests/api/one-active-msa-db.test.ts uses, for the same
// reasons: next/navigation resolved to its react-server build, so `redirect`
// and `notFound` are Next's real ones under --conditions=react-server, and
// the cookie/header transports, which a test process has no request scope
// for. Every decision requireOperator() makes still runs for real, and the
// recipient actions still read ip/user-agent out of real headers.
const navigation = req(req.resolve("next/dist/client/components/navigation.react-server"));
aliasModule("next/navigation", navigation);
const unstableRethrow = navigation.unstable_rethrow as (error: unknown) => void;

const RECIPIENT_IP = "203.0.113.9";
const RECIPIENT_UA = "Mozilla/5.0 (fixture)";

let sessionCookie = "";
aliasModule("next/headers", {
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "msa_operator_session" && sessionCookie ? { name, value: sessionCookie } : undefined,
    }),
  headers: () =>
    Promise.resolve(
      new Headers({ "x-forwarded-for": RECIPIENT_IP, "user-agent": RECIPIENT_UA }),
    ),
});

// next/link reaches for the client router context, which cannot initialise
// under --conditions=react-server. The pages use it only to emit an href, and
// `walkTree` below reads `props.href` off the element without calling the
// component, so a stand-in that is never invoked is enough.
aliasModule("next/link", {
  __esModule: true,
  default: function Link(props: Record<string, unknown>) {
    return { type: "a", props };
  },
});

let prisma: typeof import("../../src/lib/db").prisma;
let keys: typeof import("../../src/lib/api/keys");
let sends: typeof import("../../src/lib/sends/sends");
let evidence: typeof import("../../src/lib/sends/evidence");
let superseded: typeof import("../../src/lib/sends/superseded");
let documentActions: typeof import("../../src/app/documents/actions");
let sendsActions: typeof import("../../src/app/sends/actions");
let recipientActions: typeof import("../../src/app/msa/[token]/actions");
let viewerPage: typeof import("../../src/app/msa/[token]/page");
let sendsPage: typeof import("../../src/app/sends/page");
let sendRoute: typeof import("../../src/app/api/v1/sends/[id]/route");
let sendsListRoute: typeof import("../../src/app/api/v1/sends/route");

let apiKey = "";
const BASE = "https://msa.example.com/api/v1";

const BODY = ["## 1. Parties", "", "This agreement is between {{msp_name}} and {{client_name}}."].join(
  "\n",
);

/**
 * Walk a server component's returned tree.
 *
 * Function components are NOT invoked — `AcceptPanel` is a client component
 * built on hooks and would throw outside a renderer, and invoking it is also
 * the wrong test: what matters is whether the page PUT it in the tree. Their
 * names are collected instead, and `props.href` is read off the element
 * itself, so the next/link stand-in never has to run either.
 */
function walkTree(node: unknown): {
  text: string;
  hrefs: string[];
  components: string[];
  titles: string[];
} {
  const texts: string[] = [];
  const hrefs: string[] = [];
  const components: string[] = [];
  // SHA-5893 collects `title` for the same reason `href` is collected. /sends
  // now carries a "Superseded" FILTER CHIP as well as the per-send marker, so
  // counting that word in the page text can no longer tell "exactly one row
  // is marked" from "the chip label exists". The marker's own tooltip can, and
  // it identifies the marker rather than a word that happens to appear in it.
  const titles: string[] = [];
  const seen = new Set<unknown>();
  const walk = (n: unknown): void => {
    if (n === null || n === undefined || typeof n === "boolean") return;
    if (typeof n === "string" || typeof n === "number") {
      texts.push(String(n));
      return;
    }
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    const el = n as { type?: unknown; props?: Record<string, unknown> };
    const props = el.props ?? {};
    if (typeof props.href === "string") hrefs.push(props.href);
    if (typeof props.title === "string") titles.push(props.title);
    if (typeof el.type === "function") {
      components.push((el.type as { name?: string }).name ?? "anonymous");
    }
    // The document body arrives as raw HTML, which carries text the recipient
    // reads — "only signing dies" is partly an assertion about this.
    const html = props.dangerouslySetInnerHTML as { __html?: unknown } | undefined;
    if (html && typeof html.__html === "string") texts.push(html.__html);
    walk(props.children);
  };
  walk(node);
  return { text: texts.join(" ").replace(/\s+/g, " "), hrefs, components, titles };
}

/** The per-send Superseded marker's tooltip — the thing that identifies it. */
const MARKER_TOOLTIP =
  "The agreement behind this send has been superseded, so its signature link no longer works. " +
  "Re-sending it is refused.";

/** The destination of a thrown Next redirect, cross-checked against Next itself. */
function redirectTarget(thrown: unknown): string {
  const digest = (thrown as { digest?: unknown } | null)?.digest;
  assert.equal(typeof digest, "string", `not a redirect: ${String(thrown)}`);
  const parts = String(digest).split(";");
  assert.equal(parts[0], "NEXT_REDIRECT");
  assert.throws(() => unstableRethrow(thrown), "Next must recognise its own redirect");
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

/** The ?msg= a redirect carried, decoded. */
function message(target: string): string {
  return new URL(target, "https://msa.example.com").searchParams.get("msg") ?? "";
}

function request(method: string, path: string): Request {
  return new Request(`${BASE}${path}`, { method, headers: { authorization: `Bearer ${apiKey}` } });
}

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  keys = await import("../../src/lib/api/keys");
  sends = await import("../../src/lib/sends/sends");
  evidence = await import("../../src/lib/sends/evidence");
  superseded = await import("../../src/lib/sends/superseded");
  documentActions = await import("../../src/app/documents/actions");
  sendsActions = await import("../../src/app/sends/actions");
  recipientActions = await import("../../src/app/msa/[token]/actions");
  viewerPage = await import("../../src/app/msa/[token]/page");
  sendsPage = await import("../../src/app/sends/page");
  sendRoute = await import("../../src/app/api/v1/sends/[id]/route");
  sendsListRoute = await import("../../src/app/api/v1/sends/route");

  await prisma.mspIdentity.create({
    data: {
      name: "Northwind Managed IT",
      legalName: "Northwind Managed IT LLC",
      address: "9 Example Way, Testville, OR 97000",
      email: "alerts@northwind.test",
      venue: "Washington County, Oregon",
    },
  });
  apiKey = (await keys.createApiKey("sha5875 superseded-links e2e", [])).plaintext;
  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  // Sends first: a send references a document version, so deleting versions
  // first would hit the FK and leave the previous test's documents in place.
  await prisma.acceptanceRecord.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

// ── Fixture, built through the real publish and send paths ──────────────────

/** A document with one unpublished draft. */
async function draft(
  slug: string,
  title: string,
  kind: string,
): Promise<{ id: number; slug: string; versionId: number }> {
  const doc = await prisma.legalDocument.create({ data: { slug, title, kind } });
  const version = await prisma.legalDocumentVersion.create({
    data: { documentId: doc.id, version: 1, bodyMarkdown: BODY, variablesJson: "{}" },
  });
  return { id: doc.id, slug, versionId: version.id };
}

/** Publish through the REAL operator action, retiring the conflict if asked. */
async function publish(
  slug: string,
  versionId: number,
  options: { retirePrevious?: boolean } = {},
): Promise<string> {
  const target = await post(documentActions.publishDraftAction, {
    slug,
    versionId: String(versionId),
    ...(options.retirePrevious ? { retirePrevious: "1" } : {}),
  });
  assert.match(target, /ok=1/, `publishing ${slug} v${versionId} failed: ${message(target)}`);
  return target;
}

/** A send on a published version, through the real `createSend`. */
async function sendTo(versionId: number, email: string) {
  const { send } = await sends.createSend(versionId, { email }, "operator");
  return send;
}

type Fixture = {
  coastal: { id: number; slug: string; versionId: number };
  replacement: { id: number; slug: string; versionId: number };
  /** Outstanding at the moment of the supersede — the link Sean's ruling kills. */
  token: string;
  sendId: number;
};

/**
 * One MSA published and sent, then superseded by a second one — the exact
 * sequence the ruling is about, driven through the real publish action.
 */
async function superseding(): Promise<Fixture> {
  const coastal = await draft("coastal-msa", "Coastal Networks MSA", "msa");
  await publish(coastal.slug, coastal.versionId);
  const send = await sendTo(coastal.versionId, "prospect@example.test");

  const replacement = await draft("msa", "Managed Services Agreement", "msa");
  await publish(replacement.slug, replacement.versionId, { retirePrevious: true });

  // The supersede really happened, at the schema level, before anything below
  // asserts a consequence of it.
  const retired = await prisma.legalDocument.findUniqueOrThrow({ where: { id: coastal.id } });
  assert.notEqual(retired.retiredAt, null, "the fixture did not actually retire the first MSA");
  const inForce = await prisma.legalDocument.findUniqueOrThrow({ where: { id: replacement.id } });
  assert.equal(inForce.retiredAt, null, "the replacement must be in force");

  return { coastal, replacement, token: send.token, sendId: send.id };
}

/** Row counts over the three tables a refusal must not touch. */
async function trailCounts() {
  return {
    sends: await prisma.send.count(),
    events: await prisma.sendEvent.count(),
    acceptances: await prisma.acceptanceRecord.count(),
  };
}

const viewer = (token: string) =>
  viewerPage.default({ params: Promise.resolve({ token }), searchParams: Promise.resolve({}) });

// ── AC1 + AC2: the stale link shows a replacement message, not a signing page ──

test("AC1/AC2: superseding replaces the signing page with a message naming the replacement", async () => {
  const fx = await superseding();

  // THE CONTROL, first and on the same page component: an outstanding link on
  // the agreement now in force still renders the panel. Without this, every
  // assertion below would pass against a viewer that renders no panel ever.
  const live = await sendTo(fx.replacement.versionId, "live@example.test");
  const before = walkTree(await viewer(live.token));
  assert.ok(
    before.components.includes("AcceptPanel"),
    `a live link must render the signing panel, got ${JSON.stringify(before.components)}`,
  );
  assert.ok(!before.text.includes("no longer valid"), "a live link must not claim to be void");

  // And now the voided one.
  const after = walkTree(await viewer(fx.token));
  assert.ok(
    !after.components.includes("AcceptPanel"),
    `a voided link must render NO signing panel, got ${JSON.stringify(after.components)}`,
  );
  assert.match(after.text, /has been replaced and this signature link is no longer valid/);
  assert.match(after.text, /Managed Services Agreement/, "the message names what is in force");
  assert.match(after.text, /Nothing has been agreed to/);
  assert.ok(
    after.hrefs.includes("/legal/msa"),
    `the notice must link to the current agreement, got ${JSON.stringify(after.hrefs)}`,
  );

  // Not a 404, and still readable: Sean asked for a MESSAGE, and #42 shipped
  // "a superseded agreement stays readable and citable". Only signing dies.
  assert.match(after.text, /Coastal Networks MSA/, "the title it was sent under");
  assert.match(after.text, /This agreement is between/, "the agreement body is still rendered");

  // The page must also stop promising that a holder of the link can sign.
  assert.ok(
    !after.text.includes("can read and accept this agreement on your behalf"),
    "the forwarding warning still claims the link can be accepted",
  );
});

// ── AC3: the ACCEPT PATH refuses — not just the page ───────────────────────

test("AC3: posting to the accept action against a superseded MSA writes no AcceptanceRecord", async () => {
  const fx = await superseding();
  const before = await trailCounts();

  // The direct POST. This is the bypass #44's review caught twice: the page
  // above is gone, so this is the door an attacker (or a cached form) uses.
  const target = await post(recipientActions.acceptAction, {
    token: fx.token,
    acceptorName: "Dana Prospect",
  });

  assert.equal(new URL(target, "https://msa.example.com").pathname, `/msa/${fx.token}`);
  assert.match(target, /ok=0/, `the accept was not refused: ${target}`);
  // ok=0 alone is weak — several unrelated failures also redirect ok=0 — so
  // the message is asserted as the supersede refusal specifically.
  assert.match(message(target), /has been replaced and this signature link is no longer valid/);
  assert.match(message(target), /Managed Services Agreement/);

  // AND NOTHING WAS WRITTEN. The half a refusal quietly gets wrong.
  assert.equal(
    await prisma.acceptanceRecord.count({ where: { sendId: fx.sendId } }),
    0,
    "an AcceptanceRecord was created against a superseded MSA",
  );
  assert.deepEqual(await trailCounts(), before, "the refusal wrote to the trail");
  const send = await sends.sendByToken(fx.token);
  assert.equal(send?.acceptance, null);
  assert.equal(send?.acceptedAt, null);
  assert.ok(
    !send!.events.some((e) => e.type === "accepted"),
    "an `accepted` event was appended by a refused acceptance",
  );
  // The status cache is untouched too: a void is not a lifecycle event.
  assert.equal(send?.status, "created");

  // The library call is refused on its own terms, so no future caller of
  // acceptSend() inherits the hole either.
  const direct = await evidence.acceptSend(fx.token, {
    acceptorName: "Dana Prospect",
    ip: RECIPIENT_IP,
    userAgent: RECIPIENT_UA,
  });
  assert.equal(direct.ok, false);
  assert.equal(await prisma.acceptanceRecord.count(), before.acceptances);

  // THE CONTROL: the same action, same shape, on the agreement in force —
  // which must really sign and really write the row.
  const live = await sendTo(fx.replacement.versionId, "live@example.test");
  const okTarget = await post(recipientActions.acceptAction, {
    token: live.token,
    acceptorName: "Dana Prospect",
  });
  assert.match(okTarget, /ok=1/, `the live accept failed: ${message(okTarget)}`);
  const record = await prisma.acceptanceRecord.findUnique({ where: { sendId: live.id } });
  assert.ok(record, "the control arm signed nothing — the refusal arm above proves nothing");
  assert.equal(record.acceptorName, "Dana Prospect");
});

// ── AC3 (the other button): DECLINE refuses too ────────────────────────────

test("AC3: decline is refused on a superseded MSA, and appends no `declined` event", async () => {
  const fx = await superseding();
  const before = await trailCounts();

  const target = await post(recipientActions.declineAction, {
    token: fx.token,
    reason: "We went another way",
  });
  assert.match(target, /ok=0/, `the decline was not refused: ${target}`);
  assert.match(message(target), /has been replaced and this signature link is no longer valid/);

  assert.deepEqual(await trailCounts(), before, "a refused decline wrote to the trail");
  const send = await sends.sendByToken(fx.token);
  assert.ok(
    !send!.events.some((e) => e.type === "declined"),
    "a `declined` event was appended against a superseded MSA",
  );
  assert.equal(send?.status, "created", "a refused decline rolled the status forward");

  // THE CONTROL: decline on the agreement in force really records.
  const live = await sendTo(fx.replacement.versionId, "live@example.test");
  const okTarget = await post(recipientActions.declineAction, {
    token: live.token,
    reason: "We went another way",
  });
  assert.match(okTarget, /ok=1/, `the live decline failed: ${message(okTarget)}`);
  const liveSend = await sends.sendByToken(live.token);
  assert.ok(
    liveSend!.events.some((e) => e.type === "declined"),
    "the control arm declined nothing — the refusal arm above proves nothing",
  );
});

// ── AC4: re-sending a voided send is refused ───────────────────────────────

test("AC4: re-sending a superseded send is refused before any mail is attempted", async () => {
  const fx = await superseding();

  const target = await post(sendsActions.resendAction, { sendId: String(fx.sendId) });
  assert.match(target, /ok=0/, `the re-send was not refused: ${target}`);
  assert.match(message(target), /has been replaced and this signature link is no longer valid/);
  // It stopped at the GUARD, not at the mailer: the delivery failure this
  // install would otherwise report has a different message, and asserting
  // ok=0 alone could not tell the two apart.
  assert.ok(
    !message(target).includes("Could not re-send"),
    `the re-send reached the mailer: ${message(target)}`,
  );

  // THE CONTROL: a send on the agreement in force gets PAST the guard, and
  // then fails at the mailer, which is the only thing this install can do
  // with no provider configured.
  const live = await sendTo(fx.replacement.versionId, "live@example.test");
  const liveTarget = await post(sendsActions.resendAction, { sendId: String(live.id) });
  assert.match(
    message(liveTarget),
    /Could not re-send/,
    `a live send must reach the mailer, got: ${message(liveTarget)}`,
  );
});

// ── AC5: an acceptance recorded before the supersede is untouched ──────────

test("AC5: a signature taken before the supersede survives it, and its link still works", async () => {
  const coastal = await draft("coastal-msa", "Coastal Networks MSA", "msa");
  await publish(coastal.slug, coastal.versionId);
  const signed = await sendTo(coastal.versionId, "signer@example.test");

  const accepted = await post(recipientActions.acceptAction, {
    token: signed.token,
    acceptorName: "Rae Signer",
  });
  assert.match(accepted, /ok=1/, `the pre-supersede acceptance failed: ${message(accepted)}`);
  const before = await prisma.acceptanceRecord.findUniqueOrThrow({ where: { sendId: signed.id } });

  // Now supersede it.
  const replacement = await draft("msa", "Managed Services Agreement", "msa");
  await publish(replacement.slug, replacement.versionId, { retirePrevious: true });

  // The record is byte-for-byte the same row — this change adds no write to
  // AcceptanceRecord at all, which is what makes that structural.
  const after = await prisma.acceptanceRecord.findUniqueOrThrow({ where: { sendId: signed.id } });
  assert.deepEqual(after, before, "the supersede edited a historical signature");

  // Their own link is NOT voided: that copy is what they would cite.
  const send = await sends.sendByToken(signed.token);
  assert.equal(superseded.isSupersededSend(send!), true, "the document IS superseded");
  assert.equal(superseded.isVoidedLink(send!), false, "but a signed link is not void");
  const page = walkTree(await viewer(signed.token));
  assert.match(page.text, /Accepted on/, "the signer still sees their acceptance");
  assert.match(page.text, /by Rae Signer/);
  assert.ok(
    !page.text.includes("no longer valid"),
    "a signer was told their own executed agreement is invalid",
  );
  assert.match(page.text, /This agreement is between/, "and can still read what they signed");

  // Re-accepting still returns the FIRST acceptance rather than the refusal:
  // the superseded check sits after the idempotency check on purpose.
  const again = await evidence.acceptSend(signed.token, {
    acceptorName: "Rae Signer",
    ip: RECIPIENT_IP,
    userAgent: RECIPIENT_UA,
  });
  assert.equal(again.ok, true);
  assert.equal(again.ok && again.alreadyAccepted, true);
  assert.equal(await prisma.acceptanceRecord.count({ where: { sendId: signed.id } }), 1);
});

// ── AC6: no kind is exclusive but `msa` ────────────────────────────────────

test("AC6: BAA and Website Terms links are untouched by an MSA supersede", async () => {
  const baa = await draft("baa", "Business Associate Agreement", "baa");
  await publish(baa.slug, baa.versionId);
  const baaSend = await sendTo(baa.versionId, "covered@example.test");

  const terms = await draft("terms", "Website Terms", "terms");
  await publish(terms.slug, terms.versionId);
  const termsSend = await sendTo(terms.versionId, "visitor@example.test");

  // Publish an MSA, then supersede it. Neither event is about the other kinds.
  const coastal = await draft("coastal-msa", "Coastal Networks MSA", "msa");
  await publish(coastal.slug, coastal.versionId);
  const replacement = await draft("msa", "Managed Services Agreement", "msa");
  await publish(replacement.slug, replacement.versionId, { retirePrevious: true });

  for (const [label, doc, send] of [
    ["BAA", baa, baaSend],
    ["Website Terms", terms, termsSend],
  ] as const) {
    const row = await prisma.legalDocument.findUniqueOrThrow({ where: { id: doc.id } });
    assert.equal(row.retiredAt, null, `${label} was retired by an MSA publish`);
    const loaded = await sends.sendByToken(send.token);
    assert.equal(superseded.isVoidedLink(loaded!), false, `${label}'s link was voided`);
    assert.ok(
      walkTree(await viewer(send.token)).components.includes("AcceptPanel"),
      `${label} lost its signing panel`,
    );
  }

  // And they still SIGN — the only proof that matters for this criterion.
  const target = await post(recipientActions.acceptAction, {
    token: baaSend.token,
    acceptorName: "Cass Covered",
  });
  assert.match(target, /ok=1/, `the BAA could not be accepted: ${message(target)}`);
  assert.ok(await prisma.acceptanceRecord.findUnique({ where: { sendId: baaSend.id } }));
});

// ── AC7: back in force restores the links ──────────────────────────────────

test("AC7: republishing a superseded agreement restores its outstanding links", async () => {
  const fx = await superseding();

  // Confirmed void first, so the restoration below is a change and not a
  // test that never had anything to undo.
  assert.equal(superseded.isVoidedLink((await sends.sendByToken(fx.token))!), true);

  // A new version of the SUPERSEDED agreement, published over the
  // replacement. `publishWithExclusivity` clears the published document's own
  // retiredAt in the same transaction — which is the whole reason the void is
  // derived rather than stored.
  const revived = await prisma.legalDocumentVersion.create({
    data: { documentId: fx.coastal.id, version: 2, bodyMarkdown: BODY, variablesJson: "{}" },
  });
  await publish(fx.coastal.slug, revived.id, { retirePrevious: true });

  assert.equal(
    (await prisma.legalDocument.findUniqueOrThrow({ where: { id: fx.coastal.id } })).retiredAt,
    null,
    "republishing did not clear retiredAt — the premise of the derived void",
  );

  // The link sent for v1 works again, with no un-void write anywhere.
  const send = await sends.sendByToken(fx.token);
  assert.equal(superseded.isVoidedLink(send!), false);
  assert.ok(walkTree(await viewer(fx.token)).components.includes("AcceptPanel"));
  const target = await post(recipientActions.acceptAction, {
    token: fx.token,
    acceptorName: "Dana Prospect",
  });
  assert.match(target, /ok=1/, `the restored link could not be signed: ${message(target)}`);
  assert.ok(
    await prisma.acceptanceRecord.findUnique({ where: { sendId: fx.sendId } }),
    "a restored link must really sign",
  );

  // And the replacement is now the superseded one — symmetrically.
  const nowRetired = await prisma.legalDocument.findUniqueOrThrow({
    where: { id: fx.replacement.id },
  });
  assert.notEqual(nowRetired.retiredAt, null);
});

// ── The API surface: GET stays 200 and says so ─────────────────────────────

test("GET /sends and /sends/{id} stay 200 and report `superseded`, in both polarities", async () => {
  const fx = await superseding();
  const live = await sendTo(fx.replacement.versionId, "live@example.test");

  const one = await sendRoute.GET(request("GET", `/sends/${fx.sendId}`), {
    params: Promise.resolve({ id: String(fx.sendId) }),
  });
  assert.equal(one.status, 200, "a voided send genuinely exists — 200, not 404");
  const voided = (await one.json()) as { id: number; superseded: boolean; status: string };
  assert.equal(voided.superseded, true);
  // The status column is a monotonic cache of the event trail and a void is
  // not an event, so it must NOT have moved.
  assert.equal(voided.status, "created");

  const other = await sendRoute.GET(request("GET", `/sends/${live.id}`), {
    params: Promise.resolve({ id: String(live.id) }),
  });
  assert.equal(((await other.json()) as { superseded: boolean }).superseded, false);

  const list = await sendsListRoute.GET(request("GET", "/sends"));
  assert.equal(list.status, 200);
  const rows = ((await list.json()) as { sends: { id: number; superseded: boolean }[] }).sends;
  assert.equal(rows.find((s) => s.id === fx.sendId)?.superseded, true);
  assert.equal(rows.find((s) => s.id === live.id)?.superseded, false);
});

// ── The operator report: visible, marked, and not in Outcome ───────────────

test("the /sends report keeps a voided send visible with a Superseded marker", async () => {
  const fx = await superseding();
  const live = await sendTo(fx.replacement.versionId, "live@example.test");

  const page = walkTree(
    await sendsPage.default({ searchParams: Promise.resolve({}) }),
  );

  // Visible: hiding it would make the operator's outstanding-signature list
  // silently wrong.
  assert.ok(
    page.hrefs.includes(`/sends/${fx.sendId}`),
    `the voided send dropped off the report: ${JSON.stringify(page.hrefs)}`,
  );
  assert.ok(page.hrefs.includes(`/sends/${live.id}`));
  assert.match(page.text, /prospect@example\.test/);

  // Marked, exactly once — one voided row, one marker, so the marker is
  // per-send rather than painted over the whole table.
  //
  // Counted by the marker's own TOOLTIP rather than by the word in the page
  // text (SHA-5893): /sends now also offers a "Superseded" filter chip, and a
  // word count cannot tell a marked row from a chip label. This is the
  // stricter reading of the same assertion — it pins the element that claims
  // "this send is voided", which is what #45 is about.
  const markers = page.titles.filter((t) => t === MARKER_TOOLTIP);
  assert.equal(markers.length, 1, `expected one Superseded marker, got ${markers.length}`);
  assert.match(page.text, /Superseded/, "the marker's label must still be rendered");

  // NOT in the Outcome column. Outcome answers "how did the recipient end
  // this" and a supersede is something the OPERATOR did; #39 built that
  // distinction and this must not collapse it. The voided send has no
  // outcome at all, so no outcome label may appear for it.
  //
  // Matched against the Outcome cell's SHAPE — "Declined 12-04 03:32", a
  // label followed by its timestamp — rather than against the bare word
  // (SHA-5893). /sends now has "Declined" and "Signed" filter chips, so the
  // bare word appears on every render; an outcome ENTRY never appears without
  // the time it happened (`outcomeEntries` returns `{label, at}` pairs and
  // the cell renders both), so this still fails the moment one is painted.
  const outcomeEntry = /(Declined|Accepted) \d{2}-\d{2} \d{2}:\d{2}/;
  assert.doesNotMatch(
    page.text,
    outcomeEntry,
    `an outcome label appeared for a merely superseded send: ${page.text}`,
  );

  // And the marker really is derived: with nothing superseded, it is absent.
  await prisma.legalDocument.update({
    where: { id: fx.coastal.id },
    data: { retiredAt: null },
  });
  const restored = walkTree(await sendsPage.default({ searchParams: Promise.resolve({}) }));
  assert.ok(
    !restored.titles.includes(MARKER_TOOLTIP),
    "the marker is painted unconditionally, not derived",
  );
  // The chip stays — it is a filter, not a claim about a row — and the count
  // beside it is now zero, which is the derived half said in numbers. The
  // count is asserted rather than described: the chip renders its label and
  // then its count, so "Superseded 1" before and "Superseded 0" after is the
  // same derivation the marker's appearance shows, read off the number.
  assert.ok(
    restored.hrefs.includes("/sends?superseded=true"),
    "the Superseded filter chip is not a per-row marker and must not disappear",
  );
  assert.match(
    page.text,
    /Superseded 1(?!\d)/,
    `the Superseded chip did not count the one voided send: ${page.text}`,
  );
  assert.match(
    restored.text,
    /Superseded 0(?!\d)/,
    `the Superseded chip's count did not fall to zero: ${restored.text}`,
  );
});
