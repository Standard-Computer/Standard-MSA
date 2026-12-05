// SHA-5893 / GH #50: the filter module's PURE half — URL round-trip, the
// derived delivery state, and the Source label.
//
// The predicates and their SQL twins are not tested here, on purpose. Testing
// a predicate against a hand-written expectation would prove it agrees with
// this file, which is not the property that matters: what matters is that it
// agrees with the SQL fragment beside it. That is a database question, and it
// lives in tests/sends/list-filters-db.test.ts, which compares the two SETS
// OF IDS per filter over a fixture covering every state.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  EMPTY_SEND_LIST_QUERY,
  SEND_FILTERS,
  SEND_FILTER_BY_KEY,
  SEND_FILTER_KEYS,
  SEND_FILTER_PARAM_SPECS,
  SEND_LIST_ORDER,
  SEND_PAGE_SIZE,
  needsDeliveryFailedIds,
  parseSendFilterParams,
  parseSendListQuery,
  sendListHref,
  sendListParams,
  toggleSendFilter,
  withSendFilter,
} from "../../src/lib/sends/filters";
import {
  DELIVERY_STATE_LABEL,
  deliveryStateFor,
  isFailedOutboundStatus,
  isPendingOutboundStatus,
} from "../../src/lib/sends/deliveryState";
import { SEND_ORIGINS, sendOriginLabel } from "../../src/lib/sends/origin";

const params = (query: string) => new URLSearchParams(query);

// ── The chips themselves ────────────────────────────────────────────────────

test("every filter is declared once, with both halves and a usable tooltip", () => {
  assert.equal(SEND_FILTERS.length, SEND_FILTER_KEYS.length);
  assert.deepEqual(
    SEND_FILTERS.map((f) => f.key),
    [...SEND_FILTER_KEYS],
    "SEND_FILTERS is the display order and must carry every key exactly once",
  );
  for (const filter of SEND_FILTERS) {
    assert.ok(filter.label.length > 0, `${filter.key} has no label`);
    assert.equal(typeof filter.predicate, "function", `${filter.key} has no predicate`);
    assert.equal(typeof filter.where, "function", `${filter.key} has no SQL fragment`);
    // A chip's tooltip is the only place its DEFINITION reaches the operator.
    // "Not clicked" counting a page load, and "Not signed" keeping superseded
    // sends, are both decisions somebody has to be able to read.
    assert.ok(
      filter.tooltip.length > 40,
      `${filter.key}'s tooltip does not explain the filter: ${filter.tooltip}`,
    );
  }
});

// ── The reminder chips (SHA-5999 / GH #52 §4) ──────────────────────────────
//
// The only two filters in this table read off a COLUMN rather than the trail,
// which is what makes them worth their own arms: everything else in here is a
// question about what happened to a send, and these two are a question about
// an operator's own setting. tests/sends/list-filters-db.test.ts cross-checks
// their SQL against their predicate over a real fixture; these arms are about
// the param vocabulary and about what the chips mean.

test("the reminder chips are exclusive and exhaustive over one column", () => {
  const on = SEND_FILTER_BY_KEY.remindersOn;
  const off = SEND_FILTER_BY_KEY.remindersOff;
  const ctx = { deliveryFailedIds: new Set<number>() };
  const base = {
    id: 1,
    events: [{ type: "sent" }],
    acceptance: null,
    documentVersion: { document: { retiredAt: null } },
    snailMailLetters: [],
  };
  const enabled = { ...base, reminderEnabledAt: new Date("2026-12-01T00:00:00Z") };
  const disabled = { ...base, reminderEnabledAt: null };

  assert.equal(on.predicate(enabled, ctx), true);
  assert.equal(off.predicate(enabled, ctx), false);
  assert.equal(on.predicate(disabled, ctx), false);
  assert.equal(off.predicate(disabled, ctx), true);
  // Neither chip asks about the MASTER switch, and that is deliberate: a chip
  // that went empty the moment reminders were switched off would hide the very
  // set an operator switching them back on needs to check. Nothing in this
  // module can read the policy — it is pure and imports no accessor — so the
  // observable form of that promise is the SQL fragment, which must mention
  // only the one column.
  assert.deepEqual(on.where(ctx), { reminderEnabledAt: { not: null } });
  assert.deepEqual(off.where(ctx), { reminderEnabledAt: null });
  // Both tooltips have to say that the per-send setting is not the master
  // switch, because an operator reading "Reminders on" on 40 rows while
  // nothing is being sent is owed the reason.
  for (const chip of [on, off]) {
    assert.match(chip.tooltip, /master switch|turned on for this send|not turned on/i);
  }
});

test("reminders=true|false is one param for both polarities", () => {
  // The API spelling an integration reaches for. `notSent`/`sent` already work
  // this way; a caller should not have to learn which of two key names this
  // install happens to call the negative one.
  assert.deepEqual(
    parseSendFilterParams(new URLSearchParams("reminders=true")).filters,
    ["remindersOn"],
  );
  assert.deepEqual(
    parseSendFilterParams(new URLSearchParams("reminders=false")).filters,
    ["remindersOff"],
  );
  // And the chip keys themselves, which are what the screen's own URLs use.
  assert.deepEqual(
    parseSendFilterParams(new URLSearchParams("remindersOn=true")).filters,
    ["remindersOn"],
  );
  assert.deepEqual(
    parseSendFilterParams(new URLSearchParams("remindersOff=true")).filters,
    ["remindersOff"],
  );
  // Each name's negative polarity is the OTHER chip, not nothing: "reminders
  // are not off" is a set this table can answer, unlike `deliveryFailed=false`.
  assert.deepEqual(
    parseSendFilterParams(new URLSearchParams("remindersOff=false")).filters,
    ["remindersOn"],
  );
  assert.deepEqual(parseSendFilterParams(new URLSearchParams("reminders=yes")).unsupported, []);
  assert.deepEqual(parseSendFilterParams(new URLSearchParams("reminders=yes")).filters, []);
});

test("a reminder chip survives the href round-trip", () => {
  // The chip is a Link, so its own href has to parse back to the query it was
  // built from — otherwise clicking it would drop the operator's other
  // filters, which is the bug the inverse-pair test above exists for.
  assert.equal(
    sendListHref({ ...EMPTY_SEND_LIST_QUERY, filters: ["remindersOn"] }),
    "/sends?remindersOn=true",
  );
  const both = { ...EMPTY_SEND_LIST_QUERY, filters: ["sent", "remindersOn"] as const };
  assert.deepEqual(
    parseSendListQuery(sendListParams({ ...both, filters: [...both.filters] })).filters,
    ["sent", "remindersOn"],
  );
  // Both chips at once is a legal, empty-by-construction query rather than an
  // error: the parser's job is to be total, and `sendListWhere` ANDs them.
  assert.deepEqual(
    parseSendFilterParams(new URLSearchParams("remindersOn=true&remindersOff=true")).filters,
    ["remindersOn", "remindersOff"],
  );
});

test("the Not clicked tooltip says a page load counts, in plain words", () => {
  // GH #50: "Say that in a tooltip." The pixel is unreliable and `viewed` is
  // treated as a click because of it; an operator reading "Not clicked" has
  // to be told that, or the number looks wrong to them.
  const tooltip = SEND_FILTERS.find((f) => f.key === "notClicked")!.tooltip;
  assert.match(tooltip, /pixel/i);
  assert.match(tooltip, /page/i);
});

test("the Not sent tooltip says queued and failed mail are INCLUDED in it", () => {
  // The chip is "no `sent` event", so it also collects mail still queued and
  // mail rejected on its only attempt. This string is PUBLISHED — it is the
  // `notSent` parameter description in GET /api/v1/openapi.json — and #51
  // builds bulk "Send Now" on this chip, so a description that implied
  // "nothing has been tried" would invite a second copy of an agreement to a
  // recipient whose first attempt is minutes away. The test is on the words
  // because the words are the contract; the SET is cross-checked in
  // tests/sends/list-filters-db.test.ts against a fixture that now holds the
  // failed-with-no-sent-event row.
  const tooltip = SEND_FILTERS.find((f) => f.key === "notSent")!.tooltip;
  assert.match(tooltip, /[Qq]ueued/, "the tooltip does not say queued mail is in this set");
  assert.match(tooltip, /[Ff]ail/, "the tooltip does not say failed mail is in this set");
  assert.match(tooltip, /Delivery/, "the tooltip does not point at the column that disambiguates");
  // And it does not promise the thing that is false: that no attempt exists.
  assert.doesNotMatch(
    tooltip,
    /no email has gone out/i,
    "the tooltip claims no email was attempted, which the predicate does not guarantee",
  );
});

test("the Not signed tooltip says superseded sends are kept", () => {
  // #45's ruling, surfaced where an operator can read it: hiding voided sends
  // would make the outstanding-signature list silently wrong.
  assert.match(SEND_FILTERS.find((f) => f.key === "notSigned")!.tooltip, /[Ss]uperseded/);
});

test("only Delivery failed needs the resolved outbound set", () => {
  // The one filter with no relation path, so the one that costs an extra
  // query. If another filter ever needs it this must be updated, not papered
  // over by resolving the set unconditionally in the route.
  assert.equal(needsDeliveryFailedIds(["deliveryFailed"]), true);
  assert.equal(needsDeliveryFailedIds(["notSent", "signed", "superseded"]), false);
  assert.equal(needsDeliveryFailedIds(["notSent", "deliveryFailed"]), true);
  assert.equal(needsDeliveryFailedIds([]), false);
});

// ── URL round-trip ──────────────────────────────────────────────────────────

test("the parser and the builder are inverses, so a shared link reopens the same view", () => {
  const query = {
    filters: ["notSent", "notSigned"] as const,
    documentSlug: "msa",
    search: "reyes dental",
    createdFrom: "2026-11-01",
    createdTo: "2026-11-30",
    page: 3,
  };
  const round = parseSendListQuery(sendListParams({ ...query, filters: [...query.filters] }));
  assert.deepEqual(round, { ...query, filters: [...query.filters] });
});

test("an unfiltered view's href is bare /sends — no page=1, no empty parameters", () => {
  assert.equal(sendListHref(EMPTY_SEND_LIST_QUERY), "/sends");
  assert.equal(
    sendListHref({ ...EMPTY_SEND_LIST_QUERY, filters: ["signed"] }),
    "/sends?signed=true",
  );
});

test("unknown and malformed parameters are ignored, never an error", () => {
  // A stale bookmark, a mail client that mangled a link, or somebody typing
  // in the address bar. The screen has to render.
  const query = parseSendListQuery(
    params("page=banana&notSent=yes&signed=TRUE&from=2026-13-45&to=nope&wat=1&document="),
  );
  assert.deepEqual(query, EMPTY_SEND_LIST_QUERY);

  // Specifically: a value that is not exactly true/false selects nothing,
  // rather than being guessed into one polarity or the other.
  assert.deepEqual(parseSendFilterParams(params("signed=yes")).filters, []);
  assert.deepEqual(parseSendFilterParams(params("signed=1")).filters, []);
  // page=0 and page=-3 are page 1, not an offset of -150.
  assert.equal(parseSendListQuery(params("page=0")).page, 1);
  assert.equal(parseSendListQuery(params("page=-3")).page, 1);
  assert.equal(parseSendListQuery(params("page=2")).page, 2);
});

test("a day that does not exist is dropped rather than rolled over", () => {
  // `new Date("2026-02-30")` is March 2nd in JS. Silently filtering on a
  // different day than the operator typed is worse than ignoring the box.
  assert.equal(parseSendListQuery(params("from=2026-02-30")).createdFrom, null);
  assert.equal(parseSendListQuery(params("from=2026-02-28")).createdFrom, "2026-02-28");
  assert.equal(parseSendListQuery(params("from=2024-02-29")).createdFrom, "2024-02-29");
  assert.equal(parseSendListQuery(params("from=2026-02-29")).createdFrom, null);
});

test("the API's positive aliases select the same filters the chips do", () => {
  // GH #50 writes the API form as `clicked=false`, and the screen's URL uses
  // the chip key `notClicked=true`. Both have to mean one filter, or the
  // "same module, two consumers" claim is only half true.
  assert.deepEqual(parseSendFilterParams(params("clicked=false")).filters, ["notClicked"]);
  assert.deepEqual(parseSendFilterParams(params("notClicked=true")).filters, ["notClicked"]);
  assert.deepEqual(parseSendFilterParams(params("opened=false")).filters, ["notOpened"]);
  assert.deepEqual(parseSendFilterParams(params("signed=false")).filters, ["notSigned"]);
  assert.deepEqual(parseSendFilterParams(params("signed=true")).filters, ["signed"]);
  assert.deepEqual(parseSendFilterParams(params("sent=false")).filters, ["notSent"]);
  // Two names for one filter collapse to one chip, not two AND clauses.
  assert.deepEqual(
    parseSendFilterParams(params("notClicked=true&clicked=false")).filters,
    ["notClicked"],
  );
});

test("a polarity with no filter behind it is REPORTED, not silently dropped", () => {
  // The screen ignores these; the REST list refuses them. Both read this
  // field — a filter nobody can answer must never look like it was applied.
  const parsed = parseSendFilterParams(params("deliveryFailed=false&declined=false"));
  assert.deepEqual(parsed.filters, []);
  assert.deepEqual(parsed.unsupported.sort(), ["declined=false", "deliveryFailed=false"]);
  assert.deepEqual(parseSendFilterParams(params("opened=true")).unsupported, ["opened=true"]);
  // And a supported one reports nothing.
  assert.deepEqual(parseSendFilterParams(params("signed=true")).unsupported, []);
});

test("every published filter parameter is answerable, and names what it selects", () => {
  for (const spec of SEND_FILTER_PARAM_SPECS) {
    assert.ok(spec.values.length > 0, `${spec.name} publishes no usable value`);
    for (const value of spec.values) {
      const parsed = parseSendFilterParams(params(`${spec.name}=${value}`));
      assert.deepEqual(parsed.unsupported, [], `${spec.name}=${value} is published but refused`);
      assert.equal(parsed.filters.length, 1, `${spec.name}=${value} selects no single filter`);
      const filter = SEND_FILTERS.find((f) => f.key === parsed.filters[0])!;
      assert.ok(
        spec.description.includes(`\`${spec.name}=${value}\``) &&
          spec.description.includes(`"${filter.label}"`),
        `${spec.name}=${value} is not described as selecting "${filter.label}"`,
      );
    }
  }
});

// ── Toggling and counting ───────────────────────────────────────────────────

test("toggling a chip returns to page 1", () => {
  // The row at offset 150 under the old filter set is not the row an operator
  // expects to land on after narrowing it.
  const from = { ...EMPTY_SEND_LIST_QUERY, filters: ["signed" as const], page: 4 };
  const on = toggleSendFilter(from, "notSent");
  assert.deepEqual(on.filters, ["notSent", "signed"], "kept in canonical order");
  assert.equal(on.page, 1);
  assert.deepEqual(toggleSendFilter(on, "signed").filters, ["notSent"]);
  assert.deepEqual(toggleSendFilter(toggleSendFilter(on, "signed"), "notSent").filters, []);
});

test("a chip's count is computed with the OTHER active chips still applied", () => {
  // What `withSendFilter` means: "how many rows would I have if I clicked
  // this", not "how many rows in the table match this alone". Adding a chip
  // that is already on changes nothing, which is why clicking an active chip
  // cannot make its own count move.
  const active = { ...EMPTY_SEND_LIST_QUERY, filters: ["notSigned" as const], page: 2 };
  assert.deepEqual(withSendFilter(active, "notOpened").filters, ["notOpened", "notSigned"]);
  assert.deepEqual(withSendFilter(active, "notSigned").filters, ["notSigned"]);
  // The scope (document, search, dates) is carried too — a count that
  // ignored the operator's search would read as a bug.
  const scoped = { ...active, documentSlug: "msa", search: "reyes" };
  assert.equal(withSendFilter(scoped, "signed").documentSlug, "msa");
  assert.equal(withSendFilter(scoped, "signed").search, "reyes");
});

test("the page size is the documented 50", () => {
  assert.equal(SEND_PAGE_SIZE, 50);
});

test("the list order ends in a unique tiebreak, so OFFSET paging is a total order", () => {
  // Pinned as a SPECIFICATION here, and that is a measured decision rather
  // than belt-and-braces. The DB paging test in list-filters-db.test.ts
  // gives every send one shared `createdAt` and walks all three pages, and
  // deleting `{ id: "desc" }` does NOT fail it: the `@@index([createdAt, id])`
  // this lane added happens to hand SQLite the same order anyway, so the
  // behavioural test cannot see the difference. The guarantee does not come
  // from that index — a different plan, a table scan or another engine owes
  // us nothing — so the total order is asserted where it is observable.
  assert.deepEqual(SEND_LIST_ORDER, [{ createdAt: "desc" }, { id: "desc" }]);
  const last = SEND_LIST_ORDER[SEND_LIST_ORDER.length - 1];
  assert.deepEqual(Object.keys(last), ["id"], "the final key must be the unique one");
});

// ── The derived delivery state ──────────────────────────────────────────────

const sentTrail = { events: [{ type: "created" }, { type: "sent" }] };
const noTrail = { events: [{ type: "created" }] };

test("no email at all is Not sent — the state an API deliver:false send lands in", () => {
  const state = deliveryStateFor(noTrail, []);
  assert.equal(state.state, "notSent");
  assert.equal(state.label, "Not sent");
  assert.equal(state.detail, null);
});

test("queued mail is Queued, which is not Not sent", () => {
  // Different next action: wait, versus send. Collapsing them is the bug
  // Sean's report describes.
  assert.equal(deliveryStateFor(noTrail, [{ status: "queued", lastError: null }]).state, "queued");
  assert.equal(
    deliveryStateFor(noTrail, [{ status: "sending", lastError: null }]).state,
    "queued",
  );
});

test("a sent event is Sent, read from the trail and not from a status column", () => {
  assert.equal(deliveryStateFor(sentTrail, []).state, "sent");
  assert.equal(deliveryStateFor(sentTrail, [{ status: "sent", lastError: null }]).state, "sent");
  // `complained` means it ARRIVED and was disliked, which is not a delivery
  // problem to retry — so it does not become a failure here.
  assert.equal(
    deliveryStateFor(sentTrail, [{ status: "complained", lastError: null }]).state,
    "sent",
  );
});

test("a failure outranks a sent event, and carries the stored redacted reason", () => {
  // A send whose first attempt went out and whose re-send bounced is one an
  // operator has to act on; burying that under "Sent" is the class of bug
  // this column exists to remove.
  const failed = deliveryStateFor(sentTrail, [
    { status: "sent", lastError: null },
    { status: "failed", lastError: "550 mailbox unavailable" },
  ]);
  assert.equal(failed.state, "failed");
  assert.equal(failed.label, "Delivery failed");
  assert.equal(failed.detail, "550 mailbox unavailable");

  const bounced = deliveryStateFor(sentTrail, [{ status: "bounced", lastError: null }]);
  assert.equal(bounced.state, "failed");
  assert.equal(bounced.detail, null, "no stored reason stays null rather than becoming a guess");
});

test("the failure-status list is shared, so the column and the chip cannot disagree", () => {
  for (const status of ["failed", "bounced"]) {
    assert.equal(isFailedOutboundStatus(status), true, status);
    assert.equal(isPendingOutboundStatus(status), false, status);
  }
  for (const status of ["queued", "sending"]) {
    assert.equal(isPendingOutboundStatus(status), true, status);
    assert.equal(isFailedOutboundStatus(status), false, status);
  }
  for (const status of ["sent", "complained", ""]) {
    assert.equal(isFailedOutboundStatus(status), false, status);
    assert.equal(isPendingOutboundStatus(status), false, status);
  }
});

test("every delivery state has a label", () => {
  for (const [state, label] of Object.entries(DELIVERY_STATE_LABEL)) {
    assert.ok(label.length > 0, `${state} has no label`);
  }
});

// ── Source ──────────────────────────────────────────────────────────────────

test("Source reads Operator, API, Snail mail, or an em dash for a send that predates the column", () => {
  assert.equal(sendOriginLabel("operator"), "Operator");
  assert.equal(sendOriginLabel("api"), "API");
  // SHA-6061 / GH #54: the send the Snail Mail action mints so a letter can
  // carry a live link — a third door, kept distinguishable for the same
  // reason the first two were split.
  assert.equal(sendOriginLabel("snail-mail"), "Snail mail");
  // NULL is "not recorded", NOT "operator": nothing backfilled it, because a
  // send row is acceptance evidence and a guessed provenance would be a fact
  // nobody observed.
  assert.equal(sendOriginLabel(null), "—");
  assert.equal(sendOriginLabel(""), "—");
  // A value nobody recognises is shown as itself, matching sendStatusLabel:
  // something an operator can see is something they can report.
  assert.equal(sendOriginLabel("import"), "Import");
  assert.deepEqual([...SEND_ORIGINS], ["operator", "api", "snail-mail"]);
});
