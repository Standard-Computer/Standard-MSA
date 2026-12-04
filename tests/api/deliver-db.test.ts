// SHA-5959 / GH #51 §3: POST /api/v1/sends/{id}/deliver, against a real
// database and the real route handler.
//
// The endpoint exists for `POST /sends` with `"deliver": false` — the
// integration created the send and its unique URL, chose not to let this app
// mail it, and now wants it mailed. #51's bar for it is short and specific:
// the SAME eligibility rules as the operator's bulk "Send now", from the same
// module, with the same `delivery` object `POST /sends` returns, a skip as a
// defined response rather than a 500, and idempotency.
//
// So the matrix below is not a new matrix. Its job is to prove that THIS door
// gives the same answers as the module the operator's screen goes through,
// and the fifth test does it by discrimination: every state is also asked of
// `recheckSendNow` directly, and the two have to agree. A copy of the rules
// in the route would pass each individual case and fail that one.
//
// Delivery goes to an in-process SMTP sink on loopback (the one in
// tests/email/smtp-live.test.ts, trimmed), so "it was mailed" is a real
// provider round trip and nothing can leave the box.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createServer, type Server, type Socket } from "node:net";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5959-deliver-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.test";
process.env.EMAIL_PROVIDER = "smtp";
process.env.EMAIL_FROM = "msa@example.test";
process.env.SMTP_HOST = "127.0.0.1";
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

/** Enough RFC 5321 to accept one message, on a loopback port. */
function startSmtpSink(): Promise<{ port: number; close: () => Promise<void> }> {
  const server: Server = createServer((socket: Socket) => {
    let inData = false;
    let buffer = "";
    socket.write("220 sink.local ESMTP test\r\n");
    socket.on("error", () => {});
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
          }
          continue;
        }
        const verb = line.split(" ")[0].toUpperCase();
        if (verb === "EHLO" || verb === "HELO") socket.write("250-sink.local\r\n250 8BITMIME\r\n");
        else if (verb === "DATA") {
          inData = true;
          socket.write("354 go ahead\r\n");
        } else if (verb === "QUIT") {
          socket.write("221 bye\r\n");
          socket.end();
        } else socket.write("250 OK\r\n");
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        port: typeof address === "object" && address ? address.port : 0,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

let sink: { port: number; close: () => Promise<void> };
let prisma: typeof import("../../src/lib/db").prisma;
let keys: typeof import("../../src/lib/api/keys");
let sends: typeof import("../../src/lib/sends/sends");
let sendNow: typeof import("../../src/lib/sends/sendNow");
let sendsRoute: typeof import("../../src/app/api/v1/sends/route");
let deliverRoute: typeof import("../../src/app/api/v1/sends/[id]/deliver/route");

let apiKey = "";
let msaVersionId = 0;
let addendumDocId = 0;
let addendumVersionId = 0;

const BASE = "https://msa.example.test/api/v1";

function request(
  method: string,
  path: string,
  options: { body?: unknown; key?: string | null; headers?: Record<string, string> } = {},
): Request {
  const headers: Record<string, string> = { ...options.headers };
  const key = options.key === undefined ? apiKey : options.key;
  if (key) headers.authorization = `Bearer ${key}`;
  return new Request(`${BASE}${path}`, {
    method,
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
}

const routeParams = (p: Record<string, string>) => ({ params: Promise.resolve(p) });

type DeliverBody = {
  id: number;
  status: string;
  documentUrl: string;
  delivery: { attempted: boolean; ok: boolean; error: string | null };
  skipped: { code: string; label: string; title: string } | null;
  error?: { code: string; message: string };
};

async function deliver(
  id: number | string,
  options: { key?: string | null; headers?: Record<string, string> } = {},
): Promise<{ status: number; body: DeliverBody }> {
  const res = await deliverRoute.POST(
    request("POST", `/sends/${id}/deliver`, options),
    routeParams({ id: String(id) }),
  );
  return { status: res.status, body: (await res.json()) as DeliverBody };
}

before(async () => {
  sink = await startSmtpSink();
  process.env.SMTP_PORT = String(sink.port);
  prisma = (await import("../../src/lib/db")).prisma;
  keys = await import("../../src/lib/api/keys");
  sends = await import("../../src/lib/sends/sends");
  sendNow = await import("../../src/lib/sends/sendNow");
  sendsRoute = await import("../../src/app/api/v1/sends/route");
  deliverRoute = await import("../../src/app/api/v1/sends/[id]/deliver/route");
  apiKey = (await keys.createApiKey("deliver e2e", [])).plaintext;
});

beforeEach(async () => {
  await prisma.emailDeliveryEvent.deleteMany();
  await prisma.emailOutbound.deleteMany();
  await prisma.acceptanceRecord.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
  await prisma.apiIdempotencyKey.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();
  await prisma.mspIdentity.deleteMany();

  await prisma.mspIdentity.create({ data: { name: "Standard Computer" } });
  const msa = await prisma.legalDocument.create({
    data: {
      slug: "msa",
      title: "Managed Services Agreement",
      kind: "msa",
      versions: {
        create: {
          version: 1,
          bodyMarkdown: "## 1. Parties\n\nBetween {{msp_name}} and {{client_name}}.",
          publishedAt: new Date("2026-11-01T00:00:00Z"),
          publicId: "msa-v1-20261101",
        },
      },
    },
    include: { versions: true },
  });
  msaVersionId = msa.versions[0].id;

  const addendum = await prisma.legalDocument.create({
    data: {
      slug: "security-addendum",
      title: "Security Addendum",
      kind: "addendum",
      versions: {
        create: {
          version: 1,
          bodyMarkdown: "## 1. Scope\n\nSecurity obligations apply.",
          publishedAt: new Date("2026-11-02T00:00:00Z"),
          publicId: "security-addendum-v1-20261102",
        },
      },
    },
    include: { versions: true },
  });
  addendumDocId = addendum.id;
  addendumVersionId = addendum.versions[0].id;
});

after(async () => {
  await prisma.$disconnect();
  await sink.close();
  rmSync(dbDir, { recursive: true, force: true });
});

async function seed(email: string, versionId?: number) {
  const { send } = await sends.createSend(
    versionId ?? msaVersionId,
    { email, fullName: "Dana Reyes" },
    "api",
  );
  return send;
}

const outboundCount = () => prisma.emailOutbound.count({ where: { kind: "send" } });

// ── The call it exists for ──────────────────────────────────────────────────

test("a send created with deliver:false can be delivered later", async () => {
  // #51 §3's whole purpose, driven through both routes the way an
  // integration would: create without mail, then mail.
  const created = await sendsRoute.POST(
    request("POST", "/sends", { body: { email: "dana@example.test", deliver: false } }),
  );
  assert.equal(created.status, 201);
  const createdBody = (await created.json()) as DeliverBody;
  assert.deepEqual(createdBody.delivery, { attempted: false, ok: false, error: null });
  assert.equal(await outboundCount(), 0, "deliver:false mailed something");

  const { status, body } = await deliver(createdBody.id);
  assert.equal(status, 200);
  assert.deepEqual(body.delivery, { attempted: true, ok: true, error: null });
  assert.equal(body.skipped, null);
  assert.equal(await outboundCount(), 1, "deliver mailed nothing");

  // The send's own trail moved the way a screen-driven send does: through the
  // projection, not through a writer of this route's own.
  assert.equal(await prisma.sendEvent.count({ where: { sendId: body.id, type: "sent" } }), 1);
  assert.equal(body.status, "sent");
});

test("the response is the same shape POST /sends answers with, plus `skipped`", async () => {
  // #51 §3: "it returns the same `delivery` object POST /api/v1/sends
  // returns — same shape, not a new one." Compared field for field against a
  // real create rather than against a hand-written list.
  const created = await sendsRoute.POST(
    request("POST", "/sends", { body: { email: "shape@example.test", deliver: false } }),
  );
  const createdBody = (await created.json()) as Record<string, unknown>;
  const { body } = await deliver((createdBody as unknown as DeliverBody).id);
  const delivered = body as unknown as Record<string, unknown>;

  assert.deepEqual(
    Object.keys(createdBody.delivery as object).sort(),
    Object.keys(delivered.delivery as object).sort(),
  );
  assert.deepEqual(
    Object.keys(delivered).filter((k) => !(k in createdBody)),
    ["skipped"],
    "deliver answers with fields POST /sends does not",
  );
  assert.deepEqual(
    Object.keys(createdBody).filter((k) => !(k in delivered)),
    [],
    "deliver dropped a field POST /sends promises",
  );
});

// ── The eligibility matrix, and that it IS Part A's ─────────────────────────

test("an already-sent send is a 200 skip, not an error and not a second email", async () => {
  // The most common case in practice: an at-least-once integration retrying
  // its own queue. Turning the SAFE outcome into an error status would make
  // the right behaviour look like a failure.
  const send = await seed("twice@example.test");
  const first = await deliver(send.id);
  assert.equal(first.body.delivery.ok, true);

  const second = await deliver(send.id);
  assert.equal(second.status, 200, "a skip must not be an error status");
  assert.equal(second.body.delivery.attempted, false);
  assert.equal(second.body.delivery.ok, false);
  assert.equal(second.body.skipped?.code, "alreadySent");
  // `delivery.error` carries the reason too, so a caller that only reads the
  // field it already knows from POST /sends still learns why.
  assert.equal(second.body.delivery.error, second.body.skipped?.title);
  assert.equal(await outboundCount(), 1, "the retry mailed a second copy");
});

test("a signed send is skipped with its own reason", async () => {
  const send = await seed("signed@example.test");
  await prisma.acceptanceRecord.create({
    data: { sendId: send.id, acceptedAt: new Date(), acceptorName: "Dana Reyes" },
  });
  const { status, body } = await deliver(send.id);
  assert.equal(status, 200);
  assert.equal(body.skipped?.code, "signed");
  assert.match(body.skipped!.title, /already executed/);
  assert.equal(await outboundCount(), 0);
});

test("a superseded send is skipped with its own reason", async () => {
  const send = await seed("voided@example.test", addendumVersionId);
  await prisma.legalDocument.update({
    where: { id: addendumDocId },
    data: { retiredAt: new Date("2026-11-25T00:00:00Z") },
  });
  const { body } = await deliver(send.id);
  assert.equal(body.skipped?.code, "superseded");
  assert.equal(await outboundCount(), 0);
});

test("a send with an in-flight attempt is skipped as inFlight, not alreadySent", async () => {
  // The double-submit guard, and the distinction Part A draws on purpose:
  // "the recipient has it" and "a copy is on its way" are different next
  // actions for the caller.
  const send = await seed("queued@example.test");
  await prisma.emailOutbound.create({
    data: {
      toAddress: "queued@example.test",
      subject: "Please sign",
      bodyText: "x",
      kind: "send",
      refJson: JSON.stringify({ sendId: send.id }),
      status: "queued",
    },
  });
  const { body } = await deliver(send.id);
  assert.equal(body.skipped?.code, "inFlight");
  assert.equal(await outboundCount(), 1, "a second copy was mailed over an in-flight one");
});

test("FAILED, NEVER SENT is eligible — the row this endpoint most exists for", async () => {
  // Part A's headline case. A send whose only attempt was rejected reads
  // "Delivery failed" in the operator's column and must still be mailable;
  // keying eligibility off that column would have skipped it.
  const send = await seed("retry@example.test");
  await prisma.emailOutbound.create({
    data: {
      toAddress: "retry@example.test",
      subject: "Please sign",
      bodyText: "x",
      kind: "send",
      refJson: JSON.stringify({ sendId: send.id }),
      status: "failed",
      lastError: "mailbox full",
    },
  });
  const { body } = await deliver(send.id);
  assert.equal(body.skipped, null, "a failed-never-sent send was skipped");
  assert.equal(body.delivery.ok, true);
});

test("a DELIVERED-but-unprojected outbound row claims the send", async () => {
  // SHA-5956's state, through this door: `status: "sent"` with no `sent`
  // event on the trail is durable, and reading only the trail there re-mails
  // a customer.
  const send = await seed("unprojected@example.test");
  await prisma.emailOutbound.create({
    data: {
      toAddress: "unprojected@example.test",
      subject: "Please sign",
      bodyText: "x",
      kind: "send",
      refJson: JSON.stringify({ sendId: send.id }),
      status: "sent",
    },
  });
  assert.equal(await prisma.sendEvent.count({ where: { sendId: send.id, type: "sent" } }), 0);
  const { body } = await deliver(send.id);
  assert.equal(body.skipped?.code, "alreadySent", "an unprojected delivery did not claim it");
});

test("the route's verdict IS recheckSendNow's, state for state", async () => {
  // THE discrimination test. Every case above passes just as well against a
  // route that restated the rules — this one does not: it asks the module
  // directly for the same send and requires the same answer, so a divergence
  // reds here even when both halves are individually plausible.
  const cases: { label: string; prepare: () => Promise<number> }[] = [
    {
      label: "eligible",
      prepare: async () => (await seed("m1@example.test")).id,
    },
    {
      label: "signed",
      prepare: async () => {
        const send = await seed("m2@example.test");
        await prisma.acceptanceRecord.create({
          data: { sendId: send.id, acceptedAt: new Date(), acceptorName: "D" },
        });
        return send.id;
      },
    },
    {
      label: "inFlight",
      prepare: async () => {
        const send = await seed("m3@example.test");
        await prisma.emailOutbound.create({
          data: {
            toAddress: "m3@example.test",
            subject: "x",
            bodyText: "x",
            kind: "send",
            refJson: JSON.stringify({ sendId: send.id }),
            status: "sending",
          },
        });
        return send.id;
      },
    },
    {
      label: "alreadySent",
      prepare: async () => {
        const send = await seed("m4@example.test");
        await sends.appendSendEvent(send.id, { type: "sent" });
        return send.id;
      },
    },
  ];

  for (const { label, prepare } of cases) {
    const id = await prepare();
    const full = await sends.sendById(id);
    assert.ok(full);
    // Asked of the module FIRST, so the route cannot have changed the state
    // the comparison is made against.
    const expected = await sendNow.recheckSendNow(full);
    const { body } = await deliver(id);
    assert.deepEqual(
      body.skipped,
      expected,
      `${label}: the route and recheckSendNow disagree`,
    );
  }
});

// ── Auth, scopes, idempotency, refusals ─────────────────────────────────────

test("the endpoint needs a key, and needs sends:write specifically", async () => {
  const send = await seed("scope@example.test");

  const anonymous = await deliver(send.id, { key: null });
  assert.equal(anonymous.status, 401);
  assert.equal(anonymous.body.error?.code, "unauthorized");

  // `sends:read` is the near miss: a key that can list and poll sends must
  // not be able to mail one.
  const readOnly = await keys.createApiKey("sends read only", ["sends:read"]);
  const denied = await deliver(send.id, { key: readOnly.plaintext });
  assert.equal(denied.status, 403);
  assert.equal(denied.body.error?.code, "forbidden");
  assert.match(denied.body.error!.message, /sends:write/);
  assert.equal(await outboundCount(), 0, "a key without the scope mailed something");

  // And a key that HAS it works, so the refusal is about the scope.
  const allowed = await keys.createApiKey("sends write", ["sends:write"]);
  const ok = await deliver(send.id, { key: allowed.plaintext });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.delivery.ok, true);
});

test("the same Idempotency-Key replays the first response instead of mailing twice", async () => {
  const send = await seed("idem@example.test");
  const headers = { "idempotency-key": "deliver-once-0001" };

  const first = await deliver(send.id, { headers });
  assert.equal(first.status, 200);
  assert.equal(first.body.delivery.ok, true);
  assert.equal(await outboundCount(), 1);

  const replay = await deliver(send.id, { headers });
  assert.equal(replay.status, 200);
  // The REPLAYED body, which still says it was delivered — not the
  // `alreadySent` skip a fresh call would now produce. That is the
  // distinction between a replay and a re-run.
  assert.deepEqual(replay.body.delivery, first.body.delivery);
  assert.equal(replay.body.skipped, null);
  assert.equal(await outboundCount(), 1, "the replay mailed a second copy");

  // Without the header, the same call is a fresh run — and the eligibility
  // rules make it safe anyway, which is the guarantee that holds for a caller
  // whose retry logic we cannot see.
  const fresh = await deliver(send.id);
  assert.equal(fresh.body.skipped?.code, "alreadySent");
  assert.equal(await outboundCount(), 1);
});

test("an unknown or unusable send id is a 404, through the shared helper", async () => {
  // `intPathParam`'s stated convention — "an id that cannot exist is
  // indistinguishable from one that does not" — so a malformed segment is a
  // 404 here and not a 422, exactly as it is on GET /sends/{id}. Asserted
  // rather than assumed, because this endpoint MAILS and a reader checking it
  // deserves to see which answer it gives.
  const missing = await deliver(999999);
  assert.equal(missing.status, 404);
  assert.equal(missing.body.error?.code, "not_found");

  for (const id of ["abc", "0", "-1", "1.5"]) {
    const bad = await deliver(id);
    assert.equal(bad.status, 404, `${id} should be a 404`);
    assert.equal(bad.body.error?.code, "not_found");
  }
  assert.equal(await outboundCount(), 0);
});

test("a send with an unusable address is skipped, not attempted", async () => {
  // Rule 4. The address can only get into this state by a route that
  // validated differently, so it is written directly — which is also the
  // honest fixture for "a row that predates the validation".
  const send = await seed("noaddress@example.test");
  await prisma.recipient.update({
    where: { id: send.recipientId },
    data: { email: "not-an-address" },
  });
  const { body } = await deliver(send.id);
  assert.equal(body.skipped?.code, "noAddress");
  assert.equal(await outboundCount(), 0);
});

test("every skip code the endpoint can answer with is a published one", async () => {
  // The route hands `BulkSkipReason` straight out, and `SendSkipSchema`
  // publishes `BULK_SKIP_CODES` as the enum — so this asserts the two are
  // the same list rather than two lists that happen to agree today.
  const { BULK_SKIP_CODES } = await import("../../src/lib/sends/selectionForm");
  const { SendSkipSchema } = await import("../../src/lib/api/schemas");
  for (const code of BULK_SKIP_CODES) {
    assert.equal(
      SendSkipSchema.safeParse({ code, label: "l", title: "t" }).success,
      true,
      `${code} is a skip the route can answer with and the schema rejects`,
    );
  }
  assert.equal(SendSkipSchema.safeParse({ code: "invented", label: "l", title: "t" }).success, false);
});
