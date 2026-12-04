import Link from "next/link";

import { getEmailConfig } from "@/lib/email/config";
import { parseSendListQuery, sendListHref, sendListParams } from "@/lib/sends/filters";
import {
  planSendNow,
  summariseSendNowSkips,
  type SendNowRow,
} from "@/lib/sends/sendNow";
import {
  BULK_SKIP_CODE_NAME,
  parseSendSelection,
  resolveSendSelection,
  type SendSelection,
} from "@/lib/sends/selection";
import {
  SELECT_ALL_MATCHING_PARAM,
  SELECTED_ID_PARAM,
  SEND_NOW_LIMIT,
} from "@/lib/sends/selectionForm";
import { requireOperator } from "@/lib/auth/page";
import { sendNowAction } from "../actions";

// The confirm step of bulk "Send now" (SHA-5945 / GH #51 §1).
//
// GH #51: "Pre-flight confirm dialog (server-computed, not trusted from the
// client): 'Send to 37 recipients: 37 will be sent, 2 skipped (already sent:
// 1, superseded: 1)'. List the skipped rows with reasons. Nothing is sent
// until the operator confirms."
//
// A GET SCREEN rather than a dialog, mirroring /sends/emails, and the three
// reasons at the top of that file all hold here:
//   - it is a READ. This page performs no write at all; the only thing that
//     sends is the form it renders, which posts `sendNowAction`.
//   - the selection is then IN THE URL, so a refusal is reproducible: an
//     operator who hit the count-mismatch refusal can hand the link over and
//     it refuses again, for the same stated reason, having done nothing.
//   - it works with JavaScript off. It is reached by a second submit button
//     on the list's existing selection form (`formAction={SEND_NOW_PATH}`),
//     so one form, two destinations, no client code on the path that sends.
//
// A dialog would also have had to be client-side, and then the counts would
// be computed where they can be edited. Everything on this screen is resolved
// on the server from the selection, and the action re-resolves all of it
// again before mailing anything.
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
 * back out. Two reasons: the action then receives exactly the vocabulary
 * `parseSendSelection` reads and nothing else, and a selection that parsed
 * one way on this screen cannot be re-serialised into something that parses
 * differently in the action.
 *
 * `page` is dropped, as it is on the list form: a selection spans every page
 * of its filter by definition.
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

/** "already sent: 1, superseded: 1" — #51's breakdown, in the list's order. */
function skipBreakdown(rows: readonly SendNowRow[]): string {
  return summariseSendNowSkips(rows)
    .map(({ code, count }) => `${BULK_SKIP_CODE_NAME[code]}: ${count}`)
    .join(", ");
}

export default async function SendNowConfirmPage({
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

  // Both refusals — an unreadable selection and a filter whose count has
  // moved — are resolved to one `error` string and rendered by the tree
  // below rather than returned from a sub-component, for the reason the
  // /sends/emails screen gives: the DB-backed screen tests walk the element
  // tree a server component returns and do not invoke function components,
  // so a refusal inside one would be invisible to them.
  const parsed = parseSendSelection(params);
  const resolved = parsed.ok ? await resolveSendSelection(parsed.selection, SEND_NOW_LIMIT) : null;
  const error = !parsed.ok ? parsed.error : resolved !== null && !resolved.ok ? resolved.error : null;
  const rows = resolved !== null && resolved.ok ? await planSendNow(resolved.sends) : [];

  // Resolved here rather than inside the form below so there is no branch
  // for "the form rendered without a selection": `error !== null` whenever
  // the parse failed, and that arm renders no form at all.
  const fields = parsed.ok ? selectionFields(parsed.selection) : [];
  const eligible = rows.filter((row) => row.skip === null);
  const skipped = rows.filter((row) => row.skip !== null);
  // Re-checked HERE and not only in the action, because an unconfigured
  // instance must see the reason instead of a button that would manufacture
  // a failure per recipient (#51: "show the reason and disable the action
  // instead of creating failures"). The action checks it again: a missing
  // button is not a gate.
  const email = await getEmailConfig();

  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-2xl font-semibold">Send now</h1>

      {error !== null ? (
        <div className="mt-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-slate-900">
          {error}
        </div>
      ) : (
        <>
          {/* #51's sentence, server-computed. The skipped half is only
              rendered when there is one, so the ordinary case reads as a
              plain "Send to 37 recipients: 37 will be sent." */}
          <p className="mt-2 text-slate-700">
            Send to {rows.length} recipient{rows.length === 1 ? "" : "s"}: {eligible.length} will
            be sent
            {skipped.length > 0 ? `, ${skipped.length} skipped (${skipBreakdown(rows)})` : ""}.
          </p>
          <p className="mt-1 text-sm text-slate-500">
            {resolved !== null && resolved.ok && resolved.mode === "matching"
              ? "Every send matching the filter, re-counted just now and unchanged since you selected it. "
              : "The rows you ticked. "}
            Each recipient gets their own unique link, and nothing is sent until you press the
            button below. The rules below are re-checked for every send at the moment it is
            mailed, so a send another tab has just mailed is skipped rather than mailed twice.
          </p>

          {skipped.length > 0 ? (
            <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-medium">
                {skipped.length} of these will be skipped, and nothing will be mailed to them.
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

          {!email.configured ? (
            // The reason, and NO submit button: #51's "if getEmailConfig() is
            // not configured, show the reason and disable the action instead
            // of creating failures".
            <div className="mt-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-slate-900">
              <p className="font-medium">Email is not configured, so nothing can be sent.</p>
              <p className="mt-1">{email.reason}</p>
              <p className="mt-2">
                <Link href="/settings/email" className="text-blue-700">
                  Settings → Email
                </Link>
              </p>
            </div>
          ) : eligible.length === 0 ? (
            <div className="mt-6 rounded-lg border border-slate-300 bg-slate-50 p-4 text-sm text-slate-900">
              None of the selected sends can be mailed, so there is nothing to confirm. Each
              one&apos;s reason is above.
            </div>
          ) : (
            <form action={sendNowAction} className="mt-6">
              {/* The selection, carried as the action's own fields. The
                  action re-parses and re-resolves it: these are a request,
                  not a result. */}
              {fields.map(([name, value]) => (
                <input key={`${name}=${value}`} type="hidden" name={name} value={value} />
              ))}
              <button
                type="submit"
                className="rounded bg-slate-900 px-3 py-2 text-sm text-white"
                title="Mails each eligible recipient their own unique link, one at a time. This is the only button on this screen that sends anything."
              >
                Send to {eligible.length} recipient{eligible.length === 1 ? "" : "s"} now
              </button>
              <p className="mt-2 text-xs text-slate-500">
                Sent one at a time. A recipient whose delivery fails does not stop the rest — the
                list&apos;s Delivery column shows each failure with its reason.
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
