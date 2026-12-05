// The reminder sweep (SHA-5898 / GH #52 § 2 Part B): load → decide → act → record.
//
// THIS FILE HAS NO RULES OF ITS OWN. Every question about WHEN a reminder
// goes out — due, skip, precedence, catch-up, throttle — is answered by
// `decideReminders` in ./decide.ts, which is pure and already unit-tested
// against Part A's matrices. What lives here is the database adapter: the
// candidate query, the per-send facts that function's input type names, the
// one email, the ledger write and the counts. If a day offset or a
// precedence order appears below, it is a bug.
//
// Three things are worth reading before changing anything:
//
//   1. **The policy is read first and an OFF policy writes nothing at all.**
//      Not zero emails — zero rows. A `SendReminder` row is permanent
//      (`@@unique([sendId, stepId])`), so writing skips while the master
//      switch is off would mean flipping it back On found every step already
//      spent, and #52's acceptance is "flipping On resumes with all settings
//      kept". `reminderPolicy()` is used rather than
//      `reminderPolicyWithSteps()` for the same reason: that accessor SEEDS
//      day 3 / day 7 on first use, and a background sweep is not "first
//      use" by an operator.
//
//   2. **The ledger row is CLAIMED BEFORE the email is sent**, as `pending`,
//      and finalised after. This is the only ordering that satisfies #52's
//      "a step fires once per send even with two overlapping sweeps": with
//      send-then-record, two ticks that both decide day 3 is due both mail
//      the recipient and only the second INSERT fails — one unique index and
//      two emails. Claim-then-send makes the index refuse the second tick
//      before anybody's mail client is involved. See `claimStep` below.
//
//   3. **Delivery signals are projected before deciding.** `clicked` and
//      `viewed` reach a send's trail through `projection.ts`, which runs
//      when an operator screen loads — so on an install nobody is looking
//      at, a recipient who clicked yesterday has no `clicked` event yet.
//      Deciding against that trail would nag exactly the person who already
//      responded, which is the failure "stop reminding after they click"
//      exists to prevent.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/db";
import { getEmailConfig } from "@/lib/email/config";
import { sendEmail } from "@/lib/email/send";
import { REMINDER_EMAIL_KIND } from "../constants";
import { isFailedOutboundStatus, isPendingOutboundStatus } from "../deliveryState";
import { projectDeliverySignalsForSends, refSendId } from "../projection";
import { composeReminderEmail } from "../reminderEmail";
import { appendSendEvent, type SendWithTrail } from "../sends";
import { isSupersededSend } from "../superseded";
import { sendUrl, stopRemindersUrl } from "../tokens";
import {
  DAY_MS,
  type DecidableSend,
  type SkipReason,
  decideReminders,
  dueAtFor,
} from "./decide";
import { liveReminderSteps, reminderPolicy } from "./policy";
import { isStopMode } from "./steps";

/**
 * At most this many reminders per sweep (#52 § 2).
 *
 * A bound on the WRITES, not on the read: the candidate query below is
 * narrowed by a due cutoff, and every candidate still gets decided so its
 * skips are recorded. What the cap stops is one tick mailing a thousand
 * people because an operator just enabled reminders across a back catalogue.
 */
export const REMINDER_SWEEP_CAP = 100;

/** Ledger `status` for a claimed step whose email has not resolved yet. */
export const REMINDER_PENDING = "pending";

export type ReminderSweepResult = {
  /** Sends the query returned and the engine decided on. */
  considered: number;
  /** Reminders actually mailed. */
  sent: number;
  /** Ledger rows written with `status: "skipped"`. */
  skipped: number;
  /** Those skips by reason, so an operator can read WHY nothing went out. */
  skippedByReason: Partial<Record<SkipReason, number>>;
  /** Sends whose own try/catch caught something. One bad row, not a dead sweep. */
  errors: number;
  /** The cap was reached and some due steps were left for the next tick. */
  capHit: boolean;
  /**
   * Why the sweep did nothing, when it did nothing by design rather than by
   * there being nothing to do. Null on a normal run.
   */
  haltedBecause: "policy_off" | "no_steps" | "email_not_configured" | null;
};

function emptyResult(
  haltedBecause: ReminderSweepResult["haltedBecause"] = null,
): ReminderSweepResult {
  return {
    considered: 0,
    sent: 0,
    skipped: 0,
    skippedByReason: {},
    errors: 0,
    capHit: false,
    haltedBecause,
  };
}

/** Everything the sweep reads off a send, in one include. */
const SWEEP_INCLUDE = {
  recipient: true,
  acceptance: true,
  events: { orderBy: { occurredAt: "asc" } },
  documentVersion: { include: { document: true } },
  reminders: true,
  // Unread by the sweep; loaded so a SweepSend still satisfies
  // SendWithTrail for `projectDeliverySignalsForSends` after SHA-6061
  // widened SEND_INCLUDE with the letter relation.
  snailMailLetters: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.SendInclude;

type SweepSend = Prisma.SendGetPayload<{ include: typeof SWEEP_INCLUDE }>;

/** A unique-constraint violation — "another sweep already resolved this step". */
function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/**
 * The first `sent` EVENT's time, which is what the day offsets count from.
 *
 * NOT `Send.sentAt`. Part A's `DecidableSend` documents why and the
 * difference is real: the column is stamped by `appendSendEvent` and an
 * API-created or pre-column row can carry a different value — or none —
 * while the trail is the evidence. Events arrive ordered ascending from the
 * include, so the first match is the earliest.
 */
function firstSentAt(send: SweepSend): Date | null {
  return send.events.find((event) => event.type === "sent")?.occurredAt ?? null;
}

/**
 * The candidate sends, narrowed in SQL as far as is HONEST.
 *
 * Two conditions, and the second is the one that keeps this from being a
 * full table scan of every send ever reminded:
 *
 *   - `reminderEnabledAt != null` — `decideReminders` answers `send_off` for
 *     the rest, which writes nothing, so excluding them changes no row.
 *   - a `sent` event at or before `now - earliestOffset * 24h`. Since
 *     `sentAt` IS the first such event and the earliest step is the first
 *     that can come due, a send with no `sent` event that old has no due
 *     step and the engine would answer `no_sent_event` or `not_due`. The
 *     filter reads `occurredAt` on the EVENT, never the cached column, so it
 *     is exactly the value the engine would have measured from.
 *
 * What is deliberately NOT narrowed here: accepted, declined, bounced and
 * superseded sends. Those are SKIPS, and #52 requires the reason to be
 * recorded in the ledger — filtering them out in SQL would make the skip
 * invisible and leave the step to be re-decided forever.
 */
async function candidates(now: Date, earliestOffset: number): Promise<SweepSend[]> {
  const cutoff = new Date(now.getTime() - earliestOffset * DAY_MS);
  return prisma.send.findMany({
    where: {
      reminderEnabledAt: { not: null },
      events: { some: { type: "sent", occurredAt: { lte: cutoff } } },
    },
    include: SWEEP_INCLUDE,
    // Oldest enablement first, so the cap cannot starve the sends that have
    // been waiting longest behind a back catalogue somebody just enabled.
    orderBy: [{ reminderEnabledAt: "asc" }, { id: "asc" }],
  });
}

/**
 * Which of these sends has an outbound row that failed or bounced.
 *
 * ONE query for the whole batch, joined the way the rest of the lane joins
 * it — `toAddress` plus the `sendId` inside `refJson` — because there is no
 * FK from Send to EmailOutbound. `isFailedOutboundStatus` is the same list
 * the Delivery column and the "Delivery failed" filter read, so a send that
 * renders as failed cannot be one the sweep thinks is fine. Kind is NOT
 * filtered: a bounced first email is exactly the signal that says stop.
 */
async function deliveryFailedSendIds(sends: readonly SweepSend[]): Promise<Set<number>> {
  if (sends.length === 0) return new Set();
  const rows = await prisma.emailOutbound.findMany({
    where: { toAddress: { in: sends.map((s) => s.recipient.email) } },
    select: { refJson: true, status: true },
  });
  const failed = new Set<number>();
  for (const row of rows) {
    if (!isFailedOutboundStatus(row.status)) continue;
    const id = refSendId(row.refJson);
    if (id !== null) failed.add(id);
  }
  return failed;
}

/** One send's facts, in the shape the pure engine asks for. */
function decidableFrom(send: SweepSend, deliveryFailed: boolean): DecidableSend {
  return {
    sentAt: firstSentAt(send),
    eventTypes: send.events.map((event) => event.type),
    reminderEnabledAt: send.reminderEnabledAt,
    // An out-of-vocabulary stored override resolves to the POLICY rather
    // than being passed through, matching `policy.ts`'s own fallback: this
    // value decides whether somebody who clicked keeps being emailed.
    reminderStopMode: isStopMode(send.reminderStopMode) ? send.reminderStopMode : null,
    recipientEmail: send.recipient.email,
    // AS OF NOW, never stored. Re-publishing a retired document clears
    // `retiredAt` and the links come back, so a cached verdict would keep a
    // live agreement silent forever.
    superseded: isSupersededSend(send),
    deliveryFailed,
  };
}

/**
 * Take this step, or find out somebody else already did.
 *
 * The claim is a real ledger row in `pending`, so the `@@unique([sendId,
 * stepId])` index does the mutual exclusion — no application lock, nothing
 * to leak if the process dies holding it. A `pending` row left behind by a
 * tick that was killed between the claim and the finalise permanently spends
 * that ONE step for that ONE send: bounded, visible in the ledger as
 * `pending` rather than as a reminder nobody can account for, and the later
 * steps still fire. That is a better failure than a reaper that could
 * re-claim a step whose email really did go out.
 */
async function claimStep(
  sendId: number,
  stepId: number,
  dueAt: Date,
  now: Date,
): Promise<number | null> {
  try {
    const row = await prisma.sendReminder.create({
      // `createdAt` is stamped with the sweep's `now` rather than left to the
      // column default. It is read back as `lastReminderAt` for the 24-hour
      // throttle, so it has to be the clock the decision was made on — one
      // clock per sweep, the same argument `decideReminders` takes. Leaving
      // it defaulted would have the throttle compare an injected time
      // against a wall-clock one.
      data: { sendId, stepId, dueAt, status: REMINDER_PENDING, createdAt: now },
      select: { id: true },
    });
    return row.id;
  } catch (error) {
    if (isUniqueViolation(error)) return null;
    throw error;
  }
}

/**
 * One reminder, end to end: claim, mail, then record the event and the
 * outcome in ONE transaction.
 *
 * The claim is NEVER released, whatever the provider says, and the three
 * outcomes turn on what happened to the outbound ROW rather than on
 * `sendEmail`'s boolean:
 *
 *   - **accepted** (`ok: true`) — `sent`, with the outbound id, plus the
 *     `reminder_sent` event.
 *   - **not accepted, row still queued/sending** — also `sent`, and this is
 *     the case worth reading twice. `sendEmail` answers `ok: false` for a
 *     RETRYABLE failure (connection refused, timeout, greylisting) while
 *     leaving the row for `processEmailQueue` to retry up to
 *     `MAX_ATTEMPTS`. The message is therefore still going to be delivered.
 *     Releasing the claim would have the next sweep mail the same person a
 *     SECOND reminder for the same step while the first sat in the queue —
 *     the exact duplicate the unique index exists to prevent, arriving
 *     through the back door.
 *   - **not accepted, row failed/bounced** — a permanent rejection with no
 *     retry left, so nothing will reach anybody: `skipped` /
 *     `delivery_failed`. Consistent with what `decideReminders` will now
 *     answer for this send's LATER steps, since that failed row is what
 *     makes `deliveryFailed` true.
 *
 * "The operator never configured email" — which would otherwise burn a whole
 * schedule in one tick — is caught once before the loop, not here.
 */
async function mailOneReminder(
  send: SweepSend,
  step: { id: number; dayOffset: number; action: string; dueAt: Date },
  baseUrl: string,
  mspName: string | null,
  now: Date,
): Promise<{ mailed: boolean; skippedReason: SkipReason | null }> {
  const claimId = await claimStep(send.id, step.id, step.dueAt, now);
  if (claimId === null) return { mailed: false, skippedReason: null };

  const url = sendUrl(baseUrl, send.token);
  const content = composeReminderEmail({
    documentTitle: send.documentVersion.document.title,
    mspName,
    recipientName: send.recipient.fullName,
    url,
    stopUrl: stopRemindersUrl(baseUrl, send.token),
  });

  const result = await sendEmail({
    to: send.recipient.email,
    subject: content.subject,
    text: content.text,
    html: content.html,
    kind: REMINDER_EMAIL_KIND,
    ref: { sendId: send.id },
    // The recipient's own link only. `stopUrl` is an opt-out, not
    // engagement, and tracking it would count "stop emailing me" as
    // interest in the agreement.
    trackLinks: [url],
  });

  // What became of the message, read off the ROW rather than off the
  // boolean — see the three cases above.
  const outboundId = result.ok ? result.outboundId : (result.outboundId ?? null);
  const row =
    outboundId === null
      ? null
      : await prisma.emailOutbound.findUnique({
          where: { id: outboundId },
          select: { status: true },
        });
  const willRetry = row !== null && isPendingOutboundStatus(row.status);

  if (!result.ok && !willRetry) {
    await prisma.sendReminder.update({
      where: { id: claimId },
      data: { status: "skipped", reason: "delivery_failed", outboundId },
    });
    return { mailed: false, skippedReason: "delivery_failed" };
  }

  await prisma.$transaction(async (tx) => {
    await tx.sendReminder.update({
      where: { id: claimId },
      data: { status: "sent", reason: null, outboundId },
    });
    await appendSendEvent(
      send.id,
      {
        type: "reminder_sent",
        // `queued` records that the provider has not accepted it yet and the
        // email queue owns the retry. The outbound id is the thing to look
        // at, and the delivery projection reports what finally happened.
        meta: {
          day: step.dayOffset,
          action: step.action,
          outboundId,
          ...(result.ok ? {} : { queued: true }),
        },
      },
      tx,
    );
  });

  // `mailed` means "a reminder for this step is on its way", which is what
  // the cap and the operator's counts are about. A queued retry counts:
  // somebody is going to receive it.
  return { mailed: true, skippedReason: null };
}

/** Record a due step as resolved-without-sending. A permanent ledger row. */
async function recordSkip(
  sendId: number,
  stepId: number,
  dueAt: Date,
  reason: SkipReason,
  now: Date,
): Promise<boolean> {
  try {
    await prisma.sendReminder.create({
      data: { sendId, stepId, dueAt, status: "skipped", reason, createdAt: now },
    });
    return true;
  } catch (error) {
    // Another tick resolved this step first. Not an error: the index is the
    // idempotency story, and a second opinion about the same step is exactly
    // what it exists to absorb.
    if (isUniqueViolation(error)) return false;
    throw error;
  }
}

/**
 * One pass over every send with reminders on.
 *
 * SEQUENTIAL by construction (#52 § 2: SQLite has one writer), with each
 * send in its own try/catch so one unreadable row cannot abort the rest of
 * the sweep. `now` is an argument for the same reason it is one in
 * `decideReminders`: the tests drive ten days of scheduler downtime without
 * waiting ten days.
 */
export async function sweepReminders(
  now: Date = new Date(),
  options: { cap?: number } = {},
): Promise<ReminderSweepResult> {
  // `cap` is an argument so the cap branch is testable with three sends
  // instead of a hundred and one. Every production caller — the cron route
  // and the scheduler job — takes the default.
  const cap = options.cap ?? REMINDER_SWEEP_CAP;
  const policy = await reminderPolicy();
  if (!policy.enabled) return emptyResult("policy_off");

  const steps = await liveReminderSteps();
  if (steps.length === 0) return emptyResult("no_steps");

  // Checked ONCE, before anything is claimed. An install whose operator
  // turned reminders on before configuring a provider must not have its
  // whole schedule spent as `delivery_failed` on the next tick — nothing is
  // written at all, and the sweep resumes when email works.
  const email = await getEmailConfig();
  if (!email.configured) return emptyResult("email_not_configured");

  const earliestOffset = Math.min(...steps.map((step) => step.dayOffset));
  const batch = await candidates(now, earliestOffset);
  const result = emptyResult();
  result.considered = batch.length;
  if (batch.length === 0) return result;

  // Bring `delivered` / `opened` / `clicked` / `bounced` up to date BEFORE
  // deciding, then re-read the trails: `projectDeliverySignalsForSends`
  // appends rows, so the copies loaded above are stale the moment it runs.
  await projectDeliverySignalsForSends(batch as readonly SendWithTrail[]);
  const fresh = await prisma.send.findMany({
    where: { id: { in: batch.map((send) => send.id) } },
    include: SWEEP_INCLUDE,
    orderBy: [{ reminderEnabledAt: "asc" }, { id: "asc" }],
  });

  const failedIds = await deliveryFailedSendIds(fresh);
  // `identity?.name ?? null` — the TRADING name, exactly what every
  // `dispatchSend` caller passes. `senderName()` turns it into the "from"
  // both messages print, and a reminder signed with the legal entity name
  // while the first email was signed with the trading name would read as a
  // different sender to the person being asked for patience.
  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  const mspName = identity?.name ?? null;

  for (const send of fresh) {
    try {
      const sentLedger = send.reminders.filter((row) => row.status === "sent");
      const lastReminderAt = sentLedger.reduce<Date | null>(
        (latest, row) => (latest === null || row.createdAt > latest ? row.createdAt : latest),
        null,
      );

      const decision = decideReminders({
        now,
        policy: { enabled: policy.enabled, stopMode: policy.stopMode },
        steps,
        send: decidableFrom(send, failedIds.has(send.id)),
        // Sent OR skipped OR pending: every row is a step already resolved
        // or being resolved, and re-deciding one is how a step fires twice.
        ledgerStepIds: send.reminders.map((row) => row.stepId),
        lastReminderAt,
      });

      // `sentAt !== null` is structurally guaranteed wherever there are
      // skips — `decideReminders` answers `no_sent_event` with none when it
      // is null — but it is checked rather than cast, because a cast would
      // turn a future change in that function into a crash here. `dueAtFor`
      // is the engine's own formula: this file does not restate it.
      const sentAt = firstSentAt(send);
      if (sentAt !== null) {
        for (const skip of decision.skips) {
          const dueAt = dueAtFor(sentAt, skip.step.dayOffset);
          if (await recordSkip(send.id, skip.step.id, dueAt, skip.reason, now)) {
            result.skipped += 1;
            result.skippedByReason[skip.reason] = (result.skippedByReason[skip.reason] ?? 0) + 1;
          }
        }
      }

      if (decision.send === null) continue;

      if (result.sent >= cap) {
        // Nothing is claimed and nothing is spent: this step is simply due
        // again on the next tick.
        result.capHit = true;
        continue;
      }

      const outcome = await mailOneReminder(
        send,
        { ...decision.send, dueAt: decision.send.dueAt },
        email.config.baseUrl,
        mspName,
        now,
      );
      if (outcome.mailed) result.sent += 1;
      if (outcome.skippedReason !== null) {
        result.skipped += 1;
        result.skippedByReason[outcome.skippedReason] =
          (result.skippedByReason[outcome.skippedReason] ?? 0) + 1;
      }
    } catch {
      // One recipient isolated (#52 § 2). Counted so the route and the
      // scheduler readout can report it; no detail, because the only thing
      // that could appear here is a provider error string, and those are
      // redacted where they are stored, not re-handled here.
      result.errors += 1;
    }
  }

  return result;
}
