import Link from "next/link";
import { redirect } from "next/navigation";

import { parseSendListQuery, sendListHref } from "@/lib/sends/filters";
import { parseSendSelection, resolveSendSelection } from "@/lib/sends/selection";
import { PREVIEW_ONE_LIMIT } from "@/lib/sends/selectionForm";
import { requireOperator } from "@/lib/auth/page";

// "Preview / send a test" from the selection bar (SHA-5959 / GH #51 §2).
//
// #51 asks for a route to the preview screen "from the selection bar when
// exactly one row is selected". The preview itself is `/sends/{id}/preview`
// (SHA-5908 / GH #50 §4) and takes its id in the PATH; the selection bar is a
// GET form that submits `?id=…`. This page is the one-line bridge: resolve the
// selection through the same parser and the same gate every other bulk action
// uses, and redirect to that send's preview.
//
// WHY A PAGE, not a client-side disable-unless-one-ticked: the same three
// reasons /sends/emails and /sends/send-now give.
//   - it is a READ, and a redirect. Nothing here sends, writes or records.
//   - the selection is then IN THE URL, so a refusal is reproducible: the
//     link can be handed over and it refuses again, for the same reason.
//   - it works with JavaScript off, which is the grain of this whole screen.
// A client-side guard would additionally have been a guard a hand-made GET
// walks straight past, so the "exactly one" rule has to be re-asked here
// whatever the bar does.
export const dynamic = "force-dynamic";

function toSearchParams(raw: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    // `?id=1&id=2` is the normal case — a page of checkboxes — so every value
    // is appended rather than the first one winning.
    if (typeof value === "string") params.append(key, value);
    else if (Array.isArray(value)) for (const one of value) params.append(key, one);
  }
  return params;
}

export default async function PreviewOnePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  await requireOperator("/sends");
  const params = toSearchParams(raw);
  const backTo = sendListHref(parseSendListQuery(params));

  const parsed = parseSendSelection(params);
  const resolved = parsed.ok
    ? await resolveSendSelection(parsed.selection, PREVIEW_ONE_LIMIT)
    : null;

  // Resolved to ONE string and rendered by the tree below rather than
  // returned from a sub-component, for the reason /sends/emails gives: the
  // DB-backed screen tests walk the element tree a server component returns
  // and do not invoke function components, so a refusal inside one would be
  // invisible to them.
  let error: string | null = null;
  if (!parsed.ok) error = parsed.error;
  else if (resolved !== null && !resolved.ok) error = resolved.error;
  else if (resolved !== null && resolved.ok && resolved.sends.length !== 1) {
    error =
      `Preview acts on one send at a time, and ${resolved.sends.length} are selected. A ` +
      "preview is one recipient's own copy of the agreement, so pick exactly one row and " +
      "try again. Nothing has been done.";
  }

  // The happy path is a redirect, which throws — so it is last, after every
  // refusal has had its chance to be the answer.
  if (error === null && resolved !== null && resolved.ok) {
    redirect(`/sends/${resolved.sends[0].id}/preview`);
  }

  return (
    <main className="mx-auto max-w-2xl px-6 py-16">
      <h1 className="text-2xl font-semibold">Preview</h1>
      <div className="mt-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-slate-900">
        {error}
      </div>
      <p className="mt-8 text-sm">
        <Link href={backTo} className="text-blue-700">
          ← Back to the list
        </Link>
      </p>
    </main>
  );
}
