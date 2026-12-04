import Link from "next/link";

import { parseSendListQuery, sendListHref, sendListParams } from "@/lib/sends/filters";
import {
  isReminderToggleMode,
  planReminderToggle,
  summariseReminderSkips,
  type ReminderToggleMode,
  type ReminderToggleRow,
} from "@/lib/sends/reminders/enableFor";
import { reminderPolicy } from "@/lib/sends/reminders/policy";
import {
  BULK_SKIP_CODE_NAME,
  parseSendSelection,
  resolveSendSelection,
  type SendSelection,
} from "@/lib/sends/selection";
import {
  REMINDER_ENABLE_LIMIT,
  REMINDER_MODE_PARAM,
  REMINDERS_PANEL_PATH,
  SELECT_ALL_MATCHING_PARAM,
  SELECTED_ID_PARAM,
} from "@/lib/sends/selectionForm";
import { requireOperator } from "@/lib/auth/page";
import { toggleRemindersAction } from "../../actions";

// The confirm step of "Enable reminders" / "Disable reminders"
// (SHA-5999 / GH #52 § 4).
//
// #52: "Enable for: the Actions menu gets 'Enable reminders' and 'Disable
// reminders', applying to: selected sends, all that match the current filter,
// or all eligible sends… Show the count and the skipped reasons in a confirm
// step before applying."
//
// A GET SCREEN rather than a dialog, mirroring /sends/send-now, and the three
// reasons at the top of that file all hold here:
//   - it is a READ. This page performs no write at all; the only thing that
//     writes is the form it renders, which posts `toggleRemindersAction`.
//   - the selection is then IN THE URL, so a refusal is reproducible: an
//     operator who hit the count-mismatch refusal can hand the link over and
//     it refuses again, for the same stated reason, having done nothing.
//   - it works with JavaScript off. It is reached by a submit button on the
//     list's existing selection form (`formAction={REMINDERS_ENABLE_PATH}`),
//     so one form, four destinations, no client code on the path that writes.
//
// ── Why a confirm step at all, for a write that sends no email ─────────────
//
// Because it sends email a few minutes later. Turning reminders on across a
// back catalogue of sent-and-unsigned sends means the next five-minute tick
// mails every one of them that is past its first reminder day. #52 names the
// confirm step and "off by default" as acceptance criteria rather than polish
// for exactly that reason, and the sentence below says the number out loud.
//
// ONE screen for both directions, because both resolve the same selection,
// show the same counts, and differ only in what the confirmed write puts in
// `Send.reminderEnabledAt`. The direction travels as `REMINDER_MODE_PARAM` and
// is never defaulted: a link that does not say which way it means is refused.
export const dynamic = "force-dynamic";

function toSearchParams(raw: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    // A REPEATED parameter is the normal case: `?id=1&id=2&id=3` is what a
    // page of checkboxes submits, so every value is appended rather than the
    // first one winning.
    if (typeof value === "string") params.append(key, value);
    else if (Array.isArray(value)) for (const one of value) params.append(key, one);
  }
  return params;
}

/**
 * The selection, re-emitted as the confirm form's hidden fields.
 *
 * Built from the PARSED selection through `sendListParams` — the inverse of
 * the list's own parser — rather than by echoing the incoming query string
 * back out, for the two reasons /sends/send-now gives: the action then
 * receives exactly the vocabulary `parseSendSelection` reads and nothing else,
 * and a selection that parsed one way on this screen cannot be re-serialised
 * into something that parses differently in the action.
 */
function selectionFields(selection: SendSelection): [string, string][] {
  if (selection.mode === "ids") {
    return selection.ids.map((id) => [SELECTED_ID_PARAM, String(id)]);
  }
  return [
    [SELECT_ALL_MATCHING_PARAM, String(selection.confirmedCount)],
    ...sendListParams({ ...selection.query, page: 1 }).entries(),
  ];
}

/** "already signed: 1, superseded: 1" — #51's breakdown, in the list's order. */
function skipBreakdown(rows: readonly ReminderToggleRow[]): string {
  return summariseReminderSkips(rows)
    .map(({ code, count }) => `${BULK_SKIP_CODE_NAME[code]}: ${count}`)
    .join(", ");
}

const VERB: Record<ReminderToggleMode, string> = {
  enable: "Turn reminders on",
  disable: "Turn reminders off",
};

export default async function RemindersEnableConfirmPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  await requireOperator("/sends");
  const params = toSearchParams(raw);
  // Where "back to the list" goes: the filter the selection was made under,
  // parsed by the list's own parser, so a malformed query lands on /sends
  // rather than on a 500.
  const backTo = sendListHref(parseSendListQuery(params));

  const rawMode = params.get(REMINDER_MODE_PARAM);
  const mode: ReminderToggleMode | null = isReminderToggleMode(rawMode) ? rawMode : null;

  // Every refusal — an unreadable direction, an unreadable selection and a
  // filter whose count has moved — is resolved to ONE `error` string and
  // rendered by the tree below rather than returned from a sub-component, for
  // the reason /sends/emails gives: the DB-backed screen tests walk the
  // element tree a server component returns and do not invoke function
  // components, so a refusal inside one would be invisible to them.
  const parsed = mode === null ? null : parseSendSelection(params);
  const resolved =
    parsed !== null && parsed.ok
      ? await resolveSendSelection(parsed.selection, REMINDER_ENABLE_LIMIT)
      : null;
  const error =
    mode === null
      ? "That link does not say whether to turn reminders on or off. Go back to the list and " +
        "pick one from the Actions menu."
      : parsed !== null && !parsed.ok
        ? parsed.error
        : resolved !== null && !resolved.ok
          ? resolved.error
          : null;

  const rows =
    mode !== null && resolved !== null && resolved.ok
      ? await planReminderToggle(resolved.sends, mode)
      : [];

  // Resolved here rather than inside the form below so there is no branch for
  // "the form rendered without a selection": `error !== null` whenever the
  // parse failed, and that arm renders no form at all.
  const fields = parsed !== null && parsed.ok ? selectionFields(parsed.selection) : [];
  const willChange = rows.filter((row) => row.skip === null && !row.already);
  const already = rows.filter((row) => row.skip === null && row.already);
  const skipped = rows.filter((row) => row.skip !== null);
  // The master switch, shown but NOT required: #52's "off keeps every setting"
  // means an operator can legitimately set up which sends are in scope before
  // flipping it on. Blocking the write on it would force them to turn the
  // switch on first, which is the one order that risks a surprise email.
  const policy = mode === "enable" ? await reminderPolicy() : null;

  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-2xl font-semibold">{mode === null ? "Reminders" : VERB[mode]}</h1>

      {error !== null || mode === null ? (
        <div className="mt-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-slate-900">
          {error}
        </div>
      ) : (
        <>
          {/* #52's sentence, server-computed, in #51's shape so the two
              confirm screens read alike. The "already" and "skipped" clauses
              only render when there are any, so the ordinary case reads as a
              plain "3 sends selected: 3 will have reminders turned on." */}
          <p className="mt-2 text-slate-700">
            {rows.length} send{rows.length === 1 ? "" : "s"} selected: {willChange.length} will
            have reminders turned {mode === "enable" ? "on" : "off"}
            {already.length > 0
              ? `, ${already.length} already ${mode === "enable" ? "on" : "off"}`
              : ""}
            {skipped.length > 0 ? `, ${skipped.length} skipped (${skipBreakdown(rows)})` : ""}.
          </p>
          <p className="mt-1 text-sm text-slate-500">
            {resolved !== null && resolved.ok && resolved.mode === "matching"
              ? "Every send matching the filter, re-counted just now and unchanged since you selected it. "
              : "The rows you ticked. "}
            Nothing is written until you press the button below, and no email is sent by this
            screen or by that button.
          </p>

          {mode === "enable" ? (
            // The thing an operator has to know before they press it, and the
            // reason #52 made the confirm step an acceptance criterion: this
            // write is not what sends, but it is what makes the next tick
            // send.
            <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-medium">
                {policy?.enabled
                  ? "Reminders are on, so this takes effect on the next scheduler run."
                  : "Reminders are off install-wide, so this sends nothing yet."}
              </p>
              <p className="mt-1">
                {policy?.enabled
                  ? "A send whose first reminder day has already passed will be emailed within " +
                    "minutes. The stop rule is re-checked for every one of them at that moment, " +
                    "so anybody who has read or signed their agreement since you selected them " +
                    "gets nothing."
                  : "This records which sends are in scope. Nothing goes out until the master " +
                    "switch is on, and the stop rule is checked for each send at that point."}
              </p>
              <p className="mt-2">
                <Link href={REMINDERS_PANEL_PATH} className="underline">
                  The schedule and the master switch
                </Link>
              </p>
            </div>
          ) : (
            <div className="mt-6 rounded-lg border border-slate-300 bg-slate-50 p-4 text-sm text-slate-900">
              <p className="font-medium">Turning reminders off is not the same as stopping them.</p>
              <p className="mt-1">
                It means &ldquo;off for this send&rdquo;: no reminder that has not been sent is
                marked as spent, so turning them back on later resumes the schedule exactly where
                it was. Reminders already sent stay on each send&rsquo;s trail.
              </p>
            </div>
          )}

          {skipped.length > 0 ? (
            <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-medium">
                {skipped.length} of these will be skipped, and nothing will change for them.
              </p>
              <ul className="mt-2 space-y-1">
                {skipped.map((row) => (
                  <li key={row.send.id} title={row.skip?.title}>
                    <Link href={`/sends/${row.send.id}`} className="underline">
                      {row.send.email}
                    </Link>{" "}
                    — {row.skip?.label}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {willChange.length === 0 ? (
            <div className="mt-6 rounded-lg border border-slate-300 bg-slate-50 p-4 text-sm text-slate-900">
              Nothing would change for any of the selected sends, so there is nothing to confirm.
              {skipped.length > 0 ? " Each one’s reason is above." : ""}
            </div>
          ) : (
            <form action={toggleRemindersAction} className="mt-6">
              {/* The selection and the direction, carried as the action's own
                  fields. The action re-parses, re-resolves and re-plans all of
                  it: these are a request, not a result. */}
              <input type="hidden" name={REMINDER_MODE_PARAM} value={mode} />
              {fields.map(([name, value]) => (
                <input key={`${name}=${value}`} type="hidden" name={name} value={value} />
              ))}
              <button
                type="submit"
                className="rounded bg-slate-900 px-3 py-2 text-sm text-white"
                title="Writes the per-send reminder setting for the eligible rows above. Sends no email, and records nothing against any send's trail."
              >
                {VERB[mode]} for {willChange.length} send
                {willChange.length === 1 ? "" : "s"}
              </button>
              <p className="mt-2 text-xs text-slate-500">
                One update for the whole set. The eligibility rules above are re-read at that
                moment, so a send signed or replaced since this screen loaded is skipped rather
                than enabled.
              </p>
            </form>
          )}
        </>
      )}

      <p className="mt-8 text-sm">
        <Link href={backTo} className="text-blue-700">
          ← Back to the list
        </Link>
      </p>
    </main>
  );
}
