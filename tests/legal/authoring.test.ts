// SHA-3086: the pure authoring rules, and the starter templates held to the
// same bar as any body an operator writes — they must render cleanly
// through the real public-mode pipeline with NO raw {{token}} surviving,
// and must never smuggle in a hard-coded price.

import "../email/setup";

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

import {
  DEFAULT_DOCUMENT_KIND,
  DOCUMENT_KIND_LABELS,
  DOCUMENT_KIND_MAX_LENGTH,
  DOCUMENT_SLUG_RE,
  OTHER_KIND_NEEDS_A_NAME,
  OTHER_KIND_OPTION,
  documentKindLabel,
  isValidDocumentSlug,
  nextVersionNumber,
  openDraft,
  resolveDocumentKind,
  serializeVersionDefaults,
  showCustomKindBox,
} from "../../src/lib/legal/authoringRules";
import { EXCLUSIVE_KINDS, isExclusiveKind } from "../../src/lib/legal/authoring";
import { STARTER_TEMPLATES, starterTemplate, TEMPLATE_DISCLAIMER } from "../../src/lib/legal/templates";
import {
  hasRawTokens,
  parseVersionDefaults,
  renderLegalBody,
  type MspValues,
} from "../../src/lib/legal/variables";
import { markdownToEmbedHtml } from "../../src/lib/legal/embedMarkdown";

// ── Slug rules ──────────────────────────────────────────────────────────────

test("slugs: lowercase kebab only, 1-80 chars, no edge hyphens", () => {
  for (const good of ["msa", "hipaa-baa", "a", "a1", "terms-2026", "x".repeat(80)]) {
    assert.ok(isValidDocumentSlug(good), `${good} should be valid`);
  }
  for (const bad of ["", "MSA", "msa ", " msa", "-msa", "msa-", "msa_baa", "a/b", "a.b", "x".repeat(81), 42, null]) {
    assert.ok(!isValidDocumentSlug(bad), `${String(bad)} should be invalid`);
  }
});

test("the API schema admits nothing the rules reject, except the edge-hyphen case the handler re-checks", async () => {
  // schemas.ts cannot import authoringRules (PURE layering keeps zod out of
  // the legal module), so the character-class pattern is written twice; this
  // pins them together. The edge-hyphen rule lives in isValidDocumentSlug,
  // which every create path calls.
  const { DocumentCreateSchema } = await import("../../src/lib/api/schemas");
  assert.ok(DocumentCreateSchema.safeParse({ slug: "hipaa-baa", title: "t" }).success);
  assert.ok(!DocumentCreateSchema.safeParse({ slug: "HIPAA", title: "t" }).success);
  assert.ok(!DocumentCreateSchema.safeParse({ slug: "a b", title: "t" }).success);
  assert.ok(!DocumentCreateSchema.safeParse({ slug: "x".repeat(81), title: "t" }).success);
  assert.ok(DOCUMENT_SLUG_RE.test("hipaa-baa") && !DOCUMENT_SLUG_RE.test("a b"));
});

// ── Draft and version arithmetic ────────────────────────────────────────────

test("openDraft finds the unpublished version; nextVersionNumber counts past drafts", () => {
  const published = { version: 1, publishedAt: new Date() };
  const draft = { version: 2, publishedAt: null };
  assert.equal(openDraft([published]), null);
  assert.equal(openDraft([draft, published]), draft);
  assert.equal(nextVersionNumber([]), 1);
  assert.equal(nextVersionNumber([published]), 2);
  // Drafts count too: a draft v2 means the next version is 3, so numbers
  // never collide even across discard-and-recreate.
  assert.equal(nextVersionNumber([draft, published]), 3);
});

test("serializeVersionDefaults round-trips through parseVersionDefaults, lowercased", () => {
  const stored = serializeVersionDefaults({ Payment_Terms_Days: "30", n: "x" });
  assert.deepEqual(parseVersionDefaults(stored), { payment_terms_days: "30", n: "x" });
});

test("kind labels: known kinds get prose, unknown kinds are titleized", () => {
  assert.equal(documentKindLabel("msa"), "Master Service Agreement");
  assert.equal(documentKindLabel("hipaa-baa"), "HIPAA Business Associate Agreement");
  assert.equal(documentKindLabel("website-terms"), "Website Terms of Use");
  // SHA-5946 / GH #48 §B4. A custom kind is stored as kebab and read back as
  // a title, so a document an operator created as "Statement of Work" is not
  // labelled "statement-of-work" on /documents and in the API. This replaces
  // the old raw pass-through (`documentKindLabel("nda") === "nda"`), which
  // was the behaviour before a custom kind could be created at all.
  assert.equal(documentKindLabel("nda"), "Nda");
  assert.equal(documentKindLabel("statement-of-work"), "Statement of Work");
  // Small words stay lowercase unless they open the title.
  assert.equal(documentKindLabel("terms-of-service"), "Terms of Service");
  assert.equal(documentKindLabel("of-counsel-agreement"), "Of Counsel Agreement");
  assert.equal(documentKindLabel("the-big-one"), "The Big One");
  assert.equal(documentKindLabel("data-processing-addendum"), "Data Processing Addendum");
  // GH #48 §B5: documents created before this lane already carry `other`.
  // It titleizes on its own, which is why `other` is deliberately NOT a
  // DOCUMENT_KIND_LABELS entry — a known kind would make it reusable.
  assert.equal(documentKindLabel("other"), "Other");
  assert.equal(DOCUMENT_KIND_LABELS.other, undefined);
  // A degenerate stored value still renders as itself rather than as "".
  assert.equal(documentKindLabel(""), "");
  assert.equal(documentKindLabel("---"), "---");
  // A kind is data: an Object prototype key must not reach the label table.
  assert.equal(documentKindLabel("constructor"), "Constructor");
});

// ── Custom kinds (SHA-5946 / GH #48 Part B) ─────────────────────────────────

/** The stored kind for a posted Kind select + custom box, or the refusal. */
function kindOf(selected: string, custom?: string): string {
  const result = resolveDocumentKind(selected, custom);
  return result.ok ? result.kind : `REJECTED: ${result.message}`;
}

test("a typed kind normalizes to lowercase-kebab, like a slug", () => {
  assert.equal(kindOf("Statement of Work"), "statement-of-work");
  // Punctuation and whitespace runs collapse to ONE hyphen, and the edges
  // are stripped — a stored kind is a label, so it must never carry its
  // typing artefacts.
  assert.equal(kindOf("  Statement   of  Work  "), "statement-of-work");
  assert.equal(kindOf("Non-Disclosure / Confidentiality"), "non-disclosure-confidentiality");
  assert.equal(kindOf("SOW #12 (2026)"), "sow-12-2026");
  assert.equal(kindOf("—Addendum—"), "addendum");
  assert.equal(kindOf("Übergabe"), "bergabe");
  // Already-kebab input is left alone, which is what the API posts.
  assert.equal(kindOf("statement-of-work"), "statement-of-work");
});

test("a typed kind is capped at 40 characters and never ends in a hyphen", () => {
  const long = "Extremely Long Professional Services Agreement For Enterprises";
  const stored = kindOf(long);
  assert.equal(stored.length, DOCUMENT_KIND_MAX_LENGTH);
  assert.equal(stored, "extremely-long-professional-services-agr");
  assert.doesNotMatch(stored, /-$/);
  // The cut landing exactly ON a hyphen is the case the second strip exists
  // for. This name's kebab is 41 characters with a hyphen at index 39, so a
  // plain truncate would store "…-schedules-four-" — a trailing hyphen in a
  // label, and in a value the UI echoes back.
  //
  // THE LENGTH IS THE FIXTURE. GH #47 renamed this string off the retired
  // agreement name (src/lib/legal/retiredNames.ts), whose first two words
  // are two characters LONGER than "Master Service". The obvious rename —
  // keeping "Schedule One A" — would have left a 39-character kebab that is
  // never truncated at all, and the assertions below would still pass while
  // testing nothing. "Schedules Four" buys those two characters back, which
  // is why those words and not prettier ones.
  const onHyphen = "Master Service Agreement Schedules Four A";
  // The premise, asserted rather than left in the comment above: 41 characters
  // of kebab with a hyphen at index 39. A future rename that shortens this
  // name fails HERE, loudly, instead of quietly skipping the truncation path.
  const rawKebab = onHyphen.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  assert.equal(rawKebab.length, 41, "the fixture must be longer than the 40-character cap");
  assert.equal(rawKebab[DOCUMENT_KIND_MAX_LENGTH - 1], "-", "the cut must land ON a hyphen");
  assert.equal(kindOf(onHyphen), "master-service-agreement-schedules-four");
  assert.doesNotMatch(kindOf(onHyphen), /-$/);
  assert.equal(kindOf(onHyphen).length, 39, "the exposed hyphen must be stripped, not kept");
  // Every normalized kind is a legal kebab label. Checked as a flat
  // character class plus two edge tests, for the reason DOCUMENT_SLUG_RE
  // carries: a nested quantifier here trips security/detect-unsafe-regex.
  for (const raw of [long, onHyphen, "A".repeat(200), "x y ".repeat(40)]) {
    const stored = kindOf(raw);
    assert.match(stored, /^[a-z0-9-]+$/, `${raw} normalized badly`);
    assert.doesNotMatch(stored, /^-/, `${raw} normalized to a leading hyphen`);
    assert.doesNotMatch(stored, /-$/, `${raw} normalized to a trailing hyphen`);
    assert.ok(stored.length <= DOCUMENT_KIND_MAX_LENGTH);
  }
});

test("a name with nothing to build a kind from is refused, not defaulted", () => {
  // The failure mode this guards: choosing "Other…" and typing punctuation
  // must ask the operator again, never quietly create an MSA.
  for (const raw of ["!!!", "   ", "---", "###", "   /// "]) {
    const result = resolveDocumentKind(OTHER_KIND_OPTION, raw);
    assert.equal(result.ok, false, `"${raw}" must be refused`);
    assert.notEqual(result.ok ? "" : result.message.trim(), "");
  }
  // And the message names what is wrong rather than restating the rule only.
  const punctuation = resolveDocumentKind(OTHER_KIND_OPTION, "!!!");
  assert.match(punctuation.ok ? "" : punctuation.message, /no letters or digits/);
  const blank = resolveDocumentKind(OTHER_KIND_OPTION, "");
  assert.equal(blank.ok ? "" : blank.message, OTHER_KIND_NEEDS_A_NAME);
  assert.match(blank.ok ? "" : blank.message, /Statement of Work/);
});

test("`other` is never stored, by any path", () => {
  // GH #48's acceptance line. Three doors, one answer: the select's
  // sentinel with an empty box, the sentinel with "Other" typed into it, and
  // an API caller posting `kind: "other"` directly.
  for (const [selected, custom] of [
    [OTHER_KIND_OPTION, ""],
    [OTHER_KIND_OPTION, "Other"],
    [OTHER_KIND_OPTION, "  OTHER  "],
    ["other", undefined as unknown as string],
    ["Other", undefined as unknown as string],
    ["OTHER", undefined as unknown as string],
  ]) {
    const result = resolveDocumentKind(selected, custom);
    assert.equal(result.ok, false, `kind="${selected}" custom="${custom}" must be refused`);
    assert.equal(result.ok ? "" : result.message, OTHER_KIND_NEEDS_A_NAME);
  }
  // Nothing else normalizes INTO the sentinel either.
  assert.equal(kindOf("Others"), "others");
  assert.equal(kindOf("Other Agreement"), "other-agreement");
});

test("a typed name matching a known kind is stored as that kind, with a message", () => {
  // The reason, from GH #48 §B3: `msa` is the one EXCLUSIVE kind, so a
  // second master agreement under a second spelling would escape the
  // one-in-force rule at publish time.
  const msa = resolveDocumentKind(OTHER_KIND_OPTION, "Master Service Agreement");
  assert.equal(msa.ok && msa.kind, "msa");
  assert.equal(msa.ok && msa.note, "Created as the Master Service Agreement kind.");
  assert.ok(isExclusiveKind(msa.ok ? msa.kind : ""), "the alias must land on the exclusive kind");

  // Derived from DOCUMENT_KIND_LABELS in both directions — its keys and its
  // labels through the same normalizer — so this holds for EVERY known kind
  // and moves on its own when a label is renamed (GH #47 is queued to rename
  // the MSA label; nothing here is hand-copied, so it follows).
  for (const [kind, label] of Object.entries(DOCUMENT_KIND_LABELS)) {
    const byLabel = resolveDocumentKind(OTHER_KIND_OPTION, label);
    assert.equal(byLabel.ok && byLabel.kind, kind, `"${label}" must resolve to ${kind}`);
    assert.equal(byLabel.ok && byLabel.note, `Created as the ${label} kind.`);
    // Spelling and punctuation variants of the same label land there too.
    const noisy = resolveDocumentKind(OTHER_KIND_OPTION, `  ${label.toUpperCase()}!  `);
    assert.equal(noisy.ok && noisy.kind, kind);
    // Picking the kind straight off the select is NOT an alias, so it says
    // nothing — "Created as the … kind." on an ordinary MSA would be noise.
    const direct = resolveDocumentKind(kind);
    assert.equal(direct.ok && direct.kind, kind);
    assert.equal(direct.ok && direct.note, null);
  }

  // No further aliasing: only the keys and the labels, nothing fuzzy.
  assert.equal(kindOf("Master Service Agreement 2026"), "master-service-agreement-2026");
  assert.equal(kindOf("MSA Addendum"), "msa-addendum");
  const near = resolveDocumentKind(OTHER_KIND_OPTION, "Master Services Agreement");
  assert.equal(near.ok && near.kind, "master-services-agreement");
  assert.equal(near.ok && near.note, null);
});

test("a blank Kind still means the MSA, as it did before this lane", () => {
  // POST /api/v1/documents documents `kind` as optional, so this default is
  // a published contract and may not move.
  assert.equal(kindOf(""), DEFAULT_DOCUMENT_KIND);
  assert.equal(kindOf("   "), "msa");
  const blank = resolveDocumentKind("");
  assert.equal(blank.ok && blank.note, null);
  // A custom value is IGNORED unless the sentinel was chosen — that is what
  // lets /documents/new keep the box visible in server HTML for the no-JS
  // path without it affecting a plain MSA submit.
  assert.equal(kindOf("msa", "Statement of Work"), "msa");
  assert.equal(kindOf("hipaa-baa", "Statement of Work"), "hipaa-baa");
  assert.equal(kindOf("", "Statement of Work"), "msa");
});

test("every custom kind round-trips to a readable label", () => {
  for (const typed of [
    "Statement of Work",
    "Non-Disclosure Agreement",
    "Data Processing Addendum",
    "SOW #12 (2026)",
  ]) {
    const result = resolveDocumentKind(OTHER_KIND_OPTION, typed);
    assert.ok(result.ok, `${typed} must be storable`);
    const label = documentKindLabel(result.ok ? result.kind : "");
    assert.doesNotMatch(label, /-/, `${label} still reads as a slug`);
    assert.match(label, /^[A-Z0-9]/, `${label} must start capitalised`);
  }
  // And a custom kind is NOT exclusive — only `msa` is (GH #48 §B5).
  assert.equal(isExclusiveKind("statement-of-work"), false);
  assert.equal(isExclusiveKind("other"), false);
  assert.deepEqual([...EXCLUSIVE_KINDS], ["msa"]);
});

// ── Starter templates ───────────────────────────────────────────────────────

const FULL_IDENTITY: MspValues = {
  mspName: "Standard Computer",
  mspLegalName: "Standard Computer LLC",
  mspAddress: "123 Main St, Lincoln, NE",
  mspOwnerName: "Sean",
  mspEmail: "ops@example.com",
  mspPhone: "555-0100",
  mspSupportEmail: "support@example.com",
  mspSupportHours: "Monday-Friday 9am-5pm Central",
  mspLegalUrl: "https://example.com/legal",
  mspWebsite: "https://example.com",
  venue: "Nebraska",
};

const BLANK_IDENTITY: MspValues = {
  mspName: "Acme MSP",
  mspLegalName: null,
  mspAddress: null,
  mspOwnerName: null,
  mspEmail: null,
  mspPhone: null,
  mspSupportEmail: null,
  mspSupportHours: null,
  mspLegalUrl: null,
  mspWebsite: null,
  venue: null,
};

test("the starter set ships: the SHA-2970 pair, the SHA-4501 terms and GH #42's second MSA", () => {
  // The full (registry id, kind) pairing, in order — which REPLACES the
  // sorted kind list this used to assert, and is tighter than it rather
  // than looser. SHA-5853 / GH #42 adds a second msa-kind starter, so a
  // sorted kind multiset can no longer be the pin; declaring the registry
  // itself means a fourth starter reds here on purpose, which is the one
  // line adding a starter is meant to cost (item E keeps the gallery itself
  // data-driven so there is no UI change beside it).
  //
  // SHA-2970 put the MSA and the BAA in v1; SHA-4501 added the website terms
  // for the no-known-client case, where continued use is the acceptance and
  // there is nobody to sign; GH #42 added the contributed alternative MSA.
  assert.deepEqual(
    STARTER_TEMPLATES.map((t) => ({ slug: t.slug, kind: t.kind })),
    [
      { slug: "msa", kind: "msa" },
      { slug: "coastal-networks-msa", kind: "msa" },
      { slug: "hipaa-baa", kind: "hipaa-baa" },
      { slug: "website-terms", kind: "website-terms" },
    ],
  );
  // Registry ids are distinct: starterTemplate() resolves by this, so a
  // duplicate would silently shadow an entry rather than fail.
  assert.equal(
    new Set(STARTER_TEMPLATES.map((t) => t.slug)).size,
    STARTER_TEMPLATES.length,
    "two starters share a registry id",
  );
  // …and so are the document slugs they create, which are PUBLIC URLS fixed
  // at creation. Two starters pointing at one slug would mean importing the
  // second is refused by createDocument with a duplicate-slug conflict, i.e.
  // a starter that can only ever be imported first.
  assert.equal(
    new Set(STARTER_TEMPLATES.map((t) => t.documentSlug)).size,
    STARTER_TEMPLATES.length,
    "two starters would import to the same document slug",
  );
  // The starter's title is the document's own name. Since GH #47 it is the
  // SAME string as documentKindLabel("msa") asserted above — the label always
  // said "Master Service Agreement" and the document has now been renamed
  // onto it. The two are still separate values with separate reasons to
  // exist (one labels the kind, one names the document); they just agree.
  assert.equal(starterTemplate("msa")?.title, "Master Service Agreement");
  assert.equal(starterTemplate("hipaa-baa")?.title, "HIPAA Business Associate Agreement");
  assert.equal(starterTemplate("website-terms")?.title, "Website Terms of Use");
  assert.equal(starterTemplate("nope"), null);
  assert.match(TEMPLATE_DISCLAIMER, /not legal advice/);
});

test("a starter's title is the name its own body gives it", () => {
  // The title is the <h1> of /legal/<slug> and the PDF cover line, while the
  // body's opening h2 is the agreement's own first words. If the two drift, a
  // fresh install publishes a contract headed one thing that calls itself
  // another in the clause the client accepts — and importTemplateAction
  // hard-sets the title from here, so the operator has no way to fix it.
  for (const t of STARTER_TEMPLATES) {
    const firstLine = t.bodyMarkdown.split("\n", 1)[0];
    assert.equal(
      firstLine,
      `## ${t.title}`,
      `${t.slug}: title "${t.title}" but the body opens "${firstLine}"`,
    );
  }
});

test("every starter template's kind has a label, and no code branches on one", () => {
  // Principle 1: a kind is a LABEL, never behaviour. Every template's kind
  // must therefore be named in DOCUMENT_KIND_LABELS…
  for (const t of STARTER_TEMPLATES) {
    assert.notEqual(
      DOCUMENT_KIND_LABELS[t.kind],
      undefined,
      `${t.kind} needs a DOCUMENT_KIND_LABELS entry`,
    );
    assert.equal(documentKindLabel(t.kind), DOCUMENT_KIND_LABELS[t.kind]);
  }
  // …and an unknown kind must still render readably rather than fall over,
  // which is what makes an MSP's own document type work with no code change.
  // SHA-5946 / GH #48 §B4 titleizes it instead of passing the raw kebab
  // through, so this asserts the label an operator now sees.
  assert.equal(documentKindLabel("sla"), "Sla");
  assert.equal(documentKindLabel("service-level-agreement"), "Service Level Agreement");
});

test("every template renders through the public pipeline with no raw tokens and no unset blanks", () => {
  for (const t of STARTER_TEMPLATES) {
    assert.ok(DOCUMENT_SLUG_RE.test(t.slug), `${t.slug} must be a valid slug`);
    const rendered = renderLegalBody(t.bodyMarkdown, "public", FULL_IDENTITY, t.variables);
    assert.ok(!hasRawTokens(rendered), `${t.slug}: raw {{token}} survived rendering`);
    // With a full identity and the template's own defaults, nothing may
    // render as a labelled blank — every token the template uses must be
    // MSP-sourced, client-generic, or defaulted by the template itself.
    const blankAt = rendered.indexOf("[unset:");
    assert.ok(
      blankAt === -1,
      `${t.slug}: template uses a token with no source near "…${rendered.slice(Math.max(0, blankAt - 40), blankAt + 30)}…"`,
    );
    // And it must actually be renderable markdown that produces headings.
    const html = markdownToEmbedHtml(rendered);
    assert.ok(html.includes("<h2"), `${t.slug}: expected section headings in rendered HTML`);
  }
});

test("templates degrade to visible-but-inert blanks, never silently, on an empty identity", () => {
  for (const t of STARTER_TEMPLATES) {
    const rendered = renderLegalBody(t.bodyMarkdown, "public", BLANK_IDENTITY, t.variables);
    assert.ok(!hasRawTokens(rendered), `${t.slug}: raw {{token}} survived rendering`);
    // msp_address / venue / msp_email have no fallback: they must show as
    // labelled blanks the preview flags, not vanish into prose.
    assert.ok(rendered.includes("[unset:"), `${t.slug}: expected labelled blanks with a blank identity`);
  }
});

test("no hard-coded dollar amounts or percentages in template prose", () => {
  for (const t of STARTER_TEMPLATES) {
    assert.ok(!/[$€£]\s?\d/.test(t.bodyMarkdown), `${t.slug}: currency amount in template`);
    assert.ok(!/\d\s?%/.test(t.bodyMarkdown), `${t.slug}: percentage in template`);
    // Numeric terms live in editable defaults, not prose: every default the
    // template declares is actually referenced by its body.
    for (const key of Object.keys(t.variables)) {
      assert.ok(t.bodyMarkdown.includes(`{{${key}}}`), `${t.slug}: unused default ${key}`);
    }
  }
});

test("the custom-kind box's visibility rule keeps the no-JS path working", () => {
  // SHA-5946 / GH #48 §B1. The unit suite runs under
  // --conditions=react-server and cannot render a client component, so the
  // RULE is extracted and asserted here instead of living only as a comment
  // in KindSelect.tsx.

  // Before hydration — which is the server HTML every no-JS visitor gets, and
  // also what a visitor sees if hydration never completes — the box is on
  // screen for EVERY kind. This is the clause that must not be dropped.
  for (const kind of [...Object.keys(DOCUMENT_KIND_LABELS), OTHER_KIND_OPTION, "statement-of-work", ""]) {
    assert.equal(showCustomKindBox(false, kind), true, `no-JS must show the box for kind="${kind}"`);
  }

  // Once JavaScript is driving the page, it is hidden for a known kind and
  // shown for the sentinel — the enhancement Sean asked for.
  assert.equal(showCustomKindBox(true, OTHER_KIND_OPTION), true);
  assert.equal(showCustomKindBox(true, DEFAULT_DOCUMENT_KIND), false);
  assert.equal(showCustomKindBox(true, "hipaa-baa"), false);
  assert.equal(showCustomKindBox(true, "website-terms"), false);
  assert.equal(showCustomKindBox(true, "statement-of-work"), false);

  // Hiding it is presentation only: a value left in the box while a known
  // kind is selected is IGNORED rather than stored, which is what makes
  // "unhidden and ignored" a correct no-JS degradation.
  assert.equal(kindOf(DEFAULT_DOCUMENT_KIND, "Statement of Work"), "msa");
});

test("the custom-kind input is never `required`", () => {
  // The one regression that would break submitting a plain MSA with no
  // JavaScript: `required` on a box the enhancement hides. Without JS the box
  // is visible and empty, and the browser would refuse the submit with a
  // message about a field the operator has no reason to fill.
  //
  // Asserted against the component source, following the precedent in
  // tests/ui/readable-text.test.ts for pinning a markup fact the
  // react-server suite cannot render.
  const source = readFileSync(
    path.join(process.cwd(), "src/components/legal/KindSelect.tsx"),
    "utf8",
  );
  const input = /<input\b[\s\S]*?id="customKind"[\s\S]*?\/>/.exec(source);
  assert.ok(input, "KindSelect no longer renders an input#customKind");
  // Comments stripped first: the JSX carries a `// Deliberately NOT
  // required` note, and an assertion that matched the prose explaining the
  // rule rather than the attributes implementing it would be a dead guard.
  const attributes = input![0].replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(attributes, /\brequired\b/, "the custom-kind box must never be required");
  // And it must still post under the name createDocumentAction reads.
  assert.match(attributes, /name="customKind"/);
});
