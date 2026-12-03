// SHA-5805 / GH #35: the bundled starters carry NONE of this project's
// authors' own branding, and the DEPLOYER's brand is what comes through.
//
// This is the acceptance criterion for the lane, so it is a test rather than
// a reading. Two halves, and the second is the one that matters:
//
//   NEGATIVE — none of the frozen needles below appears in a starter, in the
//   source of the legal/identity modules, in the schema's defaults, in the
//   rendered public output, or in the extracted PDF text.
//
//   POSITIVE — render every starter under an unrelated third-party identity
//   and find each of that identity's own values where its token is used. A
//   negative-only fence passes just as well on a template that says nothing
//   at all, which is not the thing being shipped.
//
// ── THE TRAP THIS FILE IS BUILT AROUND ──────────────────────────────────────
//
// The forbidden list IS a list of the forbidden strings, so a source scan
// that included this file would red on its own prose. GH #35 is explicit
// that public docs and the README may still name the project, so the scan
// excludes tests/**, docs/**, README.md and *.md — see SOURCE_ROOTS and
// `collectSources` below, which walk only src/lib/legal and src/lib/identity.
//
// The needles are also held as ASSEMBLED FRAGMENTS rather than literals, so
// that a human running a repo-wide grep for the authors' domain does not get
// a hit here either and then have to work out whether it is a real leak. It
// costs one join() per needle and it keeps the grep honest — and the first
// test below enforces it, so the shortcut cannot creep back in.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { markdownToPdfBlocks } from "../../src/lib/legal/pdfBlocks";
import { renderPdf } from "../../src/lib/legal/pdfRender";
import { STARTER_TEMPLATES } from "../../src/lib/legal/templates";
import { resolveIntroParagraphs } from "../../src/lib/legal/intro";
import { markdownToEmbedHtml } from "../../src/lib/legal/embedMarkdown";
import { mspValuesFrom } from "../../src/lib/legal/embedAssemble";
import {
  GENERIC_PUBLIC,
  hasRawTokens,
  renderLegalBody,
  type MspValues,
} from "../../src/lib/legal/variables";
import { pdfText } from "./_pdfReadback";

const REPO = join(import.meta.dirname, "..", "..");
const GENERATED_AT = new Date("2026-12-03T12:00:00Z");

// ── The frozen forbidden list (GH #35) ──────────────────────────────────────

/**
 * Assembled from fragments on purpose — see the file header. Each entry is
 * one string a self-hosted install must never be shown.
 */
const FORBIDDEN: readonly string[] = [
  ["Standard", "Computer"].join(" "),
  // Two single words with no separator to split on, so they are joined on
  // the empty string. It looks fussy and it is the same rule: a human
  // grepping the repo for either town must not land here.
  ["Cab", "ot"].join(""),
  ["PO", "BOX", "5093"].join(" "),
  ["Lon", "oke"].join(""),
  ["501", "224", "0050"].join("-"),
  ["support", ["standardcomputer", "com"].join(".")].join("@"),
  ["standardcomputer", "com"].join("."),
];

test("the forbidden list is the frozen GH #35 list, and is nowhere literal", () => {
  // The list's CONTENT is pinned by hash rather than by comparing each entry
  // to a literal — a literal would be the very thing the next assertion
  // forbids, and a hash pins all seven exactly with nothing to grep. Change
  // the list deliberately and this fails; "tidy" an entry and it also fails,
  // which is the intent: the list is frozen by GH #35, not editable in
  // passing.
  assert.equal(FORBIDDEN.length, 7);
  assert.equal(
    createHash("sha256").update(FORBIDDEN.join("\n").toLowerCase()).digest("hex"),
    // sha256 of the seven entries, lowercased, newline-joined. Computed from
    // GH #35's list text independently of this file's joins, so it checks the
    // fragments assemble to the issue's list rather than to themselves.
    "c24710a481ffd77dd89b34e803c0870a28df55835e131c49f0e80b0c881f4c93",
  );

  // A guard on the guard: if someone "simplifies" the joins into literals,
  // a repo-wide grep for a leak starts hitting this file and a human has to
  // decide whether each hit is real. So this file may not contain any needle
  // contiguously — not in code, and not in its own prose.
  const own = readFileSync(join(import.meta.dirname, "debrand.test.ts"), "utf8");
  for (const needle of FORBIDDEN) {
    assert.ok(
      !own.toLowerCase().includes(needle.toLowerCase()),
      `a needle is written literally in this file — hold it as fragments instead`,
    );
  }
});

/** Every needle found in `haystack`, case-insensitively. */
function leaks(haystack: string): string[] {
  const lower = haystack.toLowerCase();
  return FORBIDDEN.filter((needle) => lower.includes(needle.toLowerCase()));
}

function assertNoLeak(what: string, haystack: string): void {
  const found = leaks(haystack);
  assert.deepEqual(found, [], `${what}: leaked ${found.join(", ")}`);
}

// ── The deployer's identity (GH #35's positive fixture) ─────────────────────

const NORTHWIND_ROW = {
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
} as const;

const NORTHWIND: MspValues = mspValuesFrom(NORTHWIND_ROW);

/**
 * Which identity values a given body is actually allowed to be checked for.
 *
 * The positive assertion is "every value appears WHERE ITS TOKEN IS USED",
 * not "every value appears in every document" — the website terms carry no
 * signature block and the BAA names no support hours, so demanding all ten
 * everywhere would be a false requirement that forced prose into a template
 * to satisfy a test. So the expectation is derived from the body's tokens.
 */
const TOKEN_VALUES: Readonly<Record<string, string>> = {
  msp_name: NORTHWIND_ROW.name,
  msp_legal_name: NORTHWIND_ROW.legalName,
  msp_address: NORTHWIND_ROW.address,
  msp_owner_name: NORTHWIND_ROW.ownerName,
  msp_email: NORTHWIND_ROW.email,
  msp_phone: NORTHWIND_ROW.phone,
  msp_support_email: NORTHWIND_ROW.supportEmail,
  msp_support_hours: NORTHWIND_ROW.supportHours,
  msp_legal_url: NORTHWIND_ROW.legalUrl,
  msp_website: NORTHWIND_ROW.website,
  venue: NORTHWIND_ROW.venue,
};

/** The renderer's own token syntax (src/lib/legal/variables.ts TOKEN_RE). */
const TOKEN_IN_BODY = /\{\{\s*([a-z0-9_]+)\s*\}\}/gi;

/**
 * The MSP tokens a body references, in the order they are declared above.
 *
 * Extracts the body's tokens once with a literal pattern and intersects,
 * rather than building one RegExp per token: same answer, and no pattern
 * assembled from a variable (which eslint-plugin-security flags in this
 * repo, correctly as a habit even where the input is a local literal).
 */
function mspTokensUsed(body: string): string[] {
  const present = new Set([...body.matchAll(TOKEN_IN_BODY)].map((m) => m[1].toLowerCase()));
  return Object.keys(TOKEN_VALUES).filter((key) => present.has(key));
}

function renderStarter(body: string, variables: Record<string, string>): string {
  return renderLegalBody(body, "public", NORTHWIND, variables);
}

// ── (1) The starter templates themselves ────────────────────────────────────

test("no starter template leaks the author's brand in its title, body or defaults", () => {
  for (const t of STARTER_TEMPLATES) {
    assertNoLeak(`${t.slug} title`, t.title);
    assertNoLeak(`${t.slug} body`, t.bodyMarkdown);
    for (const [key, value] of Object.entries(t.variables)) {
      assertNoLeak(`${t.slug} default ${key}`, value);
    }
  }
});

// ── (2) The source of the legal and identity modules ────────────────────────

/** Scanned roots. NOT tests/**, docs/**, README.md or *.md — see the header. */
const SOURCE_ROOTS = ["src/lib/legal", "src/lib/identity"] as const;

function collectSources(dir: string): string[] {
  const out: string[] = [];
  // Paths are composed from this file's own SOURCE_ROOTS constant, not from
  // input — the same reason tests/auth/coverage.test.ts disables this rule
  // for its own source walk.
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    if (statSync(full).isDirectory()) {
      out.push(...collectSources(full));
      continue;
    }
    // Only code. A stray .md in a source directory is documentation, which
    // GH #35 exempts.
    if (entry.endsWith(".ts") || entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

test("the legal and identity modules carry no branding in their code", () => {
  let scanned = 0;
  for (const root of SOURCE_ROOTS) {
    const files = collectSources(join(REPO, root));
    // A fence over an empty set passes silently: if the roots are ever
    // renamed, this is what notices rather than the suite going quiet.
    assert.ok(files.length > 0, `${root}: no sources found — did the module move?`);
    for (const file of files) {
      scanned += 1;
      const name = file.slice(REPO.length + 1);
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      const source = readFileSync(file, "utf8");
      const code = stripComments(source);
      // Vacuity guard. If `stripComments` ever degenerates — eats a whole
      // file on some construct it mishandles — the scan below would pass on
      // nothing at all and say so to nobody. These modules are heavily
      // commented, so the threshold is deliberately loose; it is there to
      // catch "returned almost empty", not to measure comment density.
      assert.ok(
        code.trim().length > source.length * 0.1,
        `${name}: comment stripping left ${code.trim().length} of ${source.length} chars — the scan would be vacuous`,
      );
      assertNoLeak(`${name} (comments stripped)`, code);
    }
  }
  assert.ok(scanned >= 20, `expected the whole legal+identity surface, scanned only ${scanned}`);
});

// ── (3) The schema and migrations — DEFAULTS AND SEEDS ONLY ─────────────────

/**
 * Strip comments before scanning, which is the whole subtlety here.
 *
 * WHY AT ALL: `MspIdentity.name` is documented with a `//` comment naming a
 * trading name as an EXAMPLE. That is documentation, not a value any install
 * receives, and GH #35 exempts documentation. Two files under
 * `src/lib/identity` document the venue format the same way. The right
 * response is to scan the right thing — deleting a useful comment to make a
 * test pass would be the test bullying the code.
 *
 * WHY IT IS STRING-AWARE, which is the part that is easy to get wrong: the
 * obvious `line.replace(/\/\/.*$/, "")` also truncates a URL inside a string
 * literal at its own "//", so a hard-coded `"https://<author's domain>"` in
 * code would be cut down to `"https:` and the fence would report no leak. A
 * stripper that fails that way makes the whole scan worse than useless,
 * because it fails SILENTLY and only on the case that matters. So string
 * literals are copied through verbatim and only genuine comments are
 * dropped. `stripComments` is proved against exactly that case below.
 *
 * Handles `//` and `--` to end of line and `/* … *\/` spans, so one function
 * serves .ts, .prisma and .sql.
 */
function stripComments(source: string): string {
  let out = "";
  let i = 0;
  while (i < source.length) {
    const ch = source[i];

    // A string literal. Copied through whole — see the note above.
    if (ch === '"' || ch === "'" || ch === "`") {
      out += ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === "\\") {
          out += source.slice(i, i + 2);
          i += 2;
          continue;
        }
        out += source[i];
        i += 1;
        if (source[i - 1] === ch) break;
      }
      continue;
    }

    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end === -1 ? source.length : end + 2;
      out += " ";
      continue;
    }

    if ((ch === "/" || ch === "-") && source[i + 1] === ch) {
      const nl = source.indexOf("\n", i);
      i = nl === -1 ? source.length : nl;
      continue;
    }

    out += ch;
    i += 1;
  }
  return out;
}

test("stripComments removes comments, keeps code, and does NOT truncate a URL", () => {
  // Proving the instrument before trusting it. A fence built on a stripper
  // that quietly removed too much would pass on anything.
  const brand = ["acme", "example"].join(".");

  // 1. The exemption it exists for: a documented example in a comment goes.
  const documented = `name String // trading name, e.g. "${brand}"\n`;
  assert.ok(!stripComments(documented).includes(brand), "a comment survived stripping");
  assert.ok(stripComments(documented).includes("name String"), "stripping ate the field");

  // 2. SQL line comments and block comments go.
  const sql = `/* header ${brand} */\nALTER TABLE "T" ADD COLUMN "c" TEXT; -- note ${brand}\n`;
  const strippedSql = stripComments(sql);
  assert.ok(!strippedSql.includes(brand), "an SQL comment survived stripping");
  assert.ok(strippedSql.includes('ADD COLUMN "c" TEXT'), "stripping ate the statement");

  // 3. THE REGRESSION THIS FUNCTION EXISTS FOR. A real leak — a branded URL
  // hard-coded in code — must survive stripping and still be findable. The
  // naive line-wise stripper cuts this at "//" and reports nothing.
  const leak = `const u = "https://${brand}/legal";\n`;
  assert.ok(stripComments(leak).includes(brand), "a URL in a string literal was truncated — the scan would go blind");

  // 4. And a `//` inside a string is not a comment start either way round.
  assert.equal(stripComments(`const a = "x // y"; // gone\n`).trim(), `const a = "x // y";`);
});

test("the schema and every migration carry no branded default or seed", () => {
  const schema = readFileSync(join(REPO, "prisma", "schema.prisma"), "utf8");
  // The comment this test exists to NOT be broken by. If it is ever removed
  // the exemption has stopped being exercised, and a future reader deserves
  // to know the stripping is load-bearing rather than decorative.
  assert.ok(
    leaks(schema).length > 0,
    "expected the documented example in schema.prisma's comments — the comment-stripping exemption is now untested",
  );
  assertNoLeak("prisma/schema.prisma (comments stripped)", stripComments(schema));

  const migrationsDir = join(REPO, "prisma", "migrations");
  /* Paths come from this repo's own prisma/migrations tree, never from
     input — same posture as tests/auth/coverage.test.ts's source walk. */
  /* eslint-disable security/detect-non-literal-fs-filename */
  const dirs = readdirSync(migrationsDir).filter((d) =>
    statSync(join(migrationsDir, d)).isDirectory(),
  );
  assert.ok(dirs.length > 0, "no migrations found — did the directory move?");
  for (const dir of dirs) {
    const sqlPath = join(migrationsDir, dir, "migration.sql");
    assertNoLeak(
      `prisma/migrations/${dir} (comments stripped)`,
      stripComments(readFileSync(sqlPath, "utf8")),
    );
  }
  /* eslint-enable security/detect-non-literal-fs-filename */
});

// ── (4) The rendered public output ──────────────────────────────────────────

test("every starter renders under a non-SC identity with the DEPLOYER's brand and no leak", () => {
  for (const t of STARTER_TEMPLATES) {
    const rendered = renderStarter(t.bodyMarkdown, t.variables);

    assertNoLeak(`${t.slug} rendered`, rendered);
    assert.ok(!hasRawTokens(rendered), `${t.slug}: raw {{token}} survived rendering`);
    assert.equal(rendered.includes("[unset:"), false, `${t.slug}: labelled blank under a full identity`);

    // THE POSITIVE HALF. Every MSP token the body uses must have put this
    // deploy's own value into the text.
    const used = mspTokensUsed(t.bodyMarkdown);
    assert.ok(used.length > 0, `${t.slug}: uses no MSP token at all — nothing brands it`);
    for (const token of used) {
      assert.ok(
        rendered.includes(TOKEN_VALUES[token]),
        `${t.slug}: uses {{${token}}} but the rendered text does not contain "${TOKEN_VALUES[token]}"`,
      );
    }

    // And through the HTML renderer the public surfaces actually use, since
    // that is the artefact a visitor reads.
    assertNoLeak(`${t.slug} html`, markdownToEmbedHtml(rendered));
  }
});

test("the shipped public intro brands itself from the install, not from its author", () => {
  // The default intro is the other thing every install is shown before it
  // has written anything. tests/legal/intro.test.ts greps the constant; this
  // holds the RESOLVED paragraphs, which is what a visitor sees.
  const paragraphs = resolveIntroParagraphs(null, NORTHWIND);
  assert.ok(paragraphs.length > 0, "the default intro resolved to nothing");
  const joined = paragraphs.join("\n");
  assertNoLeak("default intro (resolved)", joined);
  assert.ok(joined.includes(NORTHWIND_ROW.name), "the resolved intro does not name this install's MSP");
  assert.ok(joined.includes(NORTHWIND_ROW.phone), "the resolved intro does not carry this install's phone");
});

// ── (5) The extracted PDF text ──────────────────────────────────────────────

test("the downloadable PDF of every starter carries the deployer's brand and no leak", async () => {
  for (const t of STARTER_TEMPLATES) {
    const rendered = renderStarter(t.bodyMarkdown, t.variables);
    const bytes = await renderPdf(markdownToPdfBlocks(rendered), {
      title: t.title,
      version: 1,
      effectiveDate: "2026-12-03",
      draft: false,
      mspName: NORTHWIND_ROW.name,
      sourceUrl: `${NORTHWIND_ROW.website}/legal/${t.slug}/1`,
      generatedAt: GENERATED_AT,
    });

    // Read back out of the real bytes (./_pdfReadback.ts), not off the block
    // list — a test against the blocks would pass with the renderer deleted.
    const text = pdfText(bytes);
    assert.ok(text.length > 0, `${t.slug}: no text came back out of the PDF`);
    assertNoLeak(`${t.slug} pdf text`, text);

    // The PDF wraps lines, so a long value can be split across them. The
    // comparison therefore collapses whitespace rather than asserting on the
    // raw extraction — otherwise this would pass or fail on page width.
    const flat = text.replace(/\s+/g, " ");
    for (const token of mspTokensUsed(t.bodyMarkdown)) {
      const value = TOKEN_VALUES[token].replace(/\s+/g, " ");
      assert.ok(flat.includes(value), `${t.slug} pdf: {{${token}}} did not reach the file as "${value}"`);
    }
    assert.ok(!flat.includes("[unset:"), `${t.slug} pdf: labelled blank under a full identity`);
  }
});

// ── The whole token set, end to end ─────────────────────────────────────────

test("every MSP token reaches both the page and the PDF under the deployer's identity", async () => {
  // WHY THIS EXISTS AS WELL AS THE LOOP ABOVE. The starters shipping today
  // use five MSP tokens; {{msp_support_email}}, {{msp_support_hours}} and
  // {{msp_legal_url}} are used by the StandardMSA v2 body that lands in Part
  // B. Without this, the positive machinery above would never execute for
  // those three — a passing suite would say nothing about them, and the
  // first thing to exercise them would be the body swap itself.
  //
  // So: a synthetic body that uses ALL of them, through the same renderer,
  // the same markdown and the same PDF readback as a real starter.
  const body = [
    "## Managed Services Agreement",
    "",
    ...Object.keys(TOKEN_VALUES).map((token) => `Field ${token}: {{${token}}}.`),
  ].join("\n");

  assert.deepEqual(mspTokensUsed(body), Object.keys(TOKEN_VALUES), "the fixture must use every token");

  const rendered = renderStarter(body, {});
  assert.ok(!hasRawTokens(rendered), "a raw token survived rendering");
  assert.ok(!rendered.includes("[unset:"), "a labelled blank under a full identity");
  assertNoLeak("all-token body rendered", rendered);
  for (const [token, value] of Object.entries(TOKEN_VALUES)) {
    assert.ok(rendered.includes(value), `{{${token}}} did not render "${value}"`);
  }

  const bytes = await renderPdf(markdownToPdfBlocks(rendered), {
    title: "Managed Services Agreement",
    version: 1,
    effectiveDate: "2026-12-03",
    draft: false,
    mspName: NORTHWIND_ROW.name,
    sourceUrl: NORTHWIND_ROW.legalUrl,
    generatedAt: GENERATED_AT,
  });
  // Collapsed, because the PDF wraps lines and `supportHours` is long enough
  // to be split across two of them — which is exactly the case the starter
  // loop's own collapse is there for, proved here on the longest value.
  const flat = pdfText(bytes).replace(/\s+/g, " ");
  assertNoLeak("all-token body pdf", flat);
  for (const [token, value] of Object.entries(TOKEN_VALUES)) {
    assert.ok(
      flat.includes(value.replace(/\s+/g, " ")),
      `{{${token}}} did not reach the PDF as "${value}"`,
    );
  }
});

// ── The per-starter install-token inventory, PINNED (SHA-5832) ──────────────
//
// WHY THIS EXISTS, given everything above. Every positive assertion so far
// derives its expectation from the subject: each one asserts over
// `mspTokensUsed(t.bodyMarkdown)`, so deleting a token from a body deletes
// its own assertion along with it. Those arms can only ever confirm that the
// tokens STILL PRESENT still render. They cannot notice a token that ought to
// be there and is not — and a de-tokenized starter is precisely that.
//
// Measured on the pre-SHA-5832 file: replacing all four {{msp_email}} uses in
// hipaa-baa and website-terms with a third-party literal passed the WHOLE
// suite. `msa` escaped only because tests/legal/standardMsa.test.ts pins its
// body by sha256 digest — a second, independent reason to keep that digest
// arm, and exactly why the other two starters were exposed: no byte pin.
//
// Note also what a forbidden-string list cannot do here. De-tokenizing does
// not introduce one of OUR values; it introduces somebody else's, which every
// needle in FORBIDDEN is happy to allow. Only asserting that the TOKEN is
// present catches it, which is what this section does.
//
// SO THE EXPECTATION IS DATA, HELD HERE. Changing a starter body's token use
// now has to change this pin in the same commit, deliberately, which is the
// whole point: a pin you can satisfy by editing the subject is not a pin.
//
// ADDING A FOURTH STARTER IS ONE ARRAY ENTRY. Both arms iterate
// STARTER_TOKEN_PINS and look their starter up by slug; neither names a
// starter in its own right. GH #42 adds a second `kind: "msa"` starter and
// Sean's item E requires a further one to be "new module + one array entry +
// tests" — so the cost of covering it here is one object literal below, with
// no assertion to rewrite. The first test enforces that: ship a starter and
// forget the entry and it reds.

/** One starter's pinned use of the install-sourced tokens. */
type StarterTokenPin = {
  /** The starter this pins, by STARTER_TEMPLATES slug. */
  slug: string;
  /**
   * Install-sourced token -> the EXACT number of uses in the body.
   *
   * Exact rather than "at least", so dropping the third {{msp_email}} out of
   * website-terms reds as loudly as dropping all three. The cost is that
   * adding a use is also a red; that is the deliberate-change requirement,
   * not a false positive.
   */
  uses: Readonly<Record<string, number>>;
};

/**
 * The frozen inventory. Keys are TOKEN_VALUES keys — the tokens an install
 * fills from its own MspIdentity row, which is the set this whole file is
 * about. {{venue}} is in it for the same reason as the msp_* ones: it comes
 * from the deployer's row, not from a template default.
 *
 * Counted from the shipped bodies at the SHA-5802 merge commit and written
 * down here; NOT computed from them at run time.
 */
const STARTER_TOKEN_PINS: readonly StarterTokenPin[] = [
  {
    slug: "msa",
    uses: {
      msp_legal_name: 2,
      msp_address: 2,
      msp_phone: 1,
      msp_support_email: 1,
      msp_support_hours: 1,
      msp_legal_url: 4,
      venue: 1,
    },
  },
  {
    slug: "hipaa-baa",
    uses: {
      msp_name: 1,
      msp_legal_name: 1,
      msp_address: 1,
      msp_email: 1,
    },
  },
  {
    slug: "website-terms",
    uses: {
      msp_name: 2,
      msp_legal_name: 2,
      msp_address: 1,
      msp_email: 3,
      msp_website: 1,
      venue: 2,
    },
  },
];

/**
 * How many times `body` uses each install-sourced token.
 *
 * Same single-pass extraction as `mspTokensUsed`, for the same reason: no
 * RegExp assembled from a variable. Tokens outside TOKEN_VALUES — the
 * client, signer and numeric-default ones — are not this file's subject and
 * are skipped, so a starter gaining a {{cure_period_days}} does not red here.
 */
function installTokenUseCounts(body: string): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const match of body.matchAll(TOKEN_IN_BODY)) {
    const token = match[1].toLowerCase();
    if (!(token in TOKEN_VALUES)) continue;
    counts[token] = (counts[token] ?? 0) + 1;
  }
  return counts;
}

test("every shipped starter has an install-token pin, and every pin a starter", () => {
  // Ordered, so this is 1:1 in both directions at once: a starter shipped
  // without an entry reds, and an entry for a starter that has been removed
  // reds too rather than sitting here asserting over nothing.
  assert.deepEqual(
    STARTER_TOKEN_PINS.map((pin) => pin.slug),
    STARTER_TEMPLATES.map((t) => t.slug),
    "a starter and its pin are added together — one entry in STARTER_TOKEN_PINS, nothing else",
  );

  // Vacuity guard. `uses: {}` would make both arms below pass on a starter
  // that nothing brands, which is the failure this section exists to catch.
  for (const pin of STARTER_TOKEN_PINS) {
    assert.ok(
      Object.keys(pin.uses).length > 0,
      `${pin.slug}: an empty pin — a starter that uses no install token is unbranded`,
    );
  }
});

test("each starter uses exactly its pinned install tokens, exactly that many times", () => {
  // ONE assertion over the WHOLE inventory rather than one per starter, so
  // that a mutant touching two starters reports both. A per-starter loop
  // throws on the first and the second is never measured, which is how a
  // two-starter de-tokenizing reads as a one-starter problem.
  const shipped = Object.fromEntries(
    STARTER_TEMPLATES.map((t) => [t.slug, installTokenUseCounts(t.bodyMarkdown)]),
  );
  const pinned = Object.fromEntries(STARTER_TOKEN_PINS.map((pin) => [pin.slug, pin.uses]));

  assert.deepEqual(
    shipped,
    pinned,
    "the starters' install-sourced token uses are not what this file pins. " +
      "If a use was replaced by a literal value, that is the de-branding defect " +
      "SHA-5832 fences; if a body changed on purpose, update the pin in the same commit.",
  );
});

test("every pinned install token puts the DEPLOYER's own value into the rendered starter", () => {
  // The derived positive arms above, with the expectation pinned instead of
  // read off the subject. This one reds on a starter that has lost a token
  // entirely, where `mspTokensUsed` would simply stop asking about it.
  //
  // Collected and asserted once, for the same reason as the arm above.
  const missing: string[] = [];
  for (const pin of STARTER_TOKEN_PINS) {
    const starter = STARTER_TEMPLATES.find((t) => t.slug === pin.slug);
    assert.ok(starter, `${pin.slug}: pinned here but not shipped in STARTER_TEMPLATES`);
    const rendered = renderStarter(starter.bodyMarkdown, starter.variables);
    for (const token of Object.keys(pin.uses)) {
      if (!rendered.includes(TOKEN_VALUES[token])) {
        missing.push(`${pin.slug}: {{${token}}} -> "${TOKEN_VALUES[token]}"`);
      }
    }
  }
  assert.deepEqual(
    missing,
    [],
    `pinned as used, but the deployer's value is not in the rendered text: ${missing.join("; ")}`,
  );
});

// ── The {{msp_legal_url}} resolution order (GH #35 fixes it, and only it) ────

test("msp_legal_url: stored field, else this deploy's /legal, else a labelled blank", () => {
  const stored = mspValuesFrom(NORTHWIND_ROW, "https://ignored.test");
  assert.equal(stored.mspLegalUrl, NORTHWIND_ROW.legalUrl, "a stored legal URL must win");

  const derived = mspValuesFrom({ ...NORTHWIND_ROW, legalUrl: null }, "https://deploy.test/");
  assert.equal(derived.mspLegalUrl, "https://deploy.test/legal", "must fall back to THIS deploy's /legal");

  const none = mspValuesFrom({ ...NORTHWIND_ROW, legalUrl: null }, null);
  assert.equal(none.mspLegalUrl, null, "with no base there is no URL to cite");
  // …and null renders as the visible blank rather than an invented URL. A
  // dead citation is worse than none (src/lib/legal/pdfDocument.ts).
  assert.equal(
    renderLegalBody("See {{msp_legal_url}}.", "public", none),
    "See [unset: msp_legal_url].",
  );
});

test("msp_support_email never falls back to the notification address", () => {
  // msp_phone's rule, applied to the new token: a body that asks for the
  // support address must not quietly print the liveness-alert inbox.
  const noSupport = mspValuesFrom({ ...NORTHWIND_ROW, supportEmail: null });
  assert.equal(noSupport.mspSupportEmail, null);
  const rendered = renderLegalBody("Write to {{msp_support_email}}.", "public", noSupport);
  assert.equal(rendered, "Write to [unset: msp_support_email].");
  assert.ok(
    !rendered.includes(NORTHWIND_ROW.email),
    "the notification address leaked into the support token",
  );
});

/** SHA-5805 / A2's additions to the generic public vocabulary. */
const NEW_GENERIC_TOKENS = [
  "client_dba",
  "client_city",
  "client_state",
  "client_zip",
  "signer_title",
  "signer_email",
  "quote_number",
] as const;

/** A token's public-mode wording, through the real renderer. */
function genericPhrase(token: string): string {
  return renderLegalBody(`{{${token}}}`, "public", NORTHWIND);
}

test("A2's tokens exist, say something, and say something DIFFERENT", () => {
  // Enumerated from the real table rather than from a list kept here, so a
  // token added later is checked by this without anyone remembering to.
  const all = Object.keys(GENERIC_PUBLIC);
  for (const token of NEW_GENERIC_TOKENS) {
    assert.ok(all.includes(token), `${token} is missing from GENERIC_PUBLIC`);
  }

  for (const token of all) {
    const phrase = genericPhrase(token);
    // An EMPTY generic phrase is the other half of the STA-9105 defect: an
    // empty value strands the punctuation around it (" ," in front of an
    // absent d/b/a). Nothing in this table may render to nothing.
    assert.notEqual(phrase.trim(), "", `${token} renders to nothing`);
    assert.ok(!phrase.includes("[unset:"), `${token} renders a labelled blank, not generic prose`);
  }

  // THE DISTINCTNESS RULE, checked against the WHOLE table and not only
  // against the other new tokens. That matters: STA-9105 published
  //
  //   "of Customer address on file, Customer address on file, Customer
  //    address on file Customer address on file"
  //
  // by giving the address PARTS the phrase the whole address already had. A
  // check that compared the new tokens only to each other would pass on
  // exactly that bug. (Measured: it did — the first version of this test let
  // a planted `client_city` = `client_address` collision through.)
  //
  // Scoped to the new tokens as the subjects, because three pre-existing
  // duplicates are deliberate: client_name / client_legal_name /
  // client_company all read "the Client", and both date tokens read "the
  // date of acceptance".
  for (const token of NEW_GENERIC_TOKENS) {
    const phrase = genericPhrase(token);
    const sharers = all.filter((other) => other !== token && genericPhrase(other) === phrase);
    assert.deepEqual(
      sharers,
      [],
      `${token} shares its public wording ("${phrase}") with ${sharers.join(", ")}`,
    );
  }
});

test("A2's tokens are generic on a public surface and real on a send", () => {
  // They are recipient-sourced, so the structural guarantee is the mode:
  // renderLegalBody discards recipient values outright unless it is `filled`.
  const body = NEW_GENERIC_TOKENS.map((t) => `{{${t}}}`).join(" | ");
  const real: Record<string, string> = {
    client_dba: "Northwind",
    client_city: "Portland",
    client_state: "Oregon",
    client_zip: "97201",
    signer_title: "COO",
    signer_email: "signer@client.test",
    quote_number: "Q-1001",
  };

  const publicText = renderLegalBody(body, "public", NORTHWIND, {}, real);
  for (const value of Object.values(real)) {
    assert.ok(!publicText.includes(value), `${value} reached a public surface`);
  }
  assert.ok(!hasRawTokens(publicText), "a raw token survived public rendering");

  const filled = renderLegalBody(body, "filled", NORTHWIND, {}, real);
  for (const value of Object.values(real)) {
    assert.ok(filled.includes(value), `${value} did not reach a filled send`);
  }
});
