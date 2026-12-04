"use server";

// Settings → Snail mail server actions (SHA-5896, GH #53 § 2).
//
// The same shape as src/app/settings/email/actions.ts, deliberately: the
// write-only credential field, the "blank means keep what is stored" rule,
// and feedback as a ?msg= redirect so the page stays a plain server
// component. An operator who has configured email already knows how this
// screen behaves, and a second convention here would be a second thing to
// get wrong.
//
// NOTHING a key could be inside ever reaches finish(). The message is a
// redirect query string — it lands in the URL bar, in browser history and in
// any proxy log in front of the instance — so every message is redacted
// BEFORE it gets there. The pasted value is never echoed as a form default
// either; see page.tsx, where the key input has no defaultValue by
// construction.
//
// The one thing this screen does that the Email screen does not: it CALLS the
// provider from an action (Test connection). So the resolved key exists in
// this process for the duration of that call, and the message it produces is
// Stannp's own output — which is exactly the string most likely to quote a
// credential back at us. listTemplates() redacts its own messages with the
// resolved key in extraSecrets, and finish() redacts again on the way out.

import { redirect } from "next/navigation";

import { requireOperator } from "@/lib/auth/page";
import { redactSecrets } from "@/lib/email/redact";
import {
  clearIntegrationCredential,
  storeIntegrationCredential,
} from "@/lib/secrets/integration";
import {
  LIVE_MODE_CONFIRM_FIELD,
  resolveTestMode,
  templateCountMessage,
} from "@/lib/snailmail/copy";
import { setStannpTemplateMapping, updateStannpSettings } from "@/lib/snailmail/settings";
import { listTemplates } from "@/lib/snailmail/stannp";
import { cacheTemplates, forgetTemplates } from "@/lib/snailmail/templateCache";

const SCREEN = "/settings/snail-mail";

// AUTH (SHA-3047): every action here calls requireOperator() first. A server
// action is a POST endpoint on its page's path, so gating the screen alone
// would leave the write reachable by anyone who can derive an action id —
// and this repo is public, so that build is reproducible.

function finish(ok: boolean, message: string): never {
  // Redacted here rather than at every call site: finish() is the single
  // funnel into the redirect, so one call covers every message that reaches
  // it, including ones a later lane adds.
  redirect(`${SCREEN}?ok=${ok ? "1" : "0"}&msg=${encodeURIComponent(redactSecrets(message))}`);
}

/** A checkbox is present-and-"on" or absent. Anything else is absent. */
function checked(formData: FormData, field: string): boolean {
  return formData.get(field) === "on";
}

/**
 * Save the key (if one was pasted) and the non-secret settings.
 *
 * Key first and on its own: if storing it fails, the operator is told that
 * rather than being told "settings saved" about the half that worked.
 */
export async function saveSnailMailSettings(formData: FormData): Promise<void> {
  await requireOperator(SCREEN);

  // A BLANK field means "keep what is stored", never "clear it" — the field
  // is write-only, so it renders empty on every load, and treating empty as a
  // delete would wipe the key every time an operator edited a tag.
  // Clearing is the explicit Remove button below.
  //
  // Trimmed, for the same reason the email credentials are: this is a token
  // pasted out of a provider console or a password manager, where a trailing
  // newline is both common and invisible, and the symptom is a 401 with
  // nothing on screen to explain it.
  const pasted = String(formData.get("apiKey") ?? "").trim();
  let keyNote = "";
  if (pasted) {
    const outcome = await storeIntegrationCredential("stannp", pasted);
    if (!outcome.ok) finish(false, outcome.reason);
    // A list fetched under the PREVIOUS key may be from a different Stannp
    // account, so offering it would invite a mapping to a template id that
    // does not exist any more.
    forgetTemplates();
    keyNote = outcome.action === "replace" ? " API key replaced." : " API key stored.";
  }

  const mode = resolveTestMode({
    testMode: checked(formData, "testMode"),
    liveModeConfirmed: checked(formData, LIVE_MODE_CONFIRM_FIELD),
  });

  await updateStannpSettings({
    enabled: checked(formData, "enabled"),
    testMode: mode.testMode,
    defaultAddons: String(formData.get("defaultAddons") ?? "").trim() || null,
    defaultTags: String(formData.get("defaultTags") ?? "").trim() || null,
  });

  // An unconfirmed request for live mode is a REFUSAL of that half, not a
  // failed save: everything else was written, and the operator needs to know
  // which way the instance ended up.
  if (mode.testMode && mode.refusal) finish(false, `${mode.refusal}${keyNote}`);
  finish(
    true,
    `Snail mail settings saved.${keyNote}` +
      (mode.testMode ? " Test mode is on." : " LIVE MODE is on — letters will be posted."),
  );
}

/** Remove the stored key; STANNP_API_KEY (if set) takes over. */
export async function removeSnailMailKey(): Promise<void> {
  await requireOperator(SCREEN);
  const outcome = await clearIntegrationCredential("stannp");
  if (!outcome.ok) finish(false, outcome.reason);
  forgetTemplates();
  finish(
    true,
    outcome.cleared
      ? "Stannp API key removed. Snail Mail falls back to STANNP_API_KEY if it is set."
      : "No stored Stannp API key to remove.",
  );
}

/**
 * Test the connection: GET /templates/list.
 *
 * The cheapest call that needs the credential, so a success proves the key and
 * the region together. Only the COUNT reaches the message — a template name is
 * operator data and this message becomes a URL.
 */
export async function testSnailMailConnection(): Promise<void> {
  await requireOperator(SCREEN);
  const result = await listTemplates();
  if (!result.ok) finish(false, result.message);
  // The dropdown's source. Populated HERE and nowhere else, so opening the
  // settings page is never itself a use of the credential.
  cacheTemplates(result.value);
  finish(true, templateCountMessage(result.value.length));
}

/**
 * Map one agreement to a Stannp template, with the attested version.
 *
 * The template id may be TYPED rather than chosen: GH #53 § 2 allows that
 * explicitly, because the dropdown comes from a live Stannp call and an
 * operator whose key is not working yet must still be able to record the
 * mapping. So it is validated as a positive integer here rather than against
 * the list.
 */
export async function saveSnailMailTemplate(formData: FormData): Promise<void> {
  await requireOperator(SCREEN);
  const documentId = Number(String(formData.get("documentId") ?? ""));
  if (!Number.isInteger(documentId) || documentId <= 0) {
    finish(false, "That agreement could not be identified.");
  }
  const label = String(formData.get("label") ?? "").trim();

  const templateRaw = String(formData.get("stannpTemplateId") ?? "").trim();
  if (templateRaw === "") {
    // An empty selection REMOVES the mapping — the way back for an operator
    // who mapped the wrong template. #54 reads an absent row as "no Snail
    // Mail for this agreement".
    await setStannpTemplateMapping({
      documentId,
      stannpTemplateId: null,
      label,
      confirmedVersion: null,
    });
    finish(true, "Letter template mapping removed.");
  }
  const stannpTemplateId = Number(templateRaw);
  if (!Number.isInteger(stannpTemplateId) || stannpTemplateId <= 0) {
    finish(false, `"${templateRaw}" is not a Stannp template id.`);
  }

  const versionRaw = String(formData.get("confirmedVersion") ?? "").trim();
  let confirmedVersion: number | null = null;
  if (versionRaw !== "") {
    const parsed = Number(versionRaw);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      finish(false, `"${versionRaw}" is not a published version number.`);
    }
    confirmedVersion = parsed;
  }

  await setStannpTemplateMapping({
    documentId,
    stannpTemplateId,
    label: label || `Stannp template ${stannpTemplateId}`,
    confirmedVersion,
  });
  finish(
    true,
    confirmedVersion === null
      ? "Letter template saved. No version attested — record which version the letter contains."
      : `Letter template saved, attested as containing version ${confirmedVersion}.`,
  );
}
