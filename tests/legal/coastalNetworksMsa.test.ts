// SHA-5853 / GH #42: the Coastal Networks MSA starter is a TRANSCRIPTION,
// and this file is the pin that says so.
//
// The body is 62k characters of a Managed Service Agreement contributed for
// bundling. No human eyeballs that, and a later drive-by edit — a reflowed
// paragraph, a "tidied" title, a dropped clause — would reach a published
// agreement with nothing to catch it. So the shipped module is held against
// ./fixtures/coastal-networks-msa-tokenized.md, which is GH #42's first
// comment's body byte-for-byte, and the ONLY difference the module is
// allowed to have is the markdown-heading step src/lib/legal/
// coastalNetworksMsa.ts's header documents.
//
// ── WHY IT IS BUILT THIS WAY ────────────────────────────────────────────────
//
// The obvious shape — collapse all whitespace on both sides and compare — is
// specifically wrong here, and worse than no test at all, because it reads
// as covered while passing on arbitrarily re-flowed prose: every paragraph
// break in the document could be moved and it would still be green. The
// heading step DOES change line structure, so a test has to be exact about
// the change rather than blind to the whole class it belongs to.
//
// Three layers, each exact:
//
//   1. CONTENT FIDELITY. The sequence of non-whitespace characters, with the
//      heading markers removed, compared byte-for-byte. Any changed, added,
//      deleted or reordered word, token or punctuation mark reds this — and
//      it reds ONLY on those, which is its diagnostic value beside layer 3:
//      a failure here means the WORDS moved, not the line breaks.
//
//   2. STRUCTURAL FIDELITY, ENUMERATED AS DATA. `PROMOTED_SECTIONS` below
//      names all thirty section numbers and their titles by hand. For each,
//      the fixture must carry the matching source line, the module's heading
//      text must equal that line's title part, and the module's next
//      paragraph must equal that line's remainder verbatim. The four lines
//      that LOOK like section numbers and are not (`CARVE_OUT_ITEMS`) are
//      enumerated too, and must survive untouched. The point of enumerating
//      rather than deriving is that the test NAMES which thirty lines were
//      split, so a thirty-first split is a failure rather than a silent
//      re-derivation.
//
//   3. RECONSTRUCTION. The whole module body, rebuilt from the fixture plus
//      that enumerated data, compared for equality. Layers 1 and 2 are each
//      a property of the transcription; this one is the whole of it.
//
// It also pins the fixture's own digest, GH #42's token inventory and the
// four draft defaults, so none of the above can be satisfied by a fixture
// that drifted.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { markdownToEmbedHtml } from "../../src/lib/legal/embedMarkdown";
import { mspValuesFrom } from "../../src/lib/legal/embedAssemble";
import {
  COASTAL_NETWORKS_MSA_BODY,
  COASTAL_NETWORKS_MSA_DEFAULTS,
} from "../../src/lib/legal/coastalNetworksMsa";
import { hasRawTokens, renderLegalBody } from "../../src/lib/legal/variables";

const FIXTURE = readFileSync(
  join(import.meta.dirname, "fixtures", "coastal-networks-msa-tokenized.md"),
  "utf8",
);

// ── The fixture is the body that was published and verified ─────────────────

test("the fixture is GH #42's comment body, to the byte", () => {
  // Measured on the comment as received (GH #42 comment 7388712337). If a
  // fetch of that comment ever disagrees with these two numbers, the fixture
  // is not the document and nothing below this line means anything.
  assert.equal(FIXTURE.length, 61750);
  assert.equal(
    createHash("sha256").update(FIXTURE).digest("hex"),
    "226aa3e11775573e063733ea64151e30cd37d7c3a91a7edf8c01f2d704990067",
  );
});

test("the token inventory is GH #42's eight tokens, with its counts, and nothing else", () => {
  // Counted from the fixture rather than asserted about the module, so this
  // describes the DOCUMENT; layer 3 below is what carries it to the module.
  const counts = new Map<string, number>();
  for (const [, name] of FIXTURE.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi)) {
    counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1);
  }
  assert.deepEqual(
    [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    [
      ["change_of_control_voting_equity_percent", 1],
      ["client_insurance_minimum", 1],
      ["covered_person_liquidated_damages_percent", 1],
      ["msp_legal_name", 1],
      ["msp_legal_url", 3],
      ["msp_name", 1],
      ["vendor_support_preapproval_threshold", 1],
      ["venue", 3],
    ],
  );

  // Single-brace tokens are the invisible failure of a tokenization: they
  // are not tokens to renderLegalBody, so one would publish as literal
  // "{venue}" in a signed agreement rather than as a labelled blank.
  const single = [...FIXTURE.matchAll(/(?<!\{)\{[a-z0-9_]+\}(?!\})/gi)].map((m) => m[0]);
  assert.deepEqual(single, [], `single-brace tokens in the fixture: ${single.join(", ")}`);
});

test("the four draft defaults are the source document's own figures", () => {
  // GH #42's table. The values matter as much as the keys: the whole point
  // of a default is that an operator who changes nothing publishes the terms
  // the contributed document carried.
  assert.deepEqual(COASTAL_NETWORKS_MSA_DEFAULTS, {
    vendor_support_preapproval_threshold: "$100",
    client_insurance_minimum: "$1,000,000",
    covered_person_liquidated_damages_percent: "50",
    change_of_control_voting_equity_percent: "50",
  });
  // And each is actually used, which is authoring.test.ts's bar for a
  // starter — checked here too because this module's body is the thing
  // declaring them, and it is testable before the starter entry exists.
  for (const key of Object.keys(COASTAL_NETWORKS_MSA_DEFAULTS)) {
    assert.ok(
      COASTAL_NETWORKS_MSA_BODY.includes(`{{${key}}}`),
      `the body does not use its own default ${key}`,
    );
  }
});

// ── Layer 1: content fidelity ───────────────────────────────────────────────

/** The heading markers the one permitted step adds, and nothing else. */
const HEADING_MARKER = /^#{2,3} /;

/** The complement of whitespace: what the words actually are. */
function nonWhitespace(text: string): string {
  return text.replace(/\s+/g, "");
}

function withoutHeadingMarkers(body: string): string {
  return body
    .split("\n")
    .map((line) => line.replace(HEADING_MARKER, ""))
    .join("\n");
}

test("content fidelity: the words, tokens and punctuation are the fixture's, in order", () => {
  // Deliberately NOT a whitespace-insensitive comparison of the whole text —
  // see the file header. This compares the non-whitespace SEQUENCE, so a
  // changed word, an added or deleted clause and a reordering each fail,
  // while the heading step's line splits (which only move whitespace) do
  // not. Layer 3 is what holds the whitespace itself.
  const shipped = nonWhitespace(withoutHeadingMarkers(COASTAL_NETWORKS_MSA_BODY));
  const source = nonWhitespace(FIXTURE);
  if (shipped !== source) {
    // A 61k-character inequality is unreadable as an assert diff, so point
    // at the first divergence instead.
    let i = 0;
    while (i < shipped.length && i < source.length && shipped[i] === source[i]) i += 1;
    assert.fail(
      `the transcription diverges from the fixture at non-whitespace character ${i}: ` +
        `shipped "…${shipped.slice(Math.max(0, i - 60), i + 40)}…" vs ` +
        `fixture "…${source.slice(Math.max(0, i - 60), i + 40)}…"`,
    );
  }
  // A vacuity guard: an empty-vs-empty comparison would also be "equal".
  assert.ok(source.length > 50_000, `the fixture collapsed to ${source.length} characters`);
});

// ── Layer 2: the heading step, enumerated ───────────────────────────────────

/** A source line that opens with a bare section number. */
const NUMBERED_LINE = /^(\d{1,2})\.(\s+)(.*)$/;

/**
 * The thirty sections promoted to `## {n}. {TITLE}`, written out by hand.
 *
 * Hand-written on purpose. A derived list would re-derive whatever the
 * module did and agree with it; these titles are typed from the source and
 * checked against the fixture below, so the module cannot define its own
 * idea of where a title ends. Four of the thirty (1, 2, 7, 30) are
 * standalone labels in the source and have no remainder; the other
 * twenty-six are split out of a run-on line.
 */
const PROMOTED_SECTIONS: readonly { n: number; title: string }[] = [
  { n: 1, title: "GENERAL REQUIREMENTS & CONDITIONS." },
  { n: 2, title: "CONFIDENTIALITY AND NON-DISCLOSURE." },
  { n: 3, title: "PROVISION OF MATERIALS AND SERVICES TO MSP." },
  { n: 4, title: "RESPONSIBILITY FOR EQUIPMENT." },
  { n: 5, title: "CLIENT DATA OWNERSHIP AND RESPONSIBILITY." },
  { n: 6, title: "INTELLECTUAL PROPERTY." },
  { n: 7, title: "LICENSE AGREEMENTS." },
  { n: 8, title: "MSP’S EMPLOYEES, AGENTS OR SUBCONTRACTORS." },
  { n: 9, title: "WARRANTY." },
  { n: 10, title: "SOFTWARE HARDWARE & SECURITY." },
  { n: 11, title: "CLIENT CYBER SECURITY." },
  { n: 12, title: "REGULATORY COMPLIANCE." },
  { n: 13, title: "UNAUTHORIZED INFORMATION TRANSFER." },
  { n: 14, title: "EXTRAORDINARY EVENTS." },
  { n: 15, title: "LIMITATION OF LIABILITY." },
  { n: 16, title: "MUTUAL INDEMNIFICATION AND HOLD HARMLESS." },
  { n: 17, title: "MSP INSURANCE." },
  { n: 18, title: "CLIENT INSURANCE." },
  { n: 19, title: "DISCLAIMERS." },
  { n: 20, title: "SEVERABILITY." },
  { n: 21, title: "AMENDMENT." },
  { n: 22, title: "RELATIONSHIP." },
  { n: 23, title: "LAW." },
  { n: 24, title: "WAIVER." },
  { n: 25, title: "FORCE MAJEURE." },
  { n: 26, title: "ASSIGNMENT." },
  { n: 27, title: "Survival." },
  { n: 28, title: "Artificial Intelligence." },
  { n: 29, title: "MSP Business Continuity." },
  { n: 30, title: "ENTIRE AGREEMENT AND ASSENT." },
];

/**
 * The four lines that open with a bare number and are NOT sections.
 *
 * They are the carve-out items of §2.4 ("Confidential Information … shall
 * not include any information that: 1. is or becomes generally known …"),
 * so they are list items inside §2 and stay a markdown ordered list.
 * Promoting them would have published a second, duplicate "## 1." heading
 * and torn four fragments out of a clause. They open LOWERCASE, which is
 * the structural tell, and the test asserts that rather than taking the
 * enumeration's word for it.
 */
const CARVE_OUT_ITEMS: readonly { n: number; opens: string }[] = [
  { n: 1, opens: "is or becomes generally known" },
  { n: 2, opens: "was known to the Receiving Party" },
  { n: 3, opens: "is received from a third-party" },
  { n: 4, opens: "was independently developed" },
];

type SourceLine = {
  /** 1-based line number in the fixture, for failure messages. */
  lineNumber: number;
  line: string;
  n: number;
  /** The title sentence: up to and including the first ". " in the line. */
  title: string;
  /** Everything after the title, with the separating spaces consumed. */
  remainder: string;
  /** The fixture line that follows, which the step must leave alone. */
  next: string | undefined;
};

/** Every fixture line opening with a bare section number, in order. */
function numberedSourceLines(): SourceLine[] {
  const out: SourceLine[] = [];
  const lines = FIXTURE.split("\n");
  lines.forEach((line, index) => {
    const match = NUMBERED_LINE.exec(line);
    if (!match) return;
    const rest = match[3];
    const breakAt = rest.indexOf(". ");
    const title = breakAt === -1 ? rest : rest.slice(0, breakAt + 1);
    out.push({
      lineNumber: index + 1,
      line,
      n: Number(match[1]),
      title,
      remainder: rest.slice(title.length).replace(/^ +/, ""),
      next: lines[index + 1],
    });
  });
  return out;
}

/**
 * The fixture's numbered lines, split into the promoted sections and the
 * carve-out items, against the two enumerations above.
 *
 * Partitioned on (number, title) rather than on position: that is what makes
 * "§1" and the carve-out's "1." distinguishable at all, since they share a
 * number and nothing else.
 */
function partitionNumberedLines(): { sections: SourceLine[]; carveOuts: SourceLine[] } {
  // Keyed by the heading text the step would produce, which is a total
  // function of exactly the pair being matched on.
  const headings = new Set(PROMOTED_SECTIONS.map((s) => `${s.n}. ${s.title}`));
  const sections: SourceLine[] = [];
  const carveOuts: SourceLine[] = [];
  for (const source of numberedSourceLines()) {
    (headings.has(`${source.n}. ${source.title}`) ? sections : carveOuts).push(source);
  }
  return { sections, carveOuts };
}

test("the fixture's numbered lines are exactly the thirty sections and the four carve-outs", () => {
  const { sections, carveOuts } = partitionNumberedLines();

  // The total is the claim that nothing was missed in either direction: a
  // thirty-first numbered line in the fixture lands in `carveOuts` and fails
  // the second assertion below rather than being quietly ignored.
  assert.equal(sections.length + carveOuts.length, 34);

  assert.deepEqual(
    sections.map((s) => ({ n: s.n, title: s.title })),
    PROMOTED_SECTIONS.map((s) => ({ n: s.n, title: s.title })),
    "the fixture's section lines are not the enumerated thirty, in order",
  );

  assert.equal(carveOuts.length, CARVE_OUT_ITEMS.length);
  carveOuts.forEach((source, i) => {
    const expected = CARVE_OUT_ITEMS[i];
    assert.equal(source.n, expected.n, `fixture line ${source.lineNumber}: wrong carve-out number`);
    const text = source.line.replace(NUMBERED_LINE, "$3");
    assert.ok(
      text.startsWith(expected.opens),
      `fixture line ${source.lineNumber}: expected the carve-out opening "${expected.opens}", got "${text.slice(0, 50)}"`,
    );
    // The structural tell, asserted rather than assumed: a section title is
    // capitalised, a mid-sentence list item is not.
    assert.match(text[0], /[a-z]/, `fixture line ${source.lineNumber} is capitalised like a section title`);
  });
});

test("each promoted section is one heading plus its clause text, verbatim", () => {
  const shipped = COASTAL_NETWORKS_MSA_BODY.split("\n");
  const { sections } = partitionNumberedLines();

  for (const source of sections) {
    const heading = `## ${source.n}. ${source.title}`;
    const at = shipped.indexOf(heading);
    assert.notEqual(
      at,
      -1,
      `§${source.n}: the body has no line "${heading}" (fixture line ${source.lineNumber})`,
    );
    // Exactly one: a duplicate heading is the failure mode promoting the
    // carve-out items would have produced.
    assert.equal(
      shipped.lastIndexOf(heading),
      at,
      `§${source.n}: "${heading}" appears more than once`,
    );
    if (source.remainder === "") {
      // A STANDALONE LABEL in the source (§1, §2, §7, §30): there is no
      // clause text to carry, so the step prefixed in place and whatever
      // followed the label in the fixture must still follow the heading,
      // unchanged. That is the exact assertion rather than "a blank line
      // follows", which §30 does not have — its label is immediately
      // followed by its first paragraph, and an ATX heading is terminated by
      // its own newline, so it renders as a heading regardless. (This test
      // is what found that; the h2 count below proves the rendering.)
      assert.equal(
        shipped[at + 1],
        source.next,
        `§${source.n}: the line after a standalone label is not the fixture's own next line`,
      );
      continue;
    }

    // A RUN-ON line, split: heading, blank line, then the remainder of the
    // source line verbatim. The blank line is the split, and without it the
    // clause text would be part of the heading's own paragraph.
    assert.equal(shipped[at + 1], "", `§${source.n}: no blank line between the heading and its clause`);
    assert.equal(
      shipped[at + 2],
      source.remainder,
      `§${source.n}: the paragraph after the heading is not the source line's remainder`,
    );
    // And the run-on line itself is gone — if both shapes were present the
    // clause would publish twice.
    assert.equal(shipped.indexOf(source.line), -1, `§${source.n}: the un-split source line survived`);
  }
});

test("every line the heading step did not touch is byte-identical in the body", () => {
  const shipped = new Set(COASTAL_NETWORKS_MSA_BODY.split("\n"));
  const promoted = new Set(partitionNumberedLines().sections.map((s) => s.line));
  let checked = 0;
  FIXTURE.split("\n").forEach((line, index) => {
    if (promoted.has(line)) return;
    checked += 1;
    assert.ok(
      shipped.has(line),
      `fixture line ${index + 1} is not in the body verbatim: "${line.slice(0, 80)}"`,
    );
  });
  assert.ok(checked > 140, `expected the whole fixture, checked only ${checked} lines`);
});

// ── Layer 3: the whole transcription ────────────────────────────────────────

test("the body IS the fixture plus the thirty enumerated heading splits, exactly", () => {
  const { sections } = partitionNumberedLines();
  const promoted = new Map(sections.map((s) => [s.line, s]));

  const rebuilt: string[] = [];
  for (const line of FIXTURE.split("\n")) {
    const source = promoted.get(line);
    if (!source) {
      rebuilt.push(line);
      continue;
    }
    rebuilt.push(`## ${source.n}. ${source.title}`);
    if (source.remainder !== "") {
      rebuilt.push("");
      rebuilt.push(source.remainder);
    }
  }

  assert.equal(
    rebuilt.join("\n"),
    COASTAL_NETWORKS_MSA_BODY,
    "the shipped body is not the fixture with exactly the enumerated splits applied",
  );
});

// ── The module as shipped actually renders ──────────────────────────────────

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

test("the body renders through the public pipeline, with headings and its own figures", () => {
  // authoring.test.ts holds every entry of STARTER_TEMPLATES to these bars,
  // and will hold this body to them once the starter entry lands. Until then
  // nothing exercises the module at all, so the bars are applied here to the
  // export directly — a transcription that cannot render is not shippable,
  // and finding that out at the starter-entry commit would be late.
  const rendered = renderLegalBody(
    COASTAL_NETWORKS_MSA_BODY,
    "public",
    DEPLOYER,
    COASTAL_NETWORKS_MSA_DEFAULTS,
  );
  assert.ok(!hasRawTokens(rendered), "a raw {{token}} survived rendering");
  assert.ok(!rendered.includes("[unset:"), "a labelled blank under a full identity");

  // The heading step exists for exactly this assertion.
  const html = markdownToEmbedHtml(rendered);
  assert.ok(html.includes("<h2"), "the rendered HTML has no section headings");
  assert.equal(
    (html.match(/<h2/g) ?? []).length,
    PROMOTED_SECTIONS.length,
    "the rendered HTML does not carry one h2 per promoted section",
  );

  // The defaults reach the text, which is what makes them terms rather than
  // decoration — and the prose bar authoring.test.ts enforces is why they
  // are tokens in the first place.
  for (const value of Object.values(COASTAL_NETWORKS_MSA_DEFAULTS)) {
    assert.ok(rendered.includes(value), `the default "${value}" did not reach the rendered body`);
  }
  assert.ok(!/[$€£]\s?\d/.test(COASTAL_NETWORKS_MSA_BODY), "a currency amount in template prose");
  assert.ok(!/\d\s?%/.test(COASTAL_NETWORKS_MSA_BODY), "a percentage in template prose");
});
