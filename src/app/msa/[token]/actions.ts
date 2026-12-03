"use server";

// Recipient-side actions (SHA-2959): accept and decline.
//
// IP and user agent are read from the request headers here, not posted by
// the client — they are acceptance evidence, so a value the signer could
// choose would be worthless.

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { acceptSend, declineSend } from "@/lib/sends/evidence";
import { isSendTokenShape } from "@/lib/sends/tokens";
import { clientIpFrom, geoFromHeaders, type GeoHint } from "@/lib/visits/visits";

/**
 * Who the request came from, as far as the request itself can say.
 *
 * `geo` joined the other two for SHA-5823 (GH #39), which wants approximate
 * location in the evidence log. Same derivation the visitor log uses —
 * standard proxy geo headers, which are the operator's own infrastructure,
 * and NO external lookup ever. An install behind no such proxy records
 * nothing, which is why the evidence surfaces print a dash rather than a
 * guess.
 */
async function requestIdentity(): Promise<{
  ip: string | null;
  userAgent: string | null;
  geo: GeoHint;
}> {
  const h = await headers();
  const get = (name: string) => h.get(name);
  return {
    ip: clientIpFrom(get),
    userAgent: h.get("user-agent"),
    geo: geoFromHeaders(get),
  };
}

function finish(token: string, ok: boolean, message: string): never {
  redirect(`/msa/${token}?ok=${ok ? "1" : "0"}&msg=${encodeURIComponent(message)}`);
}

export async function acceptAction(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  if (!isSendTokenShape(token)) redirect("/msa/invalid");

  const acceptorName = String(formData.get("acceptorName") ?? "");
  const { ip, userAgent, geo } = await requestIdentity();
  const result = await acceptSend(token, { acceptorName, ip, userAgent, geo });

  if (!result.ok) {
    finish(token, false, result.error);
  }
  finish(
    token,
    true,
    result.alreadyAccepted
      ? "This agreement was already accepted. Your original acceptance stands."
      : "Accepted. A copy of this page is your record; we have logged the signature.",
  );
}

export async function declineAction(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  if (!isSendTokenShape(token)) redirect("/msa/invalid");

  const reason = String(formData.get("reason") ?? "");
  const { ip, userAgent, geo } = await requestIdentity();
  const result = await declineSend(token, { reason, ip, userAgent, geo });

  if (!result.ok) {
    finish(token, false, result.error);
  }
  // Says only what `declineSend` actually did: it writes the `declined` event
  // to the trail, where the sender sees it on the send's lifecycle. It mails
  // nobody, so promising that it did would be a lie to the one person who
  // most needs this page to be straight with them.
  finish(
    token,
    true,
    "Declined. Nothing has been agreed to, and your decision is recorded on this agreement.",
  );
}
