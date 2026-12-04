// Document authoring (SHA-3086): the write half of the legal module.
//
// src/lib/legal/documents.ts is the read side and only ever sees published
// versions; this file is the only place documents and versions are CREATED
// or EDITED, shared by the /documents operator screens and the /api/v1
// authoring endpoints so the two surfaces cannot disagree on the rules
// (authoringRules.ts). The invariants:
//
//   - a slug is fixed at creation (it is a public URL),
//   - at most one open draft per document, enforced inside the same
//     transaction that inserts the next one,
//   - published versions are immutable: every edit path refuses a version
//     with publishedAt set,
//   - publishing here never sends anything — update notices stay opt-in on
//     their own screen (Sean's rule, src/lib/sends/notices.ts).
//
// No `server-only` marker, matching the other DB modules — the DB-backed
// tests import this under plain node.

import type { LegalDocument, LegalDocumentVersion } from "@prisma/client";
import { prisma } from "@/lib/db";
import { enqueueWebhookEvent } from "@/lib/api/webhooks";
import {
  isValidDocumentSlug,
  nextVersionNumber,
  openDraft,
  resolveDocumentKind,
  serializeVersionDefaults,
  DOCUMENT_SLUG_RULE,
} from "./authoringRules";
import { publicVersionId } from "./publicVersionId";

/** Failures a caller renders to a human or maps to an API error code. */
export type AuthoringFailure =
  | { ok: false; reason: "invalid_input"; message: string }
  | { ok: false; reason: "conflict"; message: string }
  | { ok: false; reason: "not_found"; message: string };

export type CreateDocumentInput = {
  slug: string;
  title: string;
  kind: string;
  /**
   * The agreement name typed into /documents/new's custom-kind box. Read
   * ONLY when `kind` is the "other" sentinel (SHA-5946 / GH #48 §B1), which
   * is what lets the box sit visible in the server HTML for the no-JS path
   * without affecting a plain MSA submit.
   */
  customKind?: string;
};

export type CreateDocumentResult =
  | {
      ok: true;
      document: LegalDocument;
      /**
       * Set when the typed kind landed on a known kind under another
       * spelling ("Master Service Agreement" → `msa`), so the caller can
       * tell the operator what was actually created. Null otherwise.
       */
      kindNote: string | null;
    }
  | AuthoringFailure;

export async function createDocument(input: CreateDocumentInput): Promise<CreateDocumentResult> {
  const slug = input.slug.trim();
  const title = input.title.trim();
  // The kind rules are pure and live in ./authoringRules.ts; running them
  // HERE is what makes /documents/new and POST /api/v1/documents store the
  // same thing for the same typed name (GH #48 §B3).
  const resolvedKind = resolveDocumentKind(input.kind, input.customKind);
  if (!isValidDocumentSlug(slug)) {
    return { ok: false, reason: "invalid_input", message: DOCUMENT_SLUG_RULE };
  }
  if (title === "") {
    return { ok: false, reason: "invalid_input", message: "A title is required." };
  }
  if (!resolvedKind.ok) {
    return { ok: false, reason: "invalid_input", message: resolvedKind.message };
  }
  const existing = await prisma.legalDocument.findUnique({ where: { slug } });
  if (existing) {
    return { ok: false, reason: "conflict", message: `A document with slug "${slug}" already exists.` };
  }
  const document = await prisma.legalDocument.create({
    data: { slug, title, kind: resolvedKind.kind },
  });
  return { ok: true, document, kindNote: resolvedKind.note };
}

export type DraftInput = {
  bodyMarkdown: string;
  /** Editable defaults for {{tokens}}; stored as variablesJson. */
  variables?: Record<string, string>;
  changelog?: string | null;
};

export type CreateDraftResult =
  | {
      ok: true;
      /** The document with its versions AS OF BEFORE the insert. */
      document: LegalDocument & { versions: LegalDocumentVersion[] };
      version: LegalDocumentVersion;
    }
  | AuthoringFailure;

/**
 * Open the next draft version of a document.
 *
 * The one-open-draft check and the insert share a transaction: SQLite
 * serialises writers, so two concurrent creates cannot both pass the check
 * and leave two drafts behind.
 */
export async function createDraft(slug: string, input: DraftInput): Promise<CreateDraftResult> {
  if (input.bodyMarkdown.trim() === "") {
    return { ok: false, reason: "invalid_input", message: "A draft needs a body." };
  }
  return prisma.$transaction(async (tx) => {
    const document = await tx.legalDocument.findUnique({
      where: { slug },
      include: { versions: { orderBy: { version: "desc" } } },
    });
    if (!document) {
      return { ok: false as const, reason: "not_found" as const, message: "No such document." };
    }
    const draft = openDraft(document.versions);
    if (draft) {
      return {
        ok: false as const,
        reason: "conflict" as const,
        message: `"${document.title}" already has an open draft (v${draft.version}). Edit or publish that draft instead.`,
      };
    }
    const version = await tx.legalDocumentVersion.create({
      data: {
        documentId: document.id,
        version: nextVersionNumber(document.versions),
        bodyMarkdown: input.bodyMarkdown,
        variablesJson: serializeVersionDefaults(input.variables ?? {}),
        changelog: input.changelog?.trim() || null,
      },
    });
    return { ok: true as const, document, version };
  });
}

export type UpdateDraftResult = { ok: true; version: LegalDocumentVersion } | AuthoringFailure;

/** Re-save an open draft. Published versions are immutable — refused here. */
export async function updateDraft(versionId: number, input: DraftInput): Promise<UpdateDraftResult> {
  if (input.bodyMarkdown.trim() === "") {
    return { ok: false, reason: "invalid_input", message: "A draft needs a body." };
  }
  return prisma.$transaction(async (tx) => {
    const existing = await tx.legalDocumentVersion.findUnique({ where: { id: versionId } });
    if (!existing) {
      return { ok: false as const, reason: "not_found" as const, message: "No such draft." };
    }
    if (existing.publishedAt !== null) {
      return {
        ok: false as const,
        reason: "conflict" as const,
        message: `v${existing.version} is published and immutable. Open a new draft to change the text.`,
      };
    }
    const version = await tx.legalDocumentVersion.update({
      where: { id: versionId },
      data: {
        bodyMarkdown: input.bodyMarkdown,
        variablesJson: serializeVersionDefaults(input.variables ?? {}),
        changelog: input.changelog?.trim() || null,
      },
    });
    return { ok: true as const, version };
  });
}

export type MarkPublishedResult = {
  version: LegalDocumentVersion;
  alreadyPublished: boolean;
};

/**
 * Publish a version: stamp publishedAt and emit the webhook event, once.
 * Idempotent — republishing is a reported no-op. Shared by the publish API
 * route and the operator publish action so "published" means one thing.
 * Sends NOTHING: update notices are a separate, explicit operator decision.
 *
 * SHA-4708: this is also where the citable publicId is assigned, in the SAME
 * update that stamps publishedAt — so there is no window in which a
 * published row lacks an ID, and the ID's date always matches the timestamp
 * it was derived from. Both come from one `now`, not two clock reads.
 *
 * WRITE-ONCE falls out of the early return above: a version that already has
 * publishedAt leaves without touching the row, so republishing cannot
 * recompute an ID. A slug rename later cannot either — nothing recomputes
 * it, and the unique index would refuse a reused value anyway.
 */
export async function markPublished(
  doc: Pick<LegalDocument, "slug" | "title">,
  version: LegalDocumentVersion,
): Promise<MarkPublishedResult> {
  if (version.publishedAt !== null) {
    return { version, alreadyPublished: true };
  }
  const published = await publishVersionRow(prisma, doc, version);
  await enqueueWebhookEvent("document.published", {
    document: { slug: doc.slug, title: doc.title, version: published.version },
  });
  return { version: published, alreadyPublished: false };
}

/** A Prisma client or an open transaction — the row write is the same either way. */
type Db = Pick<typeof prisma, "legalDocumentVersion">;

/**
 * The publish row-write itself, so that it can run alone (markPublished) or
 * inside the retire-and-publish transaction below WITHOUT the two growing
 * separate rules about publishedAt and publicId.
 */
async function publishVersionRow(
  db: Db,
  doc: Pick<LegalDocument, "slug">,
  version: LegalDocumentVersion,
): Promise<LegalDocumentVersion> {
  const now = new Date();
  return db.legalDocumentVersion.update({
    where: { id: version.id },
    data: {
      publishedAt: now,
      // `?? publicVersionId(...)` and not a plain assignment: a row that
      // somehow already carries an ID keeps the one it was cited by.
      publicId: version.publicId ?? publicVersionId(doc.slug, version.version, now),
    },
  });
}

// ── One agreement of a kind in force at a time (SHA-5853 / GH #42) ──────────
//
// An install may BUNDLE two MSA starters; it may only have one MSA PUBLISHED.
// Sean's acceptance criterion is about what a client can find at /legal — two
// current master agreements is two answers to "what did I agree to" — so the
// rule belongs at publish, which is the single moment a document becomes
// public, and NOT in the starter array or the gallery.
//
// It lives here rather than in either caller because there are two doors into
// publishing: the operator screen (publishDraftAction) and POST
// /api/v1/documents/{slug}/versions/{version}/publish. A check in the UI
// alone would leave the API a silent bypass of the criterion, which is the
// specific failure this function exists to make impossible.
//
// HOW IT RETIRES. Setting retiredAt on the superseded DOCUMENT, never
// touching its versions: publishedAt stays set and publicId stays as issued,
// so every version a customer may already have accepted and cited stays
// readable at /legal/{slug}/{version} with its own ID. See the schema comment
// on LegalDocument.retiredAt.

/**
 * The kinds held to one-in-force-at-a-time.
 *
 * A LIST, not a hard-coded "msa" at the call site, so the rule reads as a
 * property of a kind. It is deliberately short: publishing a BAA must not
 * retire an MSA, and two BAAs for two covered entities are a normal thing to
 * have published at once.
 */
export const EXCLUSIVE_KINDS: readonly string[] = ["msa"];

export function isExclusiveKind(kind: string): boolean {
  return EXCLUSIVE_KINDS.includes(kind);
}

export type PublishWithExclusivityResult =
  | {
      ok: true;
      version: LegalDocumentVersion;
      alreadyPublished: boolean;
      /** The document this publish superseded, when it superseded one. */
      retired: LegalDocument | null;
    }
  | {
      ok: false;
      reason: "active_conflict";
      /** The document already in force, named so a caller can offer the choice. */
      conflict: LegalDocument;
      message: string;
    };

/**
 * The document of `kind` that is currently in force, other than `exceptId`.
 *
 * "In force" is three conditions, and all three matter: not retired, and at
 * least one PUBLISHED version (a document whose only version is a draft has
 * no public existence, so it conflicts with nothing). `exceptId` is what
 * makes publishing v2 of the current MSA an ordinary publish rather than a
 * conflict with itself.
 */
async function activeDocumentOfKind(
  db: Pick<typeof prisma, "legalDocument">,
  kind: string,
  exceptId: number,
): Promise<LegalDocument | null> {
  return db.legalDocument.findFirst({
    where: {
      kind,
      retiredAt: null,
      id: { not: exceptId },
      versions: { some: { publishedAt: { not: null } } },
    },
    orderBy: { id: "asc" },
  });
}

/** The document of an exclusive kind already in force, or null. For callers that ask first. */
export async function activeConflict(
  doc: Pick<LegalDocument, "id" | "kind">,
): Promise<LegalDocument | null> {
  if (!isExclusiveKind(doc.kind)) return null;
  return activeDocumentOfKind(prisma, doc.kind, doc.id);
}

/**
 * Publish a version, enforcing the one-in-force rule for exclusive kinds.
 *
 * Refuses rather than guesses: with another MSA in force and no
 * `retirePrevious`, nothing is written and the conflicting document comes
 * back so the caller can name it. With `retirePrevious`, the retire and the
 * publish are ONE transaction — there is no instant in which an install has
 * two current MSAs, and none in which it has none.
 *
 * Publishing also clears the published document's OWN retiredAt, in that same
 * transaction: an operator who supersedes an agreement and later publishes a
 * new version of it has put it back in force, and leaving it flagged
 * superseded would hide a document that /legal is actively serving.
 */
export async function publishWithExclusivity(
  doc: Pick<LegalDocument, "id" | "slug" | "title" | "kind">,
  version: LegalDocumentVersion,
  options: { retirePrevious?: boolean } = {},
): Promise<PublishWithExclusivityResult> {
  // Idempotent, and FIRST: republishing an already-published version is a
  // reported no-op on both doors today, and it must not start retiring
  // things. Nothing is written on this path.
  if (version.publishedAt !== null) {
    return { ok: true, version, alreadyPublished: true, retired: null };
  }

  if (!isExclusiveKind(doc.kind)) {
    const { version: published } = await markPublished(doc, version);
    return { ok: true, version: published, alreadyPublished: false, retired: null };
  }

  const outcome = await prisma.$transaction(async (tx) => {
    // Read inside the transaction, so the conflict cannot be retired or
    // created by another writer between the check and the write. SQLite
    // serialises writers, which is what the one-open-draft check above
    // relies on too.
    const conflict = await activeDocumentOfKind(tx, doc.kind, doc.id);
    if (conflict && !options.retirePrevious) {
      return { ok: false as const, conflict };
    }
    const retired = conflict
      ? await tx.legalDocument.update({
          where: { id: conflict.id },
          data: { retiredAt: new Date() },
        })
      : null;
    const published = await publishVersionRow(tx, doc, version);
    // Unconditional on purpose, not an oversight: clearing a retiredAt that
    // is already null is a no-op, and branching on it would only add a read
    // to decide between two identical outcomes.
    await tx.legalDocument.update({ where: { id: doc.id }, data: { retiredAt: null } });
    return { ok: true as const, version: published, retired };
  });

  if (!outcome.ok) {
    return {
      ok: false,
      reason: "active_conflict",
      conflict: outcome.conflict,
      message:
        `“${outcome.conflict.title}” (/legal/${outcome.conflict.slug}) is the ` +
        `${outcome.conflict.kind.toUpperCase()} currently in force. An install publishes one ` +
        `${outcome.conflict.kind.toUpperCase()} at a time, so publishing this one retires it. ` +
        `It stays readable at /legal/${outcome.conflict.slug}, labelled superseded. ` +
        `Any signature link already sent for it that has not been signed yet stops ` +
        `working: those recipients see a replacement message instead of a signing page. ` +
        `Signatures already taken are unaffected.`,
    };
  }

  // AFTER the commit, never inside it: a webhook that announced a publish a
  // rolled-back transaction never made would be unretractable.
  await enqueueWebhookEvent("document.published", {
    document: { slug: doc.slug, title: doc.title, version: outcome.version.version },
  });
  return { ok: true, version: outcome.version, alreadyPublished: false, retired: outcome.retired };
}
