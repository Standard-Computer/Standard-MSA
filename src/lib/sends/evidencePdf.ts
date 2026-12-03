// One send's evidence as a downloadable PDF (SHA-5823, GH #39).
//
// The send-scoped PDF src/lib/legal/pdfDocument.ts says does not exist yet.
// It is a separate function from `documentVersionPdf` on purpose, not a mode
// flag on it: that one renders in `public` mode and takes no send, which is
// what guarantees a /legal or /documents download can never carry a
// recipient's name, email or IP. Adding a recipient argument there would
// delete that guarantee for every caller at once.
//
// What it assembles is decided by ./evidenceDoc.ts (pure) and drawn by
// src/lib/legal/pdfRender.ts (shared with the public PDFs). This file only
// resolves ONE send into that shape, which is also the isolation property GH
// #39 asks for: there is a single `sendById` read and no query here that
// could return another customer's row.

import "server-only";

import { prisma } from "@/lib/db";
import { renderPdf } from "@/lib/legal/pdfRender";
import type { PdfDownload } from "@/lib/legal/pdfDocument";
import { installTimeZone, stamps, UTC } from "@/lib/time/zone";
import {
  evidenceBlocks,
  evidenceFilename,
  orUnknown,
  UNKNOWN,
  type EvidenceDocument,
  type EvidenceEventRow,
  type EvidenceOutcome,
} from "./evidenceDoc";
import { firstDeclineOf, frozenBodyFrom, frozenHashFrom } from "./evidence";
import { readSeconds, summarizeEventMeta } from "./lifecycle";
import { renderSendDocument } from "./render";
import { sendById, type SendWithTrail } from "./sends";

/** The acceptance blob's two frozen fields, when the stored JSON has them. */
function acceptedBodyFrom(evidenceJson: string): { bodyMarkdown: string; bodyHash: string } | null {
  try {
    const parsed: unknown = JSON.parse(evidenceJson);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const blob = parsed as { bodyMarkdown?: unknown; bodyHash?: unknown };
    if (typeof blob.bodyMarkdown !== "string" || blob.bodyMarkdown === "") return null;
    if (typeof blob.bodyHash !== "string" || blob.bodyHash === "") return null;
    return { bodyMarkdown: blob.bodyMarkdown, bodyHash: blob.bodyHash };
  } catch {
    return null;
  }
}

/** The geo cell: "US / AR", "US", or unknown. Read from the event's meta. */
function geoCell(metaJson: string): string {
  try {
    const parsed: unknown = JSON.parse(metaJson);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return UNKNOWN;
    const meta = parsed as { country?: unknown; region?: unknown };
    const country = typeof meta.country === "string" ? meta.country : "";
    const region = typeof meta.region === "string" ? meta.region : "";
    const parts = [country, region].filter((p) => p !== "");
    return parts.length === 0 ? UNKNOWN : parts.join(" / ");
  } catch {
    return UNKNOWN;
  }
}

/**
 * The trail as log rows, oldest first.
 *
 * `viewed` pings are collapsed into one row the way the operator detail
 * screen collapses them, and for the same reason: a ten-minute read is forty
 * rows that say nothing a total does not. The raw events stay in the JSON
 * export, so nothing is lost — the PDF is the readable view, not the only
 * one. The collapsed row carries the FIRST ping's time and the total seconds,
 * so the log still says when reading began.
 */
function eventRows(send: SendWithTrail, zone: string): EvidenceEventRow[] {
  const ordered = [...send.events].sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const views = ordered.filter((e) => e.type === "viewed");
  const seconds = readSeconds(send.events);

  const rows: EvidenceEventRow[] = [];
  let viewsEmitted = false;
  for (const event of ordered) {
    if (event.type === "viewed") {
      if (viewsEmitted) continue;
      viewsEmitted = true;
      const firstView = views[0];
      const { utc, local } = stamps(firstView.occurredAt, zone);
      rows.push({
        event: "viewed",
        utc,
        local,
        ip: orUnknown(firstView.ip),
        userAgent: orUnknown(firstView.userAgent),
        geo: geoCell(firstView.metaJson),
        detail: `${views.length} read ping${views.length === 1 ? "" : "s"}, ${seconds}s total`,
      });
      continue;
    }
    const { utc, local } = stamps(event.occurredAt, zone);
    rows.push({
      event: event.type,
      utc,
      local,
      ip: orUnknown(event.ip),
      userAgent: orUnknown(event.userAgent),
      geo: geoCell(event.metaJson),
      // A longer budget than the operator table's: a PDF cell wraps, so the
      // frozen body's 64-hex hash fits whole here rather than being cut
      // mid-string the way it is in a 160-character HTML cell.
      detail: summarizeEventMeta(event.metaJson, 400),
    });
  }
  return rows;
}

/** Which outcome, if any, this send has an evidence document for. */
export function evidenceOutcomeOf(send: SendWithTrail): EvidenceOutcome | null {
  if (send.acceptance) return "accepted";
  return firstDeclineOf(send) === null ? null : "declined";
}

export type EvidencePdfOptions = {
  /** Fixed by the caller so the same send renders the same bytes in a test. */
  readonly generatedAt?: Date;
  /** Overrides the install zone; the routes do not pass one. */
  readonly timeZone?: string;
};

/**
 * One send's evidence PDF, or null when the send has no outcome to evidence.
 *
 * Null rather than a throw for the not-found cases, so the route answers 404
 * identically for "no such send" and "nothing decided yet" — the same
 * no-enumeration-oracle rule the rest of the /sends surface follows.
 */
export async function sendEvidencePdf(
  sendId: number,
  options: EvidencePdfOptions = {},
): Promise<PdfDownload | null> {
  const send = await sendById(sendId);
  if (!send) return null;
  const outcome = evidenceOutcomeOf(send);
  if (outcome === null) return null;

  const zone = options.timeZone ?? installTimeZone();
  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  const decline = firstDeclineOf(send);

  // The FROZEN copy in both branches: the acceptance blob for a signature,
  // the declined event's own meta for a refusal. A live re-render is the last
  // resort and is labelled as one — it would prove what the document says
  // today, which is not the question this file exists to answer.
  const frozen =
    outcome === "accepted"
      ? acceptedBodyFrom(send.acceptance?.evidenceJson ?? "")
      : decline
        ? frozenBodyFrom(decline.metaJson)
        : null;

  let agreementMarkdown = frozen?.bodyMarkdown ?? null;
  let bodySha256 = frozen?.bodyHash ?? null;
  let agreementNote =
    outcome === "accepted"
      ? "The full text as signed, frozen at the moment of acceptance with this " +
        "recipient's details already merged in."
      : "The full text as presented to the recipient, frozen at the moment they " +
        "declined. A later edit to the template cannot change it.";

  if (frozen === null) {
    // A freeze that kept only the hash (over `FROZEN_BODY_MAX_CHARS`) leaves
    // no text to show but DOES identify what was on screen. Saying so is the
    // difference between "we never captured this" and "we captured its
    // fingerprint", and on a re-render it turns the fingerprint into a check.
    const recordedHash = decline ? frozenHashFrom(decline.metaJson) : null;
    try {
      const rendered = await renderSendDocument(send);
      agreementMarkdown = rendered.markdown;
      // The hash of the text actually reproduced below — never the recorded
      // one, because the signature block's own wording promises that
      // re-hashing the text in this file reproduces this value.
      bodySha256 = rendered.bodyHash;
      agreementNote =
        "RE-RENDERED, not frozen: no captured copy of this agreement was stored for " +
        "this send, so the text below is how it renders now. It may differ from what " +
        "the recipient saw if the template or the MSP's own details have changed since.";
      if (recordedHash !== null) {
        agreementNote +=
          ` The SHA-256 of the text as presented WAS recorded at the time (${recordedHash}), and the ` +
          (recordedHash === rendered.bodyHash
            ? "re-render below matches it exactly, so these are the words that were refused."
            : "re-render below does NOT match it: this text differs from what was presented.");
      }
    } catch {
      agreementMarkdown = null;
      bodySha256 = null;
      agreementNote =
        recordedHash === null
          ? "Not available: no captured copy of this agreement was stored for this send, " +
            "and it could not be rendered now. The event log below is unaffected."
          : "Not available: the agreement text was too large to store on the event and " +
            "could not be rendered now, so it is not reproduced here. Its SHA-256 as " +
            `presented was recorded at the time (${recordedHash}). The event log below ` +
            "is unaffected.";
    }
  }

  const signedAt = outcome === "accepted" ? send.acceptance?.acceptedAt ?? null : decline?.occurredAt ?? null;
  const signatureStamps = signedAt === null ? { utc: UNKNOWN, local: null } : stamps(signedAt, zone);

  const document: EvidenceDocument = {
    header: {
      documentTitle: send.documentVersion.document.title,
      version: send.documentVersion.version,
      publicId: send.documentVersion.publicId,
      sendId: send.id,
      linkId: send.token,
      mspName: identity?.name ?? null,
      recipientEmail: send.recipient.email,
      recipientName: send.recipient.fullName,
      outcome,
      localZone: zone === UTC ? null : zone,
    },
    agreementMarkdown,
    agreementNote,
    events: eventRows(send, zone),
    signature: {
      // On an acceptance the signer TYPED a name, and that typed string is
      // the signature. A decline has no name field on the recipient page
      // (only an optional reason), so it falls back to the name on the send
      // and then to the address the link was mailed to — GH #39's rule.
      typedName:
        outcome === "accepted"
          ? orUnknown(send.acceptance?.acceptorName ?? null)
          : orUnknown(send.recipient.fullName ?? send.recipient.email),
      email: send.recipient.email,
      ip: orUnknown(outcome === "accepted" ? send.acceptance?.ip ?? null : decline?.ip ?? null),
      utc: signatureStamps.utc,
      local: signatureStamps.local,
      outcome,
      bodySha256,
    },
  };

  const bytes = await renderPdf(evidenceBlocks(document), {
    title: `${send.documentVersion.document.title} - evidence record`,
    version: send.documentVersion.version,
    effectiveDate:
      send.documentVersion.publishedAt === null
        ? null
        : send.documentVersion.publishedAt.toISOString().slice(0, 10),
    // Not a draft notice: an evidence record is a record of what happened,
    // and the version it names is whatever was sent. `draft` on this renderer
    // stamps "DRAFT - NOT PUBLISHED" across every page, which would say
    // something false about the signature.
    draft: false,
    mspName: identity?.name ?? null,
    // The cover cites nothing. The identifiers that matter here are the send
    // and its unique link, which the header block above prints; a /legal URL
    // would point a reader at today's public text instead of the frozen copy
    // in this file.
    sourceUrl: null,
    generatedAt: options.generatedAt ?? new Date(),
  });

  return { bytes, filename: evidenceFilename(send.id, outcome) };
}
