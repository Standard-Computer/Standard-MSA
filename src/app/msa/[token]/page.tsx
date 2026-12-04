import Link from "next/link";
import { notFound } from "next/navigation";

import { AcceptPanel } from "@/components/sends/AcceptPanel";
import { activeConflict } from "@/lib/legal/authoring";
import { embedCss } from "@/lib/legal/embedDocument";
import { legalSettings } from "@/lib/legal/settings";
import { renderSendDocument } from "@/lib/sends/render";
import { sendByToken } from "@/lib/sends/sends";
import { isVoidedLink, supersededLinkMessage } from "@/lib/sends/superseded";
import { isSendTokenShape } from "@/lib/sends/tokens";
import { acceptAction, declineAction } from "./actions";

// The recipient's own copy of one agreement (SHA-2959).
//
// The token is the whole authorisation — no login, deliberately, because
// making a prospect create an account before reading the MSA is how the MSA
// does not get signed. An unknown token is a plain 404: confirming that a
// token exists but belongs to someone else would be worse than useless.
export const dynamic = "force-dynamic";

export default async function RecipientMsaPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ ok?: string; msg?: string }>;
}) {
  const { token } = await params;
  const { ok, msg } = await searchParams;
  if (!isSendTokenShape(token)) notFound();

  const send = await sendByToken(token);
  if (!send) notFound();

  const [rendered, settings] = await Promise.all([renderSendDocument(send), legalSettings()]);
  const accepted = send.acceptance !== null;
  // The link is dead once the agreement has been superseded (SHA-5875 /
  // GH #45) — but NOT for a recipient who already signed, whose copy is the
  // thing they would cite in a dispute. `isVoidedLink` is that distinction,
  // and it is the same predicate the accept and decline paths refuse on.
  //
  // Deliberately not notFound(): a 404 would throw away the very message
  // Sean asked a stale link to show. The document body stays rendered too —
  // a superseded agreement is still readable and citable, which is what #42
  // shipped. Only signing dies.
  const voided = isVoidedLink(send);
  const inForce = voided ? await activeConflict(send.documentVersion.document) : null;
  // A declined send can also be voided, and then the "you can still accept
  // it below" half of this notice is false — there is no below.
  const declined = !accepted && !voided && send.status === "declined";

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      {/* The same sm-l-* stylesheet the public /legal pages and the embed use,
          so the recipient's copy and the public copy look identical.

          PINNED LIGHT (SHA-5892 / GH #49). This page is not the embed frame:
          it sits on the root layout's `bg-white` body, which no rule in this
          stylesheet can repaint. In the auto form a recipient whose phone was
          in dark mode got the dark palette's #e2e8f0 text on that white
          surface — 1.23:1 — before and after signing. The agreement a client
          is asked to sign does not take its colours from their OS. */}
      <style dangerouslySetInnerHTML={{ __html: embedCss(settings.accentColor, { palette: "light" }) }} />

      {msg ? (
        <div
          className={`mb-6 rounded-lg border p-3 text-sm ${
            ok === "1" ? "border-green-300 bg-green-50" : "border-red-300 bg-red-50"
          }`}
        >
          {msg}
        </div>
      ) : null}

      <h1 className="text-2xl font-bold">{rendered.title}</h1>
      <p className="mt-1 text-sm text-slate-500">
        v{rendered.version} · prepared for{" "}
        {send.recipient.fullName ?? send.recipient.companyName ?? send.recipient.email}
      </p>

      {accepted ? (
        <div className="mt-4 rounded-lg border border-green-300 bg-green-50 p-4 text-sm">
          <p className="font-medium text-green-900">
            Accepted on{" "}
            {send.acceptance?.acceptedAt.toISOString().replace("T", " ").slice(0, 19)} UTC
            {send.acceptance?.acceptorName ? ` by ${send.acceptance.acceptorName}` : ""}.
          </p>
          <p className="mt-1 text-green-900">
            This page is your copy of what you agreed to. It will not change.
          </p>
        </div>
      ) : null}

      {declined ? (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          You declined this agreement. If that was a mistake, you can still accept it below.
        </div>
      ) : null}

      {voided ? (
        <div className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
          <p className="font-medium">{supersededLinkMessage(send, inForce)}</p>
          <p className="mt-1">
            Nothing has been agreed to. The text below is kept for reference only — to sign
            the current agreement, ask your contact for a new link.
          </p>
          {inForce ? (
            <p className="mt-2">
              <Link href={`/legal/${inForce.slug}`} className="font-medium underline">
                Read “{inForce.title}”
              </Link>
            </p>
          ) : null}
        </div>
      ) : null}

      <div dangerouslySetInnerHTML={{ __html: rendered.html }} />

      {accepted || voided ? null : (
        <AcceptPanel
          token={send.token}
          documentTitle={rendered.title}
          acceptAction={acceptAction}
          declineAction={declineAction}
        />
      )}

      <p className="mt-10 border-t border-slate-200 pt-4 text-xs text-slate-500">
        {/* "can accept on your behalf" is no longer true once the link is
            void, and the notice above has just said so. */}
        {voided
          ? "This link is unique to you. Please do not forward it."
          : "This link is unique to you. Please do not forward it — anyone holding it can read and accept this agreement on your behalf."}
      </p>
    </main>
  );
}
