import Link from "next/link";
import { notFound } from "next/navigation";

import { activeConflict } from "@/lib/legal/authoring";
import { embedCss } from "@/lib/legal/embedDocument";
import { legalSettings } from "@/lib/legal/settings";
import { renderSendDocument } from "@/lib/sends/render";
import { sendById } from "@/lib/sends/sends";
import { isVoidedLink, supersededLinkMessage } from "@/lib/sends/superseded";
import { requireOperator } from "@/lib/auth/page";

// The operator's read-only preview of one recipient's copy (SHA-5908 / GH #50
// §4).
//
// Sean: "There should be a preview send." #50 splits that in two: the email
// TEST SEND is #51, and this is the other half — "a 'Preview' link per row
// that opens the recipient's rendered copy read-only (operator-gated, no
// events recorded, no accept panel)".
//
// ── Why this is a separate screen and not a link to /msa/[token] ───────────
//
// Because loading the recipient's own URL is itself evidence. That page
// mounts <AcceptPanel>, whose read timer POSTs to /api/sends/view, which
// appends a `viewed` event (src/app/api/sends/view/route.ts). An operator
// checking what went out would therefore write read-time into the
// recipient's acceptance trail — and `viewed` is also what the "Not clicked"
// filter counts as a click, so a preview would quietly move the send out of
// the chip the operator was looking at it under.
//
// ── What "no events recorded" is held to here ─────────────────────────────
//
// This file performs NO WRITE AT ALL. Three things are deliberately absent,
// and each is present on a neighbouring screen:
//   - no <AcceptPanel>, so no read timer and no `viewed` ping
//   - no projectDeliverySignals(), which /sends/[id] does run on every
//     render — it is idempotent, but it APPENDS projected events, and a
//     preview that moved a send from "Not opened" to "Opened" would be
//     recording something
//   - no appendSendEvent, no accept and no decline path
// tests/sends/preview-db.test.ts renders this page and asserts the send's
// event count and status are byte-for-byte unchanged, which is the only form
// of that claim worth having.
export const dynamic = "force-dynamic";

export default async function SendPreviewPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // Before the id is parsed, like /sends/[id]: this renders the agreement
  // body for one named recipient, and a 404-vs-200 difference on a
  // sequential integer is itself an enumeration oracle (SHA-3047).
  await requireOperator(`/sends/${id}/preview`);
  const sendId = Number(id);
  if (!Number.isInteger(sendId) || sendId <= 0) notFound();

  const send = await sendById(sendId);
  if (!send) notFound();

  const [rendered, settings] = await Promise.all([
    // The SAME renderer the recipient's page uses, over the SAME frozen
    // `mergedVarsJson`, so this is the copy that was sent and not a fresh
    // merge of whatever the recipient record holds today.
    renderSendDocument(send),
    legalSettings(),
  ]);
  const voided = isVoidedLink(send);
  const inForce = voided ? await activeConflict(send.documentVersion.document) : null;

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <p className="text-sm">
        <Link href="/sends" className="text-blue-700">
          ← All sends
        </Link>
        <span className="text-slate-400"> · </span>
        <Link href={`/sends/${send.id}`} className="text-blue-700">
          This send&rsquo;s trail and evidence
        </Link>
      </p>

      {/* What this screen is, said before the agreement text so an operator
          cannot mistake it for the recipient's own link. */}
      <div className="mt-4 rounded-lg border border-blue-300 bg-blue-50 p-4 text-sm text-blue-900">
        <p className="font-medium">
          Operator preview of {send.recipient.email}&rsquo;s copy — read-only.
        </p>
        <p className="mt-1">
          This is what that recipient sees at their own link, rendered from the variables
          frozen onto this send. Nothing on this page is recorded against the send: no open,
          no read time, no acceptance. The recipient is not notified, and there is no accept
          or decline button here even when their own page has one. To email them, use
          Re-send on the send&rsquo;s own page.
        </p>
      </div>

      {/* The same sm-l-* stylesheet the recipient's page, the public /legal
          pages and the embed use, so a preview looks like the thing it is
          previewing rather than like an operator screen.

          PINNED LIGHT (SHA-5892 / GH #49), for the same reason and in the same
          form as the recipient's own page: this is not the embed frame, it sits
          on the root layout's `bg-white` body, and in the auto form an operator
          whose OS is in dark mode read the dark palette's #e2e8f0 on that white
          surface — 1.23:1 — on the one screen whose entire purpose is reading
          the agreement text. Pinning also keeps the promise this screen makes
          one line above: a preview of what the recipient sees, which is itself
          pinned light, not a preview tinted by the operator's OS. */}
      <style
        dangerouslySetInnerHTML={{ __html: embedCss(settings.accentColor, { palette: "light" }) }}
      />

      <h1 className="mt-6 text-2xl font-bold">{rendered.title}</h1>
      <p className="mt-1 text-sm text-slate-500">
        v{rendered.version} · prepared for{" "}
        {send.recipient.fullName ?? send.recipient.companyName ?? send.recipient.email}
      </p>

      {/* The recipient's state, as THEY would be told it — the notices their
          page shows above the text. Shown because "what does this link do
          right now" is half of what an operator opens a preview to check,
          and a preview that looked live for a dead link would answer it
          wrongly. */}
      {send.acceptance !== null ? (
        <div className="mt-4 rounded-lg border border-green-300 bg-green-50 p-4 text-sm text-green-900">
          <p className="font-medium">
            Accepted on{" "}
            {send.acceptance.acceptedAt.toISOString().replace("T", " ").slice(0, 19)} UTC
            {send.acceptance.acceptorName ? ` by ${send.acceptance.acceptorName}` : ""}.
          </p>
          <p className="mt-1">Their page shows this notice and no accept panel.</p>
        </div>
      ) : null}

      {voided ? (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-medium">{supersededLinkMessage(send, inForce)}</p>
          <p className="mt-1">
            Their link no longer offers a signing page — it shows this notice and the text
            below, for reference only.
          </p>
        </div>
      ) : null}

      <div dangerouslySetInnerHTML={{ __html: rendered.html }} />

      <p className="mt-10 border-t border-slate-200 pt-4 text-xs text-slate-700">
        Operator preview · no accept panel, and nothing on this page was recorded.
      </p>
    </main>
  );
}
