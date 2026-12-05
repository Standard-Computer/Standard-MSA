import Link from "next/link";
import { notFound } from "next/navigation";

import { CopyButton } from "@/components/legal/CopyButton";
import { getEmailConfig } from "@/lib/email/config";
import { firstDeclineOf } from "@/lib/sends/evidence";
import {
  FUNNEL_LABEL,
  FUNNEL_STAGES,
  REMINDED_LABEL,
  funnelFor,
  readSeconds,
  reminderCountFor,
  sendStatusLabel,
  summarizeEventMeta,
} from "@/lib/sends/lifecycle";
import { outboundsForSend, projectDeliverySignals } from "@/lib/sends/projection";
import { renderSendDocument } from "@/lib/sends/render";
import { sendById } from "@/lib/sends/sends";
import { sendUrl } from "@/lib/sends/tokens";
import { LETTER_UNKNOWN_STATUS } from "@/lib/snailmail/letterStatus";
import { stannpTemplateMappings } from "@/lib/snailmail/settings";
import { requireOperator } from "@/lib/auth/page";
import { resendAction } from "../actions";

// Operator screen: one recipient's whole lifecycle (SHA-2959) — the funnel,
// the timestamped trail with IP and user agent, the delivery log behind it,
// and the acceptance evidence.
export const dynamic = "force-dynamic";

/** `viewed` pings are collapsed: a 10-minute read is 40 rows of noise, and
 *  the raw events stay in the evidence blob either way. */
const COLLAPSED = "viewed";

export default async function SendDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ok?: string; msg?: string }>;
}) {
  const { id } = await params;
  const { ok, msg } = await searchParams;
  // Before the id is even parsed: this page renders the accept token, and a
  // 404-vs-200 difference on a sequential integer is itself an enumeration
  // oracle (SHA-3047).
  await requireOperator(`/sends/${id}`);
  const sendId = Number(id);
  if (!Number.isInteger(sendId) || sendId <= 0) notFound();

  const initial = await sendById(sendId);
  if (!initial) notFound();

  // Idempotent: pulls any email signals that arrived since the last load into
  // the send's own trail. Safe to run on every render by design.
  await projectDeliverySignals(initial);
  const send = (await sendById(sendId)) ?? initial;

  const [emailState, outbounds, rendered, templateMappings] = await Promise.all([
    getEmailConfig(),
    outboundsForSend(send),
    renderSendDocument(send),
    // For naming each letter's template (SHA-6073 / GH #54 § 3). The mapping
    // can have moved since a letter was posted, so a letter's template is
    // named by the mapping only when the ids still agree.
    stannpTemplateMappings(),
  ]);

  const url = sendUrl(
    emailState.configured ? emailState.config.baseUrl : process.env.APP_BASE_URL || "http://localhost:3000",
    send.token,
  );
  const funnel = funnelFor([send]);
  const reminderCount = reminderCountFor(send);
  const seconds = readSeconds(send.events);
  const viewPings = send.events.filter((e) => e.type === COLLAPSED);
  const trail = send.events.filter((e) => e.type !== COLLAPSED);
  // The same first-decline rule the evidence builders use, from the same
  // helper, so this screen cannot disagree with the PDF it links to.
  const declined = firstDeclineOf(send);
  const hasEvidence = send.acceptance !== null || declined !== null;

  return (
    <main className="mx-auto max-w-4xl px-6 py-16">
      <p className="text-sm">
        <Link href="/sends" className="text-blue-700">
          ← All sends
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold">{send.recipient.email}</h1>
      <p className="mt-1 text-slate-600">
        {rendered.title} v{rendered.version} · status{" "}
        <strong className="text-slate-900">{sendStatusLabel(send.status)}</strong>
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

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Unique link</h2>
        <p className="mt-1 text-sm text-slate-600">
          Unguessable and specific to this recipient — anyone holding it can accept this
          agreement, so treat it like a password.
        </p>
        <div className="mt-2 flex items-center gap-3">
          <code className="flex-1 truncate rounded bg-slate-100 p-2 text-xs">{url}</code>
          <CopyButton text={url} label="Copy link" />
        </div>
        <form action={resendAction} className="mt-3">
          <input type="hidden" name="sendId" value={send.id} />
          <button type="submit" className="rounded border border-slate-300 px-3 py-1.5 text-sm">
            Re-send this link
          </button>
        </form>
      </section>

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Funnel</h2>
        <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-sm">
          {FUNNEL_STAGES.map((stage) => (
            <div key={stage} className="flex gap-1.5">
              <dt className="text-slate-500">{FUNNEL_LABEL[stage]}</dt>
              <dd className={funnel[stage] > 0 ? "font-medium text-green-700" : "text-slate-400"}>
                {funnel[stage] > 0 ? "yes" : "no"}
              </dd>
            </div>
          ))}
          {/* #52's separate Reminded figure. The rungs beside it are yes/no
              because a recipient either reached a stage or did not; a nag can
              happen repeatedly, so this one is the COUNT — "how many times
              have we chased this person", which is the question an operator
              asks before chasing them again. Never a rung: see the Reminded
              block in @/lib/sends/lifecycle. */}
          <div
            className="flex gap-1.5 border-l border-slate-200 pl-6"
            title="How many reminders this install has sent for this agreement. Counted apart from the stages: a reminder is not a step the recipient took, and never counts as Sent. Each one is listed in the trail below."
          >
            <dt className="text-slate-500">{REMINDED_LABEL}</dt>
            <dd className={reminderCount > 0 ? "font-medium text-green-700" : "text-slate-400"}>
              {reminderCount}
            </dd>
          </div>
        </dl>
        <p className="mt-2 text-sm text-slate-600">
          Read time {seconds}s across {viewPings.length} ping
          {viewPings.length === 1 ? "" : "s"}.
        </p>
      </section>

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Captured details</h2>
        <dl className="mt-2 grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-slate-500">Full name</dt>
          <dd>{send.recipient.fullName ?? "—"}</dd>
          <dt className="text-slate-500">Company</dt>
          <dd>{send.recipient.companyName ?? "—"}</dd>
          <dt className="text-slate-500">Legal entity</dt>
          <dd>{send.recipient.legalName ?? "—"}</dd>
          <dt className="text-slate-500">Address</dt>
          <dd>{send.recipient.address ?? "—"}</dd>
          <dt className="text-slate-500">Phone</dt>
          <dd>{send.recipient.phone ?? "—"}</dd>
        </dl>
      </section>

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Lifecycle log</h2>
        <p className="mt-1 text-sm text-slate-600">
          Append-only. Kept as acceptance evidence, so nothing here is ever edited.
        </p>
        <table className="mt-3 w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-slate-300 text-slate-500">
              <th className="p-2">When (UTC)</th>
              <th className="p-2">Event</th>
              <th className="p-2">IP</th>
              <th className="p-2">User agent</th>
              <th className="p-2">Detail</th>
            </tr>
          </thead>
          <tbody>
            {trail.map((event) => (
              <tr key={event.id} className="border-b border-slate-100 align-top">
                <td className="p-2 whitespace-nowrap">
                  {event.occurredAt.toISOString().replace("T", " ").slice(0, 19)}
                </td>
                <td className="p-2 font-medium">{event.type}</td>
                <td className="p-2">{event.ip ?? "—"}</td>
                <td className="p-2 max-w-48 truncate">{event.userAgent ?? "—"}</td>
                {/* Summarised, not verbatim: a declined event now freezes
                    the whole presented agreement into its own meta, and the
                    raw blob would be a contract inside one cell (SHA-5823).
                    The full value is in the evidence downloads. */}
                <td className="p-2 max-w-64 truncate text-slate-600">
                  {summarizeEventMeta(event.metaJson)}
                </td>
              </tr>
            ))}
            {viewPings.length > 0 ? (
              <tr className="border-b border-slate-100 align-top">
                <td className="p-2 whitespace-nowrap">
                  {viewPings[viewPings.length - 1].occurredAt.toISOString().replace("T", " ").slice(0, 19)}
                </td>
                <td className="p-2 font-medium">viewed</td>
                <td className="p-2">{viewPings[viewPings.length - 1].ip ?? "—"}</td>
                <td className="p-2 max-w-48 truncate">
                  {viewPings[viewPings.length - 1].userAgent ?? "—"}
                </td>
                <td className="p-2 text-slate-600">
                  {viewPings.length} read ping{viewPings.length === 1 ? "" : "s"}, {seconds}s total
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </section>

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Email delivery</h2>
        {outbounds.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">Nothing has been mailed for this send yet.</p>
        ) : (
          <table className="mt-2 w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-300 text-slate-500">
                <th className="p-2">Queued (UTC)</th>
                <th className="p-2">Status</th>
                <th className="p-2">Attempts</th>
                <th className="p-2">Last error</th>
              </tr>
            </thead>
            <tbody>
              {outbounds.map((row) => (
                <tr key={row.id} className="border-b border-slate-100 align-top">
                  <td className="p-2 whitespace-nowrap">
                    {row.createdAt.toISOString().replace("T", " ").slice(0, 19)}
                  </td>
                  <td className="p-2">{row.status}</td>
                  <td className="p-2">{row.attempts}</td>
                  <td className="p-2 text-slate-600">{row.lastError ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="mt-2 text-xs text-slate-500">
          Channel-level outcomes (queued, failed, complained) live here rather than in the
          lifecycle log above — they describe the email, not the agreement.
        </p>
      </section>

      {/* ── Letters (SHA-6073 / GH #54 § 3) ──────────────────────────────────
          Every SnailMailLetter row for this send: live, TEST and
          unknown-outcome alike. This is deliberately the ONE place test rows
          and unconfirmed claims are visible — the list's "Letter mailed" chip
          and badge count neither, and their tooltips promise the rows can be
          seen here. */}
      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Letters</h2>
        {send.snailMailLetters.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">
            No letter has been created for this send. Letters are posted from the send
            list&apos;s Actions menu (Snail Mail).
          </p>
        ) : (
          <table className="mt-2 w-full border-collapse text-left text-xs">
            <thead>
              <tr className="border-b border-slate-300 text-slate-500">
                <th className="p-2">Created (UTC)</th>
                <th className="p-2">Mode</th>
                <th className="p-2">Template</th>
                <th className="p-2">Stannp id</th>
                <th className="p-2">Status</th>
                <th className="p-2">Cost</th>
                <th className="p-2">PDF</th>
              </tr>
            </thead>
            <tbody>
              {send.snailMailLetters.map((letter) => {
                const mapping = templateMappings.get(letter.documentId);
                const label =
                  mapping !== undefined && mapping.stannpTemplateId === letter.stannpTemplateId
                    ? mapping.label
                    : null;
                const unknown = letter.status === LETTER_UNKNOWN_STATUS;
                return (
                  <tr key={letter.id} className="border-b border-slate-100 align-top">
                    <td className="p-2 whitespace-nowrap">
                      {letter.createdAt.toISOString().replace("T", " ").slice(0, 19)}
                    </td>
                    <td className="p-2 whitespace-nowrap">
                      {letter.testMode ? (
                        <span
                          className="text-slate-700"
                          title="A Stannp test: a sample PDF was generated, nothing was dispatched and nothing was charged. Test letters never count as “Letter mailed”."
                        >
                          Test
                        </span>
                      ) : (
                        <span className="font-medium text-slate-900">
                          Live{letter.liveMailRound !== null && letter.liveMailRound > 1
                            ? ` · round ${letter.liveMailRound}`
                            : ""}
                        </span>
                      )}
                    </td>
                    <td className="p-2">
                      #{letter.stannpTemplateId}
                      {label !== null ? <span className="text-slate-500"> · {label}</span> : null}
                    </td>
                    <td className="p-2 whitespace-nowrap">
                      {letter.stannpLetterId ?? <span className="text-slate-400">—</span>}
                    </td>
                    <td className={`p-2 ${unknown ? "font-medium text-amber-700" : ""}`}>
                      {letter.status}
                      {letter.lastError ? (
                        <div className="font-normal text-slate-600">{letter.lastError}</div>
                      ) : null}
                    </td>
                    <td className="p-2 whitespace-nowrap">
                      {letter.cost !== null ? `$${letter.cost}` : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="p-2 whitespace-nowrap">
                      {letter.pdfUrl ? (
                        <a href={letter.pdfUrl} className="text-blue-700" target="_blank" rel="noreferrer">
                          {letter.testMode ? "Sample PDF" : "PDF"}
                        </a>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        <p className="mt-2 text-xs text-slate-500">
          Letters are posted through Stannp with this send&apos;s own signing link, so the
          recipient&apos;s clicks and acceptance keep tracking here. Status is Stannp&apos;s
          own word, updated by the sweep; an <strong>unknown</strong> status means the create
          was sent and no answer came back — check Stannp before acting, because the letter
          may have been posted and charged.
        </p>
      </section>

      {/* Evidence for BOTH endings (SHA-5823, GH #39). A declined send used
          to say "Not accepted yet." and offer no download at all, so the only
          record of a refusal was a row on the list screen. */}
      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Evidence</h2>
        {send.acceptance ? (
          <dl className="mt-2 grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-500">Outcome</dt>
            <dd className="font-medium text-green-700">Accepted</dd>
            <dt className="text-slate-500">Accepted</dt>
            <dd>{send.acceptance.acceptedAt.toISOString().replace("T", " ").slice(0, 19)} UTC</dd>
            <dt className="text-slate-500">Signed by</dt>
            <dd>{send.acceptance.acceptorName ?? "—"}</dd>
            <dt className="text-slate-500">IP</dt>
            <dd>{send.acceptance.ip ?? "—"}</dd>
            <dt className="text-slate-500">User agent</dt>
            <dd className="truncate">{send.acceptance.userAgent ?? "—"}</dd>
          </dl>
        ) : null}

        {declined ? (
          <dl className="mt-2 grid grid-cols-[10rem_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-500">Outcome</dt>
            <dd className="font-medium text-amber-700">Declined</dd>
            <dt className="text-slate-500">Declined</dt>
            <dd>{declined.occurredAt.toISOString().replace("T", " ").slice(0, 19)} UTC</dd>
            <dt className="text-slate-500">IP</dt>
            <dd>{declined.ip ?? "—"}</dd>
            <dt className="text-slate-500">User agent</dt>
            <dd className="truncate">{declined.userAgent ?? "—"}</dd>
          </dl>
        ) : null}

        {send.acceptance && declined ? (
          <p className="mt-2 text-xs text-slate-500">
            Declined first and accepted afterwards, which is allowed. Both acts are kept;
            the acceptance is the one in force.
          </p>
        ) : null}

        {hasEvidence ? (
          <>
            <p className="mt-3 text-sm">
              <Link href={`/sends/${send.id}/evidence/pdf`} className="text-blue-700">
                Download the evidence record (PDF)
              </Link>
              <span className="text-slate-400"> · </span>
              <Link href={`/sends/${send.id}/evidence`} className="text-blue-700">
                JSON
              </Link>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Self-contained: the agreement text as{" "}
              {send.acceptance ? "signed" : "presented"}, its SHA-256, the recipient, the
              full event log with times, IP and browser, and a signature block at the
              bottom.
            </p>
          </>
        ) : (
          <p className="mt-2 text-sm text-slate-600">
            Neither accepted nor declined yet, so there is nothing to evidence.
          </p>
        )}
      </section>
    </main>
  );
}
