"use server";

// The Snail Mail confirm screen's server actions (SHA-6073 / GH #54 Part C).
//
// Four actions, three of which touch Stannp and one of which touches a
// recipient row — and every one is a POST endpoint on this path (the AUTH
// note in src/app/sends/actions.ts), so each stands on its own against a
// hand-made post that never saw the screen:
//
//   - requireOperator() first, always.
//   - The offer switch next, for every Stannp-touching action: an install
//     where Snail Mail is unconfigured or turned off must not call Stannp at
//     all, and `enabled` defaults to false (resolveBatchRequest's note).
//   - The selection is re-parsed and re-resolved through the SAME gate the
//     other bulk actions use, and the batch is re-planned at action time —
//     the pre-flight the operator confirmed is a PREVIEW, minutes old.
//   - The LIVE action re-asks every gate the screen rendered: test mode off,
//     the typed confirmation, a public base URL. A missing submit button is
//     not a gate, and an unconfirmed post must write NO letter row at all —
//     every gate here runs before `runSnailMailBatch`, which is the only
//     thing that writes one.
//
// NO ADDRESS AND NO KEY in any redirect: the ?msg= strings below carry
// counts, outcome words and recipient EMAILS (the same vocabulary every
// other send action's messages use) — never an address line and never
// anything Stannp said that the client has not already redacted.

import { redirect } from "next/navigation";

import { prisma } from "@/lib/db";
import { STRUCTURED_ADDRESS_FIELDS, normalizeRecipientInput } from "@/lib/sends/fields";
import { sendListParams } from "@/lib/sends/filters";
import { parseSendSelection, resolveSendSelection, type SendSelection } from "@/lib/sends/selection";
import {
  SELECT_ALL_MATCHING_PARAM,
  SELECTED_ID_PARAM,
  SNAIL_MAIL_PATH,
  SNAIL_MAIL_SELECTION_LIMIT,
} from "@/lib/sends/selectionForm";
import {
  SNAIL_MAIL_BATCH_CAP,
  planSnailMailBatch,
  runSnailMailBatch,
  type SnailMailBatchResult,
} from "@/lib/snailmail/batch";
import { LIVE_MODE_CONFIRM_FIELD, LIVE_MODE_NOT_CONFIRMED } from "@/lib/snailmail/copy";
import { isValidLetterCountry } from "@/lib/snailmail/letterPayload";
import { mailLetterForSend } from "@/lib/snailmail/mail";
import {
  AGREEMENT_PARAM,
  CAP_FIELD,
  PREVIEW_SEND_FIELD,
  RECIPIENT_ID_FIELD,
  SNAIL_MAIL_BASE_URL_REFUSAL,
  SNAIL_MAIL_TEST_MODE_REFUSAL,
  isPublicBaseUrl,
  snailMailActionState,
} from "@/lib/snailmail/screen";
import {
  snailMailConfigured,
  stannpSettings,
  stannpTemplateMappings,
  type ResolvedStannpSettings,
} from "@/lib/snailmail/settings";
import { requireOperator } from "@/lib/auth/page";

/** The posted fields, read as the query parameters they mirror — the same
 *  shape every other action over the selection reads (sendNowAction). */
function formParams(formData: FormData): URLSearchParams {
  const params = new URLSearchParams();
  for (const [name, value] of formData.entries()) {
    if (typeof value === "string") params.append(name, value);
  }
  return params;
}

/**
 * The confirm screen's own URL for this selection and agreement — where every
 * action here lands, so the operator reads the outcome next to the re-planned
 * pre-flight (an "already mailed" skip where a letter just posted IS the
 * result). Built from the PARSED selection, exactly as the screen's hidden
 * fields are, so a malformed post cannot be reflected back as a link.
 */
function screenQuery(selection: SendSelection, agreement: number | null): URLSearchParams {
  const params = new URLSearchParams();
  if (selection.mode === "ids") {
    for (const id of selection.ids) params.append(SELECTED_ID_PARAM, String(id));
  } else {
    params.append(SELECT_ALL_MATCHING_PARAM, String(selection.confirmedCount));
    for (const [name, value] of sendListParams({ ...selection.query, page: 1 }).entries()) {
      params.append(name, value);
    }
  }
  if (agreement !== null) params.append(AGREEMENT_PARAM, String(agreement));
  return params;
}

function finishOn(query: URLSearchParams | null, ok: boolean, message: string): never {
  const base = query === null ? "/sends" : `${SNAIL_MAIL_PATH}?${query.toString()}&`;
  const prefix = query === null ? "/sends?" : base;
  redirect(`${prefix}ok=${ok ? "1" : "0"}&msg=${encodeURIComponent(message)}`);
}

/** A positive integer, or null — the same hygiene the selection parser uses. */
function positiveInt(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * The gates every Stannp-touching action shares AFTER its own auth call: the
 * offer switch, a readable selection, a mapped agreement, the resolved rows.
 * Refusals redirect from inside; success returns everything the action needs,
 * including the settings row, so the live action's test-mode gate reads the
 * SAME row this one did.
 *
 * The offer switch is re-asked HERE, not only on the /sends menu, because a
 * server action is a POST endpoint and a disabled button is not a gate
 * (SHA-6075 review, blocking 1): `enabled` defaults to FALSE, so a fresh
 * install, a missing row and the operator's explicit off-switch all have to
 * refuse a hand-made post — before anything touches Stannp, and through the
 * same `snailMailActionState` rule the menu and the confirm screen render
 * from, so the action and the screens cannot disagree about availability.
 *
 * `requireOperator()` is NOT here — each action calls it itself, first, so
 * the guard is visible in the action body the way the AUTH note in
 * src/app/sends/actions.ts demands (and tests/auth/coverage.test.ts scans
 * for): a guard hidden in a helper reads as an unguarded action.
 */
async function resolveBatchRequest(formData: FormData): Promise<{
  selection: SendSelection;
  query: URLSearchParams;
  sendIds: number[];
  documentId: number;
  templateId: number;
  settings: ResolvedStannpSettings;
}> {
  const params = formParams(formData);
  const parsed = parseSendSelection(params);
  if (!parsed.ok) {
    finishOn(null, false, parsed.error);
  }
  const documentId = positiveInt(params.get(AGREEMENT_PARAM));
  const query = screenQuery(parsed.selection, documentId);
  const [configured, settings] = await Promise.all([snailMailConfigured(), stannpSettings()]);
  const state = snailMailActionState({ configured, enabled: settings.enabled });
  if (!state.offered) {
    finishOn(query, false, state.reason);
  }
  if (documentId === null) {
    finishOn(query, false, "That post does not say which agreement to mail. Choose one and try again.");
  }
  const mapping = (await stannpTemplateMappings()).get(documentId);
  if (mapping === undefined) {
    finishOn(
      query,
      false,
      "That agreement has no Stannp letter template mapped. Map one in Settings → Snail mail first.",
    );
  }
  const resolved = await resolveSendSelection(parsed.selection, SNAIL_MAIL_SELECTION_LIMIT);
  if (!resolved.ok) {
    finishOn(query, false, resolved.error);
  }
  return {
    selection: parsed.selection,
    query,
    sendIds: resolved.sends.map((send) => send.id),
    documentId,
    templateId: mapping.stannpTemplateId,
    settings,
  };
}

/** "3 sample letters created, 2 skipped, 1 failed (a@b.c: timeout)" — the
 *  counts, with the failures named up to a readable number. */
function batchMessage(result: SnailMailBatchResult, test: boolean): string {
  const failures = result.outcomes.filter(
    (outcome) => outcome.disposition.kind === "failed",
  );
  const needNewSend = result.outcomes.filter(
    (outcome) => outcome.disposition.kind === "needs_new_send",
  ).length;
  const parts = [
    `${result.posted} ${test ? "sample letter" : "letter"}${result.posted === 1 ? "" : "s"} ${test ? "created" : "posted"}`,
    `${result.skipped} skipped`,
    `${result.failed} failed`,
  ];
  if (needNewSend > 0) {
    parts.push(`${needNewSend} need a new send (created only when posting live)`);
  }
  if (result.capHit) {
    parts.push("the batch cap was reached — the rows past it are untouched and still eligible");
  }
  const detail = failures
    .slice(0, 3)
    .map((outcome) =>
      outcome.disposition.kind === "failed"
        ? `${outcome.email}: ${outcome.disposition.message}`
        : "",
    )
    .filter((line) => line !== "")
    .join(" · ");
  const more = failures.length > 3 ? ` · and ${failures.length - 3} more below` : "";
  return `${parts.join(", ")}.${detail === "" ? "" : ` ${detail}${more}`}`;
}

/**
 * Preview letter (GH #54 § 2): ONE recipient through the test path. Writes a
 * test SnailMailLetter row — testMode true, NULL round, no SendEvent, no
 * charge — whose sample PDF link and cost the re-rendered screen shows on
 * that recipient's row.
 *
 * The send id is re-checked against the re-planned batch rather than taken
 * from the form: the plan's use-send ids are the only sends this screen is
 * about, and a hand-made post naming any other send is refused.
 */
export async function previewSnailMailLetterAction(formData: FormData): Promise<void> {
  await requireOperator("/sends");
  const request = await resolveBatchRequest(formData);
  const sendId = positiveInt(formParams(formData).get(PREVIEW_SEND_FIELD));
  if (sendId === null) {
    finishOn(request.query, false, "Pick a recipient to preview.");
  }
  const plan = await planSnailMailBatch(request.sendIds, request.documentId, request.templateId);
  const planned = plan.letters.find(
    (letter) => letter.item.action === "use-send" && letter.item.sendId === sendId,
  );
  if (planned === undefined) {
    finishOn(
      request.query,
      false,
      "That recipient is not in this batch's plan any more. The pre-flight below is current.",
    );
  }
  const outcome = await mailLetterForSend(sendId, request.templateId, { test: true });
  if (!outcome.ok) {
    finishOn(request.query, false, outcome.message);
  }
  finishOn(
    request.query,
    true,
    `Preview letter created for ${planned.email} — nothing was dispatched and nothing was ` +
      "charged. The sample PDF and cost are on their row below.",
  );
}

/**
 * Test the whole batch (GH #54 § 2): `test = true` for every planned
 * recipient, reported per recipient. Dispatches nothing, charges nothing,
 * writes no SendEvent and creates no send — `runSnailMailBatch` reports
 * new-send recipients instead of acting on them in test mode, and the
 * per-row results render from the test letter rows on the screen.
 */
export async function testSnailMailBatchAction(formData: FormData): Promise<void> {
  await requireOperator("/sends");
  const request = await resolveBatchRequest(formData);
  const result = await runSnailMailBatch(
    request.sendIds,
    request.documentId,
    request.templateId,
    { test: true },
  );
  finishOn(request.query, result.failed === 0, `Batch test: ${batchMessage(result, true)}`);
}

/**
 * The LIVE post (GH #54 § 2) — the one action in this lane that spends
 * money. Gates, in order, each leaving the batch entirely undone:
 *
 *   - everything `resolveBatchRequest` asks (operator, the offer switch,
 *     selection, mapping);
 *   - test mode must be OFF: the send step is live-mode only;
 *   - the explicit confirmation (LIVE_MODE_CONFIRM_FIELD), because this
 *     spends money — refused with LIVE_MODE_NOT_CONFIRMED, and the refusal
 *     writes no letter row: nothing below this line has run;
 *   - a PUBLIC base URL (Part B reviewer finding #2): APP_BASE_URL unset or
 *     loopback would print an unreachable signing link on every letter, so
 *     the live path refuses to spend money behind it;
 *   - the cap, from the form or the default, counting every letter that may
 *     have been charged (posted + unknown; finding #3).
 *
 * Then `runSnailMailBatch` live: sequential, per-recipient isolation, the
 * unique index refusing seconds, new sends minted (origin "snail-mail") for
 * recipients whose earlier send was superseded.
 */
export async function postSnailMailBatchAction(formData: FormData): Promise<void> {
  await requireOperator("/sends");
  const request = await resolveBatchRequest(formData);
  if (request.settings.testMode) {
    finishOn(request.query, false, SNAIL_MAIL_TEST_MODE_REFUSAL);
  }
  if (formData.get(LIVE_MODE_CONFIRM_FIELD) !== "on") {
    finishOn(request.query, false, LIVE_MODE_NOT_CONFIRMED);
  }
  if (!isPublicBaseUrl(process.env.APP_BASE_URL)) {
    finishOn(request.query, false, SNAIL_MAIL_BASE_URL_REFUSAL);
  }
  const cap = positiveInt(formParams(formData).get(CAP_FIELD)) ?? SNAIL_MAIL_BATCH_CAP;
  const result = await runSnailMailBatch(
    request.sendIds,
    request.documentId,
    request.templateId,
    { test: false, cap },
  );
  const unknowns = result.outcomes.filter(
    (outcome) => outcome.disposition.kind === "failed" && outcome.disposition.failureKind === "unknown",
  ).length;
  const warning =
    unknowns > 0
      ? ` ${unknowns} letter${unknowns === 1 ? "" : "s"} ended with an UNKNOWN outcome — check Stannp before doing anything else; they may have been posted and charged.`
      : "";
  finishOn(
    request.query,
    result.failed === 0,
    `Live batch: ${batchMessage(result, false)}${warning}`,
  );
}

/**
 * The inline address editor (GH #54 § 2: "incomplete address — name the
 * missing field and offer inline edit").
 *
 * Writes ONLY the six structured columns. The free-text `address` is never
 * touched, no country is ever defaulted — a blank stays blank, and the US
 * default exists only where a US-region letter is actually built
 * (letterPayload.ts rule 3). A non-blank country that is not a two-letter
 * code is refused here, with the field named, rather than stored for the
 * pre-flight to refuse one screen later.
 *
 * Posts no letter: the screen re-plans on the redirect, and a row that is
 * still incomplete is still skipped.
 */
export async function updateLetterAddressAction(formData: FormData): Promise<void> {
  await requireOperator("/sends");
  const params = formParams(formData);
  const parsed = parseSendSelection(params);
  const query = parsed.ok
    ? screenQuery(parsed.selection, positiveInt(params.get(AGREEMENT_PARAM)))
    : null;

  const recipientId = positiveInt(params.get(RECIPIENT_ID_FIELD));
  if (recipientId === null) {
    finishOn(query, false, "Unknown recipient.");
  }
  const recipient = await prisma.recipient.findUnique({ where: { id: recipientId } });
  if (!recipient) {
    finishOn(query, false, "Unknown recipient.");
  }

  // Normalized through the SAME intake every other recipient write uses
  // (trim, length caps, country upper-cased), over the posted six fields
  // only — the rest of the row is the stored one, so nothing else can move.
  const raw: Record<string, string> = {};
  for (const field of STRUCTURED_ADDRESS_FIELDS) {
    const value = formData.get(field);
    raw[field] = typeof value === "string" ? value : "";
  }
  const normalized = normalizeRecipientInput({ ...recipient, ...raw });
  if (!isValidLetterCountry(normalized.country)) {
    finishOn(
      query,
      false,
      `“${normalized.country}” is not a two-letter country code (e.g. US). Fix the ` +
        "Country code field, or leave it blank.",
    );
  }

  const data: Partial<Record<(typeof STRUCTURED_ADDRESS_FIELDS)[number], string | null>> = {};
  for (const field of STRUCTURED_ADDRESS_FIELDS) {
    data[field] = normalized[field] === "" ? null : normalized[field];
  }
  await prisma.recipient.update({ where: { id: recipientId }, data });
  finishOn(
    query,
    true,
    `Address updated for ${recipient.email}. The free-text address was not changed, and ` +
      "no letter was posted.",
  );
}
