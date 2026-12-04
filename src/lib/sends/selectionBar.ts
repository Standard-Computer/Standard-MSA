// What the /sends selection bar SAYS, as one pure function (SHA-5913, round 1
// on SHA-5908 / GH #50 §2). PURE — no imports, no DOM, no Prisma.
//
// Separate from the component for the reason the bar was wrong in the first
// place: `SelectionBar` reads checkboxes out of the DOM, and the DB-backed
// screen tests see it as an uninvoked element (`walkTree` does not call
// function components — tests/sends/selection-db.test.ts). So nothing in the
// harness could have caught a sentence that contradicted the selection. With
// the decision in a function of four numbers, it is a plain unit test
// (tests/sends/selection-bar.test.ts) and needs no DOM at all.
//
// Separate from selectionForm.ts because that module is the WIRE contract —
// the parameter names the screen, the enhancement and the receiving page all
// have to agree on. This is prose about state, which the server never reads.
//
// The rule it encodes: the bar must describe the selection the SERVER will
// act on, not the one the row checkboxes happen to show. `parseSendSelection`
// lets the all-that-match box WIN over any ids submitted beside it, so three
// ticked rows plus that box is a selection of every matching send — and
// "3 selected" over a Send now button (GH #51) would be a count of the wrong
// set, which is the one thing this screen must never say.

export type SelectionBarReading = {
  /** The leading sentence. */
  headline: string;
  /** The clause after it, already spaced/punctuated, or "" when there is none. */
  detail: string;
  /**
   * False only for the nothing-selected instruction.
   *
   * That one is phrased as something to do rather than a claim about state,
   * because a client component renders on the server too: with JavaScript off
   * it is what an operator reads for the whole life of the page, and an
   * emphasised count there would be stuck at a number that stops being true
   * the moment they tick a box.
   */
  emphasised: boolean;
};

export function describeSelection({
  ticked,
  allMatching,
  pageSize,
  total,
}: {
  /** Row checkboxes currently ticked on this page. */
  ticked: number;
  /** Whether the "select all N that match this filter" box is ticked. */
  allMatching: boolean;
  /** Rows rendered on this page — what the header box takes. */
  pageSize: number;
  /** Rows matching the whole filter, across every page. */
  total: number;
}): SelectionBarReading {
  // Checked FIRST, before the row count is even looked at, in the same order
  // the parser resolves the two modes: all-that-match wins.
  if (allMatching) {
    return {
      headline: `All ${total} sends matching this filter are selected`,
      // The clause that makes the both-ticked case unambiguous. Without it
      // the operator is left to guess whether their ticks narrowed the set.
      detail:
        ticked === 0
          ? ""
          : ticked === 1
            ? " — the 1 row you ticked is ignored"
            : ` — the ${ticked} rows you ticked are ignored`,
      emphasised: true,
    };
  }
  if (ticked === 0) {
    return {
      headline: `Tick a row, or the header box to take all ${pageSize} on this page`,
      detail: "",
      emphasised: false,
    };
  }
  return {
    headline: `${ticked} selected`,
    // #50's banner — "50 selected. Select all 214 sends that match this
    // filter." — which is only worth saying once the page really is full. The
    // box it points at is server-rendered below the bar and is there from
    // first paint; this sentence is the half that needs live state.
    detail:
      ticked === pageSize && total > pageSize
        ? ` · that is every send on this page, and ${total} match this filter — the box below takes all of them`
        : "",
    emphasised: true,
  };
}
