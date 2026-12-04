// SHA-5908 / GH #50 §2: what the selection form says, read without a
// database.
//
// `parseSendSelection` is the first thing every bulk action over /sends will
// run, so it is worth testing on its own: it decides WHICH MODE a request is
// in, and getting that wrong means acting on the wrong set rather than
// failing. The two cases that matter are the ones a browser actually
// produces — a page of ticked boxes, and a page of ticked boxes PLUS the
// all-that-match box — and the second must win.
//
// `bulkSkipReason` is here too because it is the row chip and the enforcement
// rule in one function (#51/#52/#54 all read it), and because the
// signed-before-superseded ordering is a real decision, not an accident of
// which `if` came first.

import { test } from "node:test";
import assert from "node:assert/strict";

import { SEND_PAGE_SIZE } from "../../src/lib/sends/filters";
import { bulkSkipReason, parseSendSelection } from "../../src/lib/sends/selection";
import {
  SELECT_ALL_MATCHING_PARAM,
  SELECTED_ID_PARAM,
} from "../../src/lib/sends/selectionForm";

const params = (query: string) => new URLSearchParams(query);

const ids = (...values: number[]) =>
  params(values.map((v) => `${SELECTED_ID_PARAM}=${v}`).join("&"));

test("ticked rows parse as those exact ids, deduplicated and in order", () => {
  const parsed = parseSendSelection(ids(7, 3, 7, 11));
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.selection, { mode: "ids", ids: [7, 3, 11] });
});

test("junk ids are dropped, and a selection of nothing but junk is refused", () => {
  // A hand-edited or mail-client-mangled link. Each of these is not an id,
  // and reading any of them as one would act on a row nobody chose.
  const parsed = parseSendSelection(
    params(
      [
        `${SELECTED_ID_PARAM}=4`,
        `${SELECTED_ID_PARAM}=0`,
        `${SELECTED_ID_PARAM}=-2`,
        `${SELECTED_ID_PARAM}=1e3`,
        `${SELECTED_ID_PARAM}=abc`,
        `${SELECTED_ID_PARAM}=`,
        `${SELECTED_ID_PARAM}=3.5`,
      ].join("&"),
    ),
  );
  assert.ok(parsed.ok);
  assert.deepEqual(parsed.selection, { mode: "ids", ids: [4] });

  const empty = parseSendSelection(params(`${SELECTED_ID_PARAM}=abc`));
  assert.ok(!empty.ok);
  assert.match(empty.error, /Nothing was selected/);
});

test("an empty query is refused rather than read as 'everything'", () => {
  // The dangerous default. "No selection" and "all of them" are one keystroke
  // apart in a URL, and #51 puts "Send now" on the other side of this.
  const parsed = parseSendSelection(params(""));
  assert.ok(!parsed.ok);
  assert.match(parsed.error, /Nothing was selected/);
});

test("all-that-match WINS over the ids a browser submits alongside it", () => {
  // THE case this parameter exists for. The all-that-match box sits in the
  // same form as the row boxes, so ticking it after ticking a page submits
  // both: 3 ids AND all=214. Reading the ids there would act on 3 rows while
  // the operator had just said "all 214".
  const parsed = parseSendSelection(
    params(`${SELECTED_ID_PARAM}=1&${SELECTED_ID_PARAM}=2&${SELECTED_ID_PARAM}=3&` +
      `${SELECT_ALL_MATCHING_PARAM}=214&notSigned=true&q=acme`),
  );
  assert.ok(parsed.ok);
  assert.equal(parsed.selection.mode, "matching");
  assert.ok(parsed.selection.mode === "matching");
  assert.equal(parsed.selection.confirmedCount, 214);
  // Parsed through the LIST's own parser, so "all that match this filter"
  // cannot mean a different set here than the rows on the screen.
  assert.deepEqual(parsed.selection.query.filters, ["notSigned"]);
  assert.equal(parsed.selection.query.search, "acme");
});

test("all-that-match without a usable count is refused, not defaulted", () => {
  // The count IS the confirmation. A missing or mangled one cannot be
  // replaced by "however many match now" — that is precisely the check.
  for (const value of ["", "abc", "0", "-5", "1.5", "1e3"]) {
    const parsed = parseSendSelection(params(`${SELECT_ALL_MATCHING_PARAM}=${value}`));
    assert.ok(!parsed.ok, `all=${value} must be refused`);
    assert.match(parsed.error, /does not say how many/);
  }
});

test("more ids than a page can hold is refused, never truncated", () => {
  // These cannot have come from one page's checkboxes. Truncating to the
  // first 50 would run an action over a set the operator never confirmed,
  // and silently report success.
  const tooMany = Array.from({ length: SEND_PAGE_SIZE + 1 }, (_, i) => i + 1);
  const parsed = parseSendSelection(ids(...tooMany));
  assert.ok(!parsed.ok);
  assert.ok(
    parsed.error.includes(`${SEND_PAGE_SIZE + 1} sends were listed`),
    "the refusal says how many arrived",
  );
  assert.match(parsed.error, /Select all sends that match this filter/);

  // And exactly a page is fine, so the bound is the page size and not an
  // off-by-one that quietly rejects a full selection.
  const full = parseSendSelection(ids(...tooMany.slice(0, SEND_PAGE_SIZE)));
  assert.ok(full.ok);
  assert.ok(full.selection.mode === "ids");
  assert.equal(full.selection.ids.length, SEND_PAGE_SIZE);
});

// ── The skip rules ──────────────────────────────────────────────────────────

const live = { acceptance: null, documentVersion: { document: { retiredAt: null } } };
const retired = { retiredAt: new Date("2026-11-25T00:00:00Z") };

test("a live, unsigned send is not skipped by anything", () => {
  assert.equal(bulkSkipReason(live), null);
});

test("an already-signed send is skipped, and says so rather than 'superseded'", () => {
  // The ordering decision. A recipient who signed BEFORE the agreement was
  // replaced keeps a live link to their own copy — `isVoidedLink` is false
  // for them — so "superseded" would be both the wrong reason and, for that
  // recipient, untrue. "Already signed" is what the operator needs.
  const signed = { acceptance: { sendId: 1 }, documentVersion: { document: { retiredAt: null } } };
  assert.equal(bulkSkipReason(signed)?.code, "signed");

  const signedThenSuperseded = {
    acceptance: { sendId: 1 },
    documentVersion: { document: retired },
  };
  assert.equal(bulkSkipReason(signedThenSuperseded)?.code, "signed");
});

test("a superseded, unsigned send is skipped as superseded", () => {
  const voided = { acceptance: null, documentVersion: { document: retired } };
  const reason = bulkSkipReason(voided);
  assert.equal(reason?.code, "superseded");
  assert.match(reason.label, /superseded/i);
  assert.ok(reason.title.length > 0, "the chip explains itself on hover");
});

test("every skip reason reads as a skip, so the chip cannot be mistaken for a status", () => {
  // The Version cell already carries a "Superseded" marker about the dead
  // LINK and the Status/Outcome cells already say "Accepted". This chip is
  // about what SELECTION does, and the label has to say that much on its own.
  for (const send of [
    { acceptance: { sendId: 1 }, documentVersion: { document: { retiredAt: null } } },
    { acceptance: null, documentVersion: { document: retired } },
  ]) {
    const reason = bulkSkipReason(send);
    assert.ok(reason !== null);
    assert.match(reason.label, /^Skipped: /);
  }
});
