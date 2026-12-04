"use client";

// The /sends selection bar's client enhancement (SHA-5908 / GH #50 §2).
//
// Sean asked for "selection (select all) buttons on the left" and then a bulk
// action over what is ticked. #50 spells out what that means: a header
// checkbox with a real indeterminate state when the page is partly selected,
// shift-click for a range, a live "N selected", and a Clear.
//
// ── What this component is NOT ────────────────────────────────────────────
//
// It is not the form, it does not render the table, and it owns nothing the
// server reads. The form, the header checkbox, every row checkbox, the Clear
// button, the Actions menu and the "select all that match this filter"
// checkbox are all ordinary server-rendered markup in src/app/sends/page.tsx.
// This renders one `<span>` of live text and attaches the three behaviours
// above to the form it finds itself in.
//
// Two reasons, both load-bearing:
//
//   1. THE FORM WORKS WITHOUT THIS. It is a plain GET form of real checkboxes
//      submitting to /sends/emails, the same grain as the rest of the screen
//      (chips are links, filters are a GET form). With JavaScript off an
//      operator can still tick rows, still tick "all that match", and still
//      submit — and what the server acts on is in the request, never in
//      client state.
//   2. THE MARKUP HAS TO STAY WHERE THE TESTS CAN READ IT. The DB-backed
//      screen tests walk the element tree a server component returns and do
//      NOT invoke function components (walkTree, in
//      tests/sends/list-filters-db.test.ts, and the note at the top of
//      src/app/sends/page.tsx). Markup moved into a component is invisible to
//      them, so "a superseded send is still on the report" and "the checkbox
//      column is labelled" would both go green by seeing nothing.
//
// Consequence of (1): the checked state lives in the DOM, so selecting a
// range or a whole page means writing `.checked` on those inputs, and the
// listeners are native rather than React's. That is confined to the one
// effect below.
//
// Deliberately no React context, which would be the obvious way to let a
// server-rendered bar read this count: `createContext` does not exist in
// React's `react-server` build, and the suite runs under
// `--conditions=react-server`, so a module-scope `createContext()` call
// crashes every test that merely IMPORTS the /sends page. Hooks are safe
// there because they are only ever called during a render the tests do not
// perform. This component is therefore self-sufficient: it finds its own
// form and subscribes to it.

import { useEffect, useRef, useState } from "react";

// What the bar SAYS is a pure function, not an expression down in the JSX:
// this component is invisible to the screen tests (walkTree does not invoke
// function components), so a sentence written here is a sentence nothing can
// check. See the header of that module.
import {
  describeSelection,
  type SelectionBarReading,
  type SelectionSubjectWords,
} from "@/lib/sends/selectionBar";
import {
  SELECT_ALL_MATCHING_PARAM,
  SELECT_PAGE_MARKER,
  SELECTED_ID_PARAM,
} from "@/lib/sends/selectionForm";

export function SelectionBar({
  pageSize,
  total,
  words,
}: {
  /** Rows rendered on this page — what the header checkbox takes. */
  pageSize: number;
  /** Rows matching the whole filter, across every page. */
  total: number;
  /**
   * Which list subject this bar sits above (SHA-5933 / GH #50 §6).
   *
   * /sends lists two subjects through this one component — sends, and
   * recipients with no send at all — and the bar's sentence names the rows.
   * Passed in rather than defaulted: see SelectionSubjectWords.
   */
  words: SelectionSubjectWords;
}) {
  const anchor = useRef<HTMLSpanElement | null>(null);
  const [reading, setReading] = useState<SelectionBarReading>(() =>
    describeSelection({ ticked: 0, allMatching: false, pageSize, total, words }),
  );

  useEffect(() => {
    const form = anchor.current?.closest("form");
    if (form === null || form === undefined) return;

    const rowBoxes = (): HTMLInputElement[] => [
      ...form.querySelectorAll<HTMLInputElement>(`input[name="${SELECTED_ID_PARAM}"]`),
    ];
    const headerBox = (): HTMLInputElement | null =>
      form.querySelector<HTMLInputElement>(`input[${SELECT_PAGE_MARKER}]`);
    /**
     * The "select all that match this filter" box — present only when the
     * filter matches more than one page, so this is legitimately null.
     *
     * It has to be read here because the SERVER reads it: `parseSendSelection`
     * lets it win over the ids a browser submits beside it, so a bar derived
     * from the row boxes alone would name a different set than the one the
     * action runs on.
     */
    const allBox = (): HTMLInputElement | null =>
      form.querySelector<HTMLInputElement>(`input[name="${SELECT_ALL_MATCHING_PARAM}"]`);

    /** Where the last plain click landed — the point a shift-click extends from. */
    let rangeAnchor: number | null = null;

    /** Mirror the DOM into the sentence, and into the header box's THREE states. */
    const sync = (boxes: HTMLInputElement[]): void => {
      const ticked = boxes.filter((box) => box.checked).length;
      setReading(
        describeSelection({
          ticked,
          allMatching: allBox()?.checked === true,
          pageSize,
          total,
          words,
        }),
      );
      const header = headerBox();
      if (header !== null) {
        header.checked = ticked > 0 && ticked === boxes.length;
        // The state #50 names explicitly, and the only one of the three with
        // no HTML attribute: without it a partly-selected page shows an
        // empty box, which reads as "nothing selected".
        header.indeterminate = ticked > 0 && ticked < boxes.length;
      }
    };

    /**
     * One listener, on `click` rather than `change`.
     *
     * `click` is what a checkbox dispatches for a pointer AND for the space
     * key, it carries `shiftKey`, and it fires after the browser has already
     * flipped the box — so `target.checked` is the state the operator just
     * asked for, which is what a range is extended with.
     */
    const onClick = (event: Event): void => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== "checkbox") return;
      const boxes = rowBoxes();

      if (target.hasAttribute(SELECT_PAGE_MARKER)) {
        for (const box of boxes) box.checked = target.checked;
        rangeAnchor = null;
        sync(boxes);
        return;
      }

      const index = boxes.indexOf(target);
      if (index === -1) {
        // The "all that match this filter" checkbox: no row state to touch —
        // ticking it does NOT tick the page, because the two modes are
        // alternatives on the wire and unticking it has to give the operator
        // their rows back. `click` fires after the browser flipped it, so the
        // re-read below switches the sentence into (or out of) matching mode.
        sync(boxes);
        return;
      }
      if (
        event instanceof MouseEvent &&
        event.shiftKey &&
        rangeAnchor !== null &&
        rangeAnchor !== index
      ) {
        const [from, to] = [rangeAnchor, index].sort((a, b) => a - b);
        for (let i = from; i <= to; i += 1) boxes[i].checked = target.checked;
      }
      rangeAnchor = index;
      sync(boxes);
    };

    /**
     * Clear is a real `<button type="reset">`; the browser unticks the boxes.
     *
     * `reset` fires BEFORE the form is reset, so the DOM still holds the old
     * ticks here and the zero state is written rather than read — including
     * the all-that-match box, which the reset also clears.
     */
    const onReset = (): void => {
      rangeAnchor = null;
      setReading(describeSelection({ ticked: 0, allMatching: false, pageSize, total, words }));
      const header = headerBox();
      if (header !== null) {
        header.checked = false;
        header.indeterminate = false;
      }
    };

    form.addEventListener("click", onClick);
    form.addEventListener("reset", onReset);
    // A back-navigation can restore ticked boxes — the all-that-match box
    // included — so read the DOM once on mount rather than assuming the
    // server-rendered zero.
    sync(rowBoxes());
    return () => {
      form.removeEventListener("click", onClick);
      form.removeEventListener("reset", onReset);
    };
  }, [pageSize, total, words]);

  // Which sentence, and whether it is a claim or an instruction, is decided
  // in selectionBar.ts; all that is left here is where the emphasis goes.
  //
  // `aria-live` because this text is the ONLY place one reading is stated. A
  // screen-reader operator who ticks a box hears that box's own label, so they
  // are never misled about what they just armed — but the matching-mode
  // sentence's second clause, "the N rows you ticked are ignored", is said
  // nowhere else, and it is the clause that disambiguates the both-ticked case
  // the parser exists to resolve. Without this it is sighted-only. `polite`
  // rather than `assertive`: it follows the operator's own click, so it should
  // queue behind the checkbox's label rather than interrupt it.
  return (
    <span
      ref={anchor}
      aria-live="polite"
      className={reading.emphasised ? "text-slate-900" : "text-slate-700"}
    >
      {reading.emphasised ? <strong>{reading.headline}</strong> : reading.headline}
      {reading.detail}
    </span>
  );
}
