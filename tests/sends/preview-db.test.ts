// SHA-5908 / GH #50 §4: the operator's read-only preview of a recipient's
// copy — against a real database.
//
// Sean: "There should be a preview send." #50 splits that in two and gives
// this half one hard requirement: "operator-gated, NO EVENTS RECORDED, no
// accept panel". The email test send is #51.
//
// "No events recorded" is the whole file, and it is tested the only way worth
// testing: by DISCRIMINATION, against the two neighbouring screens that do
// record. The recipient's own /msa/[token] page mounts the read timer that
// appends `viewed` (src/app/api/sends/view/route.ts), and /sends/[id] runs
// `projectDeliverySignals` on every render, which APPENDS projected events.
// So a preview that merely "looks read-only" is not enough: the assertions
// below give a send an unprojected `opened` signal, render the preview, and
// require the trail to be byte-for-byte what it was — then render
// /sends/[id] over the same fixture and require that one to project it. A
// test that only ever showed the preview writing nothing would pass just as
// well if the projection had been removed from both.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5908-preview-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
delete process.env.EMAIL_PROVIDER;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const req = createRequire(join(process.cwd(), "package.json"));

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

aliasModule("next/link", {
  __esModule: true,
  default: function Link(props: Record<string, unknown>) {
    return { type: "a", props };
  },
});

let prisma: typeof import("../../src/lib/db").prisma;
let sends: typeof import("../../src/lib/sends/sends");
let acceptPanel: typeof import("../../src/components/sends/AcceptPanel");
let previewPage: typeof import("../../src/app/sends/[id]/preview/page");
let detailPage: typeof import("../../src/app/sends/[id]/page");
let recipientPage: typeof import("../../src/app/msa/[token]/page");

let msaVersionId = 0;
let addendumVersionId = 0;
let addendumDocId = 0;

type Element = { type: unknown; props: Record<string, unknown> };

/** Every element and all the text, without invoking function components. */
function collect(node: unknown): { elements: Element[]; text: string; html: string } {
  const elements: Element[] = [];
  const texts: string[] = [];
  const htmls: string[] = [];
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
    if (typeof n !== "object" || seen.has(n)) return;
    seen.add(n);
    const el = n as { type?: unknown; props?: Record<string, unknown> };
    const props = el.props ?? {};
    elements.push({ type: el.type, props });
    // The agreement body is injected as HTML, so it is not in `children` and
    // would otherwise be invisible to a text assertion.
    const raw = props.dangerouslySetInnerHTML;
    if (raw !== null && typeof raw === "object" && "__html" in raw) {
      htmls.push(String((raw as { __html: unknown }).__html));
    }
    walk(props.children);
  };
  walk(node);
  return {
    elements,
    text: texts.join(" ").replace(/\s+/g, " "),
    html: htmls.join("\n"),
  };
}

const renderPreview = async (id: number | string) =>
  collect(await previewPage.default({ params: Promise.resolve({ id: String(id) }) }));

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  acceptPanel = await import("../../src/components/sends/AcceptPanel");
  previewPage = await import("../../src/app/sends/[id]/preview/page");
  detailPage = await import("../../src/app/sends/[id]/page");
  recipientPage = await import("../../src/app/msa/[token]/page");

  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  await prisma.emailDeliveryEvent.deleteMany();
  await prisma.emailOutbound.deleteMany();
  await prisma.acceptanceRecord.deleteMany();
  await prisma.sendEvent.deleteMany();
  await prisma.send.deleteMany();
  await prisma.recipient.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();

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
  rmSync(dbDir, { recursive: true, force: true });
});

async function seed(
  email: string,
  options: { versionId?: number; events?: string[]; accepted?: boolean } = {},
) {
  const { send } = await sends.createSend(
    options.versionId ?? msaVersionId,
    { email, fullName: "Dana Reyes", companyName: "Acme Robotics" },
    "operator",
  );
  for (const type of options.events ?? []) {
    await sends.appendSendEvent(send.id, { type: type as "sent" });
  }
  if (options.accepted) {
    await prisma.acceptanceRecord.create({
      data: {
        sendId: send.id,
        acceptedAt: new Date("2026-11-20T12:00:00Z"),
        acceptorName: "Dana Reyes",
      },
    });
  }
  return send.id;
}

/** Everything about a send that a write would change. */
async function trailOf(id: number) {
  const send = await prisma.send.findUniqueOrThrow({
    where: { id },
    select: { status: true, sentAt: true, acceptedAt: true },
  });
  const events = await prisma.sendEvent.findMany({
    where: { sendId: id },
    orderBy: { id: "asc" },
    select: { id: true, type: true, occurredAt: true },
  });
  const acceptances = await prisma.acceptanceRecord.count({ where: { sendId: id } });
  return { send, events, acceptances };
}

/** An `opened` signal sitting in EmailDeliveryEvent, not yet on the trail. */
async function unprojectedOpen(id: number, email: string): Promise<void> {
  const outbound = await prisma.emailOutbound.create({
    data: {
      toAddress: email,
      subject: "Please sign your MSA",
      bodyText: "Your agreement is ready.",
      kind: "send",
      refJson: JSON.stringify({ sendId: id }),
      status: "sent",
    },
  });
  await prisma.emailDeliveryEvent.create({
    data: { outboundId: outbound.id, type: "opened", source: "pixel" },
  });
}

const openCount = (id: number) =>
  prisma.sendEvent.count({ where: { sendId: id, type: "opened" } });

// ── The requirement ─────────────────────────────────────────────────────────

test("rendering the preview records NOTHING against the send", async () => {
  const id = await seed("dana@example.test", { events: ["sent"] });
  const before_ = await trailOf(id);

  await renderPreview(id);
  await renderPreview(id); // twice: an idempotent write is still a write

  assert.deepEqual(await trailOf(id), before_, "the preview wrote to the send");
});

test("the preview does not project an email signal, and /sends/[id] does", async () => {
  // The discriminating pair. `projectDeliverySignals` is idempotent, which is
  // why the detail page can afford to run it on every render — but it APPENDS
  // an `opened` event, and `opened` is what the "Not opened" chip reads. An
  // operator checking what was sent must not move the row they were looking
  // at out of the filter they found it under.
  const email = "unprojected@example.test";
  const id = await seed(email, { events: ["sent"] });
  await unprojectedOpen(id, email);
  assert.equal(await openCount(id), 0, "the fixture must start unprojected");

  await renderPreview(id);
  assert.equal(await openCount(id), 0, "the preview projected a delivery signal");

  // Non-vacuity: the very same fixture, through the screen that DOES project.
  // Without this, deleting the projection from /sends/[id] would leave the
  // assertion above green while proving nothing about the preview.
  await detailPage.default({
    params: Promise.resolve({ id: String(id) }),
    searchParams: Promise.resolve({}),
  });
  assert.equal(await openCount(id), 1, "/sends/[id] still projects, so the test discriminates");
});

test("the preview mounts no accept panel, and the recipient's own page does", async () => {
  // The other half of "read-only". <AcceptPanel> is both the accept/decline
  // form AND the read timer that POSTs to /api/sends/view, so its absence is
  // what makes "no events recorded" structural rather than a promise.
  const id = await seed("dana@example.test", { events: ["sent"] });
  const preview = await renderPreview(id);
  assert.ok(
    !preview.elements.some((el) => el.type === acceptPanel.AcceptPanel),
    "the preview must not render the accept panel",
  );

  // Non-vacuity, again by comparison: the recipient's own page over the same
  // send DOES render it, so "no AcceptPanel element" is a fact about this
  // screen and not about how the tree is walked.
  const send = await prisma.send.findUniqueOrThrow({ where: { id } });
  const recipient = collect(
    await recipientPage.default({
      params: Promise.resolve({ token: send.token }),
      searchParams: Promise.resolve({}),
    }),
  );
  assert.ok(
    recipient.elements.some((el) => el.type === acceptPanel.AcceptPanel),
    "the recipient's page still offers the accept panel",
  );
});

// ── What it shows ───────────────────────────────────────────────────────────

test("the preview is the recipient's rendered copy, with the frozen merge variables", async () => {
  const id = await seed("dana@example.test", { events: ["sent"] });
  const { text, html } = await renderPreview(id);

  assert.match(text, /Managed Services Agreement/);
  assert.match(text, /prepared for Dana Reyes/);
  // The agreement body itself, MERGED. `{{client_name}}` resolves through
  // recipientMergeVars to the person's name, from the variables frozen onto
  // the send at creation — so this is the copy that was sent, not a fresh
  // merge of whatever the recipient record holds today.
  assert.match(html, /Between .* and Dana Reyes/);
  assert.ok(!html.includes("{{client_name}}"), "the body is merged, not the template");
});

test("the preview says what it is: read-only, recorded nothing, notified nobody", async () => {
  // An operator who mistakes this for the recipient's live link will forward
  // it, and this screen is behind requireOperator() — so the recipient would
  // get a page they cannot open. Saying so is the feature.
  const id = await seed("dana@example.test");
  const { text } = await renderPreview(id);
  assert.match(text, /Operator preview/);
  assert.match(text, /read-only/);
  assert.match(text, /Nothing on this page is recorded against the send/);
  assert.match(text, /The recipient is not notified/);
});

test("the preview links back to the list and to the send's own trail", async () => {
  const id = await seed("dana@example.test");
  const { elements } = await renderPreview(id);
  const hrefs = elements
    .map((el) => el.props.href)
    .filter((href): href is string => typeof href === "string");
  assert.ok(hrefs.includes("/sends"));
  assert.ok(hrefs.includes(`/sends/${id}`));
});

test("a superseded send previews with its dead-link notice and still shows the text", async () => {
  // #45's rule, from the operator's side: the link is void, the agreement is
  // still readable, and the preview has to show both — otherwise an operator
  // cannot see what a recipient with a stale link is looking at.
  const id = await seed("voided@example.test", { versionId: addendumVersionId });
  await prisma.legalDocument.update({
    where: { id: addendumDocId },
    data: { retiredAt: new Date("2026-11-25T00:00:00Z") },
  });
  const { text, html } = await renderPreview(id);
  assert.match(text, /no longer valid/);
  assert.match(html, /Security obligations apply/, "the superseded text is still readable");
});

test("an accepted send previews with its acceptance notice", async () => {
  const id = await seed("signed@example.test", { events: ["sent", "accepted"], accepted: true });
  const { text } = await renderPreview(id);
  assert.match(text, /Accepted on 2026-11-20 12:00:00 UTC by Dana Reyes/);
  assert.match(text, /no accept panel/);
});

// ── Refusals ────────────────────────────────────────────────────────────────

test("a non-numeric or unknown id is a 404, not a 500 and not a blank page", async () => {
  // The same stance as /sends/[id], and for the same reason: this screen
  // renders the agreement prepared for one named recipient.
  for (const id of ["abc", "0", "-1", "1.5", "999999"]) {
    await assert.rejects(
      async () => renderPreview(id),
      (error: unknown) => {
        // next/navigation's notFound() throws its own control-flow error.
        assert.match(String((error as Error).message ?? error), /NEXT_(HTTP_ERROR_FALLBACK|NOT_FOUND)/);
        return true;
      },
      `/sends/${id}/preview must 404`,
    );
  }
});

test("the preview is operator-gated: no session, no agreement text", async () => {
  const id = await seed("dana@example.test");
  const held = sessionCookie;
  sessionCookie = "";
  try {
    await assert.rejects(
      async () => renderPreview(id),
      (error: unknown) => {
        // requireOperator() redirects, which throws before anything renders.
        assert.match(String((error as Error).message ?? error), /NEXT_REDIRECT/);
        return true;
      },
      "an unauthenticated preview must redirect, not render",
    );
  } finally {
    sessionCookie = held;
  }
});
