// The Snail Mail batch: read the rows, plan, execute (SHA-6061 / GH #54 § 2).
//
// This is the "read the rows" half; every decision about WHAT happens to a
// recipient is `classifyLetterRecipient` in ./preflight.ts, which is pure
// and matrix-tested. If a skip reason or a precedence rule appears in this
// file, it is a bug — the same split, stated the same way, as the reminder
// sweep over ./decide.ts.
//
// Three loader facts worth reading before changing the queries:
//
//   - **Dedupe is by recipient, and the candidate sends are the
//     RECIPIENT'S, not the selection's.** Selecting three sends for one
//     person asks for one letter; and the send that carries it is their
//     live unsigned send on the chosen agreement's current version even if
//     that send was not among the selected rows. The selection chooses
//     PEOPLE; the engine chooses the send.
//   - **`isVoidedLink` computes the voided fact** — the loader never
//     restates the `retiredAt` test (superseded.ts exists so there is
//     exactly one).
//   - **"Already mailed" counts live rows whether or not Stannp confirmed
//     them.** An unknown-outcome row MAY be a posted letter; reading it as
//     unmailed invites the double post the whole table shape exists to
//     stop. ./mail.ts's header explains why definite failures leave no row
//     and so cannot over-count here.
//
// Execution is SEQUENTIAL with each recipient in its own try/catch —
// SQLite has one writer, and one unreadable row must cost one letter, not
// the batch (GH #54 § 2: "each recipient isolated, a failure does not stop
// the batch").

import { prisma } from "@/lib/db";
import { createSend } from "@/lib/sends/sends";
import { isVoidedLink } from "@/lib/sends/superseded";
import { normalizeRecipientInput } from "@/lib/sends/fields";
import { mailLetterForSend, type MailLetterOutcome } from "./mail";
import {
  classifyLetterRecipient,
  type LetterRecipientFacts,
  type SnailMailPlanItem,
  type SnailMailSkipReason,
} from "./preflight";

/**
 * At most this many LETTERS per action (GH #54 § 2: "Batch cap (default 50
 * per action, configurable)"). A bound on the letters that MAY HAVE COST
 * MONEY — confirmed posts and unknown outcomes alike, because a create whose
 * answer never came back may have been printed and charged (Part B reviewer
 * finding #3; counting only confirmed posts would let a run of timeouts spend
 * past the cap). Not a bound on the plan: every selected recipient is still
 * classified so the pre-flight can show every skip, and the rows past the cap
 * are reported as such rather than silently dropped.
 */
export const SNAIL_MAIL_BATCH_CAP = 50;

/** One planned recipient, with what Part C needs to render the row. */
export type PlannedLetter = {
  item: SnailMailPlanItem;
  recipientId: number;
  email: string;
  /** The name the row is listed under: contact, else company, else email. */
  displayName: string;
};

export type SnailMailPlan = {
  /** Every deduped recipient, classified, in first-selected order. */
  letters: PlannedLetter[];
  /** The version a `new-send` would be created on; null when none is in
   *  force (those recipients are already skipped by the classifier). */
  currentVersionId: number | null;
  currentVersion: number | null;
};

/** The chosen agreement's current published version, if it is in force. */
async function currentVersionOf(
  documentId: number,
): Promise<{ id: number; version: number } | null> {
  const document = await prisma.legalDocument.findUnique({
    where: { id: documentId },
    select: { retiredAt: true },
  });
  if (!document || document.retiredAt !== null) return null;
  const version = await prisma.legalDocumentVersion.findFirst({
    where: { documentId, publishedAt: { not: null } },
    orderBy: { version: "desc" },
    select: { id: true, version: true },
  });
  return version;
}

/**
 * The server-computed pre-flight (GH #54 § 2): dedupe the selection by
 * recipient, classify every one, return the plan. READS ONLY — nothing
 * here posts, creates or claims, which is what lets Part C show this
 * before anything costs money.
 */
export async function planSnailMailBatch(
  selectedSendIds: readonly number[],
  documentId: number,
  templateId: number,
): Promise<SnailMailPlan> {
  const selected = await prisma.send.findMany({
    where: { id: { in: [...selectedSendIds] } },
    select: { id: true, recipientId: true },
  });
  // Dedupe preserving the selection's order: the first selected row for a
  // recipient is where they appear in the pre-flight list.
  const recipientIds: number[] = [];
  for (const sendId of selectedSendIds) {
    const row = selected.find((s) => s.id === sendId);
    if (row && !recipientIds.includes(row.recipientId)) recipientIds.push(row.recipientId);
  }

  const current = await currentVersionOf(documentId);

  const recipients = await prisma.recipient.findMany({
    where: { id: { in: recipientIds } },
    include: {
      sends: {
        where: { documentVersion: { documentId } },
        include: {
          acceptance: true,
          documentVersion: { include: { document: true } },
          snailMailLetters: true,
        },
      },
    },
  });

  const letters: PlannedLetter[] = [];
  for (const recipientId of recipientIds) {
    const recipient = recipients.find((row) => row.id === recipientId);
    if (!recipient) continue;
    const input = normalizeRecipientInput(recipient);
    const facts: LetterRecipientFacts = {
      recipientId,
      recipient: input,
      sends: recipient.sends.map((send) => ({
        sendId: send.id,
        onCurrentVersion: current !== null && send.documentVersionId === current.id,
        signed: send.acceptance !== null,
        voided: isVoidedLink(send),
        liveLetterForTemplate: send.snailMailLetters.some(
          (letter) => !letter.testMode && letter.stannpTemplateId === templateId,
        ),
      })),
      currentVersionInForce: current !== null,
    };
    letters.push({
      item: classifyLetterRecipient(facts),
      recipientId,
      email: input.email,
      displayName: input.fullName || input.companyName || input.legalName || input.email,
    });
  }

  return {
    letters,
    currentVersionId: current?.id ?? null,
    currentVersion: current?.version ?? null,
  };
}

/** What became of one planned recipient when the batch ran. */
export type LetterBatchOutcome = {
  recipientId: number;
  email: string;
  disposition:
    | { kind: "posted"; outcome: Extract<MailLetterOutcome, { ok: true }> }
    | { kind: "skipped"; reason: SnailMailSkipReason }
    | {
        /** In TEST mode a `new-send` recipient is reported, not actioned:
         *  creating a real Send row (and its `created` event) is a live
         *  side effect, and a test batch must write no SendEvent at all. */
        kind: "needs_new_send";
      }
    | { kind: "over_cap" }
    | { kind: "failed"; failureKind: string; message: string };
};

export type SnailMailBatchResult = {
  outcomes: LetterBatchOutcome[];
  posted: number;
  skipped: number;
  failed: number;
  capHit: boolean;
};

export type RunSnailMailBatchOptions = {
  test: boolean;
  /** Configurable per GH #54 § 2; production callers take the default. */
  cap?: number;
  /** Injected in tests; handed through to the Stannp client. */
  stannp?: Parameters<typeof mailLetterForSend>[2]["stannp"];
};

/**
 * Execute a batch: re-plan at action time (the pre-flight an operator
 * confirmed may be minutes old), then post sequentially under the cap.
 *
 * Never `mailAgain`: a batch is "mail the people who have not been
 * mailed", and the explicit second letter is a single-recipient decision
 * Part C routes straight to `mailLetterForSend`.
 */
export async function runSnailMailBatch(
  selectedSendIds: readonly number[],
  documentId: number,
  templateId: number,
  options: RunSnailMailBatchOptions,
): Promise<SnailMailBatchResult> {
  const cap = options.cap ?? SNAIL_MAIL_BATCH_CAP;
  const plan = await planSnailMailBatch(selectedSendIds, documentId, templateId);

  const result: SnailMailBatchResult = {
    outcomes: [],
    posted: 0,
    skipped: 0,
    failed: 0,
    capHit: false,
  };

  // What the cap counts: every letter that may have been charged. `posted`
  // alone under-counts — an `unknown` outcome keeps its claim because the
  // letter MAY exist, and a letter that may exist may have cost money.
  let spent = 0;

  for (const planned of plan.letters) {
    const base = { recipientId: planned.recipientId, email: planned.email };
    try {
      if (planned.item.action === "skip") {
        result.skipped += 1;
        result.outcomes.push({
          ...base,
          disposition: { kind: "skipped", reason: planned.item.reason },
        });
        continue;
      }

      if (spent >= cap) {
        // Nothing claimed, nothing spent: these rows are simply still
        // eligible, and the report says so instead of pretending the batch
        // covered them.
        result.capHit = true;
        result.outcomes.push({ ...base, disposition: { kind: "over_cap" } });
        continue;
      }

      let sendId: number;
      if (planned.item.action === "use-send") {
        sendId = planned.item.sendId;
      } else if (options.test) {
        result.outcomes.push({ ...base, disposition: { kind: "needs_new_send" } });
        continue;
      } else {
        if (plan.currentVersionId === null) {
          // The classifier only answers `new-send` while a version is in
          // force; between plan and here the agreement could have been
          // retired. Refuse rather than post against a guess.
          result.skipped += 1;
          result.outcomes.push({
            ...base,
            disposition: { kind: "skipped", reason: "superseded_no_in_force" },
          });
          continue;
        }
        const recipient = await prisma.recipient.findUnique({
          where: { id: planned.recipientId },
        });
        if (!recipient) {
          result.failed += 1;
          result.outcomes.push({
            ...base,
            disposition: {
              kind: "failed",
              failureKind: "recipient_missing",
              message: `Recipient ${planned.recipientId} no longer exists.`,
            },
          });
          continue;
        }
        const created = await createSend(plan.currentVersionId, recipient, "snail-mail");
        sendId = created.send.id;
      }

      const outcome = await mailLetterForSend(sendId, templateId, {
        test: options.test,
        ...(options.stannp === undefined ? {} : { stannp: options.stannp }),
      });
      if (outcome.ok) {
        result.posted += 1;
        spent += 1;
        result.outcomes.push({ ...base, disposition: { kind: "posted", outcome } });
      } else {
        // An `unknown` outcome keeps its claim and may have been charged, so
        // it spends a cap slot like a post does. Every other failure kind
        // means nothing exists and nothing was charged.
        if (outcome.kind === "unknown") spent += 1;
        result.failed += 1;
        result.outcomes.push({
          ...base,
          disposition: { kind: "failed", failureKind: outcome.kind, message: outcome.message },
        });
      }
    } catch {
      // One recipient isolated (GH #54 § 2). No detail: the only strings a
      // throw could carry here are Prisma's, and per-recipient messages that
      // ARE safe to show arrive as data through MailLetterOutcome instead.
      result.failed += 1;
      result.outcomes.push({
        ...base,
        disposition: {
          kind: "failed",
          failureKind: "error",
          message: "This recipient could not be processed; the rest of the batch continued.",
        },
      });
    }
  }

  return result;
}
