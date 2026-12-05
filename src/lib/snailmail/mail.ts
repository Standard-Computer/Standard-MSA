// The single posting path: one letter, one send (SHA-6061 / GH #54 § B1/B4).
//
// Everything that posts a letter funnels through `mailLetterForSend` — the
// batch action (./batch.ts), Part C's dialog, and GH #54 § 4's reminders
// hook — because the four safety properties below are properties of the
// PATH, and a second path would hold none of them:
//
//   1. **The double-post guard is the database's unique index**, on
//      (sendId, stannpTemplateId, liveMailRound). The claim row is written
//      BEFORE the network call and the P2002 is caught, the same
//      claim-then-act ordering the reminder sweep uses and for the same
//      reason: with act-then-record, two concurrent calls both post before
//      one insert fails — one index, two letters, two charges. A
//      read-then-write "is there already one?" would be that same race.
//      The index is necessary and NOT sufficient: liveMailRound is
//      nullable, SQLite treats NULLs as distinct, and a live row written
//      with a NULL ordinal sits outside the index entirely. So the round
//      is allocated BEFORE the claim row exists — on every live path,
//      including the `unknown` path, which keeps the claim but never
//      re-writes it — and the insert goes through `createSnailMailLetter`
//      (./letter-db.ts), the one writer, which refuses a live row without
//      its round in its own right.
//   2. **A create is NEVER retried.** The Stannp client already refuses to
//      retry `letters/create`; this file calls it exactly once per claim,
//      and a claim whose outcome is UNKNOWN keeps its row — status
//      "unknown", operator-facing message, operator action required. The
//      kept row means the index now also refuses a hopeful second run of
//      the same batch, which is the "arriving through the back door"
//      duplicate the reminder sweep's claim note describes.
//   3. **A claim whose create DEFINITELY failed is released** (the row is
//      deleted). Stannp said no, or was never reachable enough to be asked
//      — `unconfigured` / `auth` / `api` / `http` — so nothing exists and
//      nothing was charged; a kept claim would make the pre-flight read
//      "already mailed" for a letter that never was, and the operator's fix
//      (paste the right key) would change nothing. A SnailMailLetter row
//      therefore means "Stannp has (or may have) this letter — or a test
//      run produced it", never "we once tried".
//   4. **Test mode writes no SendEvent at all.** Test results live only in
//      the SnailMailLetter row with testMode=true and liveMailRound NULL —
//      repeatable by Part A's index shape, invisible to the funnel, the
//      filters, reminders, webhooks and acceptance evidence.
//
// NO ADDRESS AND NO PAYLOAD leaves this module in any stored or returned
// string: `letter_created` / `letter_status` meta carries ids and a status
// word only, `lastError` carries the client's already-redacted sentences,
// and the payload itself goes to exactly one place — the Stannp client,
// which never logs a body.

import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";
import { mspValuesFrom } from "@/lib/legal/embedAssemble";
import { normalizeRecipientInput } from "@/lib/sends/fields";
import { parseMergeVars } from "@/lib/sends/merge";
import { appendSendEvent, sendById } from "@/lib/sends/sends";
import { isVoidedLink } from "@/lib/sends/superseded";
import { sendUrl } from "@/lib/sends/tokens";
import { createSnailMailLetter } from "./letter-db";
import { buildLetterRecipient, letterTags } from "./letterPayload";
import { LETTER_UNKNOWN_STATUS } from "./letterStatus";
import { SNAIL_MAIL_SKIP_LABEL } from "./preflight";
import { stannpSettings } from "./settings";
import {
  createLetter,
  type StannpCallOptions,
  type StannpFailureKind,
} from "./stannp";

/** The status a claim row holds between the insert and Stannp's answer. */
export const LETTER_CLAIM_STATUS = "created";

/**
 * The public base URL, resolved exactly the way the email lane resolves it
 * (src/lib/email/config.ts): APP_BASE_URL, else the dev default. The
 * signing_url printed on a letter and the links in a reminder email must
 * not disagree about what this install calls itself — one rule, restated
 * here because the email one lives inside a config object that requires a
 * configured provider, and a letter does not need email configured.
 */
function appBaseUrl(): string {
  return (process.env.APP_BASE_URL?.trim() || "http://localhost:3000").replace(/\/+$/, "");
}

/** A unique-constraint violation — the index refusing a second letter. */
function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

export type MailLetterOptions = {
  /** Stannp's test flag: sample PDF back, nothing posted, nothing charged. */
  test: boolean;
  /**
   * The operator's EXPLICIT "Mail again": allocate the next live round
   * instead of refusing on round 1. Never defaulted on, and never set by
   * the batch path — a second letter is a per-recipient human decision,
   * because it is a second charge.
   */
  mailAgain?: boolean;
  /** Injected in tests; passed through to the Stannp client untouched. */
  stannp?: StannpCallOptions;
};

export type MailLetterOutcome =
  | {
      ok: true;
      letterId: number;
      stannpLetterId: string;
      status: string;
      testMode: boolean;
      cost: string | null;
      pdfUrl: string | null;
    }
  | {
      ok: false;
      kind: "send_not_found" | "voided_link" | "already_mailed" | StannpFailureKind;
      /** Operator-facing and already redacted. Safe to render and store. */
      message: string;
      /** Present when a row survives the failure — today, `unknown` only. */
      letterId?: number;
    };

/**
 * The next live round for an explicit Mail again. Outside a transaction on
 * purpose: two concurrent Mail agains can both read the same max, and the
 * unique index then refuses the second insert — which is the guard working,
 * not a race to paper over.
 */
async function nextLiveRound(sendId: number, stannpTemplateId: number): Promise<number> {
  const top = await prisma.snailMailLetter.aggregate({
    where: { sendId, stannpTemplateId, liveMailRound: { not: null } },
    _max: { liveMailRound: true },
  });
  return (top._max.liveMailRound ?? 0) + 1;
}

/**
 * Post one letter for one send (GH #54 § 4's `mailLetterForSend`).
 *
 * Isolated per recipient by construction: every refusal and every failure
 * is a RETURN, never a throw, so the batch loop above it cannot be taken
 * down by one row — the same failures-are-data contract the Stannp client
 * keeps.
 */
export async function mailLetterForSend(
  sendId: number,
  templateId: number,
  options: MailLetterOptions,
): Promise<MailLetterOutcome> {
  const send = await sendById(sendId);
  if (!send) {
    return { ok: false, kind: "send_not_found", message: `Send ${sendId} does not exist.` };
  }

  // A voided link is never printed (GH #54 § 2). Checked at the single
  // posting path rather than only in the pre-flight, so the reminders hook
  // and Part C's dialog cannot reach Stannp with a dead link however they
  // were called. AS OF NOW, like every isVoidedLink read — republishing
  // restores links, so nothing here is cached.
  if (isVoidedLink(send)) {
    return {
      ok: false,
      kind: "voided_link",
      message:
        "This send's agreement was superseded and its link is dead. A letter is never " +
        "posted for a voided link; create a send on the agreement in force instead.",
    };
  }

  // The claim: round 1 for a plain live post, max+1 for an explicit Mail
  // again, NULL for a test (freely repeatable — SQLite treats NULLs as
  // distinct in the unique index, which is Part A's whole shape).
  const liveMailRound = options.test
    ? null
    : options.mailAgain
      ? await nextLiveRound(sendId, templateId)
      : 1;

  let letterId: number;
  try {
    letterId = await createSnailMailLetter({
      sendId,
      documentId: send.documentVersion.documentId,
      stannpTemplateId: templateId,
      status: LETTER_CLAIM_STATUS,
      testMode: options.test,
      liveMailRound,
    });
  } catch (error) {
    if (isUniqueViolation(error)) {
      return {
        ok: false,
        kind: "already_mailed",
        message: SNAIL_MAIL_SKIP_LABEL.already_mailed,
      };
    }
    throw error;
  }

  const settings = await stannpSettings();
  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  // The stored legal URL, else the deploy's own /legal — but only when the
  // operator actually configured a base URL. The dev fallback is fine
  // inside a signing link that only exists in a dev database; it is not
  // fine as a CITATION printed on paper, so the legal-url fallback gets
  // null instead of localhost (mspValuesFrom then cites nothing).
  const msp = mspValuesFrom(identity, process.env.APP_BASE_URL?.trim() || null);

  const recipient = buildLetterRecipient({
    recipient: normalizeRecipientInput(send.recipient),
    frozenVars: parseMergeVars(send.mergedVarsJson),
    signingUrl: sendUrl(appBaseUrl(), send.token),
    documentTitle: send.documentVersion.document.title,
    documentVersion: send.documentVersion.version,
    mspName: msp.mspName,
    mspLegalName: msp.mspLegalName ?? "",
    mspLegalUrl: msp.mspLegalUrl ?? "",
    acceptedAt: send.acceptedAt,
  });

  const result = await createLetter(
    {
      templateId,
      recipient,
      test: options.test,
      tags: letterTags(send.id, settings.defaultTags),
      ...(settings.defaultAddons === null ? {} : { addons: settings.defaultAddons }),
    },
    options.stannp ?? {},
  );

  if (!result.ok) {
    if (result.kind === "unknown") {
      // The letter MAY exist. The row stays — still holding its live round,
      // so the index refuses a hopeful re-run — marked for the operator.
      // Never auto-retried (GH #54 § 5): a retry posts a second letter and
      // spends money twice.
      await prisma.snailMailLetter.update({
        where: { id: letterId },
        data: { status: LETTER_UNKNOWN_STATUS, lastError: result.message },
      });
      return { ok: false, kind: "unknown", message: result.message, letterId };
    }
    // Definitely not posted (header rule 3): release the claim so the fix —
    // paste the right key, wait out the outage — makes the same batch
    // mailable again. The refusal itself travels back as data.
    await prisma.snailMailLetter.delete({ where: { id: letterId } });
    return { ok: false, kind: result.kind, message: result.message };
  }

  const status = result.value.status ?? (options.test ? "test" : "received");
  await prisma.$transaction(async (tx) => {
    await tx.snailMailLetter.update({
      where: { id: letterId },
      data: {
        stannpLetterId: result.value.id,
        status,
        pdfUrl: result.value.pdfUrl ?? null,
        cost: result.value.cost ?? null,
      },
    });
    if (!options.test) {
      // Ids and a status word only — no address, no payload (GH #54 § 5).
      // `letter_created` has a null status effect in lifecycle.ts, so
      // Send.status does not move; the webhook queue picks the type up from
      // the same append.
      await appendSendEvent(
        send.id,
        {
          type: "letter_created",
          meta: { stannpLetterId: result.value.id, status, templateId },
        },
        tx,
      );
    }
  });

  return {
    ok: true,
    letterId,
    stannpLetterId: result.value.id,
    status,
    testMode: options.test,
    cost: result.value.cost ?? null,
    pdfUrl: result.value.pdfUrl ?? null,
  };
}
