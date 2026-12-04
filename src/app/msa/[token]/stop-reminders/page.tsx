import Link from "next/link";
import { notFound } from "next/navigation";

import { embedCss } from "@/lib/legal/embedDocument";
import { legalSettings } from "@/lib/legal/settings";
import { sendByToken } from "@/lib/sends/sends";
import { isSendTokenShape } from "@/lib/sends/tokens";
import { stopRemindersAction } from "./actions";

// "Stop these reminders" (SHA-5898 / GH #52 Part B) — the CONFIRMATION only.
//
// THIS GET WRITES NOTHING, and that is the single most important fact about
// this file. Part A ruled it with the URL, because by the time Part B exists
// the link is already in composed email: mail scanners, link previewers and
// corporate security gateways fetch every URL in a message, so a GET that
// turned reminders off would do it for recipients who never clicked — and
// the operator would see an opt-out that never happened. The write is the
// Server Action POST in ./actions.ts, driven by the button below.
//
// Same stylesheet and the same pinned-light palette as the agreement page
// next door, so a recipient who clicks through from a reminder does not land
// somewhere that looks like a different company's website.
export const dynamic = "force-dynamic";

export default async function StopRemindersPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ stopped?: string }>;
}) {
  const { token } = await params;
  const { stopped } = await searchParams;
  if (!isSendTokenShape(token)) notFound();

  const send = await sendByToken(token);
  if (!send) notFound();

  const settings = await legalSettings();
  const title = send.documentVersion.document.title;
  // Read AFTER the action's redirect, so the page reflects the write rather
  // than the query string claiming it. `?stopped=1` only decides the wording
  // of the confirmation, never whether reminders are off.
  const remindersOn = send.reminderEnabledAt !== null;

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <style dangerouslySetInnerHTML={{ __html: embedCss(settings.accentColor, { palette: "light" }) }} />

      <h1 className="text-2xl font-bold">Reminders about your {title}</h1>

      {remindersOn ? (
        <>
          <p className="mt-4 text-sm text-slate-700">
            We have been sending you occasional reminders that your {title} is waiting for
            review. You can stop them below — nothing else changes, your copy of the
            agreement stays available, and you can still read and sign it whenever you like.
          </p>
          <form action={stopRemindersAction} className="mt-6">
            <input type="hidden" name="token" value={send.token} />
            <button
              type="submit"
              className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
            >
              Stop sending me reminders about this
            </button>
          </form>
          <p className="mt-3 text-xs text-slate-500">
            This applies to this agreement only.
          </p>
        </>
      ) : (
        <div className="mt-4 rounded-lg border border-green-300 bg-green-50 p-4 text-sm text-green-900">
          <p className="font-medium">
            {stopped === "1"
              ? "Done — we will not send you any more reminders about this."
              : "Reminders about this agreement are already off."}
          </p>
          <p className="mt-1">
            Your copy of the {title} is unaffected and you can still read and sign it.
          </p>
        </div>
      )}

      <p className="mt-8 border-t border-slate-200 pt-4 text-sm">
        <Link href={`/msa/${send.token}`} className="font-medium underline">
          Back to your {title}
        </Link>
      </p>
      <p className="mt-4 text-xs text-slate-500">
        This link is unique to you. Please do not forward it.
      </p>
    </main>
  );
}
