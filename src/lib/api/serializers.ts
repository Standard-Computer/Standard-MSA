// API JSON shapes (SHA-2960). PURE.
//
// One place turns Prisma rows into wire objects, so the REST responses, the
// webhook payloads and the OpenAPI schemas describe the SAME shapes. Inputs
// are structural (just the fields each serializer reads) so this module
// never imports the persistence layer.

import { elideBulkyMeta } from "@/lib/sends/lifecycle";
import { isSupersededSend } from "@/lib/sends/superseded";
import { sendUrl } from "@/lib/sends/tokens";

export function apiBaseUrl(req?: Request): string {
  const env = process.env.APP_BASE_URL?.trim();
  if (env) return env.replace(/\/+$/, "");
  if (req) return new URL(req.url).origin;
  return "http://localhost:3000";
}

// ── Contacts ────────────────────────────────────────────────────────────────

export type ContactRow = {
  id: number;
  email: string;
  fullName: string | null;
  companyName: string | null;
  legalName: string | null;
  address: string | null;
  phone: string | null;
  // SHA-5899 / GH #54: the structured address, null until captured.
  addressLine1: string | null;
  addressLine2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  createdAt: Date;
};

export function serializeContact(row: ContactRow) {
  return {
    id: row.id,
    email: row.email,
    name: row.fullName,
    company: row.companyName,
    legalName: row.legalName,
    address: row.address,
    phone: row.phone,
    // Emitted with the SAME names the request accepts, so a caller does not
    // have to learn two vocabularies for one address. Pinned against
    // ContactSchema in tests/api/openapi.test.ts.
    addressLine1: row.addressLine1,
    addressLine2: row.addressLine2,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    country: row.country,
    createdAt: row.createdAt.toISOString(),
  };
}

// ── Sends ───────────────────────────────────────────────────────────────────

export type SendEventRow = {
  type: string;
  occurredAt: Date;
  metaJson: string;
};

export type SendRow = {
  id: number;
  token: string;
  status: string;
  origin: string | null;
  createdAt: Date;
  sentAt: Date | null;
  acceptedAt: Date | null;
  recipient: ContactRow;
  documentVersion: {
    version: number;
    document: { slug: string; title: string; retiredAt: Date | null };
  };
  acceptance: { acceptedAt: Date; acceptorName: string | null } | null;
};

export function serializeSend(send: SendRow, baseUrl: string) {
  return {
    id: send.id,
    status: send.status,
    /** The unique per-recipient URL — the reason a calling tool exists. */
    documentUrl: sendUrl(baseUrl, send.token),
    /**
     * The agreement behind this send has been replaced, so `documentUrl` no
     * longer offers a signing page (SHA-5875 / GH #45).
     *
     * Derived, read-only and add-only. It is deliberately NOT a `status`
     * value: `status` is a monotonic cache of the append-only event trail,
     * and this is reversible — republishing the document puts it back in
     * force and clears this. So an integration that switched on `status`
     * keeps working, and one that wants to know whether a signature is still
     * obtainable reads this instead of guessing.
     *
     * The DOCUMENT fact, not "the link is dead": combined with `acceptance`
     * it answers both questions, and a send that was accepted before the
     * supersede still has a working link to the copy that was signed.
     */
    superseded: isSupersededSend(send),
    /**
     * Which door created this send (SHA-5893 / GH #50): `"operator"`,
     * `"api"`, or null for a send that predates the column.
     *
     * Add-only and read-only. Null is NOT "operator": no backfill ran,
     * because a Send row is acceptance evidence and stamping a guessed
     * provenance onto one would be inventing a fact. An integration that
     * wants to find its own sends reads `"api"` and treats null as unknown.
     */
    origin: send.origin,
    document: {
      slug: send.documentVersion.document.slug,
      title: send.documentVersion.document.title,
      version: send.documentVersion.version,
    },
    contact: serializeContact(send.recipient),
    createdAt: send.createdAt.toISOString(),
    sentAt: send.sentAt?.toISOString() ?? null,
    acceptedAt: send.acceptedAt?.toISOString() ?? null,
    acceptance: send.acceptance
      ? {
          acceptedAt: send.acceptance.acceptedAt.toISOString(),
          acceptorName: send.acceptance.acceptorName,
        }
      : null,
  };
}

/**
 * One event for the wire — meta ELIDED, never verbatim (SHA-5823).
 *
 * A declined event's meta holds the whole frozen agreement, merged with this
 * recipient's legal name and address. This response is reachable with a
 * `sends:read`-only key, which is narrower than any document scope — the
 * same key is 403 on `/api/v1/documents/{slug}/versions` — so returning the
 * column as it sits would publish a contract body on a lifecycle endpoint.
 * `elideBulkyMeta` is shared with the operator's Detail cell so the two
 * cannot diverge again; the body itself stays on the operator-gated
 * evidence downloads.
 */
export function serializeSendEvent(event: SendEventRow) {
  let meta: unknown = {};
  try {
    const parsed: unknown = JSON.parse(event.metaJson);
    // A non-object blob has no keys to elide and is passed through as before.
    meta =
      parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
        ? elideBulkyMeta(parsed as Record<string, unknown>)
        : parsed;
  } catch {
    // A malformed blob loses its meta, not the event.
  }
  return { type: event.type, occurredAt: event.occurredAt.toISOString(), meta };
}

// ── Documents ───────────────────────────────────────────────────────────────

export type DocumentVersionRow = {
  version: number;
  changelog: string | null;
  publishedAt: Date | null;
  createdAt: Date;
};

export function serializeDocumentVersion(row: DocumentVersionRow) {
  return {
    version: row.version,
    changelog: row.changelog,
    published: row.publishedAt !== null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export type DocumentRow = {
  slug: string;
  title: string;
  kind: string;
  retiredAt: Date | null;
};

/**
 * One document for the wire.
 *
 * `retiredAt` is the one field that distinguishes a SUPERSEDED agreement from
 * the one in force (SHA-5853 / GH #42). `GET /documents` is the operator's
 * full inventory, so after a second MSA is published a caller sees two
 * `msa`-kind documents that both have a published `currentVersion`; without
 * this field nothing on the wire says which one an install stands behind, and
 * a caller that got the publish 409 could not afterwards verify the outcome
 * it was told about. Add-only, so it breaks no existing caller.
 *
 * The TIMESTAMP and not a derived `retired` boolean beside it: the domain
 * layer makes the same choice for the same reason (see the note at the top of
 * src/lib/legal/documents.ts). One field cannot disagree with itself, and
 * `retiredAt !== null` is the boolean for a caller that only wants that.
 */
export function serializeDocument(
  doc: DocumentRow,
  currentVersion: number | null,
  versions?: DocumentVersionRow[],
) {
  return {
    slug: doc.slug,
    title: doc.title,
    kind: doc.kind,
    currentVersion,
    retiredAt: doc.retiredAt?.toISOString() ?? null,
    ...(versions ? { versions: versions.map(serializeDocumentVersion) } : {}),
  };
}

// ── Webhooks ────────────────────────────────────────────────────────────────

export type WebhookRow = {
  id: number;
  url: string;
  eventsJson: string;
  active: boolean;
  createdAt: Date;
  revokedAt: Date | null;
};

export function webhookEvents(row: Pick<WebhookRow, "eventsJson">): string[] {
  try {
    const parsed: unknown = JSON.parse(row.eventsJson);
    if (Array.isArray(parsed)) return parsed.filter((e): e is string => typeof e === "string");
  } catch {
    // Treated as [] = all events.
  }
  return [];
}

export function serializeWebhook(row: WebhookRow) {
  return {
    id: row.id,
    url: row.url,
    /** [] means "all events". */
    events: webhookEvents(row),
    active: row.active && row.revokedAt === null,
    createdAt: row.createdAt.toISOString(),
  };
}

export type WebhookDeliveryRow = {
  id: number;
  eventType: string;
  status: string;
  attempts: number;
  nextAttemptAt: Date;
  lastStatusCode: number | null;
  lastError: string | null;
  deliveredAt: Date | null;
  createdAt: Date;
};

export function serializeWebhookDelivery(row: WebhookDeliveryRow) {
  return {
    id: row.id,
    event: row.eventType,
    status: row.status,
    attempts: row.attempts,
    nextAttemptAt: row.status === "pending" ? row.nextAttemptAt.toISOString() : null,
    lastStatusCode: row.lastStatusCode,
    lastError: row.lastError,
    deliveredAt: row.deliveredAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}
