// The human-readable evidence document, as layout blocks (SHA-5823, GH #39).
// PURE — no Prisma, no server-only, no PDF library, no clock.
//
// Sean asked for "an evidence that is PDF / human readable with the logs,
// including IP information, name etc at the bottom where signature would go".
// This file decides what that page SAYS; src/lib/sends/evidencePdf.ts loads
// the send and src/lib/legal/pdfRender.ts draws it. The split follows
// pdfBlocks.ts / pdfRender.ts, and for the same reason: everything about what
// an evidence file asserts is testable here with no bytes involved.
//
// It is deliberately NOT reachable from `documentVersionPdf`. That function
// is public-mode-only by design — it takes no send and no recipient, so no
// /legal or /documents download can leak a signer's name, email or IP. The
// recipient-filled PDF GH #39 asks for is therefore this separate builder
// with a separate input, and the isolation property ("send A's PDF carries
// nobody but send A") holds by construction: every value below comes from
// one `EvidenceDocument`, which one send produces.

import { markdownToPdfBlocks, type PdfBlock, type PdfRun } from "@/lib/legal/pdfBlocks";

/** What the file asserts happened. There is no third evidence-worthy ending. */
export type EvidenceOutcome = "accepted" | "declined";

export const OUTCOME_LABEL: Record<EvidenceOutcome, string> = {
  accepted: "Accepted",
  declined: "Declined",
};

/** The identifying facts, printed before the agreement text. */
export interface EvidenceHeader {
  readonly documentTitle: string;
  readonly version: number;
  /** The citable public version ID when the version has one, else null. */
  readonly publicId: string | null;
  readonly sendId: number;
  /**
   * The unique link's identifier — the send token.
   *
   * In the BODY only, never in the filename (GH #39): the file is handed
   * around, and a name that carries a live accept token invites forwarding
   * the authorisation along with the evidence. The download itself is
   * operator-gated, so the body is no wider a disclosure than the operator's
   * own send screen, which prints the whole link.
   */
  readonly linkId: string;
  readonly mspName: string | null;
  readonly recipientEmail: string;
  readonly recipientName: string | null;
  readonly outcome: EvidenceOutcome;
  /** The install zone the local column is in, or null when it is all UTC. */
  readonly localZone: string | null;
}

/** One row of the chronological event log. "—" for anything unknown. */
export interface EvidenceEventRow {
  readonly event: string;
  readonly utc: string;
  /** The same instant in the install's zone, or null when the install is UTC. */
  readonly local: string | null;
  readonly ip: string;
  readonly userAgent: string;
  readonly geo: string;
  readonly detail: string;
}

/** The block at the bottom, where a signature would go. */
export interface EvidenceSignature {
  readonly typedName: string;
  readonly email: string;
  readonly ip: string;
  readonly utc: string;
  readonly local: string | null;
  readonly outcome: EvidenceOutcome;
  /** SHA-256 of the body above, or null when no body could be frozen. */
  readonly bodySha256: string | null;
}

export interface EvidenceDocument {
  readonly header: EvidenceHeader;
  /** The frozen agreement text, or null when none was captured. */
  readonly agreementMarkdown: string | null;
  /** One sentence saying which copy the text above is, or why there is none. */
  readonly agreementNote: string;
  readonly events: readonly EvidenceEventRow[];
  readonly signature: EvidenceSignature;
}

/**
 * The dash every unknown field in this document uses, so "blank" is never
 * mistaken for "zero" or for a field somebody forgot to fill in.
 *
 * An em dash, matching the operator screens, and drawable: it is one of the
 * 27 WinAnsi specials src/lib/legal/pdfText.ts passes through untouched, so
 * the base-14 fonts render it rather than throwing.
 */
export const UNKNOWN = "—";

/** A value or the dash. Trims, because a whitespace-only field is unknown. */
export function orUnknown(value: string | null | undefined): string {
  const text = (value ?? "").trim();
  return text === "" ? UNKNOWN : text;
}

const text = (value: string): readonly PdfRun[] => [{ text: value }];
const bold = (value: string): readonly PdfRun[] => [{ text: value, bold: true }];

/** A two-column label/value row. */
function field(label: string, value: string): PdfBlock {
  return { kind: "tableRow", header: false, cells: [bold(label), text(value)] };
}

/** `2026-12-03 16:14:02 UTC / 2026-12-03 10:14:02 CST`, or just the UTC half. */
export function bothStamps(utc: string, local: string | null): string {
  return local === null ? utc : `${utc} / ${local}`;
}

function headerBlocks(header: EvidenceHeader): PdfBlock[] {
  const versionLabel =
    header.publicId === null ? `v${header.version}` : `${header.publicId} (v${header.version})`;
  const recipient =
    header.recipientName === null || header.recipientName.trim() === ""
      ? header.recipientEmail
      : `${header.recipientName} <${header.recipientEmail}>`;

  const blocks: PdfBlock[] = [
    { kind: "heading", level: 2, runs: bold("Evidence record") },
    {
      kind: "paragraph",
      runs: text(
        header.outcome === "accepted"
          ? "This record evidences the acceptance of the agreement reproduced below, by " +
            "the recipient identified below, through their own unique link."
          : "This record evidences that the agreement reproduced below was PRESENTED to " +
            "the recipient identified below through their own unique link, and DECLINED. " +
            "Nothing in it was agreed to.",
      ),
    },
    field("Agreement", header.documentTitle),
    field("Version", versionLabel),
    field("Outcome", OUTCOME_LABEL[header.outcome]),
    field("Recipient", recipient),
    field("Send ID", `#${header.sendId}`),
    field("Unique link ID", header.linkId),
    field("MSP", orUnknown(header.mspName)),
    field(
      "Times shown in",
      header.localZone === null ? "UTC" : `UTC and ${header.localZone} (install time zone)`,
    ),
  ];
  return blocks;
}

function eventBlocks(events: readonly EvidenceEventRow[]): PdfBlock[] {
  const blocks: PdfBlock[] = [
    { kind: "heading", level: 2, runs: bold("Event log") },
    {
      kind: "paragraph",
      runs: text(
        "Append-only and in the order the events occurred. Nothing here is ever edited " +
          "or removed. IP address and browser are read from the request, not supplied by " +
          "the recipient; approximate location is derived from the hosting proxy's own " +
          "headers where it sets them, with no external lookup.",
      ),
    },
    {
      kind: "tableRow",
      header: true,
      cells: [bold("Event"), bold("When"), bold("Where"), bold("Browser")],
    },
  ];
  if (events.length === 0) {
    blocks.push({ kind: "paragraph", runs: text("No events recorded.") });
    return blocks;
  }
  for (const row of events) {
    const where = row.geo === UNKNOWN ? row.ip : `${row.ip} (${row.geo})`;
    const event = row.detail === UNKNOWN ? row.event : `${row.event} - ${row.detail}`;
    blocks.push({
      kind: "tableRow",
      header: false,
      cells: [text(event), text(bothStamps(row.utc, row.local)), text(where), text(row.userAgent)],
    });
  }
  return blocks;
}

function signatureBlocks(signature: EvidenceSignature): PdfBlock[] {
  const accepted = signature.outcome === "accepted";
  return [
    { kind: "heading", level: 2, runs: bold(accepted ? "Signature" : "Decline") },
    {
      kind: "paragraph",
      runs: text(
        accepted
          ? "Typed-name electronic signature. The signer typed the name below, confirmed " +
            "that they had read the agreement above, and submitted it from the address and " +
            "browser recorded here."
          : "No signature was given. The recipient declined the agreement above from the " +
            "address and browser recorded here.",
      ),
    },
    field(accepted ? "Signed by (typed)" : "Declined by", signature.typedName),
    field("Email", signature.email),
    field("IP address", signature.ip),
    field(accepted ? "Signed at" : "Declined at", bothStamps(signature.utc, signature.local)),
    field("Outcome", OUTCOME_LABEL[signature.outcome]),
    field("Document SHA-256", signature.bodySha256 ?? UNKNOWN),
    {
      kind: "paragraph",
      runs: text(
        signature.bodySha256 === null
          ? "No hash is recorded: the agreement text above could not be captured, so this " +
            "record does not assert which exact words were shown."
          : "The hash above is the SHA-256 of the agreement text reproduced in this file. " +
            "Re-hashing that text reproduces it, which is what ties this record to those " +
            "exact words.",
      ),
    },
  ];
}

/**
 * The whole evidence document as layout blocks, in reading order.
 *
 * Identifying facts, then the agreement as it was presented, then the log,
 * then the signature block at the bottom — "where signature would go", which
 * is the ask and is also why the block is last rather than next to the header.
 */
export function evidenceBlocks(doc: EvidenceDocument): PdfBlock[] {
  const blocks: PdfBlock[] = [...headerBlocks(doc.header), { kind: "rule" }];

  blocks.push({
    kind: "heading",
    level: 2,
    runs: bold(doc.header.outcome === "accepted" ? "Agreement as signed" : "Agreement as presented"),
  });
  blocks.push({ kind: "paragraph", runs: text(doc.agreementNote) });
  if (doc.agreementMarkdown !== null) {
    // The same markdown pipeline the public PDF uses, on text that was frozen
    // with its own variables already merged — so nothing here can re-resolve
    // a token and change what the agreement says.
    blocks.push(...markdownToPdfBlocks(doc.agreementMarkdown));
  }

  blocks.push({ kind: "rule" }, ...eventBlocks(doc.events));
  blocks.push({ kind: "rule" }, ...signatureBlocks(doc.signature));
  return blocks;
}

/**
 * The download filename.
 *
 * Carries the send id and the outcome, and NOT the token — see the note on
 * `EvidenceHeader.linkId`. Every part is fixed text or a validated integer,
 * so the string is safe in a `Content-Disposition` header by construction.
 */
export function evidenceFilename(sendId: number, outcome: EvidenceOutcome): string {
  return `standard-msa-evidence-${Math.trunc(sendId)}-${outcome}.pdf`;
}
