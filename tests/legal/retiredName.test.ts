// GH #47 / SHA-5894: the retired agreement name is gone, and stays gone.
//
// Sean's ruling is that "MSA" means Master Service Agreement, singular
// "Service", and that the other name "must not appear anywhere in the
// product, docs or tests". GH #47's acceptance criterion is literal: a
// case-insensitive search of the repo returns nothing.
//
// A one-off sweep cannot hold that. The sweep that landed GH #47 had to fix
// FOUR test files that did not exist when the issue was filed — they arrived
// on lanes merged in between, each carrying the old name in a fixture. The
// name grows back by default, through any lane that copies an existing
// fixture. So the criterion is asserted here, over every file in the repo,
// rather than measured once by hand.
//
// WHY THIS FILE DOES NOT CONTAIN THE NAME IT HUNTS. It would be the hit. The
// needle is assembled from fragments, the same device GH #35's de-brand
// fence uses ("hold it as fragments instead"), and it is assembled HERE
// independently of src/lib/legal/retiredNames.ts so that editing that module
// cannot quietly disable this fence. The two are then asserted to agree.

import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  CURRENT_AGREEMENT_NAME,
  RETIRED_AGREEMENT_NAME,
  RETIRED_AGREEMENT_NAME_RE,
  carriesRetiredAgreementName,
} from "../../src/lib/legal/retiredNames";
import { STARTER_TEMPLATES, starterTemplate } from "../../src/lib/legal/templates";

const REPO = join(import.meta.dirname, "..", "..");

// The fragments, assembled here and not imported, so that an edit to
// src/lib/legal/retiredNames.ts cannot disable the fence that guards it.
const MANAGED = "Mana" + "ged";
const SERVICE = "Servi" + "ce";
const AGREEMENT = "Agree" + "ment";

/** Built here, from fragments, independent of the module under test. */
const NEEDLE = new RegExp(`${MANAGED}[ -]${SERVICE}s?[ -]${AGREEMENT}`, "i");

/**
 * Every file in the repo that is not gitignored, as repo-relative paths.
 *
 * `--others --exclude-standard` alongside the tracked set, which matters more
 * than it looks: `git ls-files` alone does not see a file that has been
 * CREATED but never `git add`ed, so a brand-new source file is invisible to
 * this fence until it is staged. That is not academic — it is how the first
 * run of this very lane passed locally and then failed on CI, on a literal in
 * src/lib/legal/retiredNames.ts, because the full local suite ran before the
 * commit. Including untracked-but-not-ignored files closes the window, and
 * `--exclude-standard` keeps node_modules/ and .next/ out.
 */
function scannableFiles(): string[] {
  const out = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: REPO, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  // `--cached` and `--others` can both list a path in some index states; the
  // scan is idempotent per line, but de-duplicate so a failure is reported
  // once rather than twice.
  return [...new Set(out.split("\0").filter((p) => p.length > 0))];
}

test("the fence's own needle is real, and matches the module's", () => {
  // POSITIVE CONTROL. A fence whose regex silently stopped matching would
  // pass over the whole repo and say nothing, which is the failure mode that
  // makes an absence test worthless. So prove it matches what it hunts — both
  // spellings and both separators that were ever in the repo, each assembled
  // from the fragments so no control string is a literal here either.
  for (const spelling of [
    `${MANAGED} ${SERVICE}s ${AGREEMENT}`, // the starter's title and body heading
    `${MANAGED} ${SERVICE} ${AGREEMENT}`, // singular, as two code comments had it
    `${MANAGED}-${SERVICE}s ${AGREEMENT}`.toLowerCase(), // README / SELF-HOSTING prose
  ]) {
    assert.match(spelling, NEEDLE, `the needle does not match ${JSON.stringify(spelling)}`);
  }

  // And the shipped module agrees with this independent copy, in both
  // directions: same name, same matching behaviour.
  assert.match(RETIRED_AGREEMENT_NAME, NEEDLE);
  assert.equal(RETIRED_AGREEMENT_NAME_RE.source, NEEDLE.source);
  assert.ok(carriesRetiredAgreementName(`## ${RETIRED_AGREEMENT_NAME}\n`));

  // The replacement must not itself be a hit, or the sweep would be circular.
  assert.doesNotMatch(CURRENT_AGREEMENT_NAME, NEEDLE);
  assert.equal(CURRENT_AGREEMENT_NAME, "Master Service Agreement");
});

test("the defined terms GH #47 keeps are not collateral damage", () => {
  // GH #47 §3 KEEPS the terms that name the *service* rather than the
  // agreement, and §"Out of scope" forbids rewording them. They are the
  // reason the needle requires a following "agreement" instead of being a
  // bare search for "managed service". Asserted so that a later tightening
  // of the regex — to a bare `managed[ -]services?` — fails here rather than
  // demanding edits to a contributed legal body and the BUSL licence.
  for (const keep of [
    "provide the Managed Services outlined on this contract",
    "Managed services rate increases and adjustments",
    "The Managed Services rate(s) is based on rate(s)",
    "Managed Devices",
    "Client's new managed service provider or other authorized agent",
    "customary recruitment, replacement, and training costs within the managed services industry",
    "For clarity: a managed service provider (MSP) may run the Licensed Work",
  ]) {
    assert.doesNotMatch(keep, NEEDLE, `the fence would strike a kept defined term: ${keep}`);
  }
});

test("the draft-editor notice fires on a stale draft and clears itself", () => {
  // GH #47 §6. The app may not rewrite a draft — a published version is
  // evidence and a draft is the operator's own text — so all it does is say
  // the wording is behind. Two properties make that safe to show without an
  // acknowledge-and-dismiss flag, and both are asserted rather than assumed.
  const stale = `## ${RETIRED_AGREEMENT_NAME}\n\nThis ${RETIRED_AGREEMENT_NAME} is entered into…`;
  assert.ok(carriesRetiredAgreementName(stale), "a stale draft must be noticed");

  // SELF-CLEARING: correcting the name is all it takes to silence it, because
  // the predicate reads the body on every render and stores no flag.
  const fixed = stale.replaceAll(RETIRED_AGREEMENT_NAME, CURRENT_AGREEMENT_NAME);
  assert.ok(!carriesRetiredAgreementName(fixed), "a corrected draft must stop being nagged");

  // NO FALSE POSITIVES on the defined terms GH #47 §3 keeps. An operator
  // whose agreement legitimately talks about the Managed Services it covers
  // must not be told forever that their draft is out of date.
  assert.ok(
    !carriesRetiredAgreementName(
      "## Master Service Agreement\n\nProvider shall provide the Managed Services " +
        "outlined on this contract, and shall maintain the Managed Devices listed.\n" +
        "### 11. Managed services rate increases and adjustments\n",
    ),
    "the kept defined terms must not trigger the notice",
  );

  // An empty or brand-new draft is not stale.
  assert.ok(!carriesRetiredAgreementName(""));
});

test("no file in the repo names the agreement the retired way", () => {
  const files = scannableFiles();
  // VACUITY GUARD. If `git ls-files` ever returns nothing — no repo, wrong
  // cwd, a harness that copies sources without .git — the loop below would
  // pass over the empty set and report success. This repo has hundreds of
  // tracked files; the threshold only has to rule out "almost none".
  assert.ok(files.length > 100, `only ${files.length} files found — the scan is vacuous`);

  const hits: string[] = [];
  let scanned = 0;
  for (const rel of files) {
    let source: string;
    try {
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      source = readFileSync(join(REPO, rel), "utf8");
    } catch {
      // Binary, a symlink, or deleted-but-staged. Nothing to read.
      continue;
    }
    scanned += 1;
    // Reported per LINE, not per file: the point of a failure here is to be
    // immediately fixable, and "docs/API.md" alone is not.
    source.split("\n").forEach((line, i) => {
      if (NEEDLE.test(line)) hits.push(`${rel}:${i + 1}: ${line.trim()}`);
    });
  }

  assert.ok(scanned > 100, `only ${scanned} files were readable — the scan is vacuous`);
  assert.deepEqual(
    hits,
    [],
    `the retired agreement name is back in ${hits.length} place(s). ` +
      `It is "${CURRENT_AGREEMENT_NAME}" (GH #47, Sean's ruling). ` +
      `If a line must name the old one, build it from src/lib/legal/retiredNames.ts ` +
      `instead of writing it:\n${hits.join("\n")}`,
  );
});

test("the starter the operator imports carries the current name", () => {
  // The end-to-end claim, from the shipped module rather than from a fixture:
  // the default starter's title, its gallery label and its body's own opening
  // heading all say the new name, and none of the four starters carries the
  // old one anywhere in its body. This is GH #47's first acceptance bullet
  // read off the registry the import actually uses.

  const msa = starterTemplate("msa");
  assert.ok(msa, "the default MSA starter is missing");
  assert.equal(msa.title, CURRENT_AGREEMENT_NAME);
  assert.equal(msa.galleryLabel, CURRENT_AGREEMENT_NAME);
  assert.ok(
    msa.bodyMarkdown.startsWith(`## ${CURRENT_AGREEMENT_NAME}\n`),
    "the body's own opening heading is not the current name",
  );
  assert.equal(msa.isDefault, true, "the renamed starter must still be the labelled default");

  for (const t of STARTER_TEMPLATES) {
    assert.doesNotMatch(t.bodyMarkdown, NEEDLE, `${t.slug}'s body carries the retired name`);
    assert.doesNotMatch(t.title, NEEDLE, `${t.slug}'s title carries the retired name`);
    assert.doesNotMatch(t.galleryLabel, NEEDLE, `${t.slug}'s gallery label carries it`);
    assert.doesNotMatch(t.description, NEEDLE, `${t.slug}'s description carries it`);
  }
});

test("the two MSA starters share a title and are told apart by slug", () => {
  // GH #47 §5. The rename makes the default starter's title identical to the
  // contributed Coastal one's, and §5 forbids changing either slug or
  // retitling Coastal — so the collision is permanent BY DESIGN and the slug
  // is the disambiguator. Pinned here because the thing that would quietly
  // break it is a later lane "fixing" the duplicate title.
  const sharing = STARTER_TEMPLATES.filter((t) => t.title === CURRENT_AGREEMENT_NAME);
  assert.equal(sharing.length, 2, "both MSA starters should carry the agreed title");
  assert.deepEqual(
    sharing.map((t) => t.documentSlug).sort(),
    ["master-service-agreement", "msa"],
    "the slugs are the only disambiguator and neither may change (GH #47 §5)",
  );
  // Distinguishable where the operator chooses: the gallery labels differ.
  assert.notEqual(sharing[0].galleryLabel, sharing[1].galleryLabel);
});

test("every operator surface that lists documents prints the slug", () => {
  // GH #47 §5 again, as a fence over the four named surfaces. Two already
  // printed the slug before this lane; two did not and were changed. A
  // regression here means an operator picking between two identically-titled
  // agreements by guesswork — and on /sends/new, guessing wrong decides
  // which contract a client is asked to sign.
  const surfaces: { rel: string; needs: RegExp }[] = [
    { rel: "src/app/documents/page.tsx", needs: /\/legal\/\{d\.slug\}/ },
    { rel: "src/app/legal/page.tsx", needs: /\/legal\/\{doc\.slug\}/ },
    { rel: "src/app/sends/new/page.tsx", needs: /\/legal\/\$\{p\.doc\.slug\}/ },
    // The publish-confirm prompt, which names the agreement being retired.
    { rel: "src/lib/legal/authoring.ts", needs: /\/legal\/\$\{outcome\.conflict\.slug\}/ },
  ];
  for (const { rel, needs } of surfaces) {
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const src = readFileSync(join(REPO, rel), "utf8");
    assert.match(src, needs, `${rel} must print the document slug beside the title (GH #47 §5)`);
  }
});
