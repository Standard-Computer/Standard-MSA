// The letter status sweep (SHA-6061 / GH #54 § 3): poll Stannp for letters
// still in flight, record what changed.
//
// ONE sweep, TWO doors — the in-process scheduler job ("snail-mail" in
// src/lib/scheduler/jobs.ts) and GET /api/cron/snail-mail — both calling
// THIS function, exactly the way the reminder sweep is wired and for the
// reason its route states: an install on the internal timer and an install
// on external cron must do the same work, or the one nobody tests silently
// diverges.
//
// What the sweep reads and writes:
//
//   - Candidates are LIVE letters with a Stannp id whose stored status is
//     not final. Test letters are excluded structurally: a sample PDF run
//     never progresses, so polling it would poll forever. Unknown-outcome
//     rows have no Stannp id to poll — the operator resolves those by
//     hand, which is GH #54 § 5's own design.
//   - `isFinalLetterStatus` (./letterStatus.ts) owns the final-state list,
//     and an UNRECOGNISED status keeps being polled rather than being
//     guessed final. The SQL `notIn` below is an optimisation over the
//     stored verbatim strings; the code re-checks through the predicate,
//     so a letter whose "Delivered" arrived with Stannp's own casing is
//     narrowed by the code even where SQLite's case-sensitive `notIn`
//     missed it. Narrowed as far as is HONEST, the candidate-query rule
//     the reminder sweep documents.
//   - A changed status updates the row and appends ONE `letter_status`
//     event, ids and the status word only — no address, no payload. On
//     change only: a sweep every five minutes over a letter that spends
//     three days in "printing" must not write three days of identical
//     events into a table that is acceptance evidence. `Send.status` does
//     not move (letter_status is a null-effect type in lifecycle.ts).
//   - BOUNDED per tick, oldest-touched first, so a backlog is drained
//     across ticks and one tick cannot hold the scheduler's slot while it
//     walks an unbounded list.

import { prisma } from "@/lib/db";
import { appendSendEvent } from "@/lib/sends/sends";
import { FINAL_LETTER_STATUSES, isFinalLetterStatus } from "./letterStatus";
import { getLetter, type StannpCallOptions } from "./stannp";

/** Letters polled per tick. Each poll is one HTTP round trip, so this is
 *  also the tick's network budget. */
export const SNAIL_MAIL_SWEEP_CAP = 25;

export type LetterSweepResult = {
  /** Candidates the query returned (before the cap). */
  considered: number;
  /** Letters actually polled this tick. */
  polled: number;
  /** Rows whose status changed and were recorded. */
  updated: number;
  /** Polls that failed; the letter stays in place for the next tick. */
  errors: number;
  capHit: boolean;
};

export type SweepLettersOptions = {
  /** An argument so the cap branch is testable with three letters. Every
   *  production caller — the cron route and the scheduler job — takes the
   *  default. */
  cap?: number;
  /** Injected in tests; handed through to the Stannp client. */
  stannp?: StannpCallOptions;
};

export async function sweepSnailMailLetters(
  options: SweepLettersOptions = {},
): Promise<LetterSweepResult> {
  const cap = options.cap ?? SNAIL_MAIL_SWEEP_CAP;
  const candidates = await prisma.snailMailLetter.findMany({
    where: {
      testMode: false,
      stannpLetterId: { not: null },
      status: { notIn: [...FINAL_LETTER_STATUSES] },
    },
    // Oldest-touched first: a backlog drains in rotation, because every
    // poll (success or stored failure) bumps updatedAt to the back.
    orderBy: { updatedAt: "asc" },
  });

  const result: LetterSweepResult = {
    considered: 0,
    polled: 0,
    updated: 0,
    errors: 0,
    capHit: false,
  };

  for (const letter of candidates) {
    // The honest half of the narrowing: the predicate, not the SQL, decides
    // finality (case-insensitively).
    const stannpLetterId = letter.stannpLetterId;
    if (stannpLetterId === null || isFinalLetterStatus(letter.status)) continue;
    result.considered += 1;

    if (result.polled >= cap) {
      result.capHit = true;
      continue;
    }
    result.polled += 1;

    try {
      const polled = await getLetter(stannpLetterId, options.stannp ?? {});
      if (!polled.ok) {
        // Operator-facing, already redacted by the client. The status is
        // NOT touched — a failed poll says nothing about the letter.
        result.errors += 1;
        await prisma.snailMailLetter.update({
          where: { id: letter.id },
          data: { lastError: polled.message },
        });
        continue;
      }

      const status = polled.value.status ?? "";
      const changed = status !== "" && status !== letter.status;
      if (!changed) {
        // Nothing moved; clear a stale poll error if one was stored, so the
        // row does not read as failing after it recovered.
        if (letter.lastError !== null) {
          await prisma.snailMailLetter.update({
            where: { id: letter.id },
            data: { lastError: null },
          });
        }
        continue;
      }

      result.updated += 1;
      await prisma.$transaction(async (tx) => {
        await tx.snailMailLetter.update({
          where: { id: letter.id },
          data: {
            status,
            lastError: null,
            // Tracking URLs can appear late; the cost can too. Never
            // cleared by their absence — a poll that omits them is not
            // Stannp retracting them.
            ...(polled.value.pdfUrl === undefined ? {} : { pdfUrl: polled.value.pdfUrl }),
            ...(polled.value.cost === undefined ? {} : { cost: polled.value.cost }),
          },
        });
        // Ids and the status word only (GH #54 § 5). Null status effect —
        // Stannp's "delivered" is an envelope reaching an address, not the
        // agreement's email being accepted; lifecycle.ts holds that line.
        await appendSendEvent(
          letter.sendId,
          {
            type: "letter_status",
            meta: {
              stannpLetterId,
              status,
              templateId: letter.stannpTemplateId,
            },
          },
          tx,
        );
      });
    } catch {
      // One letter isolated; the sweep continues. The next tick retries it.
      result.errors += 1;
    }
  }

  return result;
}
