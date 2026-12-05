import Link from "next/link";

import { prisma } from "@/lib/db";
import {
  RECIPIENT_FIELD_LABELS,
  STRUCTURED_ADDRESS_FIELDS,
  normalizeRecipientInput,
} from "@/lib/sends/fields";
import { proposeAddressSplit } from "@/lib/sends/address";
import { parseSendListQuery, sendListHref, sendListParams } from "@/lib/sends/filters";
import {
  parseSendSelection,
  resolveSendSelection,
  type SendSelection,
} from "@/lib/sends/selection";
import {
  SELECT_ALL_MATCHING_PARAM,
  SELECTED_ID_PARAM,
  SNAIL_MAIL_SELECTION_LIMIT,
} from "@/lib/sends/selectionForm";
import {
  SNAIL_MAIL_BATCH_CAP,
  planSnailMailBatch,
  type PlannedLetter,
} from "@/lib/snailmail/batch";
import {
  LIVE_MODE_BADGE,
  LIVE_MODE_BADGE_NOTE,
  LIVE_MODE_CONFIRM_FIELD,
  LIVE_MODE_CONFIRMATION,
  TEST_MODE_BADGE,
  TEST_MODE_EXPLANATION,
} from "@/lib/snailmail/copy";
import { describeLetterCostEstimate, sumLetterCosts } from "@/lib/snailmail/cost";
import { SNAIL_MAIL_SKIP_LABEL } from "@/lib/snailmail/preflight";
import {
  AGREEMENT_PARAM,
  CAP_FIELD,
  PREVIEW_SEND_FIELD,
  RECIPIENT_ID_FIELD,
  SNAIL_MAIL_BASE_URL_REFUSAL,
  SNAIL_MAIL_CAP_NOTE,
  attestationWarning,
  isPublicBaseUrl,
  snailMailActionState,
} from "@/lib/snailmail/screen";
import {
  snailMailConfigured,
  stannpSettings,
  stannpTemplateMappings,
} from "@/lib/snailmail/settings";
import { publishedDocuments } from "@/lib/legal/documents";
import { requireOperator } from "@/lib/auth/page";
import {
  postSnailMailBatchAction,
  previewSnailMailLetterAction,
  testSnailMailBatchAction,
  updateLetterAddressAction,
} from "./actions";

// The Snail Mail confirm screen (SHA-6073 / GH #54 Part C) — the operator
// surface over Part B's engine, and the step where money is committed.
//
// A GET SCREEN rather than the spec's word "dialog", mirroring
// /sends/send-now, and the three reasons at the top of that file all hold
// here with more force, because this one spends money:
//   - it is a READ. The page itself posts nothing, creates nothing and
//     claims nothing (`planSnailMailBatch` is reads only); the only things
//     that touch Stannp are the forms it renders, each a server action that
//     re-asks every gate.
//   - the selection is in the URL, so a refusal is reproducible, and the
//     pre-flight an operator saw can be handed to a colleague and re-read.
//   - it works with JavaScript off, like the other four bulk actions: it is
//     the fifth `formAction` destination of the /sends selection form.
//
// Everything below renders INLINE in the page's own tree — no sub-component
// — for the reason the /sends page states: the DB-backed screen tests walk
// the element tree a server component returns and do not invoke function
// components, and every sentence this screen is accepted on has to be
// visible to them.
export const dynamic = "force-dynamic";

function toSearchParams(raw: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    // A REPEATED parameter is the normal case: `?id=1&id=2&id=3` is what a
    // page of checkboxes submits, so every value is appended rather than the
    // first one winning.
    if (typeof value === "string") params.append(key, value);
    else if (Array.isArray(value)) for (const one of value) params.append(key, one);
  }
  return params;
}

/**
 * The selection, re-emitted as each form's hidden fields — the same
 * re-serialisation rule as /sends/send-now's, for the same two reasons: the
 * actions receive exactly the vocabulary `parseSendSelection` reads, and a
 * selection that parsed one way here cannot re-parse differently there.
 */
function selectionFields(selection: SendSelection): [string, string][] {
  if (selection.mode === "ids") {
    return selection.ids.map((id) => [SELECTED_ID_PARAM, String(id)]);
  }
  return [
    [SELECT_ALL_MATCHING_PARAM, String(selection.confirmedCount)],
    ...sendListParams({ ...selection.query, page: 1 }).entries(),
  ];
}

/** UTC to the minute, the shape every list screen in this lane uses. */
function utc(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 16);
}

export default async function SnailMailConfirmPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  await requireOperator("/sends");
  const params = toSearchParams(raw);
  const backTo = sendListHref(parseSendListQuery(params));
  const ok = typeof raw.ok === "string" ? raw.ok : undefined;
  const msg = typeof raw.msg === "string" ? raw.msg : undefined;

  // The same availability rule the /sends Actions menu renders the button
  // from. Re-asked here because this page has its own URL: a bookmark must
  // land on the reason, not on a screen that offers Stannp calls a disabled
  // menu said were unavailable.
  const [configured, settings] = await Promise.all([snailMailConfigured(), stannpSettings()]);
  const state = snailMailActionState({ configured, enabled: settings.enabled });

  const parsed = parseSendSelection(params);
  const resolved = parsed.ok
    ? await resolveSendSelection(parsed.selection, SNAIL_MAIL_SELECTION_LIMIT)
    : null;
  const error = !parsed.ok ? parsed.error : resolved !== null && !resolved.ok ? resolved.error : null;
  const fields = parsed.ok ? selectionFields(parsed.selection) : [];

  // The Agreement dropdown's source (GH #54 § 2): documents that have a
  // Stannp template mapping, among those in force — a retired agreement
  // cannot carry a new letter whatever its mapping says, and the classifier
  // would skip every recipient anyway. Defaults to the in-force MSA.
  const mappings = await stannpTemplateMappings();
  const mappedDocs = (await publishedDocuments()).filter(({ doc }) => mappings.has(doc.id));
  const requestedDoc = (() => {
    const raw2 = params.get(AGREEMENT_PARAM);
    return raw2 !== null && /^\d+$/.test(raw2) ? Number(raw2) : null;
  })();
  const chosen =
    mappedDocs.find(({ doc }) => doc.id === requestedDoc) ??
    mappedDocs.find(({ doc }) => doc.kind === "msa") ??
    mappedDocs[0] ??
    null;
  const mapping = chosen === null ? undefined : mappings.get(chosen.doc.id);
  const warning =
    chosen !== null && mapping !== undefined
      ? attestationWarning(mapping.confirmedVersion, chosen.current.version)
      : null;

  // The server-computed pre-flight: dedupe, classify, name every skip. Reads
  // only — nothing on this page posts, creates or claims.
  const plan =
    error === null && state.offered && chosen !== null && mapping !== undefined && resolved !== null && resolved.ok
      ? await planSnailMailBatch(
          resolved.sends.map((send) => send.id),
          chosen.doc.id,
          mapping.stannpTemplateId,
        )
      : null;

  const postable: PlannedLetter[] = plan?.letters.filter((l) => l.item.action !== "skip") ?? [];
  const useSend = postable.filter((l) => l.item.action === "use-send");
  const newSend = postable.filter((l) => l.item.action === "new-send");
  const skipped = plan?.letters.filter((l) => l.item.action === "skip") ?? [];

  // The most recent TEST letter per planned send, for the chosen template:
  // the preview's sample PDF and the cost estimate both read from these rows
  // (GH #54 § 2: "sum of the test responses' cost where available").
  const useSendIds = useSend.map((l) => (l.item.action === "use-send" ? l.item.sendId : 0));
  const testLetters =
    useSendIds.length === 0 || mapping === undefined
      ? []
      : await prisma.snailMailLetter.findMany({
          where: {
            testMode: true,
            stannpTemplateId: mapping.stannpTemplateId,
            sendId: { in: useSendIds },
          },
          orderBy: { createdAt: "desc" },
        });
  const latestTest = new Map<number, (typeof testLetters)[number]>();
  for (const letter of testLetters) {
    if (!latestTest.has(letter.sendId)) latestTest.set(letter.sendId, letter);
  }

  // The estimate the confirm line renders, VERBATIM from
  // describeLetterCostEstimate: a new-send recipient has no test row and no
  // quote, so it counts as missing — "per Stannp pricing", never "$0".
  const costs = postable.map((l) =>
    l.item.action === "use-send" ? (latestTest.get(l.item.sendId)?.cost ?? null) : null,
  );
  const estimate = describeLetterCostEstimate(sumLetterCosts(costs));

  // The incomplete-address rows' stored values and split proposals, for the
  // inline editor. The proposal is a SUGGESTION the operator confirms —
  // `recognized: false` means the whole free text is proposed as the street
  // line — and the stored structured value, where one exists, wins over it.
  const incompleteIds = skipped
    .filter((l) => l.item.action === "skip" && l.item.reason === "incomplete_address")
    .map((l) => l.recipientId);
  const incompleteRecipients =
    incompleteIds.length === 0
      ? []
      : await prisma.recipient.findMany({ where: { id: { in: incompleteIds } } });
  const recipientById = new Map(incompleteRecipients.map((row) => [row.id, row]));

  const baseUrlOk = isPublicBaseUrl(process.env.APP_BASE_URL);

  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <h1 className="text-2xl font-semibold">Snail Mail</h1>
      <p className="mt-1 flex flex-wrap items-center gap-2 text-sm">
        <span
          className={`rounded px-2 py-0.5 text-xs font-medium ${
            settings.testMode
              ? "bg-slate-100 text-slate-700"
              : "border border-red-300 bg-red-50 text-red-800"
          }`}
        >
          {settings.testMode ? TEST_MODE_BADGE : LIVE_MODE_BADGE}
        </span>
        <span className="text-slate-600">
          {settings.testMode ? TEST_MODE_EXPLANATION : LIVE_MODE_BADGE_NOTE}
        </span>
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

      {!state.offered ? (
        <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-slate-900">
          <p className="font-medium">{state.reason}</p>
          <p className="mt-2">
            <Link href="/settings/snail-mail" className="text-blue-700">
              Settings → Snail mail
            </Link>
          </p>
        </div>
      ) : error !== null ? (
        <div className="mt-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-slate-900">
          {error}
        </div>
      ) : chosen === null || mapping === undefined ? (
        <div className="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-slate-900">
          <p className="font-medium">
            No agreement in force has a Stannp letter template mapped, so there is nothing a
            letter could carry.
          </p>
          <p className="mt-2">
            <Link href="/settings/snail-mail" className="text-blue-700">
              Map a template in Settings → Snail mail
            </Link>
          </p>
        </div>
      ) : plan === null ? null : (
        <>
          {/* ── The agreement (GH #54 § 2) ──────────────────────────────────
              A GET form back to this same screen: choosing an agreement is a
              navigation, not a commitment, and the selection rides along as
              hidden fields so it cannot be lost by re-choosing. */}
          <section className="mt-6 rounded-lg border border-slate-200 p-4">
            <h2 className="font-medium">Agreement</h2>
            <form method="get" action="/sends/snail-mail" className="mt-2 flex flex-wrap items-end gap-3 text-sm">
              {fields.map(([name, value]) => (
                <input key={`${name}=${value}`} type="hidden" name={name} value={value} />
              ))}
              <label className="text-xs text-slate-700">
                <span className="block">Agreement</span>
                <select
                  name={AGREEMENT_PARAM}
                  defaultValue={String(chosen.doc.id)}
                  className="mt-1 rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
                >
                  {mappedDocs.map(({ doc }) => (
                    <option key={doc.id} value={String(doc.id)}>
                      {doc.title}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="submit"
                className="rounded border border-slate-300 px-3 py-1.5 text-xs text-slate-700"
              >
                Change agreement
              </button>
            </form>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm text-slate-700">
              <dt className="text-slate-500">Stannp template</dt>
              <dd>
                {mapping.label} <span className="text-slate-500">(#{mapping.stannpTemplateId})</span>
              </dd>
              <dt className="text-slate-500">Letter contains</dt>
              <dd>
                {mapping.confirmedVersion === null
                  ? "no attested version"
                  : `version ${mapping.confirmedVersion} (attested)`}
                {" · "}version {chosen.current.version} is published
              </dd>
            </dl>
            {warning !== null ? (
              <p className="mt-2 rounded border border-amber-300 bg-amber-50 p-2 text-sm text-amber-900">
                {warning} The letter text lives in Stannp, so this app cannot check it — only
                warn.
              </p>
            ) : null}
          </section>

          {/* ── Pre-flight (GH #54 § 2) ─────────────────────────────────────
              Server-computed from the selection: dedupe by recipient, then
              every skipped recipient with the engine's own reason — the same
              classifier the batch re-runs at action time. */}
          <section className="mt-6 rounded-lg border border-slate-200 p-4">
            <h2 className="font-medium">Pre-flight</h2>
            {/* Whole phrases as single template strings, not JSX fragments
                per word: the screen tests read the tree's text with a space
                between nodes, so "recipient" + "s" would read "recipient s"
                and the asserted sentence would be unmatchable. */}
            <p className="mt-2 text-sm text-slate-700">
              {`${plan.letters.length} recipient${plan.letters.length === 1 ? "" : "s"} after dedupe (several selected sends for one person produce one letter): `}
              <strong>{`${postable.length} letter${postable.length === 1 ? "" : "s"} would be posted`}</strong>
              {` — ${useSend.length} on existing sends, ${newSend.length} on a new send — and `}
              <strong>{`${skipped.length} skipped`}</strong>.
            </p>
            {newSend.length > 0 ? (
              <p className="mt-1 text-sm text-slate-600">
                A new send is created at live posting for a recipient whose earlier send was
                superseded (their old link is dead and is never printed): it carries{" "}
                {plan.currentVersion === null ? "the current version" : `v${plan.currentVersion}`}{" "}
                and a fresh live link. Their old send is untouched.
              </p>
            ) : null}

            {skipped.length > 0 ? (
              <ul className="mt-3 space-y-3 text-sm">
                {skipped.map((letter) => {
                  const item = letter.item;
                  if (item.action !== "skip") return null;
                  const recipient = recipientById.get(letter.recipientId);
                  const stored =
                    recipient === undefined ? null : normalizeRecipientInput(recipient);
                  const proposal =
                    recipient === undefined
                      ? null
                      : proposeAddressSplit(recipient.address ?? "");
                  return (
                    <li
                      key={letter.recipientId}
                      className="rounded border border-amber-200 bg-amber-50 p-3"
                    >
                      <p>
                        <strong>{letter.displayName}</strong>{" "}
                        <span className="text-slate-500">· {letter.email}</span>
                      </p>
                      <p className="mt-1 text-amber-900">{SNAIL_MAIL_SKIP_LABEL[item.reason]}</p>
                      {item.reason === "incomplete_address" &&
                      item.missingFields !== undefined &&
                      item.missingFields.length > 0 ? (
                        <p className="mt-1 text-amber-900">
                          Missing: <strong>{item.missingFields.join(", ")}</strong>
                        </p>
                      ) : null}

                      {/* The inline editor (GH #54 § 2): structured columns
                          only, pre-filled with what is stored, else with the
                          split PROPOSED from the free text — a suggestion the
                          operator confirms, never a silent write. The free
                          text itself is shown for reference and never touched,
                          and no country is ever proposed or defaulted. */}
                      {item.reason === "incomplete_address" && recipient !== undefined && stored !== null && proposal !== null ? (
                        <form action={updateLetterAddressAction} className="mt-3 border-t border-amber-200 pt-3">
                          {fields.map(([name, value]) => (
                            <input key={`${name}=${value}`} type="hidden" name={name} value={value} />
                          ))}
                          <input type="hidden" name={AGREEMENT_PARAM} value={String(chosen.doc.id)} />
                          <input
                            type="hidden"
                            name={RECIPIENT_ID_FIELD}
                            value={String(letter.recipientId)}
                          />
                          <p className="text-xs text-slate-700">
                            Free-text address on file:{" "}
                            {recipient.address ? (
                              <span className="text-slate-900">{recipient.address}</span>
                            ) : (
                              <span className="text-slate-500">none</span>
                            )}
                            . Saving fills the structured fields below only — the free text is
                            never changed, and nothing is mailed by saving.
                          </p>
                          {proposal.recognized ? (
                            <p className="mt-1 text-xs text-slate-600">
                              The boxes are pre-filled from a suggested split of the free text —
                              check it before saving. No country is ever suggested.
                            </p>
                          ) : recipient.address ? (
                            <p className="mt-1 text-xs text-slate-600">
                              The free text did not read as a splittable address, so it is
                              proposed as the street line only — fill the rest by hand.
                            </p>
                          ) : null}
                          <div className="mt-2 grid grid-cols-2 gap-2">
                            {STRUCTURED_ADDRESS_FIELDS.map((field) => (
                              <label key={field} className="text-xs text-slate-700">
                                <span className="block">{RECIPIENT_FIELD_LABELS[field]}</span>
                                <input
                                  name={field}
                                  defaultValue={
                                    stored[field] !== "" ? stored[field] : proposal.proposed[field]
                                  }
                                  className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
                                />
                              </label>
                            ))}
                          </div>
                          <button
                            type="submit"
                            className="mt-2 rounded border border-slate-900 px-3 py-1.5 text-xs text-slate-900"
                          >
                            Save address
                          </button>
                        </form>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-slate-600">Nothing is skipped.</p>
            )}
          </section>

          {/* ── Preview and test (GH #54 § 2) ───────────────────────────────
              Both run Stannp with test=true: a sample PDF comes back, nothing
              is dispatched, nothing is charged, and NO SendEvent is written —
              Part B's invariant, and these forms are thin wrappers over that
              same path, not a way around it. */}
          <section className="mt-6 rounded-lg border border-slate-200 p-4">
            <h2 className="font-medium">Preview and test</h2>
            <p className="mt-1 text-sm text-slate-600">{TEST_MODE_EXPLANATION}</p>
            {useSend.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">
                Nothing here can be previewed: no planned letter rides an existing send.
                {newSend.length > 0
                  ? " A recipient who needs a new send is only tested when posting live, because a test run must not create a send."
                  : ""}
              </p>
            ) : (
              <div className="mt-3 flex flex-wrap items-end gap-4">
                <form action={previewSnailMailLetterAction} className="flex flex-wrap items-end gap-2 text-sm">
                  {fields.map(([name, value]) => (
                    <input key={`${name}=${value}`} type="hidden" name={name} value={value} />
                  ))}
                  <input type="hidden" name={AGREEMENT_PARAM} value={String(chosen.doc.id)} />
                  <label className="text-xs text-slate-700">
                    <span className="block">Recipient</span>
                    <select
                      name={PREVIEW_SEND_FIELD}
                      className="mt-1 rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
                    >
                      {useSend.map((letter) => (
                        <option
                          key={letter.recipientId}
                          value={letter.item.action === "use-send" ? String(letter.item.sendId) : ""}
                        >
                          {letter.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="submit"
                    className="rounded border border-slate-900 px-3 py-1.5 text-xs text-slate-900"
                    title="Runs this one recipient through Stannp's test path. A sample PDF link and the quoted cost appear on their row below. Dispatches nothing, charges nothing, records no send event."
                  >
                    Preview letter
                  </button>
                </form>
                <form action={testSnailMailBatchAction}>
                  {fields.map(([name, value]) => (
                    <input key={`${name}=${value}`} type="hidden" name={name} value={value} />
                  ))}
                  <input type="hidden" name={AGREEMENT_PARAM} value={String(chosen.doc.id)} />
                  <button
                    type="submit"
                    className="rounded border border-slate-900 px-3 py-1.5 text-xs text-slate-900"
                    title="Runs every planned recipient through Stannp's test path and reports pass or fail per recipient. Dispatches nothing, charges nothing, records no send event."
                  >
                    Test the whole batch
                  </button>
                </form>
              </div>
            )}

            {postable.length > 0 ? (
              <table className="mt-4 w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-300 text-slate-500">
                    <th className="px-1.5 py-2">Recipient</th>
                    <th className="px-1.5 py-2">Send</th>
                    <th className="px-1.5 py-2">Last test</th>
                    <th className="px-1.5 py-2">Cost</th>
                    <th className="px-1.5 py-2">Sample PDF</th>
                  </tr>
                </thead>
                <tbody>
                  {postable.map((letter) => {
                    const sendId = letter.item.action === "use-send" ? letter.item.sendId : null;
                    const test = sendId === null ? undefined : latestTest.get(sendId);
                    return (
                      <tr key={letter.recipientId} className="border-b border-slate-100">
                        <td className="px-1.5 py-2">
                          {letter.displayName}{" "}
                          <span className="text-slate-500">· {letter.email}</span>
                        </td>
                        <td className="px-1.5 py-2">
                          {sendId === null ? (
                            <span className="text-slate-500">new send at live post</span>
                          ) : (
                            <Link href={`/sends/${sendId}`} className="text-blue-700">
                              #{sendId}
                            </Link>
                          )}
                        </td>
                        <td className="px-1.5 py-2">
                          {test === undefined ? (
                            <span className="text-slate-400">—</span>
                          ) : (
                            <span title={test.createdAt.toISOString()}>
                              {test.status} · {utc(test.createdAt)}
                            </span>
                          )}
                        </td>
                        <td className="px-1.5 py-2">
                          {test?.cost ? `$${test.cost}` : <span className="text-slate-400">—</span>}
                        </td>
                        <td className="px-1.5 py-2">
                          {test?.pdfUrl ? (
                            <a
                              href={test.pdfUrl}
                              className="text-blue-700"
                              target="_blank"
                              rel="noreferrer"
                            >
                              Sample PDF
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
            ) : null}
          </section>

          {/* ── The live confirm (GH #54 § 2) ───────────────────────────────
              The one step that spends money, and the gates render in its
              place: test mode on → no form; a non-public base URL → no form
              (a letter would print a signing link nobody can reach); live and
              public → the sentence, the cap, the explicit confirmation. The
              action re-asks all three — a missing button is not a gate. */}
          <section className="mt-6 rounded-lg border border-slate-200 p-4">
            <h2 className="font-medium">Post letters</h2>
            {settings.testMode ? (
              <p className="mt-2 text-sm text-slate-700">
                Test mode is on, so live posting is disabled. {TEST_MODE_EXPLANATION} Turn test
                mode off in{" "}
                <Link href="/settings/snail-mail" className="text-blue-700">
                  Settings → Snail mail
                </Link>{" "}
                to post real letters.
              </p>
            ) : !baseUrlOk ? (
              <div className="mt-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-slate-900">
                {SNAIL_MAIL_BASE_URL_REFUSAL}
              </div>
            ) : postable.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">
                Nothing can be posted: every recipient is skipped, and each one&apos;s reason is
                in the pre-flight above.
              </p>
            ) : (
              <form action={postSnailMailBatchAction} className="mt-2 text-sm">
                {fields.map(([name, value]) => (
                  <input key={`${name}=${value}`} type="hidden" name={name} value={value} />
                ))}
                <input type="hidden" name={AGREEMENT_PARAM} value={String(chosen.doc.id)} />
                {/* GH #54's confirm sentence, server-computed, with the
                    estimate VERBATIM from describeLetterCostEstimate — an
                    unquoted batch reads "per Stannp pricing", never "$0". */}
                <p className="text-slate-900">
                  <strong>{postable.length}</strong> letter{postable.length === 1 ? "" : "s"},
                  template <strong>{mapping.label}</strong>, <strong>live mode</strong>,
                  estimated cost <strong>{estimate}</strong>.
                </p>
                <p className="mt-1 text-xs text-slate-600">
                  Estimated from each recipient&apos;s most recent test letter; a letter with no
                  test quote is charged per Stannp pricing. Posted sequentially — one
                  recipient&apos;s failure does not stop the rest, and a letter already posted
                  for a send is refused by the double-post guard rather than posted twice.
                </p>
                <label className="mt-3 block text-xs text-slate-700">
                  <span className="block">Batch cap</span>
                  <input
                    name={CAP_FIELD}
                    inputMode="numeric"
                    defaultValue={String(SNAIL_MAIL_BATCH_CAP)}
                    className="mt-1 w-24 rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
                  />
                  <span className="mt-1 block text-slate-600">{SNAIL_MAIL_CAP_NOTE}</span>
                </label>
                <label className="mt-3 block rounded border border-amber-300 bg-amber-50 p-3">
                  <input name={LIVE_MODE_CONFIRM_FIELD} type="checkbox" className="mr-2" />
                  <span className="font-medium text-slate-900">{LIVE_MODE_CONFIRMATION}</span>
                  <span className="mt-1 block text-xs text-slate-700">
                    Required every time. Nothing is posted without it.
                  </span>
                </label>
                <button
                  type="submit"
                  className="mt-3 rounded bg-slate-900 px-4 py-2 text-sm text-white"
                  title="Posts one letter per planned recipient through Stannp, live. This is the only button on this screen that spends money."
                >
                  Post {postable.length} letter{postable.length === 1 ? "" : "s"} now
                </button>
              </form>
            )}
          </section>
        </>
      )}

      <p className="mt-8 text-sm">
        <Link href={backTo} className="text-blue-700">
          ← Back to the list
        </Link>
      </p>
    </main>
  );
}
