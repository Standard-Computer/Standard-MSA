// "Enable reminders for these sends" — who, and what the write is
// (SHA-5999 / GH #52 § 4).
//
// Sean: "When enabled you can enable for all, or just a filtered list."
// #52 §4 spells that out as three scopes — the selected rows, everything
// matching the current filter, and all eligible — with "the count and the
// skipped reasons in a confirm step before applying".
//
// The SELECTION half of all three is `resolveSendSelection` (../selection.ts)
// and is not re-implemented here: "all eligible" is expressed as a FILTER
// (see `ELIGIBLE_REMINDER_FILTERS`), so every scope arrives through the one
// gate, and its count-has-moved refusal applies to all of them. This module is
// the other half — the two extra eligibility rules, the preview the confirm
// screen shows, and the one write.
//
// ── What the write is, and what it is NOT ──────────────────────────────────
//
// Enabling sets `Send.reminderEnabledAt`; disabling nulls it. That is all.
//
// Nulling is NOT "stopped". The sweep's `send_off` is a `none` outcome, not a
// ledger row (see `decideReminders`), so a send turned off keeps every step
// UNSPENT and re-enabling resumes the schedule where it was. Writing a
// `SendReminder` row from here would spend those steps permanently and the
// operator could never undo it, which is why this module imports nothing that
// can write one: THE UI NEVER WRITES LEDGER ROWS.
//
// It also does not touch `ReminderPolicy`. The master switch is install-wide
// and lives on the Reminders panel; this is per-send.

import { prisma } from "@/lib/db";
import type { SendFilterKey } from "../filters";
import type { BulkSkipReason, SelectedSend } from "../selection";

/**
 * "All eligible", as a filter.
 *
 * #52: "Eligible means sent, not signed, not declined, not superseded." Two
 * of those four are chips (`sent`, `notSigned`) and two are not: there is no
 * `notDeclined` chip and the `superseded` chip is the wrong polarity. Rather
 * than invent two filters nobody asked for — each one a new published query
 * parameter and a new SQL fragment for the cross-check test to hold — the
 * scope narrows to the two that exist and the other two arrive as PER-ROW
 * SKIPS on the confirm screen, which is the shape #52 asks for anyway: "show
 * the count and the skipped reasons".
 *
 * So "all eligible" is a real, shareable `/sends` filter an operator can also
 * reach by clicking two chips, and the confirm screen tells them which of
 * those rows will be left alone and why.
 */
export const ELIGIBLE_REMINDER_FILTERS: readonly SendFilterKey[] = ["sent", "notSigned"];

export const REMINDER_TOGGLE_MODES = ["enable", "disable"] as const;

export type ReminderToggleMode = (typeof REMINDER_TOGGLE_MODES)[number];

export function isReminderToggleMode(raw: unknown): raw is ReminderToggleMode {
  return typeof raw === "string" && (REMINDER_TOGGLE_MODES as readonly string[]).includes(raw);
}

/** Rule 3: nothing has gone out, so there is nothing to remind anybody about. */
const NOT_SENT: BulkSkipReason = {
  code: "notSent",
  label: "Skipped: not sent yet",
  title:
    "No email has gone out for this send, and a reminder's day offsets are counted from the " +
    "first “sent” event — so turning reminders on here would schedule nothing. Send it first, " +
    "or turn on “Also turn reminders on for sends created from now on” under Reminders.",
};

/** Rule 4: they said no. #52: "stop nagging someone who said no". */
const DECLINED: BulkSkipReason = {
  code: "declined",
  label: "Skipped: declined",
  title:
    "This recipient declined the agreement, so bulk Enable reminders skips it — the whole " +
    "feature is a gentle nag, and nagging somebody who has already refused is not that. " +
    "Their decline stays in the Outcome column.",
};

/**
 * Would "Enable reminders" skip this send, and why? PURE — #52's eligibility,
 * in one place, in rule order.
 *
 * 1. the SELECTION's own skip (`signed`, `superseded`) — returned UNCHANGED,
 *    and tested first so this function and the row chip can never disagree
 *    about a row both of them describe. `retiredAt` and `acceptance` are not
 *    re-derived here; `bulkSkipReason` owns them.
 * 2. no `sent` event on the trail. Asked of the TRAIL and not of
 *    `Send.sentAt`, because that column is a cache the API-created and
 *    pre-column rows can carry differently — and the trail is what
 *    `decideReminders` measures its offsets from, so a row this function
 *    called eligible has to be one the engine agrees has a start date.
 * 3. a `declined` event. Not cancelled by a later acceptance, because that
 *    case is already `signed` from rule 1.
 *
 * Note what is NOT a rule: a BOUNCED send, or one whose delivery failed, is
 * still eligible to be enabled. Those are fire-time facts
 * (`blockingSkipReason`), they can be fixed by correcting an address, and the
 * sweep records them as a skip with a reason if they are still true when a
 * step comes due. Refusing them here would make the operator's one-off
 * decision outlive the problem.
 *
 * Typed on the two things it reads so it costs no query of its own.
 */
export function reminderEnableSkipReason(send: {
  /** `bulkSkipReason`'s verdict for this row, already computed. */
  skip: BulkSkipReason | null;
  /** The send's event trail — rules 2 and 3 ask it. */
  events: readonly { type: string }[];
}): BulkSkipReason | null {
  if (send.skip !== null) return send.skip;
  if (!send.events.some((event) => event.type === "sent")) return NOT_SENT;
  if (send.events.some((event) => event.type === "declined")) return DECLINED;
  return null;
}

/** One selected send with the toggle's verdict resolved. */
export type ReminderToggleRow = {
  send: SelectedSend;
  /** Null to write it. */
  skip: BulkSkipReason | null;
  /**
   * Already in the requested state, so the write would be a no-op.
   *
   * NOT a skip, deliberately. A skip is a row the operator is told the action
   * refused; this is a row the action agrees with and has nothing to do about.
   * Keeping them apart also keeps the enablement TIMESTAMP stable: the sweep
   * orders its cap by `reminderEnabledAt` ascending so the longest-waiting
   * sends cannot be starved, and re-stamping an already-on send would push it
   * to the back of that queue for no reason.
   */
  already: boolean;
};

export type ReminderToggleOutcome = {
  /** Rows whose `reminderEnabledAt` this action actually changed. */
  changed: number;
  /** Rows that were already in the requested state. */
  already: number;
  /** Rows an eligibility rule refused. */
  skipped: number;
};

/**
 * Resolve a selection into "these will change, these are skipped and why" —
 * what the confirm screen shows, server-computed.
 *
 * TWO queries for the whole set, not two per row: the `sent`/`declined` events
 * and the current `reminderEnabledAt` values are each read in one go and
 * matched back by id. The events are narrowed to those two TYPES because they
 * are the only ones the rules ask about — a selection can span every page of a
 * filter, and loading each row's whole trail to answer two booleans would make
 * the confirm screen cost more memory the more rows the operator selected.
 *
 * For `disable`, EVERY selected row is eligible and `skip` is always null. The
 * eligibility rules are about whether a reminder would make sense; "stop
 * reminding this person" always makes sense, and refusing to turn reminders
 * off for a signed or superseded send would leave an operator unable to undo
 * their own enable. Rows already off are reported as `already`.
 *
 * The verdict is a PREVIEW. `applyReminderToggle` is given freshly re-resolved
 * and re-planned rows by the action, so nothing on the screen is trusted at
 * write time.
 */
export async function planReminderToggle(
  sends: readonly SelectedSend[],
  mode: ReminderToggleMode,
): Promise<ReminderToggleRow[]> {
  if (sends.length === 0) return [];
  const ids = sends.map((send) => send.id);
  const [events, states] = await Promise.all([
    prisma.sendEvent.findMany({
      where: { sendId: { in: ids }, type: { in: ["sent", "declined"] } },
      select: { sendId: true, type: true },
    }),
    prisma.send.findMany({
      where: { id: { in: ids } },
      select: { id: true, reminderEnabledAt: true },
    }),
  ]);

  const eventsById = new Map<number, { type: string }[]>();
  for (const event of events) {
    const held = eventsById.get(event.sendId);
    if (held) held.push({ type: event.type });
    else eventsById.set(event.sendId, [{ type: event.type }]);
  }
  const onById = new Map<number, boolean>();
  for (const row of states) onById.set(row.id, row.reminderEnabledAt !== null);

  return sends.map((send) => {
    const on = onById.get(send.id) ?? false;
    const already = mode === "enable" ? on : !on;
    return {
      send,
      // ALREADY WINS over the eligibility rules, and that ordering is a
      // correction measured in the running app (SHA-5999): a send created
      // while `autoEnableNewSends` was on already has reminders on AND has
      // not been mailed yet, so the rules below answer `notSent` — and the
      // confirm screen then told the operator a row whose reminders are ON
      // was "skipped: not sent yet". Both halves of that sentence were true
      // and together they read as the opposite of the truth.
      //
      // An eligibility rule answers "should this be turned on", which is a
      // question about a row that is OFF. For a row that is already on there
      // is nothing to decide and nothing to refuse: the action leaves it
      // alone either way, and "already on" is what the operator needs to
      // read.
      skip:
        already || mode === "disable"
          ? null
          : reminderEnableSkipReason({
              skip: send.skip,
              events: eventsById.get(send.id) ?? [],
            }),
      already,
    };
  });
}

/**
 * #51's breakdown shape — "already signed: 1, superseded: 1" — reused so the
 * reminders confirm screen reads like the Send now one. PURE.
 *
 * In the order the rows were given, which is the list's own order, so the
 * breakdown reads in the order the reasons appear in the list beneath it.
 */
export function summariseReminderSkips(
  rows: readonly ReminderToggleRow[],
): { code: BulkSkipReason["code"]; count: number }[] {
  const counts = new Map<BulkSkipReason["code"], number>();
  for (const row of rows) {
    if (row.skip === null) continue;
    counts.set(row.skip.code, (counts.get(row.skip.code) ?? 0) + 1);
  }
  return [...counts.entries()].map(([code, count]) => ({ code, count }));
}

/**
 * Write the toggle. ONE statement for the whole batch.
 *
 * `updateMany` rather than a loop, which is the opposite of what bulk Send now
 * does and is right for the opposite reason: there is no provider round-trip
 * to isolate and no partial state worth preserving, so the whole batch is one
 * `UPDATE … SET reminderEnabledAt = ? WHERE id IN (…)` against SQLite's single
 * writer. Either the operator's confirmed set is enabled or none of it is.
 *
 * `now` is an argument for the engine's reason: a test asserting that the
 * sweep's oldest-first ordering sees these rows in the order they were enabled
 * cannot wait for the clock to move.
 *
 * Rows that are skipped or already in the requested state are NOT in the
 * `WHERE`, so neither one is touched — see `ReminderToggleRow.already` for why
 * re-stamping would cost something.
 */
export async function applyReminderToggle(
  rows: readonly ReminderToggleRow[],
  mode: ReminderToggleMode,
  now: Date = new Date(),
): Promise<ReminderToggleOutcome> {
  const outcome: ReminderToggleOutcome = {
    changed: 0,
    already: rows.filter((row) => row.skip === null && row.already).length,
    skipped: rows.filter((row) => row.skip !== null).length,
  };
  const ids = rows.filter((row) => row.skip === null && !row.already).map((row) => row.send.id);
  if (ids.length === 0) return outcome;
  const written = await prisma.send.updateMany({
    where: { id: { in: ids } },
    data: { reminderEnabledAt: mode === "enable" ? now : null },
  });
  outcome.changed = written.count;
  return outcome;
}

/**
 * The operator's one-line result. PURE, so the wording is a unit test.
 *
 * SHORT, because this travels in `?msg=` — the lane's convention — and the
 * per-row detail is already a first-class column: the list it redirects to
 * renders each row's reminder state, so "which ones" is one glance away.
 *
 * `ok` is true whenever the action did what it was asked. A selection whose
 * every row was skipped did not FAIL: each reason was on the confirm screen
 * the operator just read, so it redirects as a success carrying the sentence
 * that says nothing changed.
 */
export function reminderToggleSummary(
  mode: ReminderToggleMode,
  outcome: ReminderToggleOutcome,
): { ok: boolean; message: string } {
  const verb = mode === "enable" ? "Reminders on for" : "Reminders off for";
  const parts = [`${verb} ${outcome.changed} send${outcome.changed === 1 ? "" : "s"}`];
  if (outcome.already > 0) {
    parts.push(`${outcome.already} already ${mode === "enable" ? "on" : "off"}`);
  }
  if (outcome.skipped > 0) parts.push(`skipped ${outcome.skipped}`);
  const tail =
    outcome.changed === 0
      ? " — nothing changed, and no reminder was sent or cancelled."
      : mode === "enable"
        ? " — the next scheduler run decides which of them is due."
        : " — their unsent reminders stay unspent, so turning them back on resumes the schedule.";
  return { ok: true, message: `${parts.join(" · ")}${tail}` };
}
