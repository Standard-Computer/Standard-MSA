// The Snail Mail pre-flight's decision engine (SHA-6061 / GH #54 § 2). PURE.
//
// The pre-flight answers, per recipient: post a letter on an existing send,
// create a fresh send and post on that, or skip with a NAMED reason. This
// file is the "decide what happens to each row" half, split from the "read
// the rows" half (./batch.ts) on purpose: the classification is the part
// that needs a matrix test, and a matrix test over a function that needs a
// database is a worse test. Every fact arrives as a value; nothing here
// queries, writes, or knows what Prisma is.
//
// Two decisions worth reading before extending the matrix:
//
//   - **The reasons are ordered.** A recipient can be wrong in several ways
//     at once (signed AND missing a street line), and the operator is shown
//     ONE reason, so the order below picks the most decisive: signed first
//     (nothing about their address matters any more), then the facts about
//     the person (name, address, country), then the facts about the send.
//     The matrix test pins the precedence, so reordering is a visible
//     choice rather than a refactor accident.
//
//   - **"Already mailed" is the pre-flight's READ of the guard, not the
//     guard.** The double-post guard is the unique index on
//     (sendId, stannpTemplateId, liveMailRound) — ./mail.ts allocates the
//     round and catches the violation. What this reason does is tell the
//     operator up front what that index would refuse, including the rows
//     whose outcome is UNKNOWN (claimed, never confirmed): a letter that
//     MAY exist must read as mailed here, because the alternative invites
//     posting it twice.

import type { RecipientInput } from "@/lib/sends/fields";
import { RECIPIENT_FIELD_LABELS } from "@/lib/sends/fields";
import {
  isValidLetterCountry,
  missingLetterAddressFields,
} from "./letterPayload";

/** Why a recipient gets no letter, in GH #54 § 2's vocabulary. */
export const SNAIL_MAIL_SKIP_REASONS = [
  "already_signed",
  "no_name_or_company",
  "incomplete_address",
  "invalid_country",
  "already_mailed",
  "superseded_no_in_force",
] as const;

export type SnailMailSkipReason = (typeof SNAIL_MAIL_SKIP_REASONS)[number];

/** One sentence per reason — Part C renders these beside each skipped row. */
export const SNAIL_MAIL_SKIP_LABEL: Record<SnailMailSkipReason, string> = {
  already_signed: "Already signed this agreement — there is nothing left to mail.",
  no_name_or_company:
    "No contact name and no company, so there is nobody to address the envelope to.",
  incomplete_address: "The structured address is incomplete.",
  invalid_country:
    "The stored country is not a two-letter code (e.g. US), so Stannp would refuse the envelope.",
  already_mailed:
    "A letter for this agreement has already been posted for this send. Choose “Mail again” to post another.",
  superseded_no_in_force:
    "Their send was superseded and the chosen agreement has no published version in force to re-send.",
};

/** One send of the recipient's ON THE CHOSEN AGREEMENT, as facts. */
export type LetterSendFacts = {
  sendId: number;
  /** This send is on the agreement's CURRENT published version. */
  onCurrentVersion: boolean;
  /** An acceptance record exists. */
  signed: boolean;
  /** `isVoidedLink`'s answer — superseded and never accepted. The loader
   *  computes it with the real predicate, so this file cannot restate (and
   *  drift from) the codebase's one `retiredAt` test. */
  voided: boolean;
  /** A LIVE SnailMailLetter row exists for this send and the chosen
   *  template — posted, or claimed with an unknown outcome. */
  liveLetterForTemplate: boolean;
};

/** Everything the classifier may consider about one deduped recipient. */
export type LetterRecipientFacts = {
  recipientId: number;
  /** Normalized recipient columns ("" = not captured). */
  recipient: RecipientInput;
  /** Every send this RECIPIENT has on the chosen agreement — not only the
   *  selected ones. The selection chose the people; which send carries the
   *  letter is this engine's answer. */
  sends: readonly LetterSendFacts[];
  /** The chosen agreement has a published current version and is in force. */
  currentVersionInForce: boolean;
};

export type SnailMailPlanItem = { recipientId: number } & (
  | { action: "use-send"; sendId: number }
  | { action: "new-send" }
  | {
      action: "skip";
      reason: SnailMailSkipReason;
      /** For `incomplete_address` only: the missing parts, as form labels. */
      missingFields?: string[];
    }
);

/**
 * One recipient classified. The matrix test in
 * tests/snailmail/preflight.test.ts drives every reason and every
 * precedence edge through here over plain fixtures.
 */
export function classifyLetterRecipient(facts: LetterRecipientFacts): SnailMailPlanItem {
  const { recipientId, recipient } = facts;

  // Signed, on any version of this agreement, wins over everything: GH #54
  // skips a signed recipient by default, and no address problem is worth
  // reporting about a letter that must not go out anyway.
  if (facts.sends.some((send) => send.signed)) {
    return { recipientId, action: "skip", reason: "already_signed" };
  }

  if (
    recipient.fullName.trim() === "" &&
    recipient.companyName.trim() === "" &&
    recipient.legalName.trim() === ""
  ) {
    return { recipientId, action: "skip", reason: "no_name_or_company" };
  }

  const missing = missingLetterAddressFields(recipient);
  if (missing.length > 0) {
    return {
      recipientId,
      action: "skip",
      reason: "incomplete_address",
      // Named per GH #54 ("naming the missing field"), as the labels the
      // operator's own form uses, so the inline editor Part C offers reads
      // as the same vocabulary.
      missingFields: missing.map((field) => RECIPIENT_FIELD_LABELS[field]),
    };
  }

  if (!isValidLetterCountry(recipient.country)) {
    return { recipientId, action: "skip", reason: "invalid_country" };
  }

  // The send that carries the letter: live, unsigned, on the current
  // version. A voided link is never printed — those sends are simply not
  // candidates, and their recipients fall through to the new-send path.
  const usable = facts.sends.find(
    (send) => send.onCurrentVersion && !send.signed && !send.voided,
  );
  if (usable !== undefined) {
    if (usable.liveLetterForTemplate) {
      return { recipientId, action: "skip", reason: "already_mailed" };
    }
    return { recipientId, action: "use-send", sendId: usable.sendId };
  }

  // No usable send — superseded, or never sent this agreement at all.
  // GH #54: create a new send on the chosen agreement and mail that; the
  // old voided send is untouched. Possible only while something is in
  // force to create it on.
  if (!facts.currentVersionInForce) {
    return { recipientId, action: "skip", reason: "superseded_no_in_force" };
  }
  return { recipientId, action: "new-send" };
}
