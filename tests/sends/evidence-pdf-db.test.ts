// SHA-5823 / GH #39's acceptance section, end to end against a real database
// and through the real route handlers.
//
// GH #39's criteria, in its own order:
//
//   · accept flow — Evidence offers a PDF whose signature block carries typed
//     name, email, IP, timestamp, outcome Accepted and the document SHA-256,
//     and the JSON still downloads;
//   · decline flow — the send reads Declined with a time, the declined
//     counter includes it, and Evidence offers a PDF with outcome Declined,
//     the log, the IP and the signature block;
//   · no cross-customer data in either PDF.
//
// Plus the two rules that only a database can break: a decline FREEZES the
// presented text, so a later template edit cannot restate what was refused;
// and accept-after-decline keeps both acts while decline-after-accept is
// refused outright.
//
// Runs against a freshly migrated throwaway SQLite file; node's test runner
// gives each file its own process, so the env set here never leaks.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { pdfText } from "../legal/_pdfReadback";

const dbDir = mkdtempSync(join(tmpdir(), "sha5823-evidence-db-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.test";
// A declared install zone, so the local-time column is exercised rather than
// collapsing to the UTC-only branch the default takes.
process.env.MSP_TIME_ZONE = "America/Chicago";
const PASSWORD = "a-long-enough-operator-password";
process.env.OPERATOR_PASSWORD = PASSWORD;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const BASE = "https://msa.example.test";

let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let evidence: typeof import("../../src/lib/sends/evidence");
let evidencePdf: typeof import("../../src/lib/sends/evidencePdf");
let lifecycle: typeof import("../../src/lib/sends/lifecycle");
let jsonRoute: typeof import("../../src/app/sends/[id]/evidence/route");
let pdfRoute: typeof import("../../src/app/sends/[id]/evidence/pdf/route");
let cookie = "";

const BODY = [
  "## 1. Parties",
  "",
  "This agreement is between **{{msp_legal_name}}** and **{{client_legal_name}}**",
  "of {{client_address}}, signed by {{signer_name}} on {{accepted_date}}.",
  "",
  "### 2. Fees",
  "",
  "Billed monthly per device at the rate in the current schedule.",
].join("\n");

/** Send A's customer. Every value here is what must NOT appear in send B. */
const ALICE = {
  email: "alice@acme.example.test",
  fullName: "Alice Nguyen",
  companyName: "Acme Dental",
  legalName: "Acme Dental LLC",
  address: "17 Prairie Road, Lincoln, Nebraska",
  phone: "+1-402-555-0117",
};

/** Send B's customer, who declines. */
const BRUNO = {
  email: "bruno@zenith.example.test",
  fullName: "Bruno Castillo",
  companyName: "Zenith Plumbing",
  legalName: "Zenith Plumbing Inc",
  address: "88 Kiln Lane, Fargo, North Dakota",
  phone: "+1-701-555-0188",
};

const ALICE_IP = "203.0.113.11";
const BRUNO_IP = "198.51.100.22";

let versionId = 0;
let aliceSendId = 0;
let brunoSendId = 0;

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  evidence = await import("../../src/lib/sends/evidence");
  evidencePdf = await import("../../src/lib/sends/evidencePdf");
  lifecycle = await import("../../src/lib/sends/lifecycle");
  jsonRoute = await import("../../src/app/sends/[id]/evidence/route");
  pdfRoute = await import("../../src/app/sends/[id]/evidence/pdf/route");
  const session = await import("../../src/lib/auth/session");
  cookie = `${session.OPERATOR_COOKIE}=${await session.mintSession(PASSWORD)}`;

  await prisma.mspIdentity.create({
    data: { name: "Northwind IT", legalName: "Northwind IT LLC", venue: "Nebraska" },
  });
  const doc = await prisma.legalDocument.create({
    data: { slug: "msa", title: "Master Services Agreement", kind: "msa" },
  });
  const version = await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version: 2,
      bodyMarkdown: BODY,
      variablesJson: "{}",
      publishedAt: new Date("2026-11-01T00:00:00Z"),
      publicId: "msa-v2-20261101",
    },
  });
  versionId = version.id;

  // Send A accepts.
  const a = await sends.createSend(versionId, ALICE, "operator");
  aliceSendId = a.send.id;
  const accepted = await evidence.acceptSend(a.send.token, {
    acceptorName: "Alice Nguyen",
    ip: ALICE_IP,
    userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)",
    geo: { country: "US", region: "NE" },
  });
  assert.ok(accepted.ok);

  // Send B declines, from a proxy that sets geo headers.
  const b = await sends.createSend(versionId, BRUNO, "operator");
  brunoSendId = b.send.id;
  const declined = await evidence.declineSend(b.send.token, {
    reason: "Not proceeding this quarter",
    ip: BRUNO_IP,
    userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    geo: { country: "US", region: "ND" },
  });
  assert.ok(declined.ok);
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

const getJson = (id: number, withCookie?: string): Promise<Response> =>
  jsonRoute.GET(
    new Request(`${BASE}/sends/${id}/evidence`, withCookie ? { headers: { cookie: withCookie } } : undefined),
    { params: Promise.resolve({ id: String(id) }) },
  );

const getPdf = (id: number, withCookie?: string): Promise<Response> =>
  pdfRoute.GET(
    new Request(
      `${BASE}/sends/${id}/evidence/pdf`,
      withCookie ? { headers: { cookie: withCookie } } : undefined,
    ),
    { params: Promise.resolve({ id: String(id) }) },
  );

/**
 * PDF text with every space taken out, and the same applied to the needle.
 *
 * The renderer wraps by MEASURE, so a 43-character send token or a 64-hex
 * hash is laid out as two or three fragments and the read-back text carries a
 * space inside it. A plain `includes` therefore proves nothing in EITHER
 * direction: it misses the value that is present (the three failures this
 * helper replaced) and — far worse for the isolation test below — it would
 * also miss another customer's address that happened to wrap. Comparing both
 * sides with whitespace removed is the assertion that cannot be satisfied by
 * a line break.
 */
const squash = (s: string): string => s.replace(/\s+/g, "");
const carries = (text: string, needle: string): boolean => squash(text).includes(squash(needle));

/** The text of one send's evidence PDF, through the real handler. */
async function pdfTextFor(id: number): Promise<string> {
  const res = await getPdf(id, cookie);
  assert.equal(res.status, 200, `PDF for send ${id}`);
  assert.equal(res.headers.get("content-type"), "application/pdf");
  return pdfText(new Uint8Array(await res.arrayBuffer()));
}

// ── The decline, in the report (GH #39 part 1) ──────────────────────────────

test("a decline writes a declined event with header-derived IP, UA, reason and geo", async () => {
  const send = await sends.sendById(brunoSendId);
  assert.equal(send!.status, "declined");
  assert.equal(send!.acceptance, null, "still no acceptance record — nothing was agreed to");

  assert.equal(evidencePdf.evidenceOutcomeOf(send!), "declined", "there IS an outcome to evidence");

  const declined = evidence.firstDeclineOf(send!);
  assert.ok(declined, "the decline is on the trail");
  assert.equal(declined!.ip, BRUNO_IP, "the IP is evidence, so it comes from the request");
  assert.match(declined!.userAgent ?? "", /Windows NT 10\.0/);
  const meta = JSON.parse(declined!.metaJson) as Record<string, unknown>;
  assert.equal(meta.reason, "Not proceeding this quarter");
  assert.equal(meta.country, "US", "geo is captured at write time from the proxy headers");
  assert.equal(meta.region, "ND");
});

test("the report reads Declined in Status and in Outcome, with the time", async () => {
  const send = await sends.sendById(brunoSendId);
  // Status: the label the table prints, from the stored lower-case value.
  assert.equal(lifecycle.sendStatusLabel(send!.status), "Declined");

  // Outcome: named, with the first decline's own time — not an em dash.
  const outcomes = lifecycle.outcomeEntries(lifecycle.firstEventTimes(send!.events));
  assert.deepEqual(outcomes.map((o) => o.label), ["Declined"]);
  const declined = evidence.firstDeclineOf(send!);
  assert.equal(outcomes[0].at.getTime(), declined!.occurredAt.getTime());
});

test("the declined funnel counter includes it, alongside the accepted one", async () => {
  const funnel = lifecycle.funnelFor(await sends.allSends());
  assert.equal(funnel.declined, 1);
  assert.equal(funnel.accepted, 1);
  assert.equal(funnel.total, 2);
});

// ── The acceptance PDF (GH #39 part 2) ──────────────────────────────────────

test("the acceptance PDF carries the signed text and a complete signature block", async () => {
  const text = await pdfTextFor(aliceSendId);
  const record = await prisma.acceptanceRecord.findUnique({ where: { sendId: aliceSendId } });
  const blob = JSON.parse(record!.evidenceJson) as { bodyHash: string };

  // Header: which agreement, which version, which send, which link.
  assert.match(text, /Evidence record/);
  assert.match(text, /msa-v2-20261101 \(v2\)/);
  assert.ok(carries(text, `#${aliceSendId}`), "the send id");
  const send = await sends.sendById(aliceSendId);
  assert.ok(carries(text, send!.token), "the unique link id is in the body");

  // The agreement as signed, with this recipient's values already merged —
  // the frozen copy, which is what the hash below is of.
  assert.match(text, /1\. Parties/);
  assert.ok(carries(text, "Acme Dental LLC"), "the signed text names the client's legal entity");
  assert.ok(carries(text, "Alice Nguyen"), "and the signer");
  assert.match(text, /Billed monthly per device/);

  // The signature block, field by field, as GH #39 names them.
  assert.match(text, /Signed by \(typed\)/);
  assert.ok(carries(text, "alice@acme.example.test"), "email");
  assert.ok(carries(text, ALICE_IP), "IP");
  assert.ok(carries(text, "Outcome Accepted"), "outcome Accepted, in the signature block");
  assert.ok(carries(text, blob.bodyHash), "the document SHA-256, as frozen at signature");
  assert.match(blob.bodyHash, /^[0-9a-f]{64}$/);

  // The log, in both time columns, with the browser.
  assert.match(text, /Event log/);
  assert.match(text, /UTC \/ \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} C[SD]T/, "UTC and MSP-local");
  assert.match(text, /Intel Mac OS X/);
  assert.ok(carries(text, "US / NE"), "geo, where the proxy supplied it");
});

test("the acceptance JSON still downloads, unchanged in schema and content", async () => {
  const res = await getJson(aliceSendId, cookie);
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type") ?? "", /application\/json/);
  assert.equal(
    res.headers.get("content-disposition"),
    `attachment; filename="standard-msa-acceptance-${aliceSendId}.json"`,
  );
  const blob = JSON.parse(await res.text()) as Record<string, unknown>;
  assert.equal(blob.schema, evidence.EVIDENCE_SCHEMA);
  assert.ok(typeof blob.bodyMarkdown === "string" && blob.bodyMarkdown.length > 0);
  // Served verbatim from storage: byte-identical to the stored blob.
  const record = await prisma.acceptanceRecord.findUnique({ where: { sendId: aliceSendId } });
  assert.deepEqual(blob, JSON.parse(record!.evidenceJson));
});

// ── The decline PDF and JSON ────────────────────────────────────────────────

test("a declined send has a PDF too: outcome Declined, the log, the IP, the block", async () => {
  const text = await pdfTextFor(brunoSendId);

  assert.match(text, /DECLINED/, "said in the opening sentence, not only in a field");
  assert.match(text, /Nothing in it was agreed to/);
  assert.match(text, /Agreement as presented/);
  assert.ok(carries(text, "Zenith Plumbing Inc"), "the text that was presented and refused");
  assert.match(text, /Event log/);
  assert.ok(carries(text, BRUNO_IP), "the IP it was declined from");
  assert.match(text, /Not proceeding this quarter/, "the reason they gave");
  assert.ok(carries(text, "US / ND"));

  // The block at the bottom, where a signature would go — and no pretence
  // that one was given.
  assert.match(text, /No signature was given/);
  assert.match(text, /Declined by/);
  assert.ok(carries(text, "Bruno Castillo"), "the name on the send, since a decline types none");
  assert.ok(carries(text, "bruno@zenith.example.test"));
  assert.ok(carries(text, "Outcome Declined"), "the outcome field says so too");
  // The EXACT hash the decline froze, not merely "some 64-hex run appears":
  // a loose /[0-9a-f]{64}/ passes on any hash anywhere in the file, including
  // one belonging to a different body.
  const declineEvent = evidence.firstDeclineOf((await sends.sendById(brunoSendId))!);
  const declineFrozen = evidence.frozenBodyFrom(declineEvent!.metaJson);
  assert.ok(declineFrozen, "the decline froze a body to hash in the first place");
  assert.ok(
    carries(text, declineFrozen.bodyHash),
    "the SHA-256 of what was presented, matching the frozen copy",
  );
  assert.doesNotMatch(text, /Signed by \(typed\)/);
  assert.doesNotMatch(text, /DRAFT - NOT PUBLISHED/, "an evidence record is not a draft");
});

test("a declined send has a JSON export, under its own schema tag", async () => {
  const res = await getJson(brunoSendId, cookie);
  assert.equal(res.status, 200, "a decline used to 404 here");
  assert.equal(
    res.headers.get("content-disposition"),
    `attachment; filename="standard-msa-decline-${brunoSendId}.json"`,
  );
  const blob = JSON.parse(await res.text()) as Record<string, unknown>;
  assert.equal(blob.schema, evidence.DECLINE_EVIDENCE_SCHEMA);
  assert.notEqual(blob.schema, evidence.EVIDENCE_SCHEMA, "a refusal is never an acceptance");
  assert.equal(blob.acceptedAt, null);
  assert.match(String(blob.bodyHash), /^[0-9a-f]{64}$/);
  assert.ok(String(blob.bodyMarkdown).includes("Zenith Plumbing Inc"));
  const decline = blob.decline as Record<string, unknown>;
  assert.equal(decline.ip, BRUNO_IP);
  assert.ok(Array.isArray(blob.trail) && blob.trail.length >= 2);
});

// ── Isolation (GH #39: "no other customer's data in either PDF") ────────────

test("one send's PDF contains no other customer's recipient, email, IP or trail", async () => {
  const aliceText = await pdfTextFor(aliceSendId);
  const brunoText = await pdfTextFor(brunoSendId);
  const aliceSend = await sends.sendById(aliceSendId);
  const brunoSend = await sends.sendById(brunoSendId);

  const needles = (who: typeof ALICE, ip: string, token: string) => [
    who.email,
    who.fullName,
    who.companyName,
    who.legalName,
    who.address,
    who.phone,
    ip,
    token,
  ];

  for (const needle of needles(BRUNO, BRUNO_IP, brunoSend!.token)) {
    assert.ok(
      !carries(aliceText, needle),
      `send ${aliceSendId}'s PDF leaked another customer's ${needle}`,
    );
  }
  for (const needle of needles(ALICE, ALICE_IP, aliceSend!.token)) {
    assert.ok(
      !carries(brunoText, needle),
      `send ${brunoSendId}'s PDF leaked another customer's ${needle}`,
    );
  }

  // And the positive half, so the test above is not passing on an empty file.
  assert.ok(carries(aliceText, ALICE.email) && carries(aliceText, ALICE.legalName));
  assert.ok(carries(brunoText, BRUNO.email) && carries(brunoText, BRUNO.legalName));
});

// ── The freeze (a later template edit must not restate a refusal) ───────────

test("a decline's frozen text survives a later edit to the version it was sent on", async () => {
  const before = await pdfTextFor(brunoSendId);
  assert.match(before, /Billed monthly per device/);

  await prisma.legalDocumentVersion.update({
    where: { id: versionId },
    data: { bodyMarkdown: `${BODY}\n\n### 3. Rewritten\n\nA clause nobody was ever shown.` },
  });
  try {
    const after = await pdfTextFor(brunoSendId);
    assert.doesNotMatch(
      after,
      /A clause nobody was ever shown/,
      "the PDF must reproduce what was presented, not what the template says today",
    );
    assert.match(after, /Billed monthly per device/);
    assert.match(after, /frozen at the moment they declined/);
  } finally {
    await prisma.legalDocumentVersion.update({
      where: { id: versionId },
      data: { bodyMarkdown: BODY },
    });
  }
});

test("a decline with no frozen copy admits it rather than re-rendering silently", async () => {
  const { send } = await sends.createSend(versionId, { email: "unfrozen@acme.example.test" }, "operator");
  await evidence.declineSend(send.token, { reason: "", ip: null, userAgent: null });
  // Strip the frozen body back out, as a decline recorded before this lane —
  // or one whose render threw — would have left it.
  const declined = evidence.firstDeclineOf((await sends.sendById(send.id))!);
  await prisma.sendEvent.update({
    where: { id: declined!.id },
    data: { metaJson: JSON.stringify({ reason: "" }) },
  });

  const text = await pdfTextFor(send.id);
  assert.match(text, /RE-RENDERED, not frozen/);
  assert.match(text, /may differ from what/);
  // The log is unaffected by a missing body, which is the point of saying so.
  assert.match(text, /Event log/);
  assert.ok(carries(text, "Outcome Declined"));
});

test("a decline whose body cannot be re-rendered either still produces the log", async () => {
  const { send } = await sends.createSend(versionId, { email: "norender@acme.example.test" }, "operator");
  await evidence.declineSend(send.token, { reason: "", ip: "203.0.113.77", userAgent: null });
  const declined = evidence.firstDeclineOf((await sends.sendById(send.id))!);
  await prisma.sendEvent.update({
    where: { id: declined!.id },
    data: { metaJson: JSON.stringify({ reason: "" }) },
  });

  // The third branch, and the only one no data value can reach: the frozen
  // copy is gone AND the live re-render throws too. Both reads of the MSP
  // identity go through the same client — the PDF header's own, then
  // `renderSendDocument`'s — so only the SECOND may fail, which is precisely
  // the production shape of this branch: a transient database error between
  // two reads. Failing both instead would throw before the render is even
  // attempted, and prove nothing about the branch.
  const realFindFirst = prisma.mspIdentity.findFirst.bind(prisma.mspIdentity);
  let calls = 0;
  prisma.mspIdentity.findFirst = ((...args: unknown[]) => {
    calls += 1;
    if (calls > 1) throw new Error("simulated transient database failure inside the render");
    return realFindFirst(...(args as Parameters<typeof realFindFirst>));
  }) as typeof prisma.mspIdentity.findFirst;
  let text: string;
  try {
    text = await pdfTextFor(send.id);
  } finally {
    prisma.mspIdentity.findFirst = realFindFirst;
  }
  assert.ok(calls > 1, "the render was actually attempted, not skipped");

  assert.match(text, /Not available/, "it admits the text is absent");
  assert.doesNotMatch(text, /RE-RENDERED, not frozen/, "nothing was re-rendered");
  // The whole point of the branch: a failure to show the WORDS never costs
  // the record of the refusal.
  assert.match(text, /Event log/);
  assert.ok(carries(text, "203.0.113.77"), "the IP it was declined from survives");
  assert.ok(carries(text, "Outcome Declined"));
  assert.ok(carries(text, "No hash is recorded"), "and it does not assert words it cannot show");
});

test("a body too large to freeze keeps its hash, and the hash checks the re-render", async () => {
  // Over `FROZEN_BODY_MAX_CHARS` the event keeps the SHA-256 and drops the
  // text, so the one write that records a refusal cannot be the thing the
  // freeze made too big to store.
  const bulk = `${BODY}\n\n${"Filler clause text. ".repeat(20_000)}`;
  assert.ok(bulk.length > evidence.FROZEN_BODY_MAX_CHARS, "the fixture is actually over the bound");
  const bigDoc = await prisma.legalDocument.create({
    data: { slug: "msa-bulk", title: "Bulky Agreement", kind: "msa" },
  });
  const bigVersion = await prisma.legalDocumentVersion.create({
    data: {
      documentId: bigDoc.id,
      version: 1,
      bodyMarkdown: bulk,
      variablesJson: "{}",
      publishedAt: new Date("2026-11-01T00:00:00Z"),
      publicId: "msa-bulk-v1",
    },
  });
  const { send } = await sends.createSend(bigVersion.id, {
    email: "bulky@acme.example.test",
    legalName: "Bulky Co LLC",
  }, "operator");
  const declined = await evidence.declineSend(send.token, {
    reason: "Too long to read",
    ip: "203.0.113.91",
    userAgent: null,
  });
  assert.ok(declined.ok, "the refusal lands regardless of the body's size");

  const event = evidence.firstDeclineOf((await sends.sendById(send.id))!);
  const meta = JSON.parse(event!.metaJson) as Record<string, unknown>;
  assert.equal(meta.bodyMarkdown, undefined, "the text is not inlined on the event");
  assert.equal(typeof meta.bodyHash, "string", "but its hash is");
  assert.equal(evidence.frozenBodyFrom(event!.metaJson), null, "so there is no body to show");
  assert.equal(evidence.frozenHashFrom(event!.metaJson), meta.bodyHash, "and the hash is readable");

  // Nothing changed between the decline and now, so the re-render must hash
  // to the recorded value — which is what makes the hash worth keeping.
  const text = await pdfTextFor(send.id);
  assert.match(text, /RE-RENDERED, not frozen/);
  assert.ok(carries(text, `recorded at the time (${meta.bodyHash as string})`));
  assert.match(text, /matches it exactly/);
  assert.ok(carries(text, "Outcome Declined"));
  assert.ok(carries(text, "203.0.113.91"));

  // The JSON export reads the hash on its own, so an over-size freeze does
  // not read there as no freeze at all.
  const res = await getJson(send.id, cookie);
  assert.equal(res.status, 200);
  const blob = JSON.parse(await res.text()) as Record<string, unknown>;
  assert.equal(blob.bodyMarkdown, null);
  assert.equal(blob.bodyHash, meta.bodyHash);
});

// ── Accept after decline, and decline after accept ──────────────────────────

test("an accept after a decline keeps both acts, and the PDF shows both", async () => {
  const { send } = await sends.createSend(versionId, {
    email: "changed-mind@acme.example.test",
    fullName: "Casey Mind",
  }, "operator");
  const declined = await evidence.declineSend(send.token, {
    reason: "Need to think",
    ip: "203.0.113.31",
    userAgent: "ua-decline",
  });
  assert.ok(declined.ok);
  const accepted = await evidence.acceptSend(send.token, {
    acceptorName: "Casey Mind",
    ip: "203.0.113.32",
    userAgent: "ua-accept",
  });
  assert.ok(accepted.ok);

  const after = (await sends.sendById(send.id))!;
  assert.equal(after.status, "accepted", "accepted outranks declined");
  const outcomes = lifecycle.outcomeEntries(lifecycle.firstEventTimes(after.events));
  assert.deepEqual(
    outcomes.map((o) => o.label),
    ["Declined", "Accepted"],
    "Outcome keeps the decline — the report must not look like it vanished",
  );

  // The export is the acceptance, since that is what is in force...
  const exported = await evidence.sendEvidenceExport(send.id);
  assert.equal(exported!.outcome, "accepted");
  // ...and the PDF still carries the decline in its log.
  const text = await pdfTextFor(send.id);
  assert.ok(carries(text, "Outcome Accepted"));
  assert.match(text, /declined/, "the earlier refusal is still in the event log");
  assert.ok(carries(text, "203.0.113.31"), "including the IP it was declined from");
  assert.ok(carries(text, "203.0.113.32"));
});

test("a decline after an accept is refused and appends nothing", async () => {
  const send = (await sends.sendById(aliceSendId))!;
  const beforeCount = send.events.filter((e) => e.type === "declined").length;
  assert.equal(beforeCount, 0);

  const late = await evidence.declineSend(send.token, {
    reason: "too late",
    ip: "203.0.113.99",
    userAgent: "ua",
  });
  assert.equal(late.ok, false);
  assert.match(late.ok === false ? late.error : "", /already been accepted/);

  const after = (await sends.sendById(aliceSendId))!;
  assert.equal(after.events.filter((e) => e.type === "declined").length, 0, "no event written");
  assert.equal(after.status, "accepted");
  // And the refusal left no trace in the evidence either.
  const text = await pdfTextFor(aliceSendId);
  assert.ok(!carries(text, "203.0.113.99"));
  assert.ok(!carries(text, "too late"));
});

// ── The routes themselves ───────────────────────────────────────────────────

test("both evidence downloads are operator-gated, and refuse as data not a screen", async () => {
  for (const res of [await getPdf(aliceSendId), await getJson(aliceSendId)]) {
    assert.equal(res.status, 401, "a download with no session is a 401, never a 303 to a form");
  }
});

test("a send with no outcome, and a bad id, answer one identical 404", async () => {
  const { send } = await sends.createSend(versionId, { email: "inflight@acme.example.test" }, "operator");
  const open = await getPdf(send.id, cookie);
  assert.equal(open.status, 404);
  const openJson = await getJson(send.id, cookie);
  assert.equal(openJson.status, 404);

  // Same body for "nothing decided" and "no such send", so the response
  // cannot be used to enumerate which ids exist.
  const missing = await getPdf(999_999, cookie);
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), await open.text());
  assert.equal(await (await getJson(999_999, cookie)).text(), await openJson.text());

  for (const bad of ["0", "-1", "abc"]) {
    const res = await pdfRoute.GET(new Request(`${BASE}/sends/${bad}/evidence/pdf`, { headers: { cookie } }), {
      params: Promise.resolve({ id: bad }),
    });
    assert.equal(res.status, 404, `id ${bad}`);
  }
});

test("the PDF filename names the outcome and never the token", async () => {
  for (const [id, outcome] of [
    [aliceSendId, "accepted"],
    [brunoSendId, "declined"],
  ] as const) {
    const res = await getPdf(id, cookie);
    const disposition = res.headers.get("content-disposition") ?? "";
    assert.equal(disposition, `attachment; filename="standard-msa-evidence-${id}-${outcome}.pdf"`);
    const send = await sends.sendById(id);
    assert.ok(!disposition.includes(send!.token));
  }
});
