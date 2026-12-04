import Link from "next/link";
import { notFound } from "next/navigation";

import { prisma } from "@/lib/db";
import { getEmailConfig } from "@/lib/email/config";
import { activeConflict } from "@/lib/legal/authoring";
import { embedCss } from "@/lib/legal/embedDocument";
import { legalSettings } from "@/lib/legal/settings";
import { renderSendDocument } from "@/lib/sends/render";
import { sendById } from "@/lib/sends/sends";
import { isVoidedLink, supersededLinkMessage } from "@/lib/sends/superseded";
import {
  TEST_SEND_HOURLY_LIMIT,
  countTestSendsInWindow,
  draftMsaTestSend,
  testSendLimitRefusal,
} from "@/lib/sends/testSend";
import { requireOperator } from "@/lib/auth/page";
import { testSendAction } from "../../actions";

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
//
// ── The test send lives here too (SHA-5959 / GH #51 §2) ───────────────────
//
// Sean: "There should be a preview send. With option to put your email in for
// testing." This screen is where that option belongs — it is already the
// answer to "what will this recipient get", and #51's test send is the same
// question asked of a mail client instead of a browser.
//
// What it adds is still read-only on render: the composed message below is
// built by `draftMsaTestSend`, which calls the SAME `composeMsaEmail` the real
// dispatch calls and then rewrites the live link out of it. No row is
// written, and the only thing that mails anything on this screen is the form,
// which posts `testSendAction`.
//
// The one security rule is enforced in src/lib/sends/testSend.ts, not here:
// the message shown on this page and the message mailed are the SAME composed
// object, so a link an operator can read off this screen is the link the test
// email carries. That is deliberate — it is what lets the acceptance evidence
// for this card quote the link instead of trusting it.
export const dynamic = "force-dynamic";

export default async function SendPreviewPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  /** The `?ok=&msg=` the lane's actions redirect with. */
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const query = await searchParams;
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

  // ── The test send's inputs, all reads ───────────────────────────────────
  //
  // `email.configured` decides whether the form renders a button at all
  // (#51 §2.10: "show the reason and disable the control"), and when it is
  // configured its `baseUrl` is the one both URLs in the test message are
  // built from — the same base `dispatchSend` uses for the live link.
  const [email, identity, testsThisHour] = await Promise.all([
    getEmailConfig(),
    prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } }),
    countTestSendsInWindow(),
  ]);
  const composed = email.configured
    ? await draftMsaTestSend({
        send,
        mspName: identity?.name ?? null,
        baseUrl: email.config.baseUrl,
      })
    : null;
  // The limit is shown BEFORE the operator spends a send on finding out, but
  // it is re-counted inside the action — a number on a rendered page is a
  // memory of a moment, not a gate.
  const limited = testSendLimitRefusal(testsThisHour);
  // #51 §2.6: PREFILL from the MSP notification address, which is not the
  // same as defaulting to it. The action refuses an empty field rather than
  // falling back here, so clearing the box means "not that one".
  const prefill = identity?.email ?? "";
  const resultMessage = typeof query.msg === "string" ? query.msg : null;
  const resultOk = query.ok === "1";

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

      {/* ── Send a test to me (SHA-5959 / GH #51 §2) ─────────────────────────
          The result of the last test, carried as the lane's `?ok=&msg=`. */}
      {resultMessage !== null ? (
        <div
          className={`mt-4 rounded-lg border p-4 text-sm ${
            resultOk
              ? "border-green-300 bg-green-50 text-green-900"
              : "border-red-300 bg-red-50 text-slate-900"
          }`}
        >
          {resultMessage}
        </div>
      ) : null}

      <div className="mt-4 rounded-lg border border-slate-300 bg-slate-50 p-4 text-sm text-slate-900">
        <h2 className="font-medium">Send a test to this address</h2>
        <p className="mt-1">
          Mails you the message {send.recipient.email} would get, with{" "}
          <strong>[TEST]</strong> on the subject and a banner saying nothing was sent to
          them. {send.recipient.email} is not emailed, and nothing is recorded against this
          send.
        </p>
        {/* The security rule, said on the screen as well as in the email,
            because this is where an operator decides whether the test is
            worth trusting. */}
        <p className="mt-1">
          The link inside the test is <strong>not</strong> their signing link — it points
          back at this preview, which only opens for a signed-in operator and has no accept
          or decline button. Nobody holding the test email can sign for them.
        </p>

        {!email.configured ? (
          // #51 §2.10: the reason, and NO submit button. The action re-checks
          // this; a missing button is not a gate.
          <div className="mt-3 rounded border border-red-300 bg-red-50 p-3">
            <p className="font-medium">Email is not configured, so no test can be sent.</p>
            <p className="mt-1">{email.reason}</p>
            <p className="mt-2">
              <Link href="/settings/email" className="text-blue-700">
                Settings → Email
              </Link>
            </p>
          </div>
        ) : limited !== null ? (
          <div className="mt-3 rounded border border-amber-300 bg-amber-50 p-3">{limited}</div>
        ) : composed !== null && !composed.ok ? (
          // The composer refused — the token survived the rewrite. Rendering
          // the reason rather than a form is the point: there is nothing an
          // operator can do about it, and offering the button would mail it.
          <div className="mt-3 rounded border border-red-300 bg-red-50 p-3">{composed.error}</div>
        ) : (
          <form action={testSendAction} className="mt-3 flex flex-wrap items-end gap-2">
            <input type="hidden" name="sendId" value={send.id} />
            <label className="flex flex-col gap-1">
              <span className="text-xs text-slate-700">Your email address</span>
              <input
                type="email"
                name="testTo"
                defaultValue={prefill}
                placeholder="you@example.com"
                className="w-72 rounded border border-slate-300 px-2 py-1"
              />
            </label>
            <button
              type="submit"
              className="rounded bg-slate-900 px-3 py-1.5 text-white"
              title="Mails this one message to the address in the box. Sends nothing to the recipient and records nothing against this send."
            >
              Send test
            </button>
            <p className="w-full text-xs text-slate-700">
              Only the address typed here is used — clearing the box is refused rather than
              falling back to a stored address. At most {TEST_SEND_HOURLY_LIMIT} test emails
              per hour on this instance ({testsThisHour} used so far).
            </p>
          </form>
        )}

        {/* The message itself, from the real composer. #51 §2.7 asks for the
            `[TEST]` subject and the banner line "from composeMsaEmail's real
            output, so the operator sees the real email, not a mock of it" —
            so this is the very object the action mails, link rewrite and all,
            rather than a sample of what it would look like. */}
        {composed !== null && composed.ok ? (
          <details className="mt-3">
            <summary className="cursor-pointer text-blue-700">
              What the test email says
            </summary>
            <p className="mt-2 text-xs text-slate-700">
              Subject: <code>{composed.message.subject}</code>
            </p>
            <pre className="mt-1 max-h-80 overflow-auto whitespace-pre-wrap rounded border border-slate-300 bg-white p-3 text-xs">
              {composed.message.text}
            </pre>
          </details>
        ) : null}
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
