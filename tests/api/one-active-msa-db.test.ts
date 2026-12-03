// SHA-5853 / GH #42: ONE MSA IN FORCE AT A TIME, against a real database and
// through BOTH doors that publish.
//
// Sean's acceptance criterion is about what a client finds at /legal: two
// current master agreements is two answers to "what did I agree to". So the
// rule lives at publish, and the thing this file exists to prove is that it
// lives there ONCE — `publishWithExclusivity` in src/lib/legal/authoring.ts,
// called by the operator action AND by the /api/v1 publish route.
//
// A UI-only confirm would have left the API a silent bypass of the criterion,
// and an API-only check would have left the screen one. Every refusal below
// is therefore asserted twice, once per door, and the two doors are driven
// the way a form post and an HTTP client really drive them: the real server
// action (redirect and all) and the real route handler.
//
// WHAT RETIRING MUST NOT DO is as much of the subject as what it must. A
// retired agreement keeps publishedAt and keeps the publicId it was cited by,
// stays readable at its own URL, and keeps its whole version history — see
// the write-once note on publicId in prisma/schema.prisma. Those are
// asserted on the retired row itself, not inferred.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5853-one-active-msa-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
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

// The same two aliases tests/email/stored-credential-e2e.test.ts uses, for
// the same reasons: next/navigation resolved to its react-server build (so
// `redirect` is Next's real one under --conditions=react-server), and the
// cookie transport, which a test process has no request scope for. Every
// decision requireOperator() makes still runs for real.
const navigation = req(req.resolve("next/dist/client/components/navigation.react-server"));
aliasModule("next/navigation", navigation);
const unstableRethrow = navigation.unstable_rethrow as (error: unknown) => void;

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

let prisma: typeof import("../../src/lib/db").prisma;
let keys: typeof import("../../src/lib/api/keys");
let authoring: typeof import("../../src/lib/legal/authoring");
let documents: typeof import("../../src/lib/legal/documents");
let actions: typeof import("../../src/app/documents/actions");
let sendsActions: typeof import("../../src/app/sends/actions");
let templates: typeof import("../../src/lib/legal/templates");
let publishRoute: typeof import("../../src/app/api/v1/documents/[slug]/versions/[version]/publish/route");
let legalPdfRoute: typeof import("../../src/app/legal/[slug]/pdf/route");
let sendsRoute: typeof import("../../src/app/api/v1/sends/route");
let documentsRoute: typeof import("../../src/app/api/v1/documents/route");

let apiKey = "";
const BASE = "https://msa.example.com/api/v1";
const params = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
/** Route params for the single-slug routes, which declare their shape exactly. */
const slugParams = (slug: string) => ({ params: Promise.resolve({ slug }) });

function request(method: string, path: string, body?: unknown): Request {
  return new Request(`${BASE}${path}`, {
    method,
    headers: { authorization: `Bearer ${apiKey}` },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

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

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  keys = await import("../../src/lib/api/keys");
  authoring = await import("../../src/lib/legal/authoring");
  documents = await import("../../src/lib/legal/documents");
  actions = await import("../../src/app/documents/actions");
  sendsActions = await import("../../src/app/sends/actions");
  templates = await import("../../src/lib/legal/templates");
  publishRoute = await import(
    "../../src/app/api/v1/documents/[slug]/versions/[version]/publish/route"
  );
  legalPdfRoute = await import("../../src/app/legal/[slug]/pdf/route");
  sendsRoute = await import("../../src/app/api/v1/sends/route");
  documentsRoute = await import("../../src/app/api/v1/documents/route");

  await prisma.mspIdentity.create({
    data: {
      name: "Northwind Managed IT",
      legalName: "Northwind Managed IT LLC",
      address: "9 Example Way, Testville, OR 97000",
      email: "alerts@northwind.test",
      supportEmail: "support@northwind.test",
      supportHours: "Mon-Fri 9-6 Pacific",
      phone: "+1 555 0100",
      website: "https://northwind.test",
      legalUrl: "https://northwind.test/legal",
      venue: "Washington County, Oregon",
    },
  });
  apiKey = (await keys.createApiKey("one-active-msa e2e", [])).plaintext;
  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  // Every test starts from "nothing imported", so no test depends on another
  // one's leftovers or on file order. Sends first: a send references a
  // document version, so the version delete below would hit the FK and
  // silently leave the previous test's documents in place.
  await prisma.acceptanceRecord.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();
  await prisma.apiIdempotencyKey.deleteMany();
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

// ── Helpers that drive the real import and publish paths ────────────────────

/** Import a starter by registry id, through the real server action. */
async function importStarter(registryId: string): Promise<{ slug: string; versionId: number }> {
  const starter = templates.starterTemplate(registryId);
  assert.ok(starter, `${registryId}: no such starter`);
  const target = await post(actions.importTemplateAction, { template: registryId });
  assert.match(target, /ok=1/, `importing ${registryId} failed: ${message(target)}`);
  const doc = await prisma.legalDocument.findUnique({
    where: { slug: starter.documentSlug },
    include: { versions: true },
  });
  assert.ok(doc, `${registryId} imported no document`);
  return { slug: doc.slug, versionId: doc.versions[0].id };
}

const MSA = "msa";
const COASTAL = "coastal-networks-msa";

// ── Import is not publish ───────────────────────────────────────────────────

test("importing a starter creates a DRAFT only — /legal stays empty and the slug 404s", async () => {
  const { slug } = await importStarter(COASTAL);

  // Nothing published: no public existence at all, which is the invariant
  // src/lib/legal/documents.ts's header states.
  assert.deepEqual(await documents.publishedDocuments(), []);
  assert.equal(await documents.publishedDocument(slug), null);
  assert.equal(await documents.publishedVersion(slug, 1), null);

  // And importing the OTHER MSA is still allowed — a draft conflicts with
  // nothing, because the rule is about what is in force.
  await importStarter(MSA);
  assert.deepEqual(await documents.publishedDocuments(), []);
});

// ── The refusal, through both doors ─────────────────────────────────────────

test("the operator screen refuses a second MSA and names the one in force", async () => {
  const first = await importStarter(MSA);
  await post(actions.publishDraftAction, {
    slug: first.slug,
    versionId: String(first.versionId),
  });

  const second = await importStarter(COASTAL);
  const target = await post(actions.publishDraftAction, {
    slug: second.slug,
    versionId: String(second.versionId),
  });

  // Not ok=1, and the message names the agreement that is in force — the
  // operator cannot be asked to choose without being told what they are
  // choosing against.
  assert.ok(!target.includes("ok=1"), `the second MSA published without a confirm: ${target}`);
  assert.match(target, /retire=msa/, "the confirm link does not carry the conflicting slug");
  assert.ok(target.includes(`versionId=${second.versionId}`), "the confirm link lost the version");
  const msg = message(target);
  assert.match(msg, /Managed Services Agreement/);
  assert.match(msg, /\/legal\/msa/);

  // NOTHING WAS WRITTEN. This is the half a refusal can quietly get wrong:
  // the draft is still a draft, and the first MSA is still in force.
  const draft = await prisma.legalDocumentVersion.findUnique({
    where: { id: second.versionId },
  });
  assert.equal(draft?.publishedAt, null, "the refused draft was published anyway");
  assert.equal(draft?.publicId, null, "the refused draft was issued a public ID");
  const live = await documents.publishedDocuments();
  assert.deepEqual(
    live.map((p) => p.doc.slug),
    [first.slug],
  );
  const firstDoc = await prisma.legalDocument.findUnique({ where: { slug: first.slug } });
  assert.equal(firstDoc?.retiredAt, null, "the first MSA was retired by a REFUSED publish");
});

test("the API refuses a second MSA with 409 conflict, and writes nothing", async () => {
  const first = await importStarter(MSA);
  await post(actions.publishDraftAction, {
    slug: first.slug,
    versionId: String(first.versionId),
  });

  const second = await importStarter(COASTAL);
  const res = await publishRoute.POST(
    request("POST", `/documents/${second.slug}/versions/1/publish`, {}),
    params({ slug: second.slug, version: "1" }),
  );

  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.error.code, "conflict");
  assert.match(body.error.message, /Managed Services Agreement/);
  // The machine-readable half: AI callers branch on the code, then need to
  // be told which field to set.
  assert.deepEqual(
    body.error.details.map((d: { path: string }) => d.path),
    ["retirePrevious"],
  );
  assert.match(body.error.details[0].message, /retirePrevious/);

  const draft = await prisma.legalDocumentVersion.findUnique({
    where: { id: second.versionId },
  });
  assert.equal(draft?.publishedAt, null, "a 409 published the version anyway");
  const firstDoc = await prisma.legalDocument.findUnique({ where: { slug: first.slug } });
  assert.equal(firstDoc?.retiredAt, null, "a 409 retired the previous MSA anyway");
});

// ── The confirm, through both doors ─────────────────────────────────────────

test("confirming on the screen retires the previous MSA and keeps it in history", async () => {
  const first = await importStarter(MSA);
  await post(actions.publishDraftAction, {
    slug: first.slug,
    versionId: String(first.versionId),
  });
  const firstPublished = await prisma.legalDocumentVersion.findUnique({
    where: { id: first.versionId },
  });
  assert.ok(firstPublished?.publishedAt);
  assert.ok(firstPublished.publicId);

  const second = await importStarter(COASTAL);
  const target = await post(actions.publishDraftAction, {
    slug: second.slug,
    versionId: String(second.versionId),
    retirePrevious: "1",
  });
  assert.match(target, /ok=1/, `the confirmed publish failed: ${message(target)}`);
  // The operator is told WHAT was superseded and that it stays readable.
  assert.match(message(target), /superseded/);
  assert.match(message(target), /Managed Services Agreement/);

  // ONE current MSA, and it is the new one.
  const live = await documents.publishedDocuments();
  assert.deepEqual(
    live.map((p) => p.doc.slug),
    [second.slug],
  );

  // THE RETIRED DOCUMENT IS SUPERSEDED, NOT UNPUBLISHED. publishedAt and the
  // citable publicId are byte-identical to what they were before the
  // retire — a customer who accepted that version must be able to cite it
  // forever, which is why retiring is a document flag.
  const retiredDoc = await prisma.legalDocument.findUnique({ where: { slug: first.slug } });
  assert.ok(retiredDoc?.retiredAt, "the previous MSA was not retired");
  const stillPublished = await prisma.legalDocumentVersion.findUnique({
    where: { id: first.versionId },
  });
  assert.deepEqual(stillPublished?.publishedAt, firstPublished.publishedAt);
  assert.equal(stillPublished?.publicId, firstPublished.publicId);

  // …and it still answers at its own URLs, flagged.
  const bySlug = await documents.publishedDocument(first.slug);
  assert.ok(bySlug, "a retired agreement 404s by slug — a published URL stopped answering");
  assert.ok(bySlug.doc.retiredAt, "the by-slug read does not report the retirement");
  assert.equal(bySlug.current.version, 1);
  const byVersion = await documents.publishedVersion(first.slug, 1);
  assert.ok(byVersion, "a retired agreement's version URL stopped answering");
  assert.ok(byVersion.doc.retiredAt);
});

test("the API retires with retirePrevious:true and reports which document it superseded", async () => {
  const first = await importStarter(COASTAL);
  await post(actions.publishDraftAction, {
    slug: first.slug,
    versionId: String(first.versionId),
  });

  const second = await importStarter(MSA);
  const res = await publishRoute.POST(
    request("POST", `/documents/${second.slug}/versions/1/publish`, { retirePrevious: true }),
    params({ slug: second.slug, version: "1" }),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.alreadyPublished, false);
  // Reported, not silent: a caller that passed the flag has to learn which
  // of its agreements it just superseded.
  assert.deepEqual(body.retired, {
    slug: first.slug,
    title: templates.starterTemplate(COASTAL)?.title,
  });

  const live = await documents.publishedDocuments();
  assert.deepEqual(
    live.map((p) => p.doc.slug),
    [second.slug],
  );
});

test("retirePrevious on a FIRST publish retires nothing and reports null", async () => {
  // The flag is permission, not an instruction. Passing it when there is no
  // conflict must not invent one to retire.
  const only = await importStarter(MSA);
  const res = await publishRoute.POST(
    request("POST", `/documents/${only.slug}/versions/1/publish`, { retirePrevious: true }),
    params({ slug: only.slug, version: "1" }),
  );
  assert.equal(res.status, 200);
  assert.equal((await res.json()).retired, null);
  const live = await documents.publishedDocuments();
  assert.equal(live.length, 1);
  assert.equal(live[0].doc.retiredAt, null);
});

// ── What the rule must NOT touch ────────────────────────────────────────────

test("a published BAA and website terms coexist with the MSA, and neither retires it", async () => {
  const msa = await importStarter(MSA);
  await post(actions.publishDraftAction, { slug: msa.slug, versionId: String(msa.versionId) });

  for (const registryId of ["hipaa-baa", "website-terms"]) {
    const other = await importStarter(registryId);
    const target = await post(actions.publishDraftAction, {
      slug: other.slug,
      versionId: String(other.versionId),
    });
    // No confirm asked for, because the rule is per kind and these kinds
    // have no such rule.
    assert.match(target, /ok=1/, `publishing ${registryId} was refused: ${message(target)}`);
    assert.ok(!message(target).includes("superseded"), `${registryId} retired something`);
  }

  // All three in force at once, and the MSA untouched.
  const live = await documents.publishedDocuments();
  assert.deepEqual(live.map((p) => p.doc.slug).sort(), ["hipaa-baa", "msa", "website-terms"]);
  const msaDoc = await prisma.legalDocument.findUnique({ where: { slug: msa.slug } });
  assert.equal(msaDoc?.retiredAt, null, "publishing a BAA retired the MSA");

  // Exactly one CURRENT MSA on the public list, which is the acceptance
  // criterion stated the way /legal shows it.
  assert.equal(live.filter((p) => p.doc.kind === "msa").length, 1);
});

test("two BAAs can both be in force — the rule is per kind, not per install", async () => {
  // A covered entity per BAA is an ordinary thing to have. EXCLUSIVE_KINDS
  // is what keeps the rule from spreading, so it is asserted directly too.
  assert.deepEqual(authoring.EXCLUSIVE_KINDS, ["msa"]);
  assert.equal(authoring.isExclusiveKind("msa"), true);
  assert.equal(authoring.isExclusiveKind("hipaa-baa"), false);

  const first = await importStarter("hipaa-baa");
  await post(actions.publishDraftAction, { slug: first.slug, versionId: String(first.versionId) });

  const created = await authoring.createDocument({
    slug: "hipaa-baa-dental",
    title: "HIPAA Business Associate Agreement (Dental)",
    kind: "hipaa-baa",
  });
  assert.ok(created.ok);
  const drafted = await authoring.createDraft("hipaa-baa-dental", {
    bodyMarkdown: "## HIPAA Business Associate Agreement (Dental)\n\nTerms for {{client_legal_name}}.",
  });
  assert.ok(drafted.ok);
  const target = await post(actions.publishDraftAction, {
    slug: "hipaa-baa-dental",
    versionId: String(drafted.version.id),
  });
  assert.match(target, /ok=1/, `a second BAA was refused: ${message(target)}`);
  const live = await documents.publishedDocuments();
  assert.equal(live.filter((p) => p.doc.kind === "hipaa-baa").length, 2);
});

test("a new version of the SAME MSA is an ordinary publish — no confirm, no retire", async () => {
  const msa = await importStarter(MSA);
  await post(actions.publishDraftAction, { slug: msa.slug, versionId: String(msa.versionId) });

  // v2 of the document already in force must not conflict with itself.
  const next = await authoring.createDraft(msa.slug, {
    bodyMarkdown: "## Managed Services Agreement\n\nAmended for {{client_legal_name}}.",
    changelog: "Amended",
  });
  assert.ok(next.ok);
  const target = await post(actions.publishDraftAction, {
    slug: msa.slug,
    versionId: String(next.version.id),
  });
  assert.match(target, /ok=1/, `v2 of the same MSA was refused: ${message(target)}`);
  assert.ok(!message(target).includes("superseded"));

  const doc = await prisma.legalDocument.findUnique({ where: { slug: msa.slug } });
  assert.equal(doc?.retiredAt, null, "publishing v2 retired its own document");
  const live = await documents.publishedDocuments();
  assert.equal(live.length, 1);
  assert.equal(live[0].current.version, 2);
  // v1 stays in the published history, which is what makes this a version
  // bump rather than a replacement.
  assert.deepEqual(
    live[0].history.map((v) => v.version),
    [1],
  );
});

test("republishing an already-published version stays a no-op and retires nothing", async () => {
  const first = await importStarter(MSA);
  await post(actions.publishDraftAction, { slug: first.slug, versionId: String(first.versionId) });
  const second = await importStarter(COASTAL);
  await post(actions.publishDraftAction, {
    slug: second.slug,
    versionId: String(second.versionId),
    retirePrevious: "1",
  });

  // The retired MSA's published version, republished. Idempotency runs
  // BEFORE the exclusivity check in publishWithExclusivity, so this must
  // neither retire the agreement now in force nor re-stamp anything.
  const res = await publishRoute.POST(
    request("POST", `/documents/${first.slug}/versions/1/publish`, { retirePrevious: true }),
    params({ slug: first.slug, version: "1" }),
  );
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.alreadyPublished, true);
  assert.equal(body.retired, null);

  const nowLive = await prisma.legalDocument.findUnique({ where: { slug: second.slug } });
  assert.equal(nowLive?.retiredAt, null, "a republish retired the agreement in force");
  const stillRetired = await prisma.legalDocument.findUnique({ where: { slug: first.slug } });
  assert.ok(stillRetired?.retiredAt, "a republish silently un-retired a superseded agreement");
});

test("publishing a new version of a RETIRED agreement puts it back in force, alone", async () => {
  const first = await importStarter(MSA);
  await post(actions.publishDraftAction, { slug: first.slug, versionId: String(first.versionId) });
  const second = await importStarter(COASTAL);
  await post(actions.publishDraftAction, {
    slug: second.slug,
    versionId: String(second.versionId),
    retirePrevious: "1",
  });

  // The operator changes their mind and amends the original. Leaving it
  // flagged superseded would hide a document /legal is serving again — and
  // it still may not join the other one as a second current MSA.
  const amended = await authoring.createDraft(first.slug, {
    bodyMarkdown: "## Managed Services Agreement\n\nBack in force for {{client_legal_name}}.",
  });
  assert.ok(amended.ok);
  const target = await post(actions.publishDraftAction, {
    slug: first.slug,
    versionId: String(amended.version.id),
    retirePrevious: "1",
  });
  assert.match(target, /ok=1/, `re-publishing a retired MSA failed: ${message(target)}`);

  const live = await documents.publishedDocuments();
  assert.deepEqual(
    live.map((p) => p.doc.slug),
    [first.slug],
  );
  const back = await prisma.legalDocument.findUnique({ where: { slug: first.slug } });
  assert.equal(back?.retiredAt, null, "the re-published agreement is still flagged superseded");
  const nowRetired = await prisma.legalDocument.findUnique({ where: { slug: second.slug } });
  assert.ok(nowRetired?.retiredAt, "the other MSA was not retired in turn");
});

// ── Sending: a superseded agreement is readable, not sendable ───────────────
//
// Retiring exists so a client gets one answer to "what did I agree to". A
// send is a live signature URL, so creating one against a superseded
// agreement is worse than showing two current ones: it produces a NEW
// acceptance of a contract the install has already replaced. The picker and
// the no-slug default read publishedDocuments() and so exclude retired for
// free; the named-slug path reads publishedDocument(), which returns a
// retired document ON PURPOSE, and is the one that has to refuse.
//
// `createSend()` (src/lib/sends/sends.ts) is a BARE WRITE with no
// document-level guard, so "only an agreement in force may be sent" lives
// entirely in its two callers — POST /api/v1/sends and the /sends/new form
// action. An invariant enforced in half its callers is not enforced, so both
// are driven below, each with its own non-blanket arm.

/** The whole in-force MSA setup these tests share: MSA published, then superseded by Coastal. */
async function supersededThenInForce(): Promise<{
  retired: { slug: string; versionId: number };
  inForce: { slug: string; versionId: number };
}> {
  const retired = await importStarter(MSA);
  await post(actions.publishDraftAction, {
    slug: retired.slug,
    versionId: String(retired.versionId),
  });
  const inForce = await importStarter(COASTAL);
  await post(actions.publishDraftAction, {
    slug: inForce.slug,
    versionId: String(inForce.versionId),
    retirePrevious: "1",
  });
  return { retired, inForce };
}

test("POST /sends refuses a SUPERSEDED agreement with 409, and writes no send", async () => {
  const { retired, inForce } = await supersededThenInForce();
  const before = await prisma.send.count();

  const res = await sendsRoute.POST(
    request("POST", "/sends", {
      email: "dana@reyesdental.test",
      documentSlug: retired.slug,
      deliver: false,
    }),
  );

  // 409 and not 404, matching the publish route: the slug is real and
  // /legal/{slug} still answers, so "no such document" would be a lie an
  // integration could not act on.
  assert.equal(res.status, 409);
  const body = await res.json();
  assert.equal(body.error.code, "conflict");
  assert.match(body.error.message, /superseded/);
  // It names both ends — what was refused and what to send instead.
  assert.match(body.error.message, /Managed Services Agreement/);
  assert.match(body.error.message, /Master Service Agreement/);
  assert.deepEqual(
    body.error.details.map((d: { path: string }) => d.path),
    ["documentSlug"],
  );
  assert.ok(
    body.error.details[0].message.includes(inForce.slug),
    `the refusal does not name the slug to use instead: ${body.error.details[0].message}`,
  );

  // NOTHING WAS WRITTEN. This is the half a refusal can quietly get wrong,
  // and the half that matters: a send row is a working signature URL whose
  // acceptance would be a fresh agreement to a retired contract.
  assert.equal(await prisma.send.count(), before);
  assert.equal(await prisma.acceptanceRecord.count(), 0);
});

test("POST /sends still sends the MSA IN FORCE by slug — the refusal is not blanket", async () => {
  // The executing arm for the test above. A guard that refused every slug
  // would pass that one while breaking the core call.
  const { inForce } = await supersededThenInForce();

  const res = await sendsRoute.POST(
    request("POST", "/sends", {
      email: "dana@reyesdental.test",
      documentSlug: inForce.slug,
      deliver: false,
    }),
  );
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.document.slug, inForce.slug);
  assert.equal(body.document.version, 1);
  // The whole URL, not a substring of it: a `.includes("https://host/")`
  // assertion is CodeQL's incomplete-URL-sanitization pattern even in a test,
  // and it would also pass on a URL with that text buried mid-string.
  const send = await prisma.send.findFirstOrThrow();
  assert.equal(body.documentUrl, `https://msa.example.com/msa/${send.token}`);
  assert.equal(await prisma.send.count(), 1);
});

test("POST /sends with no slug defaults on KIND, so a de-branded MSA slug still wins", async () => {
  // The hard-coded `slug === "msa"` default made the answer depend on WHICH
  // MSA starter the operator imported. Coastal publishes at
  // `master-service-agreement`, so an install on it that also published the
  // BAA got 422 "Several documents are published" where the same install on
  // the default starter succeeded.
  const msa = await importStarter(COASTAL);
  await post(actions.publishDraftAction, { slug: msa.slug, versionId: String(msa.versionId) });
  const baa = await importStarter("hipaa-baa");
  await post(actions.publishDraftAction, { slug: baa.slug, versionId: String(baa.versionId) });

  // Two published documents, so the "only published document" fallback is
  // gone and the default has to identify the MSA by itself.
  assert.equal((await documents.publishedDocuments()).length, 2);
  assert.notEqual(msa.slug, "msa");

  const res = await sendsRoute.POST(
    request("POST", "/sends", { email: "dana@reyesdental.test", deliver: false }),
  );
  const body = await res.json();
  assert.equal(res.status, 201, `the no-slug default failed: ${JSON.stringify(body)}`);
  assert.equal(body.document.slug, msa.slug);
});

test("POST /sends with no slug is unchanged on the default starter's `msa` slug", async () => {
  // The regression arm for the kind match: the common install must behave
  // exactly as it did before, BAA published alongside and all.
  const msa = await importStarter(MSA);
  await post(actions.publishDraftAction, { slug: msa.slug, versionId: String(msa.versionId) });
  const baa = await importStarter("hipaa-baa");
  await post(actions.publishDraftAction, { slug: baa.slug, versionId: String(baa.versionId) });

  const res = await sendsRoute.POST(
    request("POST", "/sends", { email: "dana@reyesdental.test", deliver: false }),
  );
  assert.equal(res.status, 201);
  assert.equal((await res.json()).document.slug, "msa");
});

test("POST /sends with no slug ignores a SUPERSEDED MSA rather than defaulting to it", async () => {
  // publishedDocuments() excludes retired, so the default picks the live
  // one. Asserted rather than assumed, because this is the path a caller
  // that never names a slug takes — the overwhelmingly common one.
  const { retired, inForce } = await supersededThenInForce();

  const res = await sendsRoute.POST(
    request("POST", "/sends", { email: "dana@reyesdental.test", deliver: false }),
  );
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.document.slug, inForce.slug);
  assert.notEqual(body.document.slug, retired.slug);
});

test("the /sends/new form action refuses a SUPERSEDED version, and writes no send", async () => {
  // The SECOND caller of createSend(). The picker never offers a retired
  // version, but a server action is a POST endpoint on its page's path — the
  // same reachability class as the API door above — so the id is postable.
  const { retired, inForce } = await supersededThenInForce();
  const before = await prisma.send.count();
  const retiredDoc = await prisma.legalDocument.findUniqueOrThrow({
    where: { slug: retired.slug },
  });
  const inForceDoc = await prisma.legalDocument.findUniqueOrThrow({
    where: { slug: inForce.slug },
  });

  const target = await post(sendsActions.createAndSendAction, {
    documentVersionId: String(retired.versionId),
    email: "dana@reyesdental.test",
  });

  // NOTHING WAS WRITTEN, asserted FIRST because it is the claim. A send row
  // is a working signature URL whose acceptance would be a fresh agreement
  // to a retired contract, so a refusal that still created one would be no
  // refusal — and this is the assertion that reds when the guard is removed.
  assert.equal(await prisma.send.count(), before);
  assert.equal(await prisma.acceptanceRecord.count(), 0);

  // Back to the FORM, not on to a send's page. The destination is the
  // discriminating half, not `ok=0` on its own: no email provider is
  // configured in this process, so a send that goes through ALSO redirects
  // with ok=0 (delivery failed, link is on the page) — see the arm below.
  const url = new URL(target, "https://msa.example.com");
  assert.equal(url.pathname, "/sends/new");
  assert.equal(url.searchParams.get("ok"), "0");

  // Both ends named, read off the rows rather than hard-coded, so the
  // assertion is "it names the document it refused and the one in force"
  // rather than "it contains two particular strings".
  assert.ok(
    message(target).includes(retiredDoc.title),
    `the refusal does not name what was refused: ${message(target)}`,
  );
  assert.ok(
    message(target).includes(inForceDoc.title),
    `the refusal does not name the agreement in force: ${message(target)}`,
  );
  assert.match(message(target), /superseded/);
});

test("the /sends/new form action still sends the agreement IN FORCE — not blanket", async () => {
  // The executing arm. A guard that refused every version id would pass the
  // test above while breaking the only send path the operator screen has.
  const { inForce } = await supersededThenInForce();

  const target = await post(sendsActions.createAndSendAction, {
    documentVersionId: String(inForce.versionId),
    email: "dana@reyesdental.test",
  });

  // One send, against the version that is in force.
  assert.equal(await prisma.send.count(), 1);
  const send = await prisma.send.findFirstOrThrow();
  assert.equal(send.documentVersionId, inForce.versionId);
  // And it redirected to the created send's OWN page rather than back to the
  // form, which is what separates "sent" from "refused" here: no provider is
  // configured in this process, so delivery fails and the redirect carries
  // ok=0 with the "the unique link is on this page" wording. The guard let
  // the write through, which is the claim.
  assert.equal(new URL(target, "https://msa.example.com").pathname, `/sends/${send.id}`);
  assert.doesNotMatch(message(target), /superseded/);
});

// ── What the API can OBSERVE about retirement ───────────────────────────────

test("GET /documents reports retiredAt, so a caller can tell which MSA is in force", async () => {
  const { retired, inForce } = await supersededThenInForce();

  const res = await documentsRoute.GET(request("GET", "/documents"));
  assert.equal(res.status, 200);
  const { documents: rows } = (await res.json()) as {
    documents: { slug: string; kind: string; currentVersion: number | null; retiredAt: string | null }[];
  };
  const bySlug = new Map(rows.map((d) => [d.slug, d]));

  // BOTH are listed: this endpoint is the operator's full inventory, not an
  // in-force list, and it lists drafts too.
  assert.deepEqual([...bySlug.keys()].sort(), [inForce.slug, retired.slug].sort());
  // Both have a published currentVersion — which is exactly why a field is
  // needed. Without one, these two objects are indistinguishable.
  assert.equal(bySlug.get(retired.slug)?.currentVersion, 1);
  assert.equal(bySlug.get(inForce.slug)?.currentVersion, 1);

  // retiredAt is what tells them apart, and it is the column, not a guess.
  assert.equal(bySlug.get(inForce.slug)?.retiredAt, null);
  const row = await prisma.legalDocument.findUnique({ where: { slug: retired.slug } });
  assert.ok(row?.retiredAt);
  assert.equal(bySlug.get(retired.slug)?.retiredAt, row.retiredAt.toISOString());

  // The filter docs/API.md tells an integration to use yields exactly one.
  assert.deepEqual(
    rows.filter((d) => d.kind === "msa" && d.retiredAt === null).map((d) => d.slug),
    [inForce.slug],
  );
});

test("a document object's wire keys are exactly these — retiredAt cannot drop out silently", async () => {
  // An absence-only assertion elsewhere would pass if the field vanished.
  const only = await importStarter(MSA);
  await post(actions.publishDraftAction, { slug: only.slug, versionId: String(only.versionId) });

  const res = await documentsRoute.GET(request("GET", "/documents"));
  const { documents: rows } = (await res.json()) as { documents: Record<string, unknown>[] };
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]).sort(), [
    "currentVersion",
    "kind",
    "retiredAt",
    "slug",
    "title",
  ]);
});

// ── The starter set itself ──────────────────────────────────────────────────

test("StandardMSA stays importable as the labelled default, and Coastal de-branded", async () => {
  const standard = templates.starterTemplate(MSA);
  assert.ok(standard);
  assert.equal(standard.isDefault, true);

  const coastal = templates.starterTemplate(COASTAL);
  assert.ok(coastal);
  assert.notEqual(coastal.isDefault, true);

  // The imported DOCUMENTS are what this proves: the registry id names the
  // contributor, the document created from it does not.
  const imported = await importStarter(COASTAL);
  assert.equal(imported.slug, "master-service-agreement");
  const doc = await prisma.legalDocument.findUnique({ where: { slug: imported.slug } });
  assert.equal(doc?.title, "Master Service Agreement");
  assert.ok(!doc?.title.includes("Coastal"), "the published title names the contributor");
  assert.ok(!doc?.slug.includes("coastal"), "the public URL names the contributor");

  // And both are importable side by side: the gallery is per document slug.
  await importStarter(MSA);
  assert.equal(await prisma.legalDocument.count(), 2);
});

test("the contributed MSA's longer body still downloads as a PDF from /legal", async () => {
  // GH #42's body is ~62k characters, several times the other starters. The
  // public download is the artefact a client keeps, so its size is a real
  // risk rather than a theoretical one.
  const coastal = await importStarter(COASTAL);
  await post(actions.publishDraftAction, {
    slug: coastal.slug,
    versionId: String(coastal.versionId),
  });

  const res = await legalPdfRoute.GET(
    new Request(`https://msa.example.com/legal/${coastal.slug}/pdf`),
    slugParams(coastal.slug),
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  const bytes = new Uint8Array(await res.arrayBuffer());
  assert.ok(bytes.length > 20_000, `the PDF came back at only ${bytes.length} bytes`);
  assert.equal(new TextDecoder().decode(bytes.slice(0, 5)), "%PDF-");
});

test("a retired agreement's PDF still downloads — an accepted copy stays retrievable", async () => {
  const first = await importStarter(MSA);
  await post(actions.publishDraftAction, { slug: first.slug, versionId: String(first.versionId) });
  const second = await importStarter(COASTAL);
  await post(actions.publishDraftAction, {
    slug: second.slug,
    versionId: String(second.versionId),
    retirePrevious: "1",
  });

  const res = await legalPdfRoute.GET(
    new Request(`https://msa.example.com/legal/${first.slug}/pdf`),
    slugParams(first.slug),
  );
  assert.equal(res.status, 200, "the superseded agreement's download 404'd");
  assert.equal(res.headers.get("content-type"), "application/pdf");
});
