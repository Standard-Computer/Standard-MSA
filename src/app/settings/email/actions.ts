"use server";

// Settings → Email server actions (SHA-2958, credentials SHA-5815).
//
// Non-secret settings go into EmailProviderConfig; the three provider
// credentials go into EmailCredential, encrypted (src/lib/email/credentials.ts).
// Feedback travels as a ?msg= redirect so the page stays a plain server
// component.
//
// NOTHING a credential could be inside ever reaches finish(). The message is
// a redirect query string — it lands in the URL bar, in browser history and
// in any proxy log in front of the instance — so a provider error that might
// quote a key back at us is redacted BEFORE it gets there, and a pasted value
// is never echoed as a form default (see page.tsx: the credential inputs have
// no defaultValue, by construction).

import { redirect } from "next/navigation";
import { prisma } from "@/lib/db";
import {
  clearEmailCredential,
  credentialSlugs,
  isCredentialSlug,
  storeEmailCredential,
} from "@/lib/email/credentials";
import { redactSecrets } from "@/lib/email/redact";
import { providerSlugs } from "@/lib/email/registry";
import { credentialFieldName, setupGuideFor } from "@/lib/email/setupGuide";
import { sendTestEmail } from "@/lib/email/verify";
import { requireOperator } from "@/lib/auth/page";

// AUTH (SHA-3047): every action here calls requireOperator() first. A server
// action is a POST endpoint on its page's path, so gating the screen alone
// would leave the write reachable by anyone who can derive an action id —
// and this repo is public, so that build is reproducible.

function finish(ok: boolean, message: string): never {
  // Redacted here rather than at every call site: finish() is the single
  // funnel into the redirect, so one call covers every message that reaches
  // it, including ones a later lane adds. Env secrets come from
  // redactSecrets() itself; a stored credential cannot appear in any message
  // built below, because no path here reads one back.
  redirect(`/settings/email?ok=${ok ? "1" : "0"}&msg=${encodeURIComponent(redactSecrets(message))}`);
}

export async function saveEmailSettings(formData: FormData): Promise<void> {
  await requireOperator("/settings/email");
  const provider = String(formData.get("provider") ?? "");
  const fromAddress = String(formData.get("fromAddress") ?? "").trim();
  if (!providerSlugs().includes(provider)) {
    finish(false, `Unknown provider "${provider}".`);
  }
  if (!fromAddress) {
    finish(false, "From address is required.");
  }
  const smtpPortRaw = String(formData.get("smtpPort") ?? "").trim();
  const smtpPort = smtpPortRaw ? Number(smtpPortRaw) : undefined;
  if (smtpPortRaw && (!Number.isInteger(smtpPort) || smtpPort! <= 0 || smtpPort! > 65535)) {
    finish(false, `"${smtpPortRaw}" is not a valid port.`);
  }
  const settings = {
    smtpHost: String(formData.get("smtpHost") ?? "").trim() || undefined,
    smtpPort,
    smtpUsername: String(formData.get("smtpUsername") ?? "").trim() || undefined,
    smtpSecure: formData.get("smtpSecure") === "on",
  };

  // Credentials first, and one at a time.
  //
  // A BLANK field means "keep what is stored", never "clear it" — the field
  // is write-only, so it renders empty on every load, and treating empty as a
  // delete would wipe the credential every time an operator edited their
  // from-address. Clearing is the explicit Clear button below.
  //
  // Trimmed, unlike the operator password (src/lib/auth/credential.ts, which
  // compares verbatim). Different failure modes: all three of these are
  // single-line tokens pasted out of a provider console or a password
  // manager, where a trailing newline or space is both common and invisible,
  // and the symptom is an authentication failure with nothing on screen to
  // explain it. A credential that genuinely ends in whitespace is the rarer
  // problem, and an operator hitting it has an error from their provider to
  // go on.
  const saved: string[] = [];
  for (const slug of credentialSlugs()) {
    const submitted = String(formData.get(credentialFieldName(slug)) ?? "").trim();
    if (!submitted) continue;
    const outcome = await storeEmailCredential(slug, submitted);
    if (!outcome.ok) finish(false, outcome.reason);
    saved.push(credentialName(slug));
  }

  await prisma.$transaction([
    prisma.emailProviderConfig.updateMany({ data: { active: false } }),
    prisma.emailProviderConfig.create({
      data: {
        provider,
        fromAddress,
        settingsJson: JSON.stringify(settings),
        active: true,
      },
    }),
  ]);
  finish(
    true,
    saved.length > 0
      ? `Email settings saved, and ${listNames(saved)} stored.`
      : "Email settings saved.",
  );
}

/** Remove one provider's stored credential; its env var (if any) takes over. */
export async function clearEmailCredentialAction(formData: FormData): Promise<void> {
  await requireOperator("/settings/email");
  const provider = String(formData.get("provider") ?? "");
  if (!isCredentialSlug(provider)) {
    finish(false, `Unknown provider "${provider}".`);
  }
  const outcome = await clearEmailCredential(provider);
  if (!outcome.ok) finish(false, outcome.reason);
  const name = credentialName(provider);
  finish(
    true,
    outcome.cleared
      ? `${name} cleared. Email now falls back to ${setupGuideFor(provider)?.requiredSecret ?? "the environment"} if it is set.`
      : `No stored ${name} to clear.`,
  );
}

export async function sendTestEmailAction(formData: FormData): Promise<void> {
  await requireOperator("/settings/email");
  const to = String(formData.get("to") ?? "").trim();
  const result = await sendTestEmail(to);
  if (result.ok) {
    finish(true, `Test email handed to the provider (outbound ${result.outboundId}). Check the inbox.`);
  }
  finish(false, result.error);
}

function credentialName(slug: string): string {
  return setupGuideFor(slug)?.credentialLabel ?? `${slug} credential`;
}

function listNames(names: string[]): string {
  if (names.length === 1) return names[0];
  return `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
}
