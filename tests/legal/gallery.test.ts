// SHA-5853 / GH #42 item E: the /documents starter gallery is DATA-DRIVEN.
//
// Sean's ask is a property, not a feature: "a third template is a new module
// plus one array entry, with no gallery churn". A property like that decays
// silently — the next person adding a starter can always reach for one `if`
// on the page, and nothing fails. So it is held here two ways:
//
//   • the page SOURCE names no starter. Not a registry id, not a gallery
//     label, not a document slug, not a kind. A per-starter branch has to be
//     written with one of those strings in it, so forbidding the strings
//     forbids the branch.
//   • the page RENDERS the fields the registry carries, so "no starter
//     logic" cannot be achieved by dropping the data instead of using it.
//     That is the direction a source-only check would miss.
//
// Plus the filter itself, as a function over the registry: which starters are
// still offerable is the one piece of logic the gallery has, and with two
// msa-kind starters it has a case it did not have before — importing one MSA
// must not take the other off the shelf.

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  importableStarters,
  STARTER_TEMPLATES,
  TEMPLATE_DISCLAIMER,
} from "../../src/lib/legal/templates";

const PAGE = join(process.cwd(), "src", "app", "documents", "page.tsx");
const PAGE_SOURCE = readFileSync(PAGE, "utf8");

/**
 * The page source with comments removed.
 *
 * The prose in this repo's files explains WHY, and that prose legitimately
 * names starters — the gallery comment says "a fourth template". Scanning it
 * would make the test fail on an explanation, which teaches the next reader
 * to delete the explanation. Only code counts.
 *
 * Same stance, and the same reason, as `stripComments` in debrand.test.ts.
 */
function strippedPageSource(): string {
  return PAGE_SOURCE.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/^\s*\/\/.*$/gm, " ");
}

test("the gallery page names no individual starter", () => {
  const code = strippedPageSource();

  // Every string that could only appear in a per-starter branch. Taken from
  // the registry rather than written out, so a starter added later is
  // covered without touching this test.
  for (const t of STARTER_TEMPLATES) {
    for (const [what, value] of [
      ["registry id", t.slug],
      ["gallery label", t.galleryLabel],
      ["document slug", t.documentSlug],
      ["title", t.title],
    ] as const) {
      assert.ok(
        !code.includes(value),
        `src/app/documents/page.tsx names the ${what} "${value}" — the gallery must branch on ` +
          "no starter. Add the distinction as a field on StarterTemplate instead.",
      );
    }
  }

  // The kinds too, which is the subtler version of the same mistake: a
  // `t.kind === "msa"` special case would read as generic and is not.
  for (const kind of new Set(STARTER_TEMPLATES.map((t) => t.kind))) {
    assert.ok(
      !code.includes(`"${kind}"`),
      `src/app/documents/page.tsx branches on the kind "${kind}"`,
    );
  }

  // Not vacuous: the stripping must not have eaten the file.
  assert.ok(code.includes("importableStarters"), "the page no longer builds its gallery at all");
  assert.ok(code.length > 1000, `the page source collapsed to ${code.length} characters`);
});

test("the gallery renders every field the registry carries for it", () => {
  // The other direction: a page that named no starter because it rendered
  // nothing would pass the test above. Each of these is a field GH #42 adds
  // for the picker, and each must actually be read.
  const code = strippedPageSource();
  for (const field of ["galleryLabel", "description", "documentSlug", "isDefault", "title"]) {
    assert.ok(code.includes(`t.${field}`), `the gallery does not render ${field}`);
  }
  // The disclaimer stays visible — SHA-3086's rule, which #42 keeps.
  assert.ok(code.includes("TEMPLATE_DISCLAIMER"), "the gallery dropped the disclaimer");
  assert.match(TEMPLATE_DISCLAIMER, /not legal advice/);
  // And the form still posts the REGISTRY ID, which is what
  // importTemplateAction resolves. Posting the document slug would 404 on
  // the contributed starter, whose two ids differ.
  assert.ok(code.includes('name="template"'), "the import form lost its template field");
});

test("every starter declares the fields the picker needs", () => {
  for (const t of STARTER_TEMPLATES) {
    assert.ok(t.galleryLabel.length > 0, `${t.slug}: no gallery label`);
    assert.ok(t.description.length > 0, `${t.slug}: no description`);
    assert.ok(t.documentSlug.length > 0, `${t.slug}: no document slug`);
  }
});

// ── The filter: which starters are still offerable ──────────────────────────

test("nothing imported yet: the whole registry is offered", () => {
  assert.deepEqual(
    importableStarters([]).map((t) => t.slug),
    STARTER_TEMPLATES.map((t) => t.slug),
  );
});

test("importing one MSA does NOT take the other MSA off the shelf", () => {
  // THE CASE GH #42 CREATES. The filter is per document slug, so the second
  // msa-kind starter stays offerable after the first is imported. A
  // per-KIND filter — the obvious-looking reading of "one MSA at a time" —
  // would hide it here, and the acceptance criterion is about publishing,
  // not about what is on the shelf.
  const msaStarters = STARTER_TEMPLATES.filter((t) => t.kind === "msa");
  assert.ok(msaStarters.length >= 2, "GH #42's second MSA starter is not registered");

  const [first, second] = msaStarters;
  const offered = importableStarters([first.documentSlug]);
  assert.ok(
    offered.some((t) => t.slug === second.slug),
    "importing one MSA hid the other",
  );
  assert.ok(
    !offered.some((t) => t.slug === first.slug),
    "the imported starter is still being offered",
  );
});

test("a taken document slug hides exactly that starter, and nothing else", () => {
  for (const t of STARTER_TEMPLATES) {
    const offered = importableStarters([t.documentSlug]);
    assert.deepEqual(
      offered.map((s) => s.slug),
      STARTER_TEMPLATES.filter((s) => s.slug !== t.slug).map((s) => s.slug),
      `taking ${t.documentSlug} hid the wrong starters`,
    );
  }
});

test("an unrelated document the operator wrote hides nothing", () => {
  // An operator's own document at a slug no starter uses must not change the
  // gallery — the filter keys on the slug, not on the kind or the count.
  assert.deepEqual(
    importableStarters(["our-own-terms", "nda"]).map((t) => t.slug),
    STARTER_TEMPLATES.map((t) => t.slug),
  );
});

test("everything imported: the gallery is empty rather than conflicting", () => {
  // The page hides the section entirely at this point. What matters is that
  // the filter says so, instead of offering imports that createDocument
  // would refuse with a duplicate-slug conflict.
  assert.deepEqual(importableStarters(STARTER_TEMPLATES.map((t) => t.documentSlug)), []);
});
