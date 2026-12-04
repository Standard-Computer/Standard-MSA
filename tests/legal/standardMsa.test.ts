// SHA-5802 / GH #35: the bundled default MSA is the contributed Master
// Service Agreement, transcribed — and still says what it said.
//
// tests/legal/debrand.test.ts already holds every starter to the no-leak /
// deployer's-brand bar, and this file does not repeat it. What it pins is
// the TRANSCRIPTION, which is the part a human cannot eyeball at 63k
// characters and the part a later edit can silently break:
//
//   • the conversion is complete — no single-brace `{token}` from the source
//     document survived, and every `{{token}}` the body uses has a source;
//   • GH #35's five pre-publish merge-field fixes are in the shipped text;
//   • the headings sit one level deeper than the source, so the body's top
//     level is h2 like the other starters and the page's h1 stays the title;
//   • the numeric commercial terms are editable DEFAULTS whose values still
//     render the figures the source document carried;
//   • the client/signer tokens read as prose on the public page and as real
//     values on a send — including the STA-9105 rule that no two generic
//     phrases may end up side by side;
//   • the whole thing still becomes a PDF.
//
// The body is pinned by length and digest as well. That is deliberate
// friction: this text is a legal document contributed for bundling, not
// prose this repo edits in passing, so any change to it must be a change
// someone meant to make.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { markdownToEmbedHtml } from "../../src/lib/legal/embedMarkdown";
import { markdownToPdfBlocks } from "../../src/lib/legal/pdfBlocks";
import { renderPdf } from "../../src/lib/legal/pdfRender";
import { mspValuesFrom } from "../../src/lib/legal/embedAssemble";
import {
  CURRENT_AGREEMENT_NAME,
  RETIRED_AGREEMENT_NAME_RE,
} from "../../src/lib/legal/retiredNames";
import { STANDARD_MSA_BODY, STANDARD_MSA_DEFAULTS } from "../../src/lib/legal/standardMsa";
import { STARTER_TEMPLATES, starterTemplate } from "../../src/lib/legal/templates";
import { GENERIC_PUBLIC, hasRawTokens, renderLegalBody } from "../../src/lib/legal/variables";
import { recipientMergeVars } from "../../src/lib/sends/merge";
import { normalizeRecipientInput } from "../../src/lib/sends/fields";
import { pdfText } from "./_pdfReadback";

/** The same unrelated third-party install the de-brand fence renders under. */
const DEPLOYER = mspValuesFrom({
  name: "Northwind Managed IT",
  legalName: "Northwind Managed IT LLC",
  address: "9 Example Way, Testville, OR 97000",
  ownerName: "Dale Example",
  email: "alerts@northwind.test",
  phone: "+1 555 0100",
  website: "https://northwind.test",
  supportEmail: "support@northwind.test",
  supportHours: "Monday-Friday 9am-6pm Pacific, excluding public holidays",
  legalUrl: "https://northwind.test/legal",
  venue: "Washington County, Oregon",
});

const PUBLIC = renderLegalBody(STANDARD_MSA_BODY, "public", DEPLOYER, STANDARD_MSA_DEFAULTS);

const TOKEN_RE = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;

function tokensUsed(body: string): string[] {
  return [...body.matchAll(TOKEN_RE)].map((m) => m[1].toLowerCase());
}

// ── The swap itself ─────────────────────────────────────────────────────────

test("the default MSA starter IS this body, and the generic example is gone", () => {
  const msa = starterTemplate("msa");
  assert.ok(msa, "there is no msa starter");
  assert.equal(msa.bodyMarkdown, STANDARD_MSA_BODY);
  assert.equal(msa.variables, STANDARD_MSA_DEFAULTS);
  assert.equal(msa.kind, "msa");

  // WHAT GH #35 ACTUALLY FORBADE was an ambiguous DEFAULT: keeping the brief
  // SHA-3086 example beside the real agreement would have made "the default
  // MSA" mean either of two things in the import picker. It did not forbid a
  // second MSA existing, and GH #42 / Sean's mail 6066 supersedes the
  // "exactly one msa starter" reading of it — a second, clearly-labelled and
  // described MSA is a choice an operator makes, not an ambiguity.
  //
  // What stays singular moved rather than disappeared: it is now the number
  // of MSAs an install has PUBLISHED, enforced in
  // src/lib/legal/authoring.ts's publishWithExclusivity on both publish
  // doors, and the loop below is still what keeps the example itself gone.
  //
  // So this stays a DECLARED set rather than becoming a count: a third
  // msa-kind starter that nobody wrote down here still reds.
  assert.deepEqual(
    STARTER_TEMPLATES.filter((t) => t.kind === "msa").map((t) => t.slug),
    ["msa", "coastal-networks-msa"],
  );
  // And `msa` is the one labelled default — the half of GH #35 that #42
  // explicitly keeps ("StandardMSA stays the labelled default"). Pinned as a
  // set too, so a second entry claiming the badge reds rather than racing.
  assert.deepEqual(
    STARTER_TEMPLATES.filter((t) => t.isDefault).map((t) => t.slug),
    ["msa"],
  );

  // The SHA-3086 example's own sentence and its own defaults, which no other
  // starter uses — if any of these came back, two MSAs are in the tree.
  for (const gone of [
    'This Master Service Agreement (the "Agreement") is made between',
    "{{payment_terms_days}}",
    "{{notice_period_days}}",
    "{{liability_cap_months}}",
  ]) {
    for (const t of STARTER_TEMPLATES) {
      assert.ok(!t.bodyMarkdown.includes(gone), `${t.slug} still carries "${gone}"`);
    }
  }

  assert.ok(STANDARD_MSA_BODY.startsWith("## Master Service Agreement\n"));
});

test("the body is the transcription that was reviewed, to the byte", () => {
  // Change the text deliberately and update these two; a drive-by edit fails
  // here rather than reaching a published agreement unnoticed.
  //
  // UPDATED ONCE, BY GH #47 / SHA-5894 — Sean's rename of the agreement. The
  // previous pin was 63521 bytes / 81415885b699db8e…; the body lost exactly
  // 6 characters, which is the whole evidence that the rename touched only
  // what it was allowed to touch. GH #47 §2 permits three edits to this body
  // — the heading, the opening sentence and the signature-block sentence —
  // and "Master Service" is two characters shorter than the name it replaced
  // at each of the three. 3 × 2 = 6. Any other wording change, anywhere in
  // 63k characters of contract, would land on a different number.
  assert.equal(STANDARD_MSA_BODY.length, 63515);
  assert.equal(
    createHash("sha256").update(STANDARD_MSA_BODY).digest("hex"),
    "766094cba143466891ae5f7877c647663df766e6fba81d9eee91f965b76da403",
  );
});

// ── The conversion is complete ──────────────────────────────────────────────

test("no source-syntax token survived the conversion", () => {
  // The failure mode of this lane: the source document is single-brace, this
  // renderer is double-brace, and a missed one is INVISIBLE — it is not a
  // token to `renderLegalBody`, so it renders as literal "{brand_phone}" in
  // a signed agreement instead of as a labelled blank.
  const single = [...STANDARD_MSA_BODY.matchAll(/(?<!\{)\{[a-z0-9_]+\}(?!\})/gi)].map((m) => m[0]);
  assert.deepEqual(single, [], `single-brace tokens survived: ${single.join(", ")}`);
  // And no source-vocabulary name is left under any syntax.
  assert.ok(!/brand_/.test(STANDARD_MSA_BODY), "a {brand_*} token name survived");
  assert.ok(!/client_signer_/.test(STANDARD_MSA_BODY), "a {client_signer_*} token name survived");
});

test("every token the body uses has a source, so nothing renders as a blank", () => {
  // Derived from the real modules rather than from a list kept here: a token
  // that loses its source elsewhere fails HERE, which is the point.
  const mspTokens = Object.keys(DEPLOYER).map((k) =>
    k.replace(/^msp/, "msp_").replace(/([a-z])([A-Z])/g, "$1_$2").toLowerCase(),
  );
  const known = new Set([
    ...mspTokens,
    "venue",
    ...Object.keys(GENERIC_PUBLIC),
    ...Object.keys(STANDARD_MSA_DEFAULTS),
  ]);
  const unknown = [...new Set(tokensUsed(STANDARD_MSA_BODY))].filter((t) => !known.has(t));
  assert.deepEqual(unknown, [], `tokens with no source: ${unknown.join(", ")}`);

  assert.ok(!hasRawTokens(PUBLIC), "a raw {{token}} survived rendering");
  assert.ok(!PUBLIC.includes("[unset:"), "a labelled blank under a full identity and the defaults");
});

// ── GH #35's five pre-publish merge-field fixes ─────────────────────────────

test("the five pre-publish merge-field fixes are in the shipped body", () => {
  const used = tokensUsed(STANDARD_MSA_BODY);
  const count = (t: string) => used.filter((u) => u === t).length;

  // 1. Every bare /legal link became the install's own legal URL — three
  //    clauses plus the acceptance wording, and no literal path anywhere.
  assert.equal(count("msp_legal_url"), 4);
  assert.ok(!STANDARD_MSA_BODY.includes("/legal"), "a literal /legal path is still in the body");

  // 2. Ticket submission names the install's phone and SUPPORT address (not
  //    its notification address — see variables.ts on msp_support_email).
  assert.equal(count("msp_phone"), 1);
  assert.equal(count("msp_support_email"), 1);
  assert.ok(!used.includes("msp_email"), "the notification address is not a contact in an agreement");

  // 3. Support hours are the operator's string, with no timezone baked in.
  assert.equal(count("msp_support_hours"), 1);
  for (const zone of ["CST", "CDT", "Central"]) {
    assert.ok(!STANDARD_MSA_BODY.includes(zone), `a timezone (${zone}) is hard-coded in the body`);
  }

  // 4. The governing-law venue is the install's.
  assert.equal(count("venue"), 1);
  assert.match(PUBLIC, /courts of Washington County, Oregon/);

  // 5. This version uses neither date token; it is a standing agreement
  //    accepted by conduct, so a blank "effective as of ___" would misstate
  //    how it takes effect.
  assert.ok(!used.includes("effective_date"), "{{effective_date}} is not part of this version");
  assert.ok(!used.includes("accepted_date"), "{{accepted_date}} is not part of this version");
  assert.match(PUBLIC, /This Agreement is a standing agreement/);
});

// ── Heading depth ───────────────────────────────────────────────────────────

test("headings sit one level deeper than the source document", () => {
  const levels = [...STANDARD_MSA_BODY.matchAll(/^(#{1,6}) /gm)].map((m) => m[1].length);
  const at = (n: number) => levels.filter((l) => l === n).length;
  // The page prints the title as its own h1 (src/app/legal/[slug]/page.tsx)
  // and the PDF prints it on the cover, so the body never opens an h1.
  assert.equal(at(1), 0, "the body must not compete with the page's h1");
  assert.equal(at(2), 5, "the title and the four section banners");
  assert.equal(at(3), 57, "the numbered clauses");
  assert.equal(at(4), 2, "the two signature labels");
  assert.equal(levels.length, 64);

  const html = markdownToEmbedHtml(PUBLIC);
  assert.ok(!html.includes("<h1"), "the embed emitted an h1 inside the body");
  assert.ok(html.includes("<h2"), "section headings");
  // h4 folds onto h3 in both renderers, so the signature labels still show.
  assert.ok(html.includes(">Client</h3>"), "the signature labels survived the fold");
});

// ── Numeric terms ───────────────────────────────────────────────────────────

test("the numeric terms are editable defaults carrying the source's figures", () => {
  // The values are pinned because they are the contributed document's own
  // commercial terms: an install that edits nothing must publish what the
  // source said, and a typo here would quietly change an agreement's money.
  assert.deepEqual(STANDARD_MSA_DEFAULTS, {
    nonsolicit_liquidated_damages: "$150,000.00",
    vendor_cost_increase_multiplier: "1.3",
    minimum_annual_increase_percent: "5",
    maximum_annual_increase_percent: "20",
    early_termination_percent: "90",
    facility_temperature_range_f: "60-80",
    facility_maximum_humidity_percent: "75",
    emergency_hourly_rate: "$180",
    late_interest_percent: "10",
    late_finance_charge_monthly_percent: "1.5",
    late_finance_charge_apr_percent: "18",
    service_quality_reduction_percent: "20",
  });

  // Prose holds no amount or rate (the company bar; also
  // tests/legal/authoring.test.ts across all starters) …
  assert.ok(!/[$€£]\s?\d/.test(STANDARD_MSA_BODY), "a currency amount is in the prose");
  assert.ok(!/\d\s?%/.test(STANDARD_MSA_BODY), "a percentage is in the prose");
  // … and no spelled-out duplicate was left beside a token to contradict it
  // once an operator edits the default.
  for (const spelled of ["five percent", "twenty percent", "ninety percent"]) {
    assert.ok(!STANDARD_MSA_BODY.includes(spelled), `"${spelled}" still shadows a token`);
  }

  // … while the DEFAULTS still put the source's figures on the page. The
  // negative half alone would pass on a template that had deleted the terms.
  for (const figure of [
    "not be less than $150,000.00",
    "equal to 1.3x the underlying cost increase",
    "a minimum of 5% each year",
    "and 20%.",
    "equal to 90% of the monthly recurring charges",
    "between 60-80 degrees Fahrenheit",
    "not exceeding 75% non-condensing",
    "emergency rate of $180 per hour",
    "A 10% interest charge",
    "finance charge of 1.5% per month (18% APR)",
    "lacking in quality by 20%",
  ]) {
    assert.ok(PUBLIC.includes(figure), `the rendered agreement lost "${figure}"`);
  }

  for (const key of Object.keys(STANDARD_MSA_DEFAULTS)) {
    assert.ok(STANDARD_MSA_BODY.includes(`{{${key}}}`), `unused default ${key}`);
  }
});

// ── The client side: prose in public, values on a send ──────────────────────

test("no two generic client phrases end up side by side (the STA-9105 rule)", () => {
  // ShadowPSA published "of Customer address on file, Customer address on
  // file, Customer address on file Customer address on file" by itemising a
  // client address into four tokens that all render generically on a public
  // page. This body names the address ONCE instead — and this is the check
  // that an editor cannot undo that by reaching for {{client_city}} again.
  //
  // It caught one when it was written: the acceptance line ran the
  // signatory's name, title and email together, which is why that line is
  // now the labelled form the Provider block uses.
  //
  // The joiners are an explicit list rather than a RegExp built from a
  // variable, which this repo's eslint-plugin-security flags (and which
  // tests/legal/debrand.test.ts avoids the same way). They cover the
  // punctuation a drafter actually separates two merge fields with, and the
  // three normalising regexes below are literals for the same reason.
  //
  // BREAKS ARE NORMALISED, NOT ENUMERATED, because an enumeration cannot
  // win here: the renderers treat many different raw sequences as the same
  // break, and the list can only ever hold the spellings somebody thought of.
  // Probed against the real renderers at this head, `AAA<joiner>BBB`:
  //
  //   joiner              markdownToEmbedHtml   markdownToPdfBlocks
  //   "  \n" (two spaces)  AAA<br>BBB            "AAA BBB"
  //   "   \n" (three+)     AAA<br>BBB            "AAA BBB"
  //   "\\\n" (backslash)   AAA<br>BBB            "AAA BBB"
  //   " \n" (one space)    AAA\nBBB  (one line)  "AAA BBB"
  //   "\t\n", "\n ", "\n"  AAA\nBBB  (one line)  "AAA BBB"
  //   "<br>", "<br/>"     AAABBB   (glued)     "AAABBB"
  //   "<br><br>"          AAABBB   (glued)     "AAABBB"
  //   "<!-- x -->"        AAABBB   (glued)     "AAABBB"
  //   "<span></span>"     AAABBB   (glued)     "AAABBB"
  //   "&nbsp;", "&#32;"   AAA BBB              "AAA BBB"
  //   ""  (nothing)       AAABBB   (glued)     "AAABBB"
  //   "  ", "   ", "\t"    AAA  BBB  (one line)  "AAA  BBB"
  //   " <br> ", "\t<br>\t"  AAA  BBB  (one line)  "AAA  BBB"
  //   U+2009, U+2002,      AAA BBB   (one line)  "AAA BBB"
  //     U+3000, U+2007, U+202F  (each one <p>, one block)
  //   U+200B (zero width)  AAABBB   (glued)     "AAABBB"
  //   "\n\n" (blank line)  two <p>s              two blocks
  //
  // Every row from `""` down to U+200B carries NO NEWLINE, and the whitespace
  // ones among them are the reason the third normalising regex below exists.
  // A run of whitespace with no newline in it is one rendered line in both
  // renderers: the embed emits the run verbatim into a single <p> and HTML
  // collapses it to one space on display, and the PDF keeps it inside one
  // block's run text. So "AAA  BBB" in those cells is one line that reads
  // "AAA BBB", not two lines — the STA-9105 defect, same as every other row
  // but the last. (U+3000 is the one HTML does not collapse on display: it
  // stays a visible wide gap. Still one line, so still the defect.)
  //
  // Every row but the last puts the two phrases on ONE rendered line, so
  // every row but the last is the STA-9105 defect. The hole an enumeration
  // leaves sat BETWEEN two values it already held — "\n" (zero spaces) and
  // "  \n" (two) were both listed while " \n" (one) was not — and trailing
  // whitespace is invisible in an editor, which makes it the easiest of these
  // to introduce by accident, not the hardest. So the body is flattened
  // before matching — breaks onto the canonical "\n", and every run of
  // whitespace that is NOT a newline onto a single space — and the empty
  // joiner is in the list
  // because two tokens written with nothing between them is both the ugliest
  // shape (the phrases touch, in both renderers) and the one no separator
  // list can hold.
  //
  // `<br>` FLATTENS TO NOTHING, NOT TO "\n", and the table row above is why:
  // both renderers GLUE across a `<br>`, so the empty joiner is the faithful
  // normalisation of it and "\n" was a guess that happened to catch the
  // single spelling. It mattered: with `<br>` → "\n", `<br><br>` normalised
  // to "\n\n" and so landed in the blank-line carve-out below — which is
  // exempt *because* a blank line means two paragraphs, and `<br><br>`
  // renders one glued line. The arm broke the invariant its own carve-out
  // states. (N1 of PR #38's round-5 review, measured true: `<br><br>` was
  // 8/2 with this check green at the previous head, 7/3 now.)
  //
  // BUT DELETING THE TAG LEAVES THE WHITESPACE AROUND IT, and on its own that
  // traded two shapes for six. ` <br> ` flattens to a run of two spaces with
  // NO NEWLINE, which the newline regex does not touch — it only collapses
  // whitespace adjacent to a newline — and which no entry in JOINERS holds,
  // since the list has one space and comma-plus-two-spaces but not two
  // spaces. Measured: with the tag deleted and nothing else, ` <br> `,
  // `  <br>  `, `\t<br>\t`, NBSP`<br>`NBSP, ` <BR> ` and ` <br/> ` all went
  // from caught to uncaught while `<br><br>` and `<br> <br>` went the other
  // way — net minus four. So WHITESPACE RUNS COLLAPSE TO ONE SPACE as the
  // third step, which is both the fix for those six and the close of a whole
  // family the note below used to list as a gap. (N1 of round 6, which
  // corrected round 5's own prescription; measured here from a baseline taken
  // before the fix, and the mechanism re-probed against both renderers rather
  // than taken from the review.)
  //
  // AND THAT STEP IS THE COMPLEMENT OF `\n`, NOT A LIST OF THREE CHARACTERS.
  // It was first written `[ \t\u00a0]`, which is the same enumeration mistake
  // this note argues against six paragraphs above: space, tab and NBSP are
  // the three spellings somebody thought of, and every other whitespace
  // character stayed invisible to the check. Measured at the previous head,
  // each 8/2 with this check GREEN — U+2009 THIN SPACE, U+2002 EN SPACE,
  // U+3000 IDEOGRAPHIC SPACE, U+2007 FIGURE SPACE, U+202F NARROW NBSP, a run
  // of two thin spaces, and a space followed by a thin space. Probed against
  // the renderers rather than reasoned about: each is ONE <p> and ONE PDF
  // block, reading "AAA BBB" or "AAA  BBB", so each is the STA-9105 defect
  // exactly like the rows in the table. The class is now `[^\S\n]` — all of
  // JavaScript's whitespace except the line feed the second step has just
  // made canonical — so the step covers the family instead of a sample of it,
  // and it is still a literal RegExp for eslint-plugin-security's sake.
  // Note what that buys for free: U+FEFF is in `\s`, so the zero-width
  // no-break space collapses too (measured 7/3, RED). (N1 of round 7.)
  //
  // That third step makes three JOINERS entries unreachable rather than
  // wrong: ",  " now normalises to ", ", NBSP to " ", and "  \n" was already
  // dead to the newline regex. They are kept because the list documents the
  // punctuation a drafter actually writes between two merge fields, which is
  // a different question from what survives normalisation.
  //
  // One trap worth leaving written down: STANDARD_MSA_BODY is a TEMPLATE
  // LITERAL, so a lone `\` at the end of a line there is a JavaScript line
  // continuation and never reaches markdown — planting a "backslash break"
  // the obvious way actually plants the zero-separator shape. The markdown
  // backslash break has to be written `\\` in the source. Both shapes are
  // covered, by the normalisation and by the empty joiner respectively.
  //
  // Measured at this head, each mutant planted in the Client signature block
  // ({{client_city}} after {{client_address}}) and reverted from a pristine
  // copy, never `git checkout --`:
  //
  //   - shipped body: 10/0. No false positive — the flattening leaves the
  //     signature block as `**the Client**\n` + the address, so the joiner
  //     there is still `**\n` and not a bare break. That block is not the
  //     defect anyway: it is labelled, and one phrase per line is how a
  //     signature block should read.
  //   - these adjacency shapes, NAMED AND NOT COUNTED for the same reason the
  //     gaps below are — nothing, one/two/three/five spaces, tab, NBSP,
  //     newline-then-space, bare newline, the two-spaces-then-newline hard
  //     break, <br>, <br/>, <br><br>, <br> <br>, both backslash spellings,
  //     each of <br>, <BR> and <br/> wrapped in spaces, two spaces, tabs or
  //     NBSPs, and each of the seven Unicode space shapes listed above (plus
  //     U+2003, U+1680, form feed, vertical tab and U+FEFF, probed here for
  //     the same reason) — each 7/3 with THIS check among the failures.
  //
  //     Before any flattening landed (d6331e5), FOUR of them were caught, and
  //     they were caught by bare list membership rather than by any
  //     normalisation: one space, NBSP, bare newline, and the
  //     two-spaces-then-newline hard break — the four JOINERS entries that
  //     happen to be whitespace. Everything else on that list, including a
  //     bare two-space run and the zero-separator shape, published
  //     identically and passed.
  //
  //     Two earlier drafts of this bullet were measured FALSE, which is why it
  //     no longer carries a total. One said 15 and listed two, three and five
  //     spaces and a tab among them, at a head where deleting the `<br>` tag
  //     had left those four as bare horizontal runs, 8/2 and green. Its
  //     replacement said 24 over an enumeration of 27, and said "only two"
  //     were caught before the flattening where the measurement says four,
  //     naming "exactly two spaces" for what was actually the hard break — a
  //     bare two-space run was green there. (N2/N3 of round 7, both measured
  //     true here against d6331e5 before being written down.)
  //   - un-bold the signature block, i.e. the plain adjacency: REDS, as it
  //     did before. With the flattening removed it goes green with only the
  //     digest red, so this is load-bearing, not decoration.
  //   - the named gaps &nbsp;, &#32;, <!-- x -->, <span></span>, U+200B and
  //     the bolded adjacency: 8/2, this check green. They are listed as
  //     mutants that DO NOT red on purpose — a gap nobody has measured is
  //     indistinguishable from one nobody has.
  //   - the blank-line carve-out: 8/2, green, for the semantic reason set out
  //     at the end of this note and not by accident.
  //
  // REMAINING GAPS — NAMED, NOT COUNTED, and the list is not claimed
  // complete. Every count this note has carried has since been measured
  // false: "after round 3 this is the only one" (N1 of round 5), then "TWO
  // FAMILIES" while plain horizontal whitespace runs were a third (N2 of
  // round 6), then the 15-shape bullet, then the 24-over-27 that replaced it.
  // What is open-ended should not be written down as a total. The ones that
  // are measured green here:
  //
  //   - EMPHASIS. A phrase wrapped in emphasis pushes the real joiner out of
  //     the list, so the BOLDED form of the same adjacency is invisible here
  //     (measured: 8/2, this check green).
  //   - THINGS THAT RENDER TO NOTHING OR TO A SPACE WITHOUT BEING WHITESPACE.
  //     Inline HTML and entities — `&nbsp;`, `&#32;`, `<!-- comment -->`,
  //     `<span></span>` — and literal invisible characters outside `\s`, of
  //     which U+200B ZERO WIDTH SPACE is the measured example (8/2, green,
  //     and one glued PDF block reading "AAABBB", so it is the defect). Note
  //     the near miss that makes this family worth stating precisely: its
  //     neighbour U+FEFF *is* in `\s`, so the third normalising step catches
  //     that one (7/3) and not this one. The family has no finite spelling
  //     list, which is the honest reason it is a gap and not an oversight.
  //
  // `<br>` in all its spellings belonged to that second family, and WHITESPACE
  // RUNS WITH NO NEWLINE were a third; both are closed by the three
  // normalising steps, measured, not by any new list entry. "Whitespace" there
  // means `\s` minus the newline and nothing narrower — an earlier draft of
  // this very sentence claimed the family was closed while the step read
  // `[ \t\u00a0]` and seven Unicode space shapes were green (N1 of round 7,
  // reproduced here from a baseline at the previous head before being fixed).
  //
  // These are reachable only by matching RENDERED TEXT CONTENT rather than raw
  // markdown, and that is a design decision rather than a one-line fix —
  // measured, so the claim is not just asserted: running this same joiner
  // list over the concatenated run text of each markdownToPdfBlocks block
  // reds the SHIPPED body, 12 hits, all of them the labelled Client
  // signature block ("the Client" + "the Client's address of record", joined
  // by the space the hard break becomes in a PDF paragraph). A rendered-text
  // check therefore needs a notion of "labelled block" before it can replace
  // this one. The body digest and the send arm below cover both families
  // meanwhile. (N2/N3 of PR #38's review: the note here claimed in round 1
  // that covering the hard break "would fail the suite on correct content",
  // and in round 2 that the break family was covered when only one spelling
  // of it was. Both were measured false.)
  //
  // NOT a gap, deliberately, and the reason is semantic rather than
  // mechanical: two generic phrases separated by a BLANK LINE IN THE MARKDOWN
  // are two PARAGRAPHS — markdownToPdfBlocks returns two blocks and the embed
  // two <p>s, where every other spelling above returns one line. One phrase
  // per paragraph is ordinary document structure, not the STA-9105 run-on.
  // This carve-out is about the source sequence "\n\n" only. `<br><br>` is
  // not a blank line — it renders as one glued line and is caught.
  // Measured, so that the reason is not mistaken for a constraint:
  // collapsing "\n\n" as well leaves the shipped body 10/0 green and WOULD
  // catch the blank-line plant (7/3). So excluding it is a judgement about
  // what counts as the defect, not something false positives force. (An
  // earlier draft of this note claimed it "would red on correct content".
  // That was wrong, and non-blocking finding 1 of round 4 is right.)
  const JOINERS = ["", " ", ", ", ",  ", " (", ", (", "; ", " - ", " — ", " ", "\n", "  \n"];
  const FLAT = PUBLIC
    .replace(/<br\s*\/?>/gi, "")
    .replace(/[^\S\n]*\\?[^\S\n]*\r?\n[^\S\n]*/g, "\n")
    .replace(/[^\S\n]+/g, " ");
  const phrases = Object.values(GENERIC_PUBLIC);
  for (const a of phrases) {
    for (const b of phrases) {
      for (const joiner of JOINERS) {
        assert.ok(
          !FLAT.includes(`${a}${joiner}${b}`),
          `two generic phrases are adjacent: "${a}${joiner}${b}"`,
        );
      }
    }
  }
});

test("client and signer tokens are prose on /legal and real values on a send", () => {
  for (const generic of [
    "the Client",
    "the Client's address of record",
    "the applicable quote or order form",
    "the Client's authorized signatory",
  ]) {
    assert.ok(PUBLIC.includes(generic), `the public page lost "${generic}"`);
  }

  // Through the real send path, not a hand-built record: this is the merge
  // function src/app/sends/actions.ts calls.
  const vars = recipientMergeVars(
    normalizeRecipientInput({
      email: "ops@acme.test",
      fullName: "Jane Example",
      companyName: "Acme Dental",
      legalName: "Acme Dental PC",
      address: "41 Example Street, Portland, OR 97201",
      phone: "+1 555 0199",
    }),
  );
  const filled = renderLegalBody(STANDARD_MSA_BODY, "filled", DEPLOYER, STANDARD_MSA_DEFAULTS, vars);
  assert.ok(filled.includes("Acme Dental PC"), "the client's legal name did not reach the send");
  assert.ok(filled.includes("41 Example Street, Portland, OR 97201"), "nor its address");
  assert.ok(filled.includes("Jane Example"), "nor the signatory");
  assert.ok(!filled.includes("the Client's address of record"), "generic address wording survived a send");
  assert.ok(!hasRawTokens(filled), "a raw {{token}} survived a send");

  // The public render of the SAME body saw none of it — the structural half
  // of the guarantee (renderLegalBody drops recipient values unless filled).
  const leaked = renderLegalBody(STANDARD_MSA_BODY, "public", DEPLOYER, STANDARD_MSA_DEFAULTS, vars);
  for (const value of Object.values(vars)) {
    assert.ok(!leaked.includes(value), `${value} reached a public surface`);
  }
});

// ── Still a PDF ─────────────────────────────────────────────────────────────

test("the whole agreement still downloads as a PDF (#22 holds for this length)", async () => {
  // The title comes from the starter, exactly as the real route does
  // (src/app/legal/[slug]/[version]/pdf/route.ts passes the document's own
  // title), so a title that stopped matching the body is visible here too.
  const bytes = await renderPdf(markdownToPdfBlocks(PUBLIC), {
    title: starterTemplate("msa")!.title,
    version: 1,
    effectiveDate: "2026-12-03",
    draft: false,
    mspName: "Northwind Managed IT",
    sourceUrl: "https://northwind.test/legal/msa/1",
    generatedAt: new Date("2026-12-03T12:00:00Z"),
  });
  const text = pdfText(bytes);

  // A short body would also "produce a PDF", so assert the length arrived:
  // the first clause and the final acceptance wording are tens of pages
  // apart, and the tail is where a truncation would hide.
  const first = text.indexOf("Parties and Relationship");
  const last = text.indexOf("Agreement Acceptance");
  assert.ok(first !== -1, "the opening clause is not in the PDF");
  assert.ok(last > first, "the closing clause is not after it");
  assert.ok(text.length > 50_000, `only ${text.length} chars of text came back out`);
  assert.ok(text.includes("Northwind Managed IT LLC"), "the deployer's brand is not in the PDF");
  assert.ok(!text.includes("{{"), "a raw token reached the PDF");
  assert.ok(!text.includes("[unset:"), "a labelled blank reached the PDF");

  // The cover line and the body's own first heading are the same words, in
  // that order. This assertion pair has now survived the name moving TWICE:
  // SHA-5802 made the title match the body under the name GH #47 later
  // retired, and GH #47 moved both onto Sean's ruling, "Master Service
  // Agreement". What it has always checked is that the two AGREE, so the
  // direction of the rename never mattered — only that one string names both.
  const name = CURRENT_AGREEMENT_NAME;
  assert.equal(text.indexOf(name), 0, `the PDF does not open "${name}": ${text.slice(0, 80)}`);
  assert.ok(
    text.indexOf(name, 1) > 0 && text.indexOf(name, 1) < first,
    "the body's own opening heading is not under the cover line",
  );
  // The retired name, which must not survive anywhere in the rendered bytes.
  // Asserted against the OLD name: a guard that named the CURRENT title
  // would contradict the assertion three lines up and fail on every run,
  // which is what a blind rename of this line produced. The needle comes
  // from ../../src/lib/legal/retiredNames.ts rather than being spelled out,
  // for the reason that module gives.
  assert.doesNotMatch(text, RETIRED_AGREEMENT_NAME_RE, "the pre-GH-#47 title reached the PDF");
});
