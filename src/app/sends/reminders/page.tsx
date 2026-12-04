import Link from "next/link";

import { getEmailConfig } from "@/lib/email/config";
import { describeScheduler } from "@/lib/scheduler/readout";
import { SCHEDULER_INTERVAL_MS, schedulerDisabled } from "@/lib/scheduler/scheduler";
import { schedulerState } from "@/lib/scheduler/state";
import { sendListHref } from "@/lib/sends/filters";
import { countEligibleForReminders } from "@/lib/sends/list";
import {
  ELIGIBLE_REMINDER_FILTERS,
} from "@/lib/sends/reminders/enableFor";
import { reminderPolicyWithSteps } from "@/lib/sends/reminders/policy";
import {
  STEP_ACTION_PARAM,
  STEP_DAY_PARAM,
  STEP_INTENT_PARAM,
  STEP_REMOVE_PARAM,
} from "@/lib/sends/reminders/stepForm";
import {
  MAX_REMINDER_STEPS,
  REMINDER_ACTIONS,
  STOP_MODES,
  STOP_MODE_HELP,
  STOP_MODE_LABEL,
} from "@/lib/sends/reminders/steps";
import {
  REMINDER_RETURN_PARAM,
  REMINDERS_PANEL_PATH,
} from "@/lib/sends/selectionForm";
import { requireOperator } from "@/lib/auth/page";
import {
  saveReminderSettingsAction,
  saveReminderStepsAction,
  setReminderMasterAction,
} from "./actions";

// The Reminder schedule panel (SHA-5999 / GH #52 § 4).
//
// Sean: "There should be a function called 'Enable Reminders' that you can
// turn on and off… The default first reminder is 3 days, the second is 7 days.
// Additional days can be added by clicking a + button and choosing action to
// remind."
//
// Everything that SENDS shipped in Parts A and B and is already live. This
// screen is the first thing that makes any of it visible: `ReminderPolicy.enabled`
// is false by default and no install has a policy row, so before this screen
// the feature was inert and unreachable.
//
// ── Shape: /sends/notices, not a section of /sends ─────────────────────────
//
// Its own screen, server component, server actions, `?ok=&msg=` for feedback,
// no client state machine — the house pattern for a settings-ish screen
// reached from the list. /sends/page.tsx already carries two list subjects in
// well over a thousand lines, and a settings form is a third concern.
//
// ── The editor holds NO client state, and that is the design ───────────────
//
// Every button in the step form is a submit that posts the WHOLE row set:
// "Save", "+ Add reminder" and each row's "Remove". So the browser's own form
// is the state, the screen works with JavaScript off, and pressing `+` or
// `Remove` saves the edits the operator has already typed rather than throwing
// them away. The cost is that `+` has to choose a day for the new rung
// (`withStepAdded` — the largest valid offset plus four, Sean's own gap)
// because `validateStepList` requires strictly increasing offsets and a rung
// on the same day would be refused; the operator then edits it to whatever
// they meant. The benefit is that there is no second copy of the schedule
// anywhere, which is what the whole "two readers of one question" discipline
// in src/lib/sends/filters.ts is about.
//
// ── Why the master switch is here AND on /sends ────────────────────────────
//
// #52 asks for a "Reminders control in the toolbar with an On / Off switch"
// AND a panel. Both render the same form posting the same action, with
// `REMINDER_RETURN_PARAM` naming where to go back to, so there is one writer
// of `policy.enabled` and the two cannot disagree about what Off means.
//
// Nothing on this page sends anything on load, and nothing on it writes a
// `SendReminder` ledger row — that table is the sweep's, its rows are
// permanent, and a settings screen that could spend a step would be a settings
// screen that silently cancels a reminder.
export const dynamic = "force-dynamic";

/** The readout's ink, by verdict. `off` and `never` are states, not errors. */
const HEALTH_CLASS: Record<string, string> = {
  alive: "border-green-300 bg-green-50 text-green-900",
  stale: "border-red-300 bg-red-50 text-slate-900",
  never: "border-slate-300 bg-slate-50 text-slate-900",
  off: "border-amber-300 bg-amber-50 text-amber-900",
};

export default async function RemindersPanelPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  await requireOperator(REMINDERS_PANEL_PATH);
  const ok = typeof raw.ok === "string" ? raw.ok : undefined;
  const msg = typeof raw.msg === "string" ? raw.msg : undefined;

  // `reminderPolicyWithSteps()` and NOT the two accessors separately: this is
  // the screen that counts as "first use", so it is the one place Sean's day 3
  // / day 7 defaults are allowed to appear. The list screen deliberately uses
  // the non-seeding pair — a page that created rows by being looked at would
  // put a schedule on an install whose operator has never been here.
  const [{ policy, steps }, email, state, eligible] = await Promise.all([
    reminderPolicyWithSteps(),
    getEmailConfig(),
    schedulerState(),
    countEligibleForReminders(),
  ]);

  // The SAME readout Settings → Email prints, over the same row — #52 §3 asks
  // for "last ran" where the operator turning reminders on can see it, and two
  // screens deriving liveness from one row in two ways is how they come to
  // disagree.
  const scheduler = describeScheduler({
    state,
    internalDisabled: schedulerDisabled(process.env),
    intervalMs: SCHEDULER_INTERVAL_MS,
    now: new Date(),
  });

  const eligibleHref = sendListHref({
    search: "",
    createdFrom: null,
    createdTo: null,
    page: 1,
    filters: [...ELIGIBLE_REMINDER_FILTERS],
    documentSlug: null,
  });

  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <p className="text-sm">
        <Link href="/sends" className="text-blue-700">
          ← All sends
        </Link>
      </p>
      <h1 className="mt-2 text-3xl font-semibold">Reminders</h1>
      <p className="mt-2 text-slate-600">
        A gentle nag for recipients who have been sent an agreement and have not responded. Each
        reminder goes out a set number of days after the original email, and stops as soon as
        they read it or sign — whichever rule you pick below.
      </p>

      {msg ? (
        <div
          className={`mt-4 rounded-lg border p-3 text-sm ${
            ok === "1" ? "border-green-300 bg-green-50" : "border-red-300 bg-red-50"
          }`}
        >
          {msg}
        </div>
      ) : null}

      {/* ── The master switch ───────────────────────────────────────────────
          #52's first bullet, and its acceptance criterion: "Master switch
          Off: the sweep sends nothing; flipping On resumes with all settings
          kept. Off by default for existing installs (no surprise emails after
          deploy)."

          Two explicit buttons rather than a checkbox: this is the one setting
          whose "on" means "start emailing customers", and an absent checkbox
          in a POST is indistinguishable from a form that never rendered it. */}
      <section className="mt-8 rounded-lg border border-slate-200 p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-3">
          <h2 className="font-medium">
            Reminders are{" "}
            <span className={policy.enabled ? "text-green-700" : "text-amber-700"}>
              {policy.enabled ? "on" : "off"}
            </span>
          </h2>
          <form action={setReminderMasterAction}>
            <input type="hidden" name={REMINDER_RETURN_PARAM} value={REMINDERS_PANEL_PATH} />
            <input type="hidden" name="enabled" value={policy.enabled ? "0" : "1"} />
            <button
              type="submit"
              className={`rounded px-3 py-1.5 text-sm text-white ${
                policy.enabled ? "bg-amber-700" : "bg-slate-900"
              }`}
              title={
                policy.enabled
                  ? "Stops every reminder immediately. Nothing is deleted and no step is spent — turning it back on resumes the schedule."
                  : "Turns reminders on for every send that has reminders enabled. The next scheduler run decides which are due, so a send past its first reminder day will be emailed within minutes."
              }
            >
              {policy.enabled ? "Turn reminders off" : "Turn reminders on"}
            </button>
          </form>
        </div>
        <p className="mt-2 text-sm text-slate-700">
          Off means <strong>nothing is sent for any send</strong>, and every setting on this page
          is kept. It is off by default, including after an upgrade, so no install starts mailing
          anybody because this feature shipped.
        </p>
        {!policy.enabled ? null : (
          <p className="mt-2 text-sm text-amber-800">
            While this is on, a send whose first reminder day has already passed is emailed on the
            next scheduler run — within {SCHEDULER_INTERVAL_MS / 60000} minutes. Only sends with
            reminders turned on are considered;{" "}
            <Link href={sendListHref({
              search: "",
              createdFrom: null,
              createdTo: null,
              page: 1,
              filters: ["remindersOn"],
              documentSlug: null,
            })} className="underline">
              see which those are
            </Link>
            .
          </p>
        )}
        {!email.configured ? (
          // The sweep halts on this before claiming anything
          // (`email_not_configured` in sweepReminders), so an operator can
          // turn the switch on now and nothing is spent in the meantime.
          <div className="mt-3 rounded border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
            <p className="font-medium">
              Email is not configured, so no reminder can be sent yet.
            </p>
            <p className="mt-1">{email.reason}</p>
            <p className="mt-1">
              Nothing is lost by turning reminders on first: a sweep with no provider writes
              nothing at all, so no reminder is marked as missed while you fix this.
            </p>
            <p className="mt-2">
              <Link href="/settings/email" className="text-blue-700">
                Settings → Email
              </Link>
            </p>
          </div>
        ) : null}
      </section>

      {/* ── "Last ran" ──────────────────────────────────────────────────────
          #52 §3: "Add a visible 'Last ran' status on the Reminders panel …
          so an operator can see the scheduler is alive." The same
          `describeScheduler()` readout Settings → Email prints, over the same
          `schedulerState()` row. */}
      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">The scheduler</h2>
        <p className="mt-1 text-sm text-slate-600">
          Reminders are sent by a background sweep, not by anything on this screen. If the
          scheduler is not running, nothing is sent and nothing is marked as missed.
        </p>
        <div
          className={`mt-3 rounded border p-3 text-sm ${
            HEALTH_CLASS[scheduler.health] ?? "border-slate-300 bg-slate-50 text-slate-900"
          }`}
        >
          <p className="font-medium">{scheduler.headline}</p>
          {scheduler.advice !== null ? <p className="mt-1">{scheduler.advice}</p> : null}
          {scheduler.detail !== null ? (
            <p className="mt-1 font-mono text-xs break-words">{scheduler.detail}</p>
          ) : null}
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Runs every {SCHEDULER_INTERVAL_MS / 60000} minutes. The same readout is on{" "}
          <Link href="/settings/email" className="text-blue-700">
            Settings → Email
          </Link>
          , where the retry queue and webhook sweep it also runs are explained.
        </p>
      </section>

      {/* ── The schedule ────────────────────────────────────────────────────
          #52: "Step list. Defaults: 'Reminder 1: day 3', 'Reminder 2: day 7'.
          Each row: number input for days (validated increasing), an action
          select, remove. + Add reminder button adds a step… Max 10 steps."

          ONE form, three kinds of button, all posting every row — see the
          header. The day input is `type="number"` with `min=1` for the
          keyboard it gives on a phone and for the browser's own nudge, NOT as
          the validation: `validateStepList` is the validation, it refuses on
          the server, and its messages are what the banner above prints. A
          `min` attribute is a hint a hand-made POST walks straight past. */}
      <form
        action={saveReminderStepsAction}
        className="mt-6 rounded-lg border border-slate-200 p-4"
      >
        <h2 className="font-medium">Reminder schedule</h2>
        <p className="mt-1 text-sm text-slate-600">
          Days are counted from the first email that actually went out, in 24-hour multiples —
          not calendar days, and not from when the send was created. Day 1 is the earliest a
          reminder can be; day 0 is the send itself. At most {MAX_REMINDER_STEPS} reminders.
        </p>

        {steps.length === 0 ? (
          <p className="mt-3 text-sm text-amber-800">
            No reminders are scheduled, so nothing will be sent even with the master switch on.
          </p>
        ) : (
          <ol className="mt-3 space-y-2">
            {steps.map((step, index) => (
              <li key={step.id} className="flex flex-wrap items-end gap-3 text-sm">
                <span className="w-24 pb-1.5 text-slate-500">Reminder {index + 1}</span>
                <label className="text-xs text-slate-700">
                  <span className="block">Day</span>
                  <input
                    type="number"
                    name={STEP_DAY_PARAM}
                    min={1}
                    step={1}
                    defaultValue={step.dayOffset}
                    aria-label={`Reminder ${index + 1}: days after the send`}
                    className="mt-1 w-20 rounded border border-slate-300 px-2 py-1 text-sm focus:border-slate-500"
                  />
                </label>
                <label className="text-xs text-slate-700">
                  <span className="block">Action</span>
                  {/* The action list is DATA (`REMINDER_ACTIONS`), and a
                      disabled entry is SHOWN rather than hidden — #52 asks
                      for exactly that, so an operator who has not configured
                      Stannp learns that posting a letter is a thing this tool
                      will do. The reason is the option's `title`, verbatim
                      from the data, because inventing a second wording here
                      is how the two come to disagree. */}
                  <select
                    name={STEP_ACTION_PARAM}
                    defaultValue={step.action}
                    aria-label={`Reminder ${index + 1}: what to do`}
                    className="mt-1 rounded border border-slate-300 px-2 py-1 text-sm focus:border-slate-500"
                  >
                    {REMINDER_ACTIONS.map((action) => (
                      <option
                        key={action.value}
                        value={action.value}
                        disabled={!action.enabled}
                        title={action.reason ?? undefined}
                      >
                        {action.label}
                        {action.enabled ? "" : " — not available yet"}
                      </option>
                    ))}
                  </select>
                </label>
                {/* The row index is what has to travel, so it IS this
                    button's name/value pair, and the action treats the
                    field's presence as the intent — see STEP_REMOVE_PARAM.
                    A submit button carries one pair, and there is no second
                    one to spend on an intent word. */}
                <button
                  type="submit"
                  name={STEP_REMOVE_PARAM}
                  value={index}
                  className="rounded border border-slate-300 px-2 py-1 text-xs text-slate-700"
                  title="Removes this reminder and saves the rest of the list. The step is archived, not deleted: reminders already sent against it stay on the record."
                >
                  Remove
                </button>
              </li>
            ))}
          </ol>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          <button
            type="submit"
            name={STEP_INTENT_PARAM}
            value="save"
            className="rounded bg-slate-900 px-3 py-1.5 text-sm text-white"
          >
            Save schedule
          </button>
          <button
            type="submit"
            name={STEP_INTENT_PARAM}
            value="add"
            className="rounded border border-slate-900 px-3 py-1.5 text-sm text-slate-900"
            title="Adds a reminder after the last one and saves the list. Pick its day and action, then save again. Refused once there are 10."
          >
            + Add reminder
          </button>
        </div>
        <p className="mt-2 text-xs text-slate-500">
          Saving replaces the schedule. A reminder that is no longer in the list is archived
          rather than deleted, so the record of reminders already sent against it survives — it
          is how you answer &ldquo;why did this person get an email&rdquo;.
        </p>
      </form>

      {/* ── Stop rule and new sends ─────────────────────────────────────────
          #52's bullets 4 and 5. One form, because they are the two settings an
          operator reads together and neither sends anything on its own.

          The wording is `STOP_MODE_LABEL` / `STOP_MODE_HELP` verbatim: the
          "clicks includes loading the page" explanation #52 asks for is
          already written there, next to the engine that enforces it. */}
      <form
        action={saveReminderSettingsAction}
        className="mt-6 rounded-lg border border-slate-200 p-4"
      >
        <h2 className="font-medium">Stop reminding when</h2>
        <div className="mt-3 space-y-3 text-sm">
          {STOP_MODES.map((mode) => (
            <label key={mode} className="flex gap-2">
              <input
                type="radio"
                name="stopMode"
                value={mode}
                defaultChecked={policy.stopMode === mode}
                className="mt-1"
              />
              <span>
                {STOP_MODE_LABEL[mode]}
                <span className="block text-xs text-slate-600">{STOP_MODE_HELP[mode]}</span>
              </span>
            </label>
          ))}
        </div>

        <h2 className="mt-5 font-medium">New sends</h2>
        <label className="mt-2 flex gap-2 text-sm">
          <input
            type="checkbox"
            name="autoEnableNewSends"
            value="1"
            defaultChecked={policy.autoEnableNewSends}
            className="mt-1"
          />
          <span>
            Also turn reminders on for sends created from now on
            <span className="block text-xs text-slate-600">
              Applies to both doors that create a send — this app and{" "}
              <code>POST /api/v1/sends</code>. Sends that already exist are not changed; use
              Actions → Enable reminders on the list for those, where you can see the count and
              what will be skipped before anything is written.
            </span>
          </span>
        </label>

        <button
          type="submit"
          className="mt-4 rounded bg-slate-900 px-3 py-1.5 text-sm text-white"
        >
          Save settings
        </button>
      </form>

      {/* ── Where the per-send switch lives ─────────────────────────────────
          Said here rather than built here: the per-send setting is a bulk
          action over a selection, and the selection lives on the list. This
          paragraph is what stops an operator who has just turned the master
          switch on from concluding that nothing happened. */}
      <section className="mt-6 rounded-lg border border-slate-200 p-4 text-sm">
        <h2 className="font-medium">Turning reminders on for sends</h2>
        <p className="mt-1 text-slate-700">
          Reminders are per send as well as install-wide, and every existing send starts off.
          On the list, tick the rows you want — or take everything matching a filter — and use{" "}
          <strong>Actions → Enable reminders</strong>. It shows the count and what it will skip
          before it writes anything.
        </p>
        <p className="mt-2 text-slate-700">
          {eligible} send{eligible === 1 ? " is" : "s are"} eligible right now:{" "}
          <Link href={eligibleHref} className="text-blue-700">
            sent and not signed
          </Link>
          . Declined and superseded sends are inside that list and are shown as skipped on the
          confirm screen rather than quietly dropped.
        </p>
      </section>
    </main>
  );
}
