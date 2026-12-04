import Link from "next/link";

import { CopyButton } from "@/components/legal/CopyButton";
import { parseSendListScope } from "@/lib/sends/filters";
import { noSendListHref } from "@/lib/sends/noSend";
import {
  parseNoSendSelection,
  resolveNoSendSelection,
  type SelectedNoSendRecipient,
} from "@/lib/sends/selection";
import { COPY_EMAILS_LIMIT } from "@/lib/sends/selectionForm";
import { requireOperator } from "@/lib/auth/page";

// "Copy emails" over the "No send yet" list (SHA-5933 / GH #50 §6).
//
// The twin of src/app/sends/emails/page.tsx, and its own route rather than a
// `subject=` branch on that one for the reason COPY_NO_SEND_EMAILS_PATH gives:
// the two selections are over different tables, so `id=7` means send 7 on one
// and recipient 7 on the other, and one screen reading both would have to
// decide which from a parameter it is also parsing ids out of.
//
// Like its twin, this is deliberately a small action standing on a large gate.
// #51 hangs bulk "Send now" over this subject — creating an agreement on the
// in-force MSA for every selected contact — and that gate has to exist, and be
// exercised, before the action does. What this screen proves today is that
// `resolveNoSendSelection` re-evaluates "all that match" and refuses when the
// number has moved, in both directions, having done nothing.
//
// A GET and a screen rather than a server action, for its twin's three
// reasons: it is a read, the selection is then in the URL so a refusal is
// reproducible, and it works with JavaScript off.
export const dynamic = "force-dynamic";

function toSearchParams(raw: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    // A REPEATED parameter is the normal case here: `?id=1&id=2&id=3` is what
    // a page of checkboxes submits, so every value is appended.
    if (typeof value === "string") params.append(key, value);
    else if (Array.isArray(value)) for (const one of value) params.append(key, one);
  }
  return params;
}

/** One address per line — the shape that pastes into a mail client's To field. */
function addressLines(recipients: readonly SelectedNoSendRecipient[]): string {
  return [...new Set(recipients.map((r) => r.email))].join("\n");
}

export default async function CopyNoSendEmailsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  await requireOperator("/sends");
  const params = toSearchParams(raw);
  // Back to the subject and the search the selection was made under, through
  // the list's own parser, so a malformed query lands on the list rather than
  // on a 500.
  const backTo = noSendListHref(parseSendListScope(params));

  // Both refusals are resolved to one `error` string and rendered by the tree
  // below rather than returned from a `<Refusal>` sub-component — the same
  // reason as the /sends table markup: the DB-backed screen tests walk the
  // element tree a server component returns and do not invoke function
  // components, and a test that cannot see the refusal cannot tell it apart
  // from a blank page.
  const parsed = parseNoSendSelection(params);
  const resolved = parsed.ok
    ? await resolveNoSendSelection(parsed.selection, COPY_EMAILS_LIMIT)
    : null;
  const error = !parsed.ok
    ? parsed.error
    : resolved !== null && !resolved.ok
      ? resolved.error
      : null;
  const selected = resolved !== null && resolved.ok ? resolved.recipients : [];

  const addresses = addressLines(selected);
  const unique = addresses === "" ? 0 : addresses.split("\n").length;
  const skipped = selected.filter((r) => r.skip !== null);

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
            {selected.length} selected contact{selected.length === 1 ? "" : "s"} with no send
            {resolved !== null && resolved.ok && resolved.mode === "matching"
              ? " — every contact matching the search, re-counted just now and unchanged since you selected it"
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

          {/* The one skip rule this subject has, carried through from the
              resolver. A contact who gained a send between the list render
              and this submit is no longer a contact with no send: copying
              their address is harmless, which is why they are listed, but
              #51's "Send now" will skip them rather than leave one customer
              holding two outstanding agreements. */}
          {skipped.length > 0 ? (
            <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
              <p className="font-medium">
                {skipped.length} of these already have a send, created since this list was
                loaded.
              </p>
              <ul className="mt-2 space-y-1">
                {skipped.map((r) => (
                  <li key={r.id}>
                    {r.email} — {r.skip?.label}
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
