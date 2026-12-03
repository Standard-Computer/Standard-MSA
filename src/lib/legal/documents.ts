import "server-only";

import type { LegalDocument, LegalDocumentVersion } from "@prisma/client";
import { prisma } from "@/lib/db";

// Published-document reads for the public /legal surface and the embed
// (SHA-2957). One rule everything here enforces: ONLY published versions
// have a public existence. Drafts (publishedAt === null) are invisible to
// every public caller — the operator previews them elsewhere.

export type PublishedDocument = {
  doc: LegalDocument;
  /** Highest published version — what is "in force" and rendered in full. */
  current: LegalDocumentVersion;
  /** Older published versions, newest first. Listed, not rendered. */
  history: LegalDocumentVersion[];
};

// Whether a document is SUPERSEDED is read off `doc.retiredAt` rather than
// carried as a second boolean here (SHA-5853 / GH #42). One field, one
// source of truth: a `retired` flag beside the timestamp it is derived from
// is a thing that can disagree with it, and both of these reach pages.

function toPublished(d: LegalDocument & { versions: LegalDocumentVersion[] }): PublishedDocument {
  return { doc: d, current: d.versions[0], history: d.versions.slice(1) };
}

// RETIRED DOCUMENTS AND THE TWO READS (SHA-5853 / GH #42). An install
// publishes one MSA at a time, so publishing a second one retires the first.
// "Retired" means superseded, and it is NOT the same as unpublished:
//
//   • publishedDocuments() — every LIST surface: /legal, the embed, the send
//     picker — excludes it, because those answer "what is in force".
//   • publishedDocument(slug) and publishedVersion(slug, version) still
//     return it, because those answer "what does this URL say". A customer
//     may have accepted it, cited its publicId, or merely bookmarked it, and
//     hard-404ing a URL that has already been published is the one thing
//     this module must never do. The pages label it superseded instead.
//
// So the exclusion lives in publishedDocuments() alone, and the by-slug read
// below no longer goes through it.

/**
 * Every document IN FORCE: at least one published version and not retired,
 * with its current version and published history. Type-agnostic by principle
 * 1: the MSA, the HIPAA BAA and any type an MSP adds all come back from this
 * one read — never a hard-coded slug.
 */
export async function publishedDocuments(): Promise<PublishedDocument[]> {
  const docs = await prisma.legalDocument.findMany({
    where: { retiredAt: null },
    orderBy: { id: "asc" },
    include: {
      versions: {
        where: { publishedAt: { not: null } },
        orderBy: { version: "desc" },
      },
    },
  });
  return docs.filter((d) => d.versions.length > 0).map(toPublished);
}

/**
 * One published document by slug, or null (drafts stay invisible).
 *
 * INCLUDES a retired document — its URL has been published, so it keeps
 * answering. Its own read rather than a filter over publishedDocuments(),
 * which is the in-force list. Whether what came back is superseded is read
 * off `doc.retiredAt`, per the note above; there is no second flag.
 *
 * So a caller that needs the document IN FORCE, not merely the document at
 * this URL, has to check `retiredAt` itself. `POST /api/v1/sends` is the one
 * that does: a superseded agreement is readable but not sendable.
 */
export async function publishedDocument(slug: string): Promise<PublishedDocument | null> {
  const doc = await prisma.legalDocument.findUnique({
    where: { slug },
    include: {
      versions: {
        where: { publishedAt: { not: null } },
        orderBy: { version: "desc" },
      },
    },
  });
  if (!doc || doc.versions.length === 0) return null;
  return toPublished(doc);
}

/** A specific PUBLISHED version of a document, or null. */
export async function publishedVersion(
  slug: string,
  version: number,
): Promise<{ doc: LegalDocument; ver: LegalDocumentVersion } | null> {
  const doc = await prisma.legalDocument.findUnique({ where: { slug } });
  if (!doc) return null;
  const ver = await prisma.legalDocumentVersion.findUnique({
    where: { documentId_version: { documentId: doc.id, version } },
  });
  if (!ver || ver.publishedAt === null) return null;
  return { doc, ver };
}
