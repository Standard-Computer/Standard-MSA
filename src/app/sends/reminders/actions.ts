"use server";

// The Reminders panel's writes (SHA-5999 / GH #52 § 4).
//
// Feedback travels as an `?ok=&msg=` redirect so every screen in this lane
// stays a plain server component, matching /sends/notices and Settings →
// Email. Nothing here is a client state machine: the step editor posts its
// whole row set on every button, so "+ Add reminder" and "Remove" work with
// JavaScript off and cannot lose an in-progress edit.
//
// AUTH (SHA-3047): every action calls `requireOperator()` first. A server
// action is a POST endpoint on its page's path, so gating the screen alone
// would leave the write reachable by anyone who can derive an action id — and
// this repo is public, so that build is reproducible.
//
// EVERY RULE LIVES IN src/lib. `saveReminderSteps` validates and refuses,
// `updateReminderPolicy` patches only what it is given, and these functions
// parse a form and render what comes back. In particular the step rules
// (increasing, >= 1, max 10, action enabled) are NOT re-checked here: #52's
// card is explicit that the component renders `validateStepList`'s errors
// rather than inventing a second opinion about them.
//
// NOTHING HERE WRITES A LEDGER ROW. `SendReminder` is the sweep's, and a
// `@@unique([sendId, stepId])` row is permanent — a settings screen that
// could spend a step would be a settings screen that silently cancels a
// reminder.

import { redirect } from "next/navigation";

import {
  saveReminderSteps,
  updateReminderPolicy,
} from "@/lib/sends/reminders/policy";
import {
  STEP_ACTION_PARAM,
  STEP_DAY_PARAM,
  STEP_INTENT_PARAM,
  STEP_REMOVE_PARAM,
  isStepIntent,
  parseProposedSteps,
  withStepAdded,
  withStepRemoved,
} from "@/lib/sends/reminders/stepForm";
import { isStopMode } from "@/lib/sends/reminders/steps";
import {
  REMINDER_RETURN_PARAM,
  REMINDERS_PANEL_PATH,
} from "@/lib/sends/selectionForm";
import { requireOperator } from "@/lib/auth/page";

/**
 * Where the master switch may send an operator back to, as a CLOSED list.
 *
 * The switch is rendered in two places — this panel and the /sends toolbar —
 * so the return path has to travel in the form, and a path out of a form field
 * is an open redirect unless it is matched against a fixed set. Two literals,
 * no prefix matching, no `startsWith("/")` check: an unknown value lands on
 * the panel.
 */
const RETURN_PATHS = ["/sends", REMINDERS_PANEL_PATH] as const;

function returnPath(formData: FormData): string {
  const raw = String(formData.get(REMINDER_RETURN_PARAM) ?? "");
  return (RETURN_PATHS as readonly string[]).includes(raw) ? raw : REMINDERS_PANEL_PATH;
}

function finish(path: string, ok: boolean, message: string): never {
  redirect(`${path}?ok=${ok ? "1" : "0"}&msg=${encodeURIComponent(message)}`);
}

function strings(formData: FormData, name: string): string[] {
  return formData.getAll(name).filter((value): value is string => typeof value === "string");
}

/**
 * The master On / Off switch (#52 §4, first bullet).
 *
 * Two explicit buttons rather than a checkbox, and the direction travels as a
 * value: a checkbox that is simply absent from a POST is indistinguishable
 * from a form that never rendered it, and this is the one setting whose "on"
 * means "start emailing customers". An explicit `enabled=1` is a request
 * somebody made.
 *
 * `updateReminderPolicy` patches ONLY what it is passed, which is what makes
 * #52's "off means nothing is sent but every setting is kept" structural: the
 * step list, the stop mode and the auto-enable checkbox are not in this patch
 * and so cannot be cleared by flipping the switch.
 */
export async function setReminderMasterAction(formData: FormData): Promise<void> {
  await requireOperator(REMINDERS_PANEL_PATH);
  const back = returnPath(formData);
  const enabled = String(formData.get("enabled") ?? "") === "1";
  await updateReminderPolicy({ enabled });
  finish(
    back,
    true,
    enabled
      ? "Reminders are on. The next scheduler run decides which sends are due — only sends " +
          "with reminders turned on are considered, and the stop rule is re-checked for each."
      : "Reminders are off. Nothing is sent for any send, and every setting is kept — turning " +
          "this back on resumes the schedule with no steps spent.",
  );
}

/**
 * "Stop reminding when" and "Also turn reminders on for sends created from
 * now on" (#52 §4, bullets 4 and 5). One form, because they are the two
 * settings an operator reads together and neither can send anything on its
 * own.
 *
 * The stop mode is REFUSED rather than defaulted when it is not one of the
 * two: this value decides whether somebody who has already read the agreement
 * keeps being emailed, and quietly writing `on_click` for a mangled post
 * would be a setting the operator did not choose. (A value already STORED
 * outside the vocabulary resolves to the gentler mode — that is
 * `policy.ts`'s job, and it is a different question: there is nobody to
 * refuse.)
 */
export async function saveReminderSettingsAction(formData: FormData): Promise<void> {
  await requireOperator(REMINDERS_PANEL_PATH);
  const stopMode = String(formData.get("stopMode") ?? "");
  if (!isStopMode(stopMode)) {
    finish(REMINDERS_PANEL_PATH, false, "Pick when reminders should stop.");
  }
  // Absent means unchecked — the one place a checkbox's absence is the right
  // reading, because this form always renders it and an operator unticking it
  // is exactly how it is turned off.
  const autoEnableNewSends = String(formData.get("autoEnableNewSends") ?? "") === "1";
  await updateReminderPolicy({ stopMode, autoEnableNewSends });
  finish(
    REMINDERS_PANEL_PATH,
    true,
    autoEnableNewSends
      ? "Saved. Every send created from now on — from this app or from POST /api/v1/sends — " +
          "starts with reminders on. Sends that already exist are unchanged; use Actions → " +
          "Enable reminders on the list for those."
      : "Saved. New sends start with reminders off.",
  );
}

/**
 * Save the step list, add a rung, or remove one (#52 §4, bullets 2 and 3).
 *
 * ONE action for all three, because all three are "replace the schedule with
 * this list": the buttons differ only in what they do to the posted rows
 * before `saveReminderSteps` sees them. That is what lets the editor hold no
 * client state — the browser's own form is the state — and it is why pressing
 * `+` or `Remove` saves the rest of the operator's edits instead of
 * discarding them.
 *
 * The refusal is `validateStepList`'s own messages, joined and rendered
 * verbatim. #52's card: "Invalid (non-increasing, < 1) is refused with the
 * error `validateStepList` returns … Do not re-validate in the component."
 */
export async function saveReminderStepsAction(formData: FormData): Promise<void> {
  await requireOperator(REMINDERS_PANEL_PATH);
  const posted = parseProposedSteps(
    strings(formData, STEP_DAY_PARAM),
    strings(formData, STEP_ACTION_PARAM),
  );

  // The Remove button's PRESENCE is its intent — see `STEP_REMOVE_PARAM`: a
  // submit button carries one name/value pair, and for that button the pair
  // that has to travel is which row. Read first, so a hand-made post carrying
  // both cannot have the row index ignored.
  const removeRaw = formData.get(STEP_REMOVE_PARAM);
  const rawIntent = String(formData.get(STEP_INTENT_PARAM) ?? "save");
  const proposed =
    typeof removeRaw === "string"
      ? withStepRemoved(posted, Number(removeRaw))
      : isStepIntent(rawIntent) && rawIntent === "add"
        ? withStepAdded(posted)
        : posted;

  const result = await saveReminderSteps(proposed);
  if (!result.ok) {
    finish(
      REMINDERS_PANEL_PATH,
      false,
      `Nothing was saved. ${result.errors.map((error) => error.message).join(" ")}`,
    );
  }

  const days = result.steps.map((step) => `day ${step.dayOffset}`).join(", ");
  finish(
    REMINDERS_PANEL_PATH,
    true,
    result.steps.length === 0
      ? "Saved. No reminders are scheduled, so nothing will be sent even with the master " +
          "switch on. Removed steps are archived, never deleted — the record of reminders " +
          "already sent against them is evidence."
      : `Saved: ${days}. Reminders already sent against a removed step are kept — a removed ` +
          "step is archived, not deleted.",
  );
}
