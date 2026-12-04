// One send is ONE document, whatever hostname it is read on (SHA-5805
// review finding).
//
// The defect this pins, as reproduced in review: `renderSendDocument` took
// its `{{msp_legal_url}}` fallback from `pageOrigin()`, and
// `originFromHeaders` prefers `x-forwarded-host`/`host` over APP_BASE_URL.
// With `MspIdentity.legalUrl` unset — the default state, since the migration
// ships no default — one send rendered three different bodies with three
// different hashes depending on the host it was read on:
//
//   https://legal.acme.example   fbd9f5eb2f64906f
//   http://localhost:3000        5f64c052ac1ab703
//   null                         6553bc78b104a33c
//
// What that costs is the one property `bodyHash` exists to provide: that the
// frozen evidence copy is reproducible from a re-render. tests/sends/
// flow-db.test.ts states the invariant in its own words ("the live re-read
// and the frozen copy must be one document … and therefore one hash"); this
// file is that invariant with the request's host varying under it.
//
// TWO guards, because neither one sees both ways this can regress:
//
//   1. BEHAVIOURAL, through `RenderSendOptions.requestHeaders`. Catches any
//      future edit that threads the request into the hashed body, and its
//      premise half is asserted rather than assumed — the same two header
//      sets ARE distinguishable, the header-derived base DOES build a
//      different document, and the body genuinely carries the token.
//   2. A SOURCE PIN on render.ts. Catches a literal revert to the ambient
//      `headers()`, which guard 1 structurally cannot: `headers()` throws
//      outside a request scope, so the reverted code resolves null in CI and
//      agrees with every other render in CI. That ambient-null agreement is
//      exactly why 563 green tests said nothing about this, and it is the
//      blind spot src/lib/http/requestOrigin.ts already documents about
//      itself for SHA-4501.
//
// Runs against a freshly migrated throwaway SQLite file, like its
// neighbours; node's test runner gives each file its own process, so the env
// set here never leaks.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5805-render-origin-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
// The operator's DECLARED base. The whole point of the fix is that THIS is
// what a send document cites, and not whatever host it was fetched on.
const DECLARED = "https://msa.northwind.test";
process.env.APP_BASE_URL = DECLARED;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

// Imported dynamically so the modules initialise after DATABASE_URL is set.
let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let evidence: typeof import("../../src/lib/sends/evidence");
let render: typeof import("../../src/lib/sends/render");
let merge: typeof import("../../src/lib/sends/merge");
let assemble: typeof import("../../src/lib/legal/embedAssemble");
let variables: typeof import("../../src/lib/legal/variables");
let http: typeof import("../../src/lib/http/requestOrigin");

/** A body that cites where the live terms are published — Part B's will. */
const BODY = [
  "## Managed Services Agreement",
  "",
  "This agreement is between {{msp_legal_name}} and {{client_name}}.",
  "The current terms are published at {{msp_legal_url}}.",
  "Signed by {{signer_name}} on {{accepted_date}}.",
].join("\n");

/** Two readers of one send, arriving over different infrastructure. */
const PROXIED = new Headers({
  "x-forwarded-host": "legal.acme.example",
  "x-forwarded-proto": "https",
  host: "0.0.0.0:8080",
});
const LOCAL = new Headers({ host: "localhost:3000" });

let versionId = 0;

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  evidence = await import("../../src/lib/sends/evidence");
  render = await import("../../src/lib/sends/render");
  merge = await import("../../src/lib/sends/merge");
  assemble = await import("../../src/lib/legal/embedAssemble");
  variables = await import("../../src/lib/legal/variables");
  http = await import("../../src/lib/http/requestOrigin");

  await prisma.mspIdentity.create({
    data: {
      name: "Northwind Managed IT",
      legalName: "Northwind Managed IT LLC",
      email: "alerts@northwind.test",
      website: "https://northwind.test",
      venue: "Washington County, Oregon",
      // legalUrl stays NULL: the default state, and the only one in which
      // the fallback — the thing that broke — is reached at all.
    },
  });
  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Service Agreement", kind: "msa" },
  });
  const version = await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 1,
      bodyMarkdown: BODY,
      variablesJson: "{}",
      publishedAt: new Date("2026-12-01T00:00:00Z"),
    },
  });
  versionId = version.id;
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

/**
 * The URL the rendered body actually cites, as a whole value.
 *
 * Pulled out and compared with `equal` rather than asserting a URL is
 * SOMEWHERE in the markdown: a substring check passes just as happily on
 * `https://msa.northwind.test.evil.example/legal`, which is the
 * `js/incomplete-url-substring-sanitization` lesson from SHA-2960. Null when
 * the citation is not one unbroken token — `[unset: msp_legal_url]` has a
 * space in it, so a dropped fallback shows up here as null rather than as a
 * near-miss.
 */
function citedUrl(markdown: string): string | null {
  return markdown.match(/published at (\S+)\.\s/)?.[1] ?? null;
}

/**
 * The document this send WOULD be if `deployBase` were the answer — built
 * from the same four functions `renderSendDocument` composes, so that an
 * equality against the real render below is evidence about the real render
 * and not about a parallel implementation.
 */
async function bodyFor(
  send: Awaited<ReturnType<typeof sends.sendByToken>>,
  deployBase: string | null,
): Promise<{ markdown: string; hash: string }> {
  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  const version = send!.documentVersion;
  const markdown = variables.renderLegalBody(
    version.bodyMarkdown,
    "filled",
    assemble.mspValuesFrom(identity, deployBase),
    variables.parseVersionDefaults(version.variablesJson),
    { ...merge.parseMergeVars(send!.mergedVarsJson), ...merge.acceptanceMergeVars(send!.acceptedAt) },
  );
  return { markdown, hash: render.hashBody(markdown) };
}

test("one send, two hosts: one markdown and one hash", async () => {
  const { send } = await sends.createSend(versionId, {
    email: "hosts@northwind.test",
    fullName: "Hazel Ost",
  }, "operator");
  const row = await sends.sendByToken(send.token);

  const proxied = await render.renderSendDocument(row!, { requestHeaders: PROXIED });
  const local = await render.renderSendDocument(row!, { requestHeaders: LOCAL });
  const none = await render.renderSendDocument(row!);

  assert.equal(proxied.markdown, local.markdown, "the host a send is read on must not rewrite it");
  assert.equal(proxied.bodyHash, local.bodyHash, "...and therefore must not change its hash");
  assert.equal(none.bodyHash, proxied.bodyHash, "a render with no request at all is the same document");

  // PREMISE 1 — the body really does carry the token under test, resolved to
  // the declared base. Without this the three equalities above would hold
  // for a body that never mentions a URL, which is how a guard like this
  // goes quietly vacuous.
  assert.equal(citedUrl(proxied.markdown), `${DECLARED}/legal`, "the declared base must reach the body");
  assert.ok(!proxied.markdown.includes("{{"), "no raw token survived");
  assert.ok(!proxied.markdown.includes("[unset:"), "and no labelled blank in its place");

  // PREMISE 2 — those two header sets ARE distinguishable, and the
  // header-derived resolver (right for /legal, wrong here) distinguishes
  // them: each would have produced a DIFFERENT document with a DIFFERENT
  // hash. This is the review's three-row table, re-measured.
  const derived = (h: Headers) =>
    http.originFromHeaders((name) => h.get(name), { configuredBaseUrl: process.env.APP_BASE_URL || null });
  assert.equal(derived(PROXIED), "https://legal.acme.example");
  assert.equal(derived(LOCAL), "http://localhost:3000");

  const asProxied = await bodyFor(row, derived(PROXIED));
  const asLocal = await bodyFor(row, derived(LOCAL));
  const asDeclared = await bodyFor(row, http.configuredOrigin(process.env.APP_BASE_URL));

  assert.equal(asDeclared.markdown, proxied.markdown, "the real render is the declared-base document");
  assert.equal(asDeclared.hash, proxied.bodyHash);
  assert.notEqual(asProxied.hash, asDeclared.hash, "a host-derived base is a different document");
  assert.notEqual(asLocal.hash, asDeclared.hash);
  assert.notEqual(asProxied.hash, asLocal.hash, "...and a different one per host");
});

test("the frozen evidence copy survives being re-read on another host", async () => {
  const { send } = await sends.createSend(versionId, {
    email: "frozen@northwind.test",
    fullName: "Fran Ozen",
  }, "operator");

  // Frozen with no request scope at all — `acceptSend` renders the copy it
  // is about to store, exactly as the server action reaches it.
  const result = await evidence.acceptSend(send.token, {
    acceptorName: "Fran Ozen",
    ip: "198.51.100.7",
    userAgent: "ua",
  });
  assert.ok(result.ok);

  const blob = (await evidence.evidenceFor(send.id)) as Record<string, unknown>;
  const frozen = blob.bodyMarkdown as string;
  assert.equal(citedUrl(frozen), `${DECLARED}/legal`);

  // ...and re-read later by someone whose browser reached a different
  // hostname. One agreement, one hash, or the evidence record's hash stops
  // being reproducible from a re-render, which is all it is for.
  const accepted = await sends.sendByToken(send.token);
  for (const h of [PROXIED, LOCAL]) {
    const reread = await render.renderSendDocument(accepted!, { requestHeaders: h });
    assert.equal(reread.markdown, frozen, `re-read on ${h.get("host")} must be the frozen document`);
    assert.equal(reread.bodyHash, blob.bodyHash, "...and therefore one hash");
  }
});

test("a stored legalUrl wins, and is host-independent too", async () => {
  // Last in the file on purpose: it is the only arm that mutates identity.
  const identity = await prisma.mspIdentity.findFirstOrThrow({ orderBy: { id: "asc" } });
  await prisma.mspIdentity.update({
    where: { id: identity.id },
    data: { legalUrl: "https://northwind.test/legal" },
  });

  const { send } = await sends.createSend(versionId, { email: "stored@northwind.test" }, "operator");
  const row = await sends.sendByToken(send.token);
  const proxied = await render.renderSendDocument(row!, { requestHeaders: PROXIED });
  const local = await render.renderSendDocument(row!, { requestHeaders: LOCAL });

  // Equality on the WHOLE citation, so this says both halves at once: the
  // stored field is what got printed, and the deploy base did not get
  // printed — it is a FALLBACK, not a competitor.
  assert.equal(citedUrl(proxied.markdown), "https://northwind.test/legal");
  assert.equal(citedUrl(local.markdown), "https://northwind.test/legal");
  assert.equal(proxied.bodyHash, local.bodyHash);
});

test("render.ts takes no request input at all (source pin)", () => {
  // Guard 2. The behavioural arms above pass a header set IN; they cannot
  // see code that reaches for the AMBIENT request instead, because
  // `headers()` throws in a test and the reverted code then agrees with the
  // fix on null. So the ambient read is pinned at the source.
  const src = readFileSync(join(process.cwd(), "src/lib/sends/render.ts"), "utf8");

  // Scanned RAW, comments included, and that is deliberate: a stripper is
  // the thing that makes a fence like this report clean on the only case
  // that matters (`line.replace(/\/\/.*$/, "")` truncates a string
  // containing "https://" and takes whatever followed with it — the D3
  // finding in tests/legal/debrand.test.ts). The cost is that render.ts may
  // not NAME these in prose either, which for this one file is a feature.
  for (const forbidden of ["next/headers", "pageOrigin", "requestOrigin(", "originFromHeaders"]) {
    assert.ok(
      !src.includes(forbidden),
      `src/lib/sends/render.ts must not resolve an origin from the request: found ${forbidden}. ` +
        "What it hashes cannot depend on the hostname the reader typed (SHA-5805 review).",
    );
  }
  // Positive half: it must still resolve a base, through the deploy-level
  // helper. A file that simply stopped citing anything would pass the loop
  // above and fail the operator.
  assert.match(src, /configuredOrigin\(process\.env\.APP_BASE_URL\)/);
});
