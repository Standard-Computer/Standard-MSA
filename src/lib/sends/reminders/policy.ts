import "server-only";

import type { ReminderPolicy, ReminderStep } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  DEFAULT_REMINDER_ACTION,
  DEFAULT_REMINDER_DAY_OFFSETS,
  type ProposedStep,
  type StopMode,
  isStopMode,
  validateStepList,
} from "./steps";

// The ReminderPolicy singleton and its live steps (SHA-5898 / GH #52 § 1).
//
// Same convention as src/lib/legal/settings.ts and src/lib/snailmail/settings.ts
// — `findFirst({ orderBy: { id: "asc" } })` plus create-on-first-write —
// deliberately reused rather than a second one invented beside it. A read
// never 500s an empty install, and a MISSING row resolves to the same
// defaults the columns carry.
//
// Why create-on-first-write and not a migration seed. #52's acceptance is
// that an install which never opens the Reminders panel sends nothing, and a
// `migrate deploy` that seeded day 3 and day 7 would put a schedule on every
// existing install the moment the operator flipped the master switch — before
// they had seen what it said. So `migrate deploy` seeds NOTHING, and the
// defaults appear the first time somebody actually writes the policy.
//
// The pure half of this module — the step validator and the action list —
// lives in ./steps.ts, because this file is `server-only` and Part C's step
// editor runs in the browser.

export type ResolvedReminderPolicy = {
  /** The master switch. False for a missing row, and false by default. */
  enabled: boolean;
  stopMode: StopMode;
  autoEnableNewSends: boolean;
};

export const REMINDER_POLICY_DEFAULTS: ResolvedReminderPolicy = {
  enabled: false,
  stopMode: "on_click",
  autoEnableNewSends: false,
};

/**
 * One live step as every reader wants it: the row's id, its offset and its
 * action, with `archivedAt` already applied by the query.
 */
export type LiveReminderStep = { id: number; dayOffset: number; action: string };

function resolve(row: ReminderPolicy | null): ResolvedReminderPolicy {
  if (!row) return REMINDER_POLICY_DEFAULTS;
  return {
    enabled: row.enabled,
    // A stored value outside the vocabulary falls back to the DEFAULT rather
    // than being passed through: `stopMode` decides whether a recipient who
    // clicked keeps getting emails, and an unrecognised value must land on
    // the gentler of the two behaviours, not on "nag until signed".
    stopMode: isStopMode(row.stopMode) ? row.stopMode : REMINDER_POLICY_DEFAULTS.stopMode,
    autoEnableNewSends: row.autoEnableNewSends,
  };
}

export async function reminderPolicy(): Promise<ResolvedReminderPolicy> {
  const row = await prisma.reminderPolicy.findFirst({ orderBy: { id: "asc" } });
  return resolve(row);
}

/** The scheduled steps, ascending. Archived steps are not scheduled any more. */
export async function liveReminderSteps(): Promise<LiveReminderStep[]> {
  const rows = await prisma.reminderStep.findMany({
    where: { archivedAt: null },
    orderBy: [{ dayOffset: "asc" }, { id: "asc" }],
    select: { id: true, dayOffset: true, action: true },
  });
  return rows;
}

export type ReminderPolicyPatch = Partial<{
  enabled: boolean;
  stopMode: StopMode;
  autoEnableNewSends: boolean;
}>;

/**
 * Write the policy, creating the row — and seeding Sean's day 3 / day 7
 * schedule — the first time anybody does.
 *
 * The seed is attached to the policy row's CREATION and guarded by "are there
 * any steps at all", archived ones included. An operator who deliberately
 * archived every step has an empty schedule on purpose, and re-seeding two
 * rungs underneath them on the next settings save would be the tool arguing
 * with them.
 */
export async function updateReminderPolicy(patch: ReminderPolicyPatch): Promise<void> {
  const row = await prisma.reminderPolicy.findFirst({ orderBy: { id: "asc" } });
  if (row) {
    await prisma.reminderPolicy.update({ where: { id: row.id }, data: patch });
    return;
  }
  await prisma.reminderPolicy.create({ data: patch });
  await seedDefaultStepsIfEmpty();
}

/**
 * Sean's defaults, once: day 3 and day 7, both email.
 *
 * Returns the steps it created, or an empty array when any step row already
 * existed. Counting ALL rows and not just the live ones is what keeps this
 * from undoing a deliberate "remove every reminder" (see above).
 */
export async function seedDefaultStepsIfEmpty(): Promise<LiveReminderStep[]> {
  const existing = await prisma.reminderStep.count();
  if (existing > 0) return [];
  const created: LiveReminderStep[] = [];
  for (const dayOffset of DEFAULT_REMINDER_DAY_OFFSETS) {
    const row = await prisma.reminderStep.create({
      data: { dayOffset, action: DEFAULT_REMINDER_ACTION },
      select: { id: true, dayOffset: true, action: true },
    });
    created.push(row);
  }
  return created;
}

/**
 * The policy and its live schedule in one read, seeding on first use.
 *
 * The accessor the Reminders panel and Part B's sweep both want: it is the
 * only place that decides what "first use" means, so the panel cannot show
 * one default schedule while the sweep runs another.
 */
export async function reminderPolicyWithSteps(): Promise<{
  policy: ResolvedReminderPolicy;
  steps: LiveReminderStep[];
}> {
  const policy = await reminderPolicy();
  let steps = await liveReminderSteps();
  if (steps.length === 0) {
    const seeded = await seedDefaultStepsIfEmpty();
    if (seeded.length > 0) steps = seeded;
  }
  return { policy, steps };
}

export type SaveStepsResult =
  | { ok: true; steps: LiveReminderStep[] }
  | { ok: false; errors: ReturnType<typeof validateStepList> };

/**
 * Replace the live schedule with `proposed`.
 *
 * ARCHIVES what is no longer in the list; never deletes. `SendReminder` rows
 * carry `stepId`, so a hard delete would either break that reference or erase
 * the record of a reminder that really was sent — and those rows are how an
 * operator answers "why did this person get an email". Matching is by
 * (dayOffset, action) so an unchanged rung keeps its id, and the ledger rows
 * already pinned to it keep pointing at the rung they fired for.
 *
 * Validated first and refused as DATA, not an exception: the caller is a
 * form action and the operator gets every problem at once.
 */
export async function saveReminderSteps(
  proposed: readonly ProposedStep[],
): Promise<SaveStepsResult> {
  const errors = validateStepList(proposed);
  if (errors.length > 0) return { ok: false, errors };

  const live = await prisma.reminderStep.findMany({
    where: { archivedAt: null },
    orderBy: [{ dayOffset: "asc" }, { id: "asc" }],
  });
  const keep = new Set<number>();
  const steps: LiveReminderStep[] = [];

  for (const step of proposed) {
    const match = live.find(
      (row: ReminderStep) =>
        !keep.has(row.id) && row.dayOffset === step.dayOffset && row.action === step.action,
    );
    if (match) {
      keep.add(match.id);
      steps.push({ id: match.id, dayOffset: match.dayOffset, action: match.action });
      continue;
    }
    const created = await prisma.reminderStep.create({
      data: { dayOffset: step.dayOffset, action: step.action },
      select: { id: true, dayOffset: true, action: true },
    });
    steps.push(created);
  }

  const archived = live.filter((row: ReminderStep) => !keep.has(row.id)).map((row) => row.id);
  if (archived.length > 0) {
    await prisma.reminderStep.updateMany({
      where: { id: { in: archived } },
      data: { archivedAt: new Date() },
    });
  }

  steps.sort((a, b) => a.dayOffset - b.dayOffset || a.id - b.id);
  return { ok: true, steps };
}
