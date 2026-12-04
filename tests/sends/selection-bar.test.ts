// SHA-5913 / GH #50 §2: what the /sends selection bar says, read without a
// DOM.
//
// Round 1 on #57 blocked on the bar deriving its whole sentence from
// `input[name="id"]`, so the all-that-match box — which the SERVER lets WIN
// over those ids — was invisible to it. Two readings came out of that, and
// the second is why this file exists: three ticked rows plus that box read
// "3 selected" while the action would run on every matching send, with GH #51
// about to hang "Send now" off the same bar.
//
// It is a unit rather than a screen test on purpose. `SelectionBar` is a
// client component, and the DB-backed screen tests walk the tree a server
// component returns WITHOUT invoking function components — so it reaches
// `walkTree` as an uninvoked element (tests/sends/selection-db.test.ts:106)
// and no assertion over the rendered page can see its text at all. Moving
// the decision into `describeSelection` is what makes it checkable, so these
// cases are the coverage that defect did not have.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  NO_SEND_SELECTION_WORDS,
  SEND_SELECTION_WORDS,
  describeSelection,
} from "../../src/lib/sends/selectionBar";
import { parseSendSelection } from "../../src/lib/sends/selection";
import {
  SELECT_ALL_MATCHING_PARAM,
  SELECTED_ID_PARAM,
} from "../../src/lib/sends/selectionForm";

/** A full page of 50 out of 214 matching — the shape #50's banner describes.
 *  `words` carries the subject: /sends lists two of them (SHA-5933), and
 *  `describeSelection` requires the noun rather than defaulting to "send",
 *  so a contact list cannot silently announce a count of sends. */
const page = { pageSize: 50, total: 214, words: SEND_SELECTION_WORDS };

test("nothing ticked reads as an instruction, not as a claim about state", () => {
  // Not emphasised, and phrased as something to do: a client component
  // renders on the server too, so with JavaScript off this is what an
  // operator reads for the whole life of the page.
  const reading = describeSelection({ ticked: 0, allMatching: false, ...page });
  assert.equal(reading.headline, "Tick a row, or the header box to take all 50 on this page");
  assert.equal(reading.detail, "");
  assert.equal(reading.emphasised, false);
});

test("ticked rows read as their own count", () => {
  const reading = describeSelection({ ticked: 3, allMatching: false, ...page });
  assert.equal(reading.headline, "3 selected");
  assert.equal(reading.detail, "");
  assert.equal(reading.emphasised, true);
});

test("a full page points at the wider set only when there IS a wider set", () => {
  const more = describeSelection({ ticked: 50, allMatching: false, ...page });
  assert.equal(more.headline, "50 selected");
  assert.match(more.detail, /every send on this page, and 214 match this filter/);

  // 50 of 50: the box it would point at is not rendered (the page gates it on
  // `total > rows.length`), so the sentence must not advertise it.
  const exact = describeSelection({
    ticked: 50,
    allMatching: false,
    pageSize: 50,
    total: 50,
    words: SEND_SELECTION_WORDS,
  });
  assert.equal(exact.headline, "50 selected");
  assert.equal(exact.detail, "");
});

test("the all-matching box alone is read, not the zero state above a ticked box", () => {
  // Reading one of the blocking finding. The box is ticked and no row is, so
  // a bar derived from the row checkboxes renders "Tick a row…" directly
  // above a checkbox the operator can see is ticked.
  const reading = describeSelection({ ticked: 0, allMatching: true, ...page });
  assert.equal(reading.headline, "All 214 sends matching this filter are selected");
  assert.equal(reading.emphasised, true);
  assert.ok(!reading.headline.includes("Tick a row"));
  // No rows were ticked, so there is nothing to tell the operator is ignored.
  assert.equal(reading.detail, "");
});

test("rows AND the all-matching box read as the set the server will act on", () => {
  // THE blocking reading. "3 selected" here would be a count of the set the
  // action does NOT run on.
  const reading = describeSelection({ ticked: 3, allMatching: true, ...page });
  assert.equal(reading.headline, "All 214 sends matching this filter are selected");
  assert.equal(reading.detail, " — the 3 rows you ticked are ignored");
  assert.ok(!reading.headline.includes("3 selected"));
  assert.ok(!reading.detail.includes("3 selected"));

  // One row is the same case with the grammar fixed, which is worth pinning:
  // this clause only earns its place if it reads like a sentence.
  const one = describeSelection({ ticked: 1, allMatching: true, ...page });
  assert.equal(one.detail, " — the 1 row you ticked is ignored");
});

test("the bar's number is the number the parser resolves from the same form", () => {
  // The bar and the wire are two statements about one selection, and this is
  // the assertion that keeps them one. Both sides are fed the submission a
  // browser really makes when a page of ticks is followed by the
  // all-that-match box: the ids AND `all`, in one form.
  const submitted = new URLSearchParams(
    [
      `${SELECTED_ID_PARAM}=1`,
      `${SELECTED_ID_PARAM}=2`,
      `${SELECTED_ID_PARAM}=3`,
      `${SELECT_ALL_MATCHING_PARAM}=${page.total}`,
    ].join("&"),
  );
  const parsed = parseSendSelection(submitted);
  assert.ok(parsed.ok);
  assert.ok(parsed.selection.mode === "matching");

  const reading = describeSelection({
    ticked: submitted.getAll(SELECTED_ID_PARAM).length,
    allMatching: submitted.has(SELECT_ALL_MATCHING_PARAM),
    ...page,
  });
  assert.ok(reading.headline.includes(String(parsed.selection.confirmedCount)));
  assert.ok(!reading.headline.includes(String(submitted.getAll(SELECTED_ID_PARAM).length)));
});

test("the bar names the SUBJECT's rows, so the contact list cannot claim sends", () => {
  // SHA-5933 / GH #50 §6. The "No send yet" list is a second subject on the
  // same screen, rendered through this same bar, and its rows are contacts
  // narrowed by a search — not sends narrowed by a filter. The send wording
  // here would be a sentence about a set that is not on the screen.
  const contacts = describeSelection({
    ticked: 0,
    allMatching: true,
    pageSize: 7,
    total: 7,
    words: NO_SEND_SELECTION_WORDS,
  });
  assert.equal(contacts.headline, "All 7 contacts matching this search are selected");
  assert.ok(!contacts.headline.includes("send"));
  assert.ok(!contacts.headline.includes("filter"));

  // And the full-page clause, which is the other place the noun appears.
  const fullPage = describeSelection({
    ticked: 50,
    allMatching: false,
    pageSize: 50,
    total: 214,
    words: NO_SEND_SELECTION_WORDS,
  });
  assert.equal(
    fullPage.detail,
    " \u00b7 that is every contact on this page, and 214 match this search" +
      " \u2014 the box below takes all of them",
  );

  // The send subject's own wording is unchanged by the parameterisation —
  // asserted here rather than only above, because these two readings are the
  // ones that must never be swapped.
  const sends = describeSelection({ ticked: 0, allMatching: true, ...page });
  assert.equal(sends.headline, "All 214 sends matching this filter are selected");
});
