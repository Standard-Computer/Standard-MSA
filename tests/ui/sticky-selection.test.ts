// SHA-5933 / GH #50: the /sends selection column is sticky, for real.
//
// #50's acceptance: "the table fits at 1440px or scrolls cleanly with the
// checkbox column sticky." Part A chose to scroll — the table is three
// columns wider than the SHA-4504 layout, which was built to just fit 1440px
// — and left the checkbox column scrolling away with everything else, so at a
// narrow width an operator ticking boxes cannot see which row they are on.
//
// ── Why this is a SOURCE assertion ─────────────────────────────────────────
//
// Nothing in this suite can lay out a table. The DB-backed screen tests walk
// the element tree a server component returns (walkTree, in
// tests/sends/list-filters-db.test.ts); there is no document, no CSS cascade
// and no scroll container, so "the column stays put when the table scrolls
// sideways" is not a question they can be asked. The repo's own pattern for
// markup nobody can render is to READ THE SOURCE — tests/ui/readable-text.test.ts
// parses `src` for every `embedCss` call site and for every slate text class,
// and this file is that pattern applied to three classes and a stacking
// order. The layout itself was checked in a browser at 1024px; what this
// defends against is the next edit dropping one of the three.
//
// ── The three things, and why each is load-bearing ─────────────────────────
//
//   1. `sticky left-0` ON THE CELLS. A sticky wrapper inside the
//      `overflow-x-auto` div would scroll with the content; the `<th>` and
//      `<td>` are the only elements in the right containing block.
//   2. AN OPAQUE BACKGROUND. A sticky cell with a transparent background has
//      the row's other columns slide under it and show through its text,
//      which looks like a rendering bug rather than a pinned column.
//   3. A STACKING ORDER BELOW THE STICKY BAR. The filter/count bar is
//      `sticky top-0`, in the same stacking context, and comes EARLIER in
//      the DOM — so at an equal z-index the cells paint over it and slide
//      across the bar on a vertical scroll. The bar therefore has to sit
//      strictly above the cells.
//
// Deliberately in its own file: tests/ui/readable-text.test.ts is open under
// PR #59, and this lane must not touch it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  SELECT_PAGE_MARKER,
  SELECTED_ID_PARAM,
} from "../../src/lib/sends/selectionForm";

const PAGE_REL = "src/app/sends/page.tsx";

// This repo's own source, not input — the same thing
// tests/ui/readable-text.test.ts and tests/api/openapi.test.ts do when test
// code reads the tree it is testing. No suppression needed: `PAGE_REL` is a
// literal, so the security rule is satisfied rather than silenced.
const src = readFileSync(path.join(process.cwd(), PAGE_REL), "utf8");

/** The name the page gives its sticky-cell class list. */
const STICKY_CONST = "STICKY_CELL";

/** `STICKY_CELL`'s actual value, read off its declaration. */
function stickyClasses(): string {
  const match = src.match(new RegExp(`const ${STICKY_CONST} = "([^"]*)"`));
  assert.ok(
    match !== null,
    `${PAGE_REL} no longer declares a ${STICKY_CONST} string — if the sticky column moved, ` +
      "move this test with it rather than deleting it",
  );
  return match![1];
}

/**
 * The opening tag of the `<th>` or `<td>` that encloses `index`.
 *
 * A backwards scan rather than a parse: the question is only which cell a
 * checkbox is written inside, and the page's cells never nest.
 */
function enclosingCell(index: number): { tag: string; open: string } {
  const before = src.slice(0, index);
  const start = Math.max(before.lastIndexOf("<td"), before.lastIndexOf("<th"));
  assert.ok(start !== -1, `the checkbox at offset ${index} is not inside a table cell`);
  const end = src.indexOf(">", start);
  assert.ok(end !== -1, `unterminated table cell at offset ${start}`);
  return { tag: src.slice(start, start + 3), open: src.slice(start, end + 1) };
}

/** Every offset at which `needle` appears. */
function offsets(needle: string): number[] {
  const found: number[] = [];
  for (let at = src.indexOf(needle); at !== -1; at = src.indexOf(needle, at + 1)) found.push(at);
  return found;
}

/** The `z-N` in a class list, or null. */
function zIndex(classes: string): number | null {
  const match = classes.match(/\bz-(\d+)\b/);
  return match === null ? null : Number(match[1]);
}

test("the sticky-cell class list pins the column, opaquely, with a z-index", () => {
  const classes = stickyClasses();
  assert.match(classes, /\bsticky\b/, `${STICKY_CONST} must make the cell sticky: "${classes}"`);
  assert.match(
    classes,
    /\bleft-0\b/,
    `${STICKY_CONST} must pin the cell to the left edge — a sticky cell with no inset ` +
      `never sticks: "${classes}"`,
  );
  assert.match(
    classes,
    /\bbg-(white|slate-50)\b/,
    `${STICKY_CONST} must give the cell an OPAQUE background, or the row's other columns ` +
      `slide under it and show through its text: "${classes}"`,
  );
  assert.notEqual(
    zIndex(classes),
    null,
    `${STICKY_CONST} must carry a z-index: without one the cell cannot be ordered against ` +
      `the sticky filter bar above the table: "${classes}"`,
  );
});

test("every selection checkbox — header and row, on BOTH list subjects — sits in a sticky cell", () => {
  // Scanned by the CONSTANT'S NAME, which is how the page spells both: the
  // header box is a computed-key spread (`{...{ [SELECT_PAGE_MARKER]: "" }}`)
  // and the row box is `name={SELECTED_ID_PARAM}`, so neither attribute's
  // literal value appears in the source at all.
  const headerCells = offsets("[SELECT_PAGE_MARKER]").map(enclosingCell);
  const rowCells = offsets("name={SELECTED_ID_PARAM}").map(enclosingCell);

  // /sends renders two tables — sends, and recipients with no send (GH #50
  // §6) — each with one header box and one row box. Asserted so this test
  // cannot pass by finding nothing, which is the failure mode a scan has.
  assert.ok(
    headerCells.length >= 2,
    `found ${headerCells.length} header select-all boxes in ${PAGE_REL}; both list subjects ` +
      "have one, so this scan is reading less than the page contains",
  );
  assert.ok(
    rowCells.length >= 2,
    `found ${rowCells.length} row checkboxes in ${PAGE_REL}; both list subjects have one, ` +
      "so this scan is reading less than the page contains",
  );

  for (const { tag, open } of [...headerCells, ...rowCells]) {
    assert.ok(
      open.includes(`\${${STICKY_CONST}}`),
      `a selection ${tag}> does not carry ${STICKY_CONST}, so the checkbox column scrolls ` +
        `away with the rest of the table: ${open.replace(/\s+/g, " ")}`,
    );
  }

  // The two constants are referenced BY NAME above, so the scan would keep
  // passing if either were renamed and the page updated — these pin the
  // identifiers this file hard-codes to the ones the wire contract exports.
  assert.equal(SELECTED_ID_PARAM, "id");
  assert.equal(SELECT_PAGE_MARKER, "data-select-page");
});

test("the sticky filter bar outranks the sticky column, so it cannot be slid over", () => {
  const cellZ = zIndex(stickyClasses());
  assert.notEqual(cellZ, null);

  const bars = [...src.matchAll(/className="(sticky top-0 [^"]*)"/g)].map((m) => m[1]);
  assert.ok(
    bars.length >= 2,
    `found ${bars.length} sticky top bars in ${PAGE_REL}; both list subjects have one`,
  );
  for (const bar of bars) {
    const barZ = zIndex(bar);
    assert.notEqual(barZ, null, `the sticky bar carries no z-index: "${bar}"`);
    assert.ok(
      barZ! > cellZ!,
      `the sticky bar is z-${barZ} and the sticky column is z-${cellZ}. Both are sticky and ` +
        "in the same stacking context, and the cells come LATER in the DOM — so at an equal " +
        "or lower z-index the checkbox column paints over the bar and slides across it when " +
        "the page scrolls down.",
    );
  }
});

test("both tables still scroll sideways rather than being squeezed", () => {
  // The other half of #50's acceptance — "fits at 1440px OR scrolls cleanly".
  // Part A chose to scroll, and a sticky column is only useful inside a
  // scroll container: remove the overflow and the column has nothing to stay
  // put against.
  const scrollers = offsets('className="overflow-x-auto"').length;
  assert.ok(
    scrollers >= 2,
    `found ${scrollers} horizontal scroll containers in ${PAGE_REL}; each list subject's ` +
      "table needs one for the sticky column to mean anything",
  );
});
