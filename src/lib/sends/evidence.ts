// Acceptance, decline, and the evidence record (SHA-2959).
//
// This is the file whose output has to survive a dispute years from now, so
// the AcceptanceRecord is deliberately SELF-CONTAINED: it freezes the merged
// body the recipient actually agreed to, its hash, who they were, and the
// whole event trail up to the signature. Reconstructing any of that by
// re-rendering later would prove what the document says TODAY, which is not
// the question anyone asks.

import { prisma } from "@/lib/db";
import { activeConflict } from "@/lib/legal/authoring";
import type { GeoHint } from "@/lib/visits/visits";
import { parseMergeVars } from "./merge";
import { renderSendDocument } from "./render";
import { appendSendEvent, sendById, sendByToken, type SendWithTrail } from "./sends";
import { isSupersededSend, supersededLinkMessage } from "./superseded";

/** Schema tag on every evidence blob, so a later reader knows the shape. */
export const EVIDENCE_SCHEMA = "standard-msa/acceptance-evidence/1";

/**
 * Schema tag for the DECLINE export (SHA-5823, GH #39).
 *
 * A separate tag rather than a field on the acceptance schema. The two
 * documents assert different things — one is "these words were agreed to",
 * the other is "these words were presented and refused" — and a reader who
 * matched on the acceptance tag must never be handed a refusal under it.
 */
export const DECLINE_EVIDENCE_SCHEMA = "standard-msa/decline-evidence/1";

export type AcceptInput = {
  acceptorName: string;
  ip: string | null;
  userAgent: string | null;
  /**
   * Approximate location derived from the proxy's geo HEADERS, when the
   * install sits behind one that sets them (SHA-5823). Same derivation as the
   * visitor log's, and for the same reason it is derivation and not trust:
   * the headers are the operator's own infrastructure. There is never an
   * external lookup — a self-hosted legal tool does not ship a signer's IP to
   * a third party.
   */
  geo?: GeoHint | null;
};

/** Geo onto an event's meta, and nothing at all when the proxy set nothing. */
function geoMeta(geo: GeoHint | null | undefined): Record<string, string> {
  const meta: Record<string, string> = {};
  if (geo?.country) meta.country = geo.country;
  if (geo?.region) meta.region = geo.region;
  return meta;
}

export type AcceptOutcome =
  | { ok: true; send: SendWithTrail; alreadyAccepted: boolean }
  | { ok: false; error: string };

/**
 * The refusal a voided signature link gets, naming what replaced it
 * (SHA-5875 / GH #45).
 *
 * One async helper rather than `activeConflict()` + the formatter copied at
 * each site. The lookup is `activeConflict()`, which the two create doors
 * already share for exactly the reason given at
 * src/app/sends/actions.ts:70 — so no door can name a different agreement as
 * the one in force. `src/app/sends/actions.ts`'s `resendAction` imports this
 * too; the wording is the same fact, so it is the same string.
 *
 * It lives here and not in ./superseded.ts because that module is PURE and
 * `src/lib/api/serializers.ts` imports it; pulling `activeConflict()` in
 * there would drag prisma into the serializers.
 */
export async function supersededLinkRefusal(send: SendWithTrail): Promise<string> {
  return supersededLinkMessage(send, await activeConflict(send.documentVersion.document));
}

/**
 * Record an acceptance.
 *
 * Idempotent on purpose: a double-submitted form, or a recipient hitting
 * back and re-accepting, returns the FIRST acceptance untouched rather than
 * erroring or writing a second signature. `AcceptanceRecord.sendId` is
 * unique in the schema, so this is also enforced below the application.
 *
 * Accepting after a decline is allowed — a prospect who declines and then
 * changes their mind is a normal human sequence, and the trail keeps both
 * acts. The status column resolves it because `accepted` outranks
 * `declined` (see ./lifecycle.ts), so no special case is needed here.
 *
 * A SUPERSEDED agreement is refused (SHA-5875 / GH #45), and refused HERE
 * rather than in `acceptAction`: a server action is a POST endpoint on its
 * page's path, so a guard on the viewer page would leave the write reachable
 * by anyone who can derive an action id — the same bypass class #44's review
 * caught twice on `createSend()`. This is the chokepoint, so the page's
 * notice is cosmetic and this is the rule.
 */
export async function acceptSend(token: string, input: AcceptInput): Promise<AcceptOutcome> {
  const send = await sendByToken(token);
  if (!send) return { ok: false, error: "This agreement link is not valid." };
  if (send.acceptance) {
    return { ok: true, send, alreadyAccepted: true };
  }
  // AFTER the idempotency check above, deliberately: a recipient who signed
  // before the agreement was superseded still gets their own acceptance back
  // unchanged, which is the half of Sean's ruling that says existing signed
  // acceptances stay intact. Nothing here writes, so no AcceptanceRecord can
  // be created on this path.
  if (isSupersededSend(send)) {
    return { ok: false, error: await supersededLinkRefusal(send) };
  }
  const acceptorName = input.acceptorName.trim().slice(0, 200);
  if (acceptorName === "") {
    return { ok: false, error: "Type your full name to sign." };
  }

  const acceptedAt = new Date();
  // Rendered BEFORE the write so the frozen body is the one on screen when
  // they clicked — but with `acceptedAt` passed in, because on this
  // not-yet-saved row the column is still null and the date tokens would
  // fall through to the unaccepted "the date of acceptance" prose. The
  // signed copy has to NAME the day, and has to be the same document (and
  // therefore the same hash) that a later re-read of this send produces.
  const rendered = await renderSendDocument(send, { acceptedAt });

  try {
    await prisma.$transaction(async (tx) => {
      await appendSendEvent(
        send.id,
        {
          type: "accepted",
          occurredAt: acceptedAt,
          ip: input.ip,
          userAgent: input.userAgent,
          meta: { acceptorName, bodyHash: rendered.bodyHash, ...geoMeta(input.geo) },
        },
        tx,
      );

      // Re-read inside the transaction so the frozen trail INCLUDES the
      // acceptance event itself — evidence that stops one event short of the
      // signature is evidence of everything except the signature.
      const trail = await tx.sendEvent.findMany({
        where: { sendId: send.id },
        orderBy: { occurredAt: "asc" },
      });

      await tx.acceptanceRecord.create({
        data: {
          sendId: send.id,
          acceptedAt,
          acceptorName,
          ip: input.ip,
          userAgent: input.userAgent?.slice(0, 400) ?? null,
          signatureJson: JSON.stringify({ type: "typed", name: acceptorName, acceptedAt }),
          evidenceJson: JSON.stringify({
            schema: EVIDENCE_SCHEMA,
            capturedAt: acceptedAt,
            send: {
              id: send.id,
              token: send.token,
              createdAt: send.createdAt,
              sentAt: send.sentAt,
            },
            recipient: {
              id: send.recipient.id,
              email: send.recipient.email,
              fullName: send.recipient.fullName,
              companyName: send.recipient.companyName,
              legalName: send.recipient.legalName,
              address: send.recipient.address,
              phone: send.recipient.phone,
            },
            document: {
              documentVersionId: send.documentVersionId,
              slug: rendered.slug,
              title: rendered.title,
              version: rendered.version,
              publishedAt: send.documentVersion.publishedAt,
            },
            mergedVars: parseMergeVars(send.mergedVarsJson),
            // The agreed words themselves, not a pointer to them. A contract
            // body is a few KB; a dispute is not.
            bodyMarkdown: rendered.markdown,
            bodyHash: rendered.bodyHash,
            acceptance: {
              acceptedAt,
              acceptorName,
              ip: input.ip,
              userAgent: input.userAgent,
              geo: input.geo ?? null,
            },
            trail: trail.map((e) => ({
              type: e.type,
              occurredAt: e.occurredAt,
              ip: e.ip,
              userAgent: e.userAgent,
              meta: e.metaJson,
            })),
          }),
        },
      });
    });
  } catch {
    // Lost the race against a concurrent accept: the unique sendId refused
    // the second record. The first one stands, which is the right answer.
    const existing = await sendByToken(token);
    if (existing?.acceptance) return { ok: true, send: existing, alreadyAccepted: true };
    return { ok: false, error: "Could not record the acceptance. Please try again." };
  }

  const after = await sendByToken(token);
  return { ok: true, send: after ?? send, alreadyAccepted: false };
}

export type DeclineOutcome = { ok: true } | { ok: false; error: string };

export type DeclineInput = {
  reason: string;
  ip: string | null;
  userAgent: string | null;
  geo?: GeoHint | null;
};

/**
 * Record a decline.
 *
 * Still no `AcceptanceRecord` — nothing was agreed to, and a row in the table
 * that means "signed" would be a lie whatever its columns said. What the
 * decline DOES now freeze (SHA-5823, GH #39) is the document as PRESENTED,
 * into the declined event's own meta: `bodyMarkdown` plus its `bodyHash`.
 *
 * Why the event's meta and not a new table. `SendEvent.metaJson` is already
 * the per-event evidence payload, the trail is already append-only, and the
 * trail is already what every evidence reader walks. Freezing here needs no
 * migration, so a decline's evidence is self-contained on the same terms the
 * acceptance blob is, and the schema stays where it was.
 *
 * Why it must not be re-rendered later instead: a template edit, or a change
 * to the MSP's own address, would silently restate what the recipient
 * refused. "What was on screen when they said no" is the only question a
 * decline record answers.
 *
 * What it costs, so the next reader does not have to measure it: `/sends`
 * loads every send with its whole trail, so a declined send's body is now
 * read on that screen. That is the shape acceptance ALREADY has — the same
 * include pulls `acceptance.evidenceJson`, which holds the full signed body
 * for every accepted send — so this is symmetry rather than a new class of
 * cost. Narrowing that shared include is its own lane; nothing here should
 * be read as a reason to freeze less.
 *
 * The freeze is BEST EFFORT and deliberately cannot fail the decline. A
 * recipient saying no must always be recorded; an install with no MSP
 * identity row, or a render that throws for any other reason, records the
 * decline without the frozen copy, and the evidence surfaces say so rather
 * than presenting a later re-render as the presented text.
 */
export async function declineSend(token: string, input: DeclineInput): Promise<DeclineOutcome> {
  const send = await sendByToken(token);
  if (!send) return { ok: false, error: "This agreement link is not valid." };
  if (send.acceptance) {
    return { ok: false, error: "This agreement has already been accepted." };
  }
  // Decline is refused on a superseded agreement too, not just accept
  // (SHA-5875 / GH #45). The panel carries both buttons, and a link Sean has
  // ruled non-functional must not have a half that still works — a decline
  // writes a `declined` event, which would roll the send's status forward
  // over an agreement this install has already replaced. Same message as
  // accept's, from the same helper.
  if (isSupersededSend(send)) {
    return { ok: false, error: await supersededLinkRefusal(send) };
  }

  let frozen: { bodyMarkdown?: string; bodyHash: string } | null = null;
  try {
    // No `acceptedAt` override: an unaccepted send's date tokens resolve to
    // the generic "the date of acceptance" wording, which is exactly the text
    // the recipient was looking at when they declined.
    const rendered = await renderSendDocument(send);
    frozen =
      rendered.markdown.length > FROZEN_BODY_MAX_CHARS
        ? { bodyHash: rendered.bodyHash }
        : { bodyMarkdown: rendered.markdown, bodyHash: rendered.bodyHash };
  } catch {
    // See the note above: the decline is the fact that must land.
  }

  await appendSendEvent(send.id, {
    type: "declined",
    ip: input.ip,
    userAgent: input.userAgent,
    meta: {
      reason: input.reason.trim().slice(0, 1000) || undefined,
      ...geoMeta(input.geo),
      ...(frozen ?? {}),
    },
  });
  return { ok: true };
}

/**
 * The largest presented body a declined event will inline, in characters.
 *
 * The freeze is the one thing this lane added to the decline WRITE, so it is
 * the one thing that can make that write fail — and the write it would fail
 * is the only record that a recipient refused. Above the bound the event
 * keeps the SHA-256 and drops the text, which GH #39 allows in as many words
 * ("a SHA-256 of the body plus a version reference" when the body is truly
 * too large), so the refusal still lands and the hash still proves what was
 * on screen against any later re-render.
 *
 * 256,000 is a bound on a pathological template, not on a real agreement: a
 * merged MSA measures about 21,000 characters, so this is more than ten times
 * the largest plausible document and far below any size a `text` column
 * minds. It exists so the failure is impossible rather than merely unlikely.
 */
export const FROZEN_BODY_MAX_CHARS = 256_000;

/** The frozen presented body a declined event carries, when it has one. */
export function frozenBodyFrom(metaJson: string): { bodyMarkdown: string; bodyHash: string } | null {
  try {
    const parsed: unknown = JSON.parse(metaJson);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const meta = parsed as { bodyMarkdown?: unknown; bodyHash?: unknown };
    if (typeof meta.bodyMarkdown !== "string" || meta.bodyMarkdown === "") return null;
    if (typeof meta.bodyHash !== "string" || meta.bodyHash === "") return null;
    return { bodyMarkdown: meta.bodyMarkdown, bodyHash: meta.bodyHash };
  } catch {
    return null;
  }
}

/**
 * The hash of the presented body a declined event recorded, text or not.
 *
 * Separate from `frozenBodyFrom` because the two answer different questions.
 * That one asks "can I show the words?" and must have both keys. This asks
 * "was the presented text identified at the time?", which is still true when
 * the body was over `FROZEN_BODY_MAX_CHARS` and only the hash was kept — and
 * a recorded hash is what lets an evidence surface say whether a re-render
 * matches what the recipient actually saw.
 */
export function frozenHashFrom(metaJson: string): string | null {
  try {
    const parsed: unknown = JSON.parse(metaJson);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const hash = (parsed as { bodyHash?: unknown }).bodyHash;
    return typeof hash === "string" && hash !== "" ? hash : null;
  } catch {
    return null;
  }
}

/** The first `declined` event in a trail, by occurrence, or null. */
export function firstDeclineOf(send: SendWithTrail): SendWithTrail["events"][number] | null {
  let first: SendWithTrail["events"][number] | null = null;
  for (const event of send.events) {
    if (event.type !== "declined") continue;
    if (first === null || event.occurredAt < first.occurredAt) first = event;
  }
  return first;
}

/**
 * The decline export blob — the trail plus the frozen presented copy.
 *
 * Built at export time rather than stored, which is the opposite choice from
 * the acceptance record and is right for the opposite reason. An acceptance
 * must freeze its trail AT the signature, because the signature is the
 * moment being evidenced. A decline evidences a refusal that the recipient
 * may still reverse, so the honest document is the whole trail as it stands —
 * including a later acceptance, if there was one. The only thing that has to
 * be frozen is the TEXT, and `declineSend` froze that when it happened.
 */
export function buildDeclineEvidence(send: SendWithTrail, capturedAt: Date): unknown {
  const decline = firstDeclineOf(send);
  const frozen = decline ? frozenBodyFrom(decline.metaJson) : null;
  return {
    schema: DECLINE_EVIDENCE_SCHEMA,
    capturedAt,
    send: {
      id: send.id,
      token: send.token,
      createdAt: send.createdAt,
      sentAt: send.sentAt,
      status: send.status,
    },
    recipient: {
      id: send.recipient.id,
      email: send.recipient.email,
      fullName: send.recipient.fullName,
      companyName: send.recipient.companyName,
      legalName: send.recipient.legalName,
      address: send.recipient.address,
      phone: send.recipient.phone,
    },
    document: {
      documentVersionId: send.documentVersionId,
      slug: send.documentVersion.document.slug,
      title: send.documentVersion.document.title,
      version: send.documentVersion.version,
      publicId: send.documentVersion.publicId,
      publishedAt: send.documentVersion.publishedAt,
    },
    mergedVars: parseMergeVars(send.mergedVarsJson),
    decline: decline
      ? {
          declinedAt: decline.occurredAt,
          ip: decline.ip,
          userAgent: decline.userAgent,
          meta: decline.metaJson,
        }
      : null,
    /** The words that were REFUSED, frozen at decline. Null when the freeze
     *  could not run — never a later re-render passed off as the original. */
    bodyMarkdown: frozen?.bodyMarkdown ?? null,
    /** Read on its own, so an over-size freeze that kept only the hash still
     *  identifies the presented text here rather than reading as no freeze. */
    bodyHash: decline ? frozenHashFrom(decline.metaJson) : null,
    /** Present and later: a decline is reversible, so the trail is live. */
    acceptedAt: send.acceptedAt,
    trail: send.events.map((e) => ({
      type: e.type,
      occurredAt: e.occurredAt,
      ip: e.ip,
      userAgent: e.userAgent,
      meta: e.metaJson,
    })),
  };
}

/** A downloadable evidence export: which kind it is, and under what name. */
export type EvidenceExport = {
  outcome: "accepted" | "declined";
  schema: string;
  filename: string;
  body: unknown;
};

/**
 * The machine-readable export for one send, acceptance OR decline.
 *
 * The acceptance blob is served VERBATIM from storage, as it always was — it
 * is the frozen artefact, and re-deriving it would prove what the document
 * says today. Only the decline branch is built on the fly, for the reason
 * `buildDeclineEvidence` gives.
 *
 * Null when the send neither accepted nor declined: there is no outcome to
 * export, which is the 404 the route has always returned.
 */
export async function sendEvidenceExport(
  sendId: number,
  capturedAt: Date = new Date(),
): Promise<EvidenceExport | null> {
  const send = await sendById(sendId);
  if (!send) return null;

  if (send.acceptance) {
    let body: unknown;
    try {
      body = JSON.parse(send.acceptance.evidenceJson);
    } catch {
      // Unparseable blob: hand back the raw string rather than nothing. This
      // is evidence; a reader deserves whatever is actually stored.
      body = send.acceptance.evidenceJson;
    }
    return {
      outcome: "accepted",
      schema: EVIDENCE_SCHEMA,
      filename: `standard-msa-acceptance-${sendId}.json`,
      body,
    };
  }

  if (firstDeclineOf(send) === null) return null;
  return {
    outcome: "declined",
    schema: DECLINE_EVIDENCE_SCHEMA,
    filename: `standard-msa-decline-${sendId}.json`,
    body: buildDeclineEvidence(send, capturedAt),
  };
}

/** The stored evidence blob for a send, parsed, or null if never accepted. */
export async function evidenceFor(sendId: number): Promise<unknown | null> {
  const record = await prisma.acceptanceRecord.findUnique({ where: { sendId } });
  if (!record) return null;
  try {
    return JSON.parse(record.evidenceJson);
  } catch {
    // Unparseable blob: hand back the raw string rather than nothing. This
    // is evidence; a reader deserves whatever is actually stored.
    return record.evidenceJson;
  }
}
