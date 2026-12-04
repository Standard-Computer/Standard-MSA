import Link from "next/link";

import { CopyButton } from "@/components/legal/CopyButton";
import { parseSendListQuery, sendListHref } from "@/lib/sends/filters";
import {
  parseSendSelection,
  resolveSendSelection,
  type SelectedSend,
} from "@/lib/sends/selection";
import { COPY_EMAILS_LIMIT } from "@/lib/sends/selectionForm";
import { requireOperator } from "@/lib/auth/page";

// "Copy emails" — the one real bulk action this card ships (SHA-5908 / GH
// #50 §2).
//
// #50: the selection bar's Actions menu arrives "with no real actions yet
// beyond 'Copy emails' (or a disabled placeholder)", because Send now is
// #51, reminders #52 and Snail Mail #54. So this screen is small on purpose.
// What it is NOT is a throwaway: it is the first consumer of
// `resolveSendSelection`, the gate those three issues will each come through,
// and it exercises the half of #50 that is actually hard — "selecting all
// that match must carry THE FILTER, and the server must re-evaluate it at
// action time and refuse if the count differs from what the operator
// confirmed".
//
// A GET, and a screen rather than a server action, for three reasons:
//   - it is a READ. Nothing here writes, so a POST would be a lie about what
//     the button does, and a redirect carrying 2000 addresses in `?msg=`
//     would not survive a URL anyway.
//   - the selection is then IN THE URL, so the refusal is reproducible: an
//     operator who hit the count-mismatch refusal can hand the link over and
//     it refuses again for the same stated reason.
//   - it works with JavaScript off, like the form that submits to it. The
//     Copy button is the only enhanced part, and the addresses are in a
//     <textarea> the operator can select by hand without it.
export const dynamic = "force-dynamic";

function toSearchParams(raw: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    // Unlike the list screen, a REPEATED parameter is the normal case here:
    // `?id=1&id=2&id=3` is what a page of checkboxes submits, so every value
    // is appended rather than the first one winning.
    if (typeof value === "string") params.append(key, value);
    else if (Array.isArray(value)) for (const one of value) params.append(key, one);
  }
  return params;
}

/** One address per line — the shape that pastes into a mail client's To field. */
function addressLines(sends: readonly SelectedSend[]): string {
  return [...new Set(sends.map((send) => send.email))].join("\n");
}

export default async function CopySelectedEmailsPage({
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
  // below, rather than returned from a `<Refusal>` sub-component. Same
  // reason as the /sends table markup (see the note at the top of
  // src/app/sends/page.tsx): the DB-backed screen tests walk the element
  // tree a server component returns and do not invoke function components,
  // so a refusal inside one would be invisible to them — and a test that
  // cannot see the refusal cannot tell it apart from a blank page.
  const parsed = parseSendSelection(params);
  const resolved = parsed.ok
    ? await resolveSendSelection(parsed.selection, COPY_EMAILS_LIMIT)
    : null;
  const error = !parsed.ok ? parsed.error : resolved !== null && !resolved.ok ? resolved.error : null;
  const selected = resolved !== null && resolved.ok ? resolved.sends : [];

  const addresses = addressLines(selected);
  const unique = addresses === "" ? 0 : addresses.split("\n").length;
  const skipped = selected.filter((send) => send.skip !== null);

  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-2xl font-semibold">Copy emails</h1>

      {error !== null ? (
        <div className="mt-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-slate-900">
          {error}
        </div>
      ) : (
        <>
          <p className="mt-2 text-slate-700">
            {selected.length} selected send{selected.length === 1 ? "" : "s"}
            {resolved !== null && resolved.ok && resolved.mode === "matching"
              ? " — every send matching the filter, re-counted just now and unchanged since you selected it"
              : " — the rows you ticked"}
            . {unique} unique address{unique === 1 ? "" : "es"}.
          </p>

          <div className="mt-6 flex items-center gap-3">
            <CopyButton
              text={addresses}
              label={`Copy ${unique} address${unique === 1 ? "" : "es"}`}
            />
            <span className="text-xs text-slate-700">One per line.</span>
          </div>
          <label className="mt-2 block">
            <span className="sr-only">Selected email addresses, one per line</span>
            <textarea
              readOnly
              rows={Math.min(20, Math.max(3, unique))}
              value={addresses}
              className="w-full rounded border border-slate-300 p-2 font-mono text-xs text-slate-900"
            />
          </label>

          {/* The skip rules, carried through from the row chips. Copying an
              address is harmless for these rows — which is why they are
              listed rather than dropped — but the SENDING actions (#51, #52,
              #54) will skip them, and an operator pasting this list into a
              mail client is about to do by hand what those actions refuse to
              do. */}
          {skipped.length > 0 ? (
            <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-medium">
                {skipped.length} of these would be skipped by a bulk send.
              </p>
              <ul className="mt-2 space-y-1">
                {skipped.map((send) => (
                  <li key={send.id}>
                    <Link href={`/sends/${send.id}`} className="underline">
                      {send.email}
                    </Link>{" "}
                    — {send.skip?.label}
                  </li>
                ))}
              </ul>
              <p className="mt-2">
                Their addresses are in the list above all the same: copying one sends nothing.
              </p>
            </div>
          ) : null}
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
