// Document-authoring rules (SHA-3086). PURE.
//
// The decisions that make authoring safe live here, importable by the API
// schemas, the server actions and the unit tests without a database:
//
//   1. What a slug may look like — it becomes a public URL segment
//      (/legal/{slug}) and an API path segment (/documents/{slug}/…), so it
//      is locked to lowercase-kebab at creation and never editable after.
//   2. One OPEN DRAFT per document. Versions are a linear history; two
//      parallel drafts would make "the draft" ambiguous for the editor, the
//      publish button and POST /documents/{slug}/versions alike. (Contrary
//      to a note on the lane issue, no DB partial index enforces this — the
//      schema has none; enforcement is here and in the transaction that
//      calls it.)
//   3. Version numbers only count up: next = highest existing + 1, drafts
//      included, so a discarded-then-recreated draft can never collide with
//      a published number.

// Kept to a linear character-class pattern (the edge-hyphen rule is two
// string checks) so security/detect-unsafe-regex stays quiet and the same
// pattern is publishable in the OpenAPI schema.
export const DOCUMENT_SLUG_RE = /^[a-z0-9-]{1,80}$/;

export const DOCUMENT_SLUG_RULE =
  "Slugs are 1–80 characters of lowercase a-z, 0-9 and hyphens, starting and ending with a letter or digit.";

export function isValidDocumentSlug(raw: unknown): raw is string {
  return (
    typeof raw === "string" &&
    DOCUMENT_SLUG_RE.test(raw) &&
    !raw.startsWith("-") &&
    !raw.endsWith("-")
  );
}

/**
 * Known document kinds get labels; anything else renders as itself.
 *
 * A LABEL table, not a behaviour table (principle 1): nothing in this app
 * branches on `kind`, so `website-terms` is published, rendered, downloaded
 * and sent by exactly the code the MSA goes through. The only difference a
 * kind makes is the words in this map.
 */
export const DOCUMENT_KIND_LABELS: Record<string, string> = {
  msa: "Master Service Agreement",
  "hipaa-baa": "HIPAA Business Associate Agreement",
  // SHA-4501: the no-known-client case — a website where continued use is
  // the acceptance, so there is no signer and no countersignature.
  "website-terms": "Website Terms of Use",
};

/**
 * Words a title keeps lowercase unless they open it, so a kebab kind
 * titleizes into the English an operator would have typed:
 * `statement-of-work` → "Statement of Work", not "Statement Of Work".
 */
const KIND_LABEL_SMALL_WORDS = new Set(["a", "an", "and", "for", "in", "of", "on", "or", "the", "to"]);

/**
 * A kind's operator-facing name: its label if it is a known kind, otherwise
 * the stored kebab titleized (SHA-5946 / GH #48 §B4).
 *
 * ONE approach, here, used by the /documents screens and the API serializer
 * path alike, so a custom kind reads the same everywhere. Titleizing rather
 * than storing the typed label is what keeps the kind a single source of
 * truth — there is no second column to drift from it, and no migration.
 *
 * `other` is deliberately NOT in DOCUMENT_KIND_LABELS: it titleizes to
 * "Other" here on its own, so documents created before GH #48 that already
 * carry `kind = "other"` keep reading correctly, while `other` stays
 * un-offerable and unstorable going forward (see `normalizeDocumentKind`).
 */
export function documentKindLabel(kind: string): string {
  // `Object.hasOwn`, not `??`: a stored kind is data, and `DOCUMENT_KIND_LABELS["constructor"]`
  // would otherwise find a function on the prototype and return it.
  if (Object.hasOwn(DOCUMENT_KIND_LABELS, kind)) {
    return DOCUMENT_KIND_LABELS[kind];
  }
  const words = kind.split("-").filter((word) => word !== "");
  // A kind with nothing titleizable in it (""; "---") renders as itself
  // rather than as an empty label.
  if (words.length === 0) return kind;
  return words
    .map((word, i) =>
      i > 0 && KIND_LABEL_SMALL_WORDS.has(word)
        ? word
        : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");
}

// ── Custom kinds (SHA-5946 / GH #48 Part B) ─────────────────────────────────
//
// Sean: "'Kind' of Agreement should allow you to add custom one when you
// click 'other'". The rules live here, pure, and run inside `createDocument`
// (../legal/authoring.ts) — the one seam both the /documents server actions
// and POST /api/v1/documents already go through. That placement is the whole
// point: the form and the API cannot disagree about what gets stored, and
// neither needs to know the other exists.

/** A blank Kind still means the MSA, as it did before this lane. */
export const DEFAULT_DOCUMENT_KIND = "msa";

/** Stored kinds are capped so they stay a readable label, not a paragraph. */
export const DOCUMENT_KIND_MAX_LENGTH = 40;

/**
 * The `<option>` value on /documents/new that means "use the custom-kind
 * box". It is a SENTINEL, never a stored kind.
 */
export const OTHER_KIND_OPTION = "other";

export const OTHER_KIND_NEEDS_A_NAME =
  'Choosing "Other" needs the agreement\'s real name in the custom-kind box — ' +
  'e.g. "Statement of Work", which is stored as statement-of-work. "Other" is not a kind.';

/**
 * Should the custom-kind box be on screen?
 *
 * The progressive-enhancement rule of GH #48 §B1, as a pure function so it
 * is an ASSERTED invariant rather than a comment on a client component the
 * unit suite cannot render (the suite runs under `--conditions=react-server`,
 * where client hooks do not exist).
 *
 * The load-bearing clause is `!hydrated`. It is what makes the box visible
 * in the server HTML, and therefore what makes the screen work with no
 * JavaScript — and it also means that if hydration never happens for any
 * reason, the failure mode is the no-JS experience rather than a control the
 * operator cannot reach. Dropping it would hide "Other"'s input from every
 * no-JS visitor, which is the one regression here that silently removes a
 * feature; tests/legal/authoring.test.ts pins all three cases.
 */
export function showCustomKindBox(hydrated: boolean, selectedKind: string): boolean {
  return !hydrated || selectedKind === OTHER_KIND_OPTION;
}

export const DOCUMENT_KIND_RULE =
  'A kind is lowercase a-z, 0-9 and hyphens, up to 40 characters: a typed name like "Statement of Work" ' +
  "is normalized to statement-of-work. A name that matches a known kind is stored as that kind.";

/**
 * A typed agreement name → the stored kind, by the same lowercase-kebab rule
 * slugs use (GH #48 §B3). Punctuation and spacing runs collapse to one
 * hyphen; the result is capped at 40 characters and can never end in one.
 */
function kebabKind(raw: string): string {
  const kebab = raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .replace(/-+$/, "");
  // Truncate, THEN strip again: a cut that lands mid-word must not store
  // `statement-of-` as if the hyphen were part of the name.
  return kebab.slice(0, DOCUMENT_KIND_MAX_LENGTH).replace(/-+$/, "");
}

/**
 * The known kind a normalized name means, or null.
 *
 * DERIVED from `DOCUMENT_KIND_LABELS` in both directions — its keys, and its
 * labels put through the same normalizer — rather than a hand-written alias
 * list. Two consequences, both deliberate:
 *
 *   - Typing "Master Service Agreement" stores `msa`. That matters because
 *     `msa` is the one EXCLUSIVE kind (EXCLUSIVE_KINDS in ./authoring.ts):
 *     an install that got a second master agreement under a second spelling
 *     would have two answers to "what did I agree to", and the publish-time
 *     one-in-force rule would not see the collision.
 *   - When a lane renames a label, the alias moves with it and there is no
 *     stale copy here to forget.
 *
 * No further aliasing: no fuzzy matching, no year suffixes. A name that is
 * not one of these three is the operator's own kind, stored as typed.
 */
function knownKindFor(normalized: string): string | null {
  if (Object.hasOwn(DOCUMENT_KIND_LABELS, normalized)) return normalized;
  for (const [kind, label] of Object.entries(DOCUMENT_KIND_LABELS)) {
    if (kebabKind(label) === normalized) return kind;
  }
  return null;
}

export type DocumentKindResolution =
  | {
      ok: true;
      kind: string;
      /** Said back to the operator when the typed name landed on a known kind. */
      note: string | null;
    }
  | { ok: false; message: string };

/**
 * A typed kind name → the kind to store, or a sentence saying why not.
 *
 * Returns a result rather than throwing so the server action and the API
 * handler render the SAME sentence from the same place.
 */
export function normalizeDocumentKind(raw: string): DocumentKindResolution {
  const normalized = kebabKind(raw);
  if (normalized === "") {
    const typed = raw.trim();
    return {
      ok: false,
      message:
        typed === ""
          ? OTHER_KIND_NEEDS_A_NAME
          : `"${typed}" has no letters or digits to build a kind from. ${DOCUMENT_KIND_RULE}`,
    };
  }
  // The literal `other` is never stored, by any path (GH #48 acceptance).
  // Both the sentinel and a typed "Other" land here.
  if (normalized === OTHER_KIND_OPTION) {
    return { ok: false, message: OTHER_KIND_NEEDS_A_NAME };
  }
  const known = knownKindFor(normalized);
  if (known === null) return { ok: true, kind: normalized, note: null };
  if (known === normalized) return { ok: true, kind: known, note: null };
  return {
    ok: true,
    kind: known,
    // a DOCUMENT_KIND_LABELS key, returned by knownKindFor.
    note: `Created as the ${DOCUMENT_KIND_LABELS[known]} kind.`,
  };
}

/**
 * The posted Kind select plus its custom-kind box → the kind to store.
 *
 * The select's "Other…" is a redirection to the typed box, not a fallback to
 * a default: choosing it and typing nothing is a question to ask the
 * operator, never a document silently created as an MSA.
 */
export function resolveDocumentKind(selected: string, custom = ""): DocumentKindResolution {
  const chosen = selected.trim();
  // An omitted Kind keeps the pre-existing default (POST /api/v1/documents
  // documents `kind` as optional).
  if (chosen === "") return { ok: true, kind: DEFAULT_DOCUMENT_KIND, note: null };
  return normalizeDocumentKind(kebabKind(chosen) === OTHER_KIND_OPTION ? custom : chosen);
}

export type VersionSlice = { version: number; publishedAt: Date | null };

/** The open draft among a document's versions, or null. */
export function openDraft<V extends VersionSlice>(versions: readonly V[]): V | null {
  return versions.find((v) => v.publishedAt === null) ?? null;
}

/** The next version number: highest existing + 1, drafts included. */
export function nextVersionNumber(versions: readonly VersionSlice[]): number {
  return versions.reduce((max, v) => Math.max(max, v.version), 0) + 1;
}

/**
 * variables for a draft, as posted → the string stored in variablesJson.
 * Only string values survive (matching parseVersionDefaults on the way
 * out); keys are lowercased so `{{Client_Name}}` in a body and
 * `client_name` in defaults meet.
 */
export function serializeVersionDefaults(variables: Record<string, string>): string {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(variables)) {
    if (typeof v === "string") out[k.toLowerCase()] = v;
  }
  return JSON.stringify(out);
}
