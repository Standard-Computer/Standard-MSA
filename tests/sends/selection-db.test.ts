// SHA-5908 / GH #50 §2: selection on the left, and the gate that makes
// "select all that match" safe — against a real database.
//
// Sean: "give the option to click multiple or all then perform a bulk action
// such as 'Send Now'". This file is about the SECOND half of that sentence
// being safe, because the first half is just checkboxes.
//
// THE POINT OF THIS FILE is the re-evaluation. "Select all 214 that match
// this filter" carries the FILTER and the count the operator was shown — not
// 214 ids, which were never rendered — so the server re-runs the filter when
// the action does and refuses if the number has moved. The refusal is tested
// in both directions (a row added and a row removed) and asserted to leave
// the selection unresolved, because #51 puts "Send now" behind this gate and
// an email to a customer is not recoverable.
//
// The rest is what #50's acceptance names for this part:
//   - a11y labels on the checkbox column, and `aria-current` on the chips
//   - a superseded or already-signed send is SELECTABLE, with its reason chip
//   - the form carries the filter rather than the page
//   - the screen says that changing a filter clears the selection
//
// The screen assertions walk the element tree a server component returns, the
// same stance as tests/sends/list-filters-db.test.ts — and the same reason the
// /sends markup is written inline in the page rather than extracted into
// components.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5908-selection-"));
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

// The same three aliases tests/sends/list-filters-db.test.ts uses, for the
// same reasons: next/navigation resolved to its react-server build, the
// cookie transport a test process has no request scope for, and a next/link
// stand-in that is never invoked. Every decision requireOperator() makes
// still runs for real.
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
let filters: typeof import("../../src/lib/sends/filters");
let selection: typeof import("../../src/lib/sends/selection");
let selectionForm: typeof import("../../src/lib/sends/selectionForm");
let sendsPage: typeof import("../../src/app/sends/page");
let emailsPage: typeof import("../../src/app/sends/emails/page");

let msaVersionId = 0;
let addendumVersionId = 0;
let addendumDocId = 0;

// ── Walking a server component's output ─────────────────────────────────────

type Element = { type: unknown; props: Record<string, unknown> };

/**
 * Every element in the tree, with its props, plus all of its text.
 *
 * Richer than list-filters-db.test.ts's walkTree, which collects text and
 * hrefs: this file asserts on `aria-label`, `aria-current`, `name` and
 * `value`, which are exactly the things a checkbox column is made of.
 *
 * Function components are NOT invoked — the same stance, and the same reason
 * the markup stays inline in the page. `SelectionBar` therefore appears as
 * one childless element, which is all this file needs from it: everything it
 * enhances is rendered around it.
 */
function collect(node: unknown): { elements: Element[]; text: string } {
  const elements: Element[] = [];
  const texts: string[] = [];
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
    walk(props.children);
  };
  walk(node);
  return { elements, text: texts.join(" ").replace(/\s+/g, " ") };
}

const inputs = (elements: Element[], predicate: (props: Record<string, unknown>) => boolean) =>
  elements.filter((el) => el.type === "input" && predicate(el.props));

const renderList = async (query: Record<string, string | string[] | undefined> = {}) =>
  collect(await sendsPage.default({ searchParams: Promise.resolve(query) }));

const renderEmails = async (query: Record<string, string | string[] | undefined>) =>
  collect(await emailsPage.default({ searchParams: Promise.resolve(query) }));

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  sends = await import("../../src/lib/sends/sends");
  filters = await import("../../src/lib/sends/filters");
  selection = await import("../../src/lib/sends/selection");
  selectionForm = await import("../../src/lib/sends/selectionForm");
  sendsPage = await import("../../src/app/sends/page");
  emailsPage = await import("../../src/app/sends/emails/page");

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
          bodyMarkdown: "## 1. Scope\n\nSecurity obligations.",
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
): Promise<number> {
  const { send } = await sends.createSend(
    options.versionId ?? msaVersionId,
    { email },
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

// ── The checkbox column ─────────────────────────────────────────────────────

test("every row carries a selection checkbox, named and labelled for a screen reader", async () => {
  const ids = [
    await seed("first@example.test"),
    await seed("second@example.test"),
    await seed("third@example.test"),
  ];
  const { elements } = await renderList();

  const rowBoxes = inputs(
    elements,
    (p) => p.type === "checkbox" && p.name === selectionForm.SELECTED_ID_PARAM,
  );
  assert.equal(rowBoxes.length, ids.length, "one checkbox per row, no more and no fewer");
  assert.deepEqual(
    rowBoxes.map((box) => box.props.value).sort((a, b) => Number(a) - Number(b)),
    [...ids].sort((a, b) => a - b),
    "each checkbox carries its own send id",
  );
  // A bare checkbox in a table cell has no accessible name at all — the
  // column header is not one — so a screen-reader user hears "checkbox,
  // unchecked" fifty times. #50's acceptance names a11y labels; this is the
  // half that cannot be seen by looking at the screen.
  for (const box of rowBoxes) {
    assert.match(
      String(box.props["aria-label"]),
      /^Select the send to .+@example\.test$/,
      "a row checkbox names the recipient it selects",
    );
  }
});

test("the header checkbox takes the page, is labelled, and is not submitted", async () => {
  await seed("a@example.test");
  await seed("b@example.test");
  const { elements } = await renderList();

  const header = inputs(
    elements,
    (p) => p.type === "checkbox" && selectionForm.SELECT_PAGE_MARKER in p,
  );
  assert.equal(header.length, 1, "exactly one select-the-page checkbox");
  assert.equal(
    header[0].props["aria-label"],
    "Select all 2 sends on this page",
    "the header box says how many rows it takes",
  );
  // No `name`: "every row on this page" is what the row boxes say once it has
  // ticked them, so submitting it too would be a third thing /sends/emails
  // has to reconcile.
  assert.equal(header[0].props.name, undefined, "the header box is not part of the submission");
});

test("a superseded or already-signed send is SELECTABLE, with its skip reason on the row", async () => {
  // #50: those rows "CAN be selected but every bulk action must skip
  // [them] with a visible reason". Hiding them is what makes a selection
  // count stop matching the screen, and #45 already ruled a voided send
  // stays listed.
  const signed = await seed("signed@example.test", { events: ["sent"], accepted: true });
  const voided = await seed("voided@example.test", { versionId: addendumVersionId });
  await prisma.legalDocument.update({
    where: { id: addendumDocId },
    data: { retiredAt: new Date("2026-11-25T00:00:00Z") },
  });

  const { elements, text } = await renderList();
  const selectable = new Set(
    inputs(
      elements,
      (p) => p.type === "checkbox" && p.name === selectionForm.SELECTED_ID_PARAM,
    ).map((box) => Number(box.props.value)),
  );
  assert.ok(selectable.has(signed), "an already-signed send is still selectable");
  assert.ok(selectable.has(voided), "a superseded send is still selectable");

  // And the reason is ON THE ROW, in the words the selection module owns, so
  // the chip and whatever enforces the skip cannot disagree.
  assert.match(text, /Skipped: already signed/);
  assert.match(text, /Skipped: superseded/);
  // Still the #45 marker in the Version cell, which is a different fact: the
  // signature LINK is dead.
  assert.match(text, /Superseded/);
});

test("every row offers a read-only Preview link", async () => {
  const id = await seed("preview-me@example.test");
  const { elements } = await renderList();
  const hrefs = elements
    .map((el) => el.props.href)
    .filter((href): href is string => typeof href === "string");
  assert.ok(hrefs.includes(`/sends/${id}/preview`), "the row links to the operator preview");
  // And not to the recipient's own URL, which would record a `viewed` event
  // against their trail (see tests/sends/preview-db.test.ts).
  assert.ok(
    !hrefs.some((href) => href.startsWith("/msa/")),
    "the list never links an operator at the recipient's token URL",
  );
});

// ── The carried-forward a11y fix ────────────────────────────────────────────

test("the active chip is aria-current, and NO chip carries aria-pressed", async () => {
  // My round-1 review of #56: the chips are Links, so they have role=link,
  // and `aria-pressed` is undefined for that role — a screen reader is told
  // nothing by it, leaving the active chip indistinguishable from the rest.
  // `aria-current="true"` is the supported spelling.
  await seed("chips@example.test");
  const { elements } = await renderList({ notSigned: "true" });

  // Found by their tooltips, which are the chips' own published strings. Two
  // selectors that look obvious do not work here and both would pass
  // vacuously: a chip is a `next/link`, so its element type is the stubbed
  // component and NOT `"a"` (walkTree never invokes it), and the ACTIVE
  // chip's href is bare `/sends`, because clicking it turns the only filter
  // off — so an href-shaped selector would quietly exclude the one chip this
  // test is about. The `=== SEND_FILTERS.length` assertion is what keeps a
  // selector that finds nothing from reading as "no chip has aria-pressed".
  const tooltips = new Set(filters.SEND_FILTERS.map((filter) => filter.tooltip));
  const chips = elements.filter(
    (el) => typeof el.props.title === "string" && tooltips.has(el.props.title),
  );
  assert.equal(chips.length, filters.SEND_FILTERS.length, "every filter chip is rendered");
  for (const chip of chips) {
    assert.ok(!("aria-pressed" in chip.props), "aria-pressed is meaningless on a link");
  }
  const current = chips.filter((chip) => chip.props["aria-current"] === "true");
  assert.equal(current.length, 1, "exactly one chip is the view you are in");
  // The ACTIVE chip's href toggles the filter OFF, so it is the one whose
  // link no longer carries it — that is how we know aria-current landed on
  // the right chip rather than on whichever came first.
  assert.ok(!String(current[0].props.href).includes("notSigned=true"));
  // Omitted rather than "false" on the others: aria-current="false" is
  // announced as nothing, so the attribute's absence already means it.
  for (const chip of chips) {
    assert.notEqual(chip.props["aria-current"], "false");
  }
});

// ── What the form carries ───────────────────────────────────────────────────

test("the selection form submits the filter to /sends/emails, without the page", async () => {
  for (let i = 0; i < filters.SEND_PAGE_SIZE + 2; i += 1) {
    await seed(`bulk-${String(i).padStart(3, "0")}@example.test`);
  }
  const { elements } = await renderList({ notSigned: "true", q: "bulk-0", page: "2" });

  const forms = elements.filter(
    (el) => el.type === "form" && el.props.action === selectionForm.COPY_EMAILS_PATH,
  );
  assert.equal(forms.length, 1, "one selection form, submitting to the Copy emails screen");
  assert.equal(forms[0].props.method, "get", "a read is a GET");

  const hidden = new Map(
    inputs(elements, (p) => p.type === "hidden").map((el) => [el.props.name, el.props.value]),
  );
  assert.equal(hidden.get("notSigned"), "true", "the active chip travels with the selection");
  assert.equal(hidden.get("q"), "bulk-0", "and so does the search");
  // `page` is dropped on purpose: a selection spans every page of its filter,
  // and `?page=2` on an action that ignores it would be a misleading record
  // of what ran.
  assert.ok(!hidden.has("page"), "the page number is not part of a selection");
});

test("the select-all-matching box carries the count the operator was shown", async () => {
  const total = filters.SEND_PAGE_SIZE + 3;
  for (let i = 0; i < total; i += 1) {
    await seed(`many-${String(i).padStart(3, "0")}@example.test`);
  }
  const { elements, text } = await renderList();
  const all = inputs(
    elements,
    (p) => p.type === "checkbox" && p.name === selectionForm.SELECT_ALL_MATCHING_PARAM,
  );
  assert.equal(all.length, 1);
  assert.equal(all[0].props.value, total, "the VALUE is what the server re-evaluates against");
  // `includes`, not a built RegExp: the repo's security/detect-non-literal-regexp
  // rule is on, and the whole string is the assertion anyway.
  assert.ok(
    text.includes(`Select all ${total} sends that match this filter`),
    "the box's label names the count",
  );
  assert.match(text, /The count is re-checked when the action runs/);
});

test("the select-all-matching box is absent when one page already is everything", async () => {
  // Non-vacuity for the test above, and the right behaviour: offering "all 3
  // that match" next to 3 selected rows is noise.
  await seed("only@example.test");
  const { elements } = await renderList();
  assert.equal(
    inputs(elements, (p) => p.name === selectionForm.SELECT_ALL_MATCHING_PARAM).length,
    0,
  );
});

test("the screen says that changing a filter clears the selection", async () => {
  // #50: "Selection works without breaking when filters change (clear it,
  // and say so)." Every filter control here is a link or a GET submit, so the
  // clearing is structural — what had to be built is the sentence.
  await seed("clears@example.test");
  const { text } = await renderList();
  assert.match(text, /clears your selection/);
});

// ── THE GATE: re-evaluating "all that match" ────────────────────────────────

/** The query string a page of this filter would submit with the box ticked. */
function allMatchingParams(total: number, extra = ""): URLSearchParams {
  return new URLSearchParams(
    `${selectionForm.SELECT_ALL_MATCHING_PARAM}=${total}${extra === "" ? "" : `&${extra}`}`,
  );
}

test("select-all-matching resolves the whole filter when nothing has moved", async () => {
  await seed("one@example.test", { events: ["sent"] });
  await seed("two@example.test", { events: ["sent"] });
  await seed("signed@example.test", { events: ["sent"], accepted: true });

  const parsed = selection.parseSendSelection(allMatchingParams(2, "notSigned=true"));
  assert.ok(parsed.ok);
  const resolved = await selection.resolveSendSelection(parsed.selection, 100);
  assert.ok(resolved.ok, resolved.ok ? "" : resolved.error);
  assert.equal(resolved.mode, "matching");
  assert.deepEqual(
    resolved.sends.map((s) => s.email).sort(),
    ["one@example.test", "two@example.test"],
    "the filter, re-run — not the ids, which were never sent",
  );
  // The set is the filter's, which is what "carries the filter" means: the
  // signed send is outside `notSigned` and is not in the answer even though
  // it exists and would have been on the page under no filter.
  assert.ok(!resolved.sends.some((s) => s.email === "signed@example.test"));
});

test("select-all-matching REFUSES when a row has been ADDED since it was confirmed", async () => {
  // The case #50 names. Between the render and the submit, `POST
  // /api/v1/sends` or another operator can create a row — and "Send now to
  // all 2 that match" firing at 3 rows would email a customer nobody
  // confirmed.
  await seed("first@example.test");
  await seed("second@example.test");
  const parsed = selection.parseSendSelection(allMatchingParams(2));
  assert.ok(parsed.ok);

  await seed("arrived-late@example.test");

  const resolved = await selection.resolveSendSelection(parsed.selection, 100);
  assert.ok(!resolved.ok, "a changed count must not resolve");
  assert.match(resolved.error, /You selected all 2 sends matching this filter, and 3 match now/);
  assert.match(resolved.error, /Nothing has been done/);
  assert.ok(!("sends" in resolved), "a refusal carries no set for a caller to use anyway");
});

test("select-all-matching REFUSES when a row has been REMOVED since it was confirmed", async () => {
  // The other direction, which is the quieter bug: 2 of 3 would look like a
  // success and silently skip one customer.
  const ids = [
    await seed("stays-a@example.test"),
    await seed("stays-b@example.test"),
    await seed("goes@example.test"),
  ];
  const parsed = selection.parseSendSelection(allMatchingParams(3));
  assert.ok(parsed.ok);

  await prisma.sendEvent.deleteMany({ where: { sendId: ids[2] } });
  await prisma.send.delete({ where: { id: ids[2] } });

  const resolved = await selection.resolveSendSelection(parsed.selection, 100);
  assert.ok(!resolved.ok);
  assert.match(resolved.error, /all 3 sends matching this filter, and 2 match now/);
});

test("a selection larger than the action's own limit is refused with both numbers", async () => {
  // Loud, not silent. A bulk action that quietly did the first N of a bigger
  // set would report success for the customers it never touched.
  await seed("a@example.test");
  await seed("b@example.test");
  await seed("c@example.test");
  const parsed = selection.parseSendSelection(allMatchingParams(3));
  assert.ok(parsed.ok);
  const resolved = await selection.resolveSendSelection(parsed.selection, 2);
  assert.ok(!resolved.ok);
  assert.match(resolved.error, /3 sends match this filter, and this action takes at most 2/);
  assert.match(resolved.error, /Nothing has been done/);
});

test("the ids form resolves exactly the rows that were ticked", async () => {
  const wanted = await seed("ticked@example.test");
  await seed("not-ticked@example.test");
  const parsed = selection.parseSendSelection(
    new URLSearchParams(`${selectionForm.SELECTED_ID_PARAM}=${wanted}`),
  );
  assert.ok(parsed.ok);
  const resolved = await selection.resolveSendSelection(parsed.selection, 100);
  assert.ok(resolved.ok);
  assert.equal(resolved.mode, "ids");
  assert.deepEqual(resolved.sends.map((s) => s.email), ["ticked@example.test"]);
});

test("a resolved selection carries each row's skip reason through to the action", async () => {
  const live = await seed("live@example.test");
  const signed = await seed("signed@example.test", { accepted: true });
  const parsed = selection.parseSendSelection(
    new URLSearchParams(
      `${selectionForm.SELECTED_ID_PARAM}=${live}&${selectionForm.SELECTED_ID_PARAM}=${signed}`,
    ),
  );
  assert.ok(parsed.ok);
  const resolved = await selection.resolveSendSelection(parsed.selection, 100);
  assert.ok(resolved.ok);
  const byEmail = new Map(resolved.sends.map((s) => [s.email, s.skip]));
  assert.equal(byEmail.get("live@example.test"), null);
  assert.equal(byEmail.get("signed@example.test")?.code, "signed");
});

// ── Copy emails, the one action this card ships ─────────────────────────────

test("Copy emails lists the ticked rows' addresses, one per line", async () => {
  const a = await seed("ada@example.test");
  const b = await seed("grace@example.test");
  await seed("not-selected@example.test");
  const { elements, text } = await renderEmails({ id: [String(a), String(b)] });

  const area = elements.find((el) => el.type === "textarea");
  assert.ok(area !== undefined, "the addresses are in a textarea, selectable without JavaScript");
  assert.equal(area.props.readOnly, true, "this screen never edits anything");
  assert.deepEqual(String(area.props.value).split("\n").sort(), [
    "ada@example.test",
    "grace@example.test",
  ]);
  assert.match(text, /2 selected send/);
  assert.ok(!String(area.props.value).includes("not-selected"), "and nothing else");
});

test("Copy emails over all-that-match refuses ON THE SCREEN when the count moved", async () => {
  // The same gate, reached the way an operator reaches it: a link submitted
  // from the list. The refusal is a rendered screen rather than a 500 or a
  // partial result, and it says nothing happened.
  await seed("one@example.test");
  await seed("two@example.test");
  const query = { [selectionForm.SELECT_ALL_MATCHING_PARAM]: "2" };
  const before = await renderEmails(query);
  assert.match(before.text, /2 selected send/);

  await seed("three@example.test");
  const after = await renderEmails(query);
  assert.match(after.text, /You selected all 2 sends matching this filter, and 3 match now/);
  assert.match(after.text, /Nothing has been done/);
  assert.equal(
    after.elements.filter((el) => el.type === "textarea").length,
    0,
    "a refusal hands over no addresses",
  );
});

test("Copy emails names the rows a bulk send would skip, and keeps their addresses", async () => {
  const live = await seed("live@example.test");
  const signed = await seed("signed@example.test", { accepted: true });
  const { elements, text } = await renderEmails({ id: [String(live), String(signed)] });

  assert.match(text, /1 of these would be skipped by a bulk send/);
  assert.match(text, /Skipped: already signed/);
  // Listed, not dropped: copying an address sends nothing, and an operator
  // who asked for these rows' addresses gets these rows' addresses.
  const area = elements.find((el) => el.type === "textarea");
  assert.ok(String(area?.props.value).includes("signed@example.test"));
});

test("Copy emails refuses an empty or oversized selection instead of erroring", async () => {
  await seed("someone@example.test");
  const empty = await renderEmails({});
  assert.match(empty.text, /Nothing was selected/);

  const tooMany = await renderEmails({
    id: Array.from({ length: filters.SEND_PAGE_SIZE + 1 }, (_, i) => String(i + 1)),
  });
  assert.match(tooMany.text, /Select all sends that match this filter/);

  // Both refusals offer the way back, and it is the list, not a dead end.
  for (const page of [empty, tooMany]) {
    assert.ok(
      page.elements.some((el) => el.props.href === "/sends"),
      "a refusal links back to the list",
    );
  }
});

test("Copy emails deduplicates addresses without losing a send", async () => {
  // One recipient can hold several sends — a re-send on a new version is the
  // ordinary case — and a To field wants the address once. The send COUNT
  // still reports what was selected, so the two numbers cannot be confused.
  const first = await seed("repeat@example.test");
  const second = await seed("repeat@example.test", { versionId: addendumVersionId });
  const { elements, text } = await renderEmails({ id: [String(first), String(second)] });
  const area = elements.find((el) => el.type === "textarea");
  assert.deepEqual(String(area?.props.value).split("\n"), ["repeat@example.test"]);
  assert.match(text, /2 selected send/);
  assert.match(text, /1 unique address/);
});
