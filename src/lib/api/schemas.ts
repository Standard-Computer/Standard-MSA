// Request/response schemas for /api/v1 (SHA-2960). PURE.
//
// zod is the single source: routes validate requests with these, and
// openapi.ts turns the same objects into the published OpenAPI document —
// so the spec cannot drift from what the handlers actually enforce.
//
// Requests are TOLERANT (unknown keys stripped, not rejected): the stated
// ergonomic bar is that an AI caller posting `{"email": "x@y.com"}` — and
// nothing else — gets an MSA out the door.

import { z } from "zod";
import { SEND_EVENT_TYPES } from "@/lib/sends/lifecycle";
import { SEND_ORIGINS } from "@/lib/sends/origin";
import { BULK_SKIP_CODES } from "@/lib/sends/selectionForm";
import { API_SCOPES } from "./keys";
import { WEBHOOK_EVENT_TYPES } from "./webhooks";

// Lives here (not idempotency.ts, which imports the db client) so the PURE
// spec module can publish the same limit the handler enforces.
export const IDEMPOTENCY_KEY_MAX_LENGTH = 200;

/**
 * The structured postal address (SHA-5899 / GH #54), shared by the request
 * fields and the Contact response so the two cannot describe it differently.
 *
 * A letter is addressed from these parts, because a print vendor addresses an
 * envelope from separate lines and cannot parse one free-text blob. They sit
 * BESIDE `address`, which is untouched — see its description above.
 *
 * `country` is documented as never defaulted here, which is the honest
 * contract: this app will not invent a country to print on an envelope.
 */
const STRUCTURED_ADDRESS_FIELD_SCHEMAS = {
  addressLine1: z.string().max(200).describe("Street address, line 1.").optional(),
  addressLine2: z.string().max(200).describe("Street address, line 2.").optional(),
  city: z.string().max(100).describe("City / town.").optional(),
  state: z.string().max(100).describe("State or province.").optional(),
  postalCode: z.string().max(20).describe("ZIP / postal code.").optional(),
  country: z
    .string()
    .max(60)
    .describe(
      "Country as an ISO 3166-1 alpha-2 code, e.g. US. Stored upper-cased and NEVER defaulted " +
        "or inferred: an omitted country stays unset rather than becoming one we guessed.",
    )
    .optional(),
};

export const CONTACT_FIELDS = {
  email: z.email().max(320).describe("Contact email address."),
  name: z.string().max(200).describe("Contact full name.").optional(),
  company: z.string().max(200).describe("Trading/company name.").optional(),
  legalName: z.string().max(200).describe("Legal entity name used in the contract.").optional(),
  address: z
    .string()
    .max(500)
    .describe(
      "Postal address as one line of free text. Still the primary address field: it is what " +
        "`{{client_address}}` prints, and the structured fields below never overwrite or " +
        "reformat it.",
    )
    .optional(),
  phone: z.string().max(60).describe("Phone number.").optional(),
  // SHA-5899 / GH #54. ADD-ONLY: a request that omits every one of these
  // behaves exactly as it did before they existed.
  ...STRUCTURED_ADDRESS_FIELD_SCHEMAS,
};

export const ContactCreateSchema = z
  .object(CONTACT_FIELDS)
  .describe("Create (or enrich, matched by email) a contact.");

export const SendCreateSchema = z
  .object({
    ...CONTACT_FIELDS,
    email: CONTACT_FIELDS.email.optional(),
    contactId: z.int().positive().describe("Send to an existing contact instead of (or as well as) `email`.").optional(),
    documentSlug: z
      .string()
      .max(80)
      .describe('Which document to send, e.g. "msa". Optional when the instance has exactly one published document (or one with the slug "msa").')
      .optional(),
    deliver: z
      .boolean()
      .describe("Email the unique link to the contact (default true). With false, the send and its URL are created for the caller to deliver.")
      .optional(),
  })
  .describe("Create one MSA send. `email` alone is enough; everything else is optional.");

// Authoring (SHA-3086). The slug pattern mirrors
// src/lib/legal/authoringRules.ts: it becomes a public /legal URL segment.
export const DocumentCreateSchema = z
  .object({
    slug: z
      .string()
      .regex(/^[a-z0-9-]{1,80}$/)
      .describe(
        'URL slug, fixed at creation, e.g. "msa" or "hipaa-baa". Lowercase a-z, 0-9 and hyphens; must not start or end with a hyphen (enforced by the handler).',
      ),
    title: z.string().min(1).max(200).describe("Human title shown on /legal and in sends."),
    // Stays free-form (SHA-5946 / GH #48 §B3): normalization belongs to
    // `createDocument`, which both this endpoint and the /documents form go
    // through, so the two cannot diverge on what a typed name stores.
    kind: z
      .string()
      .max(40)
      .describe(
        'Document kind, e.g. "msa" or "hipaa-baa" (default "msa"). Free-form: whatever you send ' +
          'is normalized to lowercase-kebab, so "Statement of Work" is stored as ' +
          '"statement-of-work". A name that matches a known kind is stored as that kind ' +
          '("Master Service Agreement" → "msa"). The literal "other" is rejected — send the ' +
          "agreement's real name instead. At most 40 characters: a longer name is refused here " +
          "rather than truncated, so send one that already fits (the /documents form accepts a " +
          "longer typed name and shortens it to 40 for you).",
      )
      .optional(),
  })
  .describe("Create a document (an empty shell — add a draft version to give it text).");

export const DocumentVersionCreateSchema = z
  .object({
    bodyMarkdown: z
      .string()
      .min(1)
      .max(500_000)
      .describe("Contract body as Markdown with {{variable}} placeholders."),
    variables: z
      .record(z.string().max(60), z.string().max(2000))
      .describe("Editable defaults for {{tokens}} that are neither MSP- nor client-sourced.")
      .optional(),
    changelog: z.string().max(2000).describe("What changed in this version.").optional(),
  })
  .describe(
    "Open the next DRAFT version. Drafts are publicly invisible until published; a document has at most one open draft.",
  );

export const PublishSchema = z
  .object({
    sendUpdateNotices: z
      .boolean()
      .describe("Also email an update notice to prior recipients who hold an older version (default false — notices are never automatic).")
      .optional(),
    audience: z
      .enum(["all", "accepted"])
      .describe('Audience for the update notices (default "all" stale recipients).')
      .optional(),
    retirePrevious: z
      .boolean()
      .describe(
        "Required to publish a second agreement of a kind that only one of may be in force at " +
          "a time (today: msa). Without it, publishing while another MSA is in force returns 409 " +
          "`conflict` naming that document and writes nothing; with it, that document is retired " +
          "in the same transaction. It stays readable at its own URL, labelled superseded. " +
          "Ignored for kinds with no such rule, and for republishing an already-published version.",
      )
      .optional(),
  })
  .describe("Publish a draft document version.");

export const WebhookCreateSchema = z
  .object({
    url: z.url().max(1000).describe("HTTPS endpoint to receive signed event POSTs."),
    events: z
      .array(z.enum(WEBHOOK_EVENT_TYPES))
      .max(WEBHOOK_EVENT_TYPES.length)
      .describe("Event types to deliver. Omit (or send []) for all events.")
      .optional(),
  })
  .describe("Subscribe a URL to lifecycle events.");

// ── Response shapes (OpenAPI only; serializers.ts produces them) ────────────

export const ContactSchema = z.object({
  id: z.int(),
  email: z.string(),
  name: z.string().nullable(),
  company: z.string().nullable(),
  legalName: z.string().nullable(),
  address: z.string().nullable(),
  phone: z.string().nullable(),
  // SHA-5899 / GH #54. Returned as well as accepted: an endpoint that stores
  // a field and will not show it back leaves "did that save?" unanswerable,
  // and GH #54's pre-flight reads a contact's address before offering to
  // print it. NULL is a real answer here — "not captured" — exactly as it is
  // for `address` and `phone` above. Pinned against `serializeContact` in
  // both directions in tests/api/openapi.test.ts.
  addressLine1: z.string().nullable(),
  addressLine2: z.string().nullable(),
  city: z.string().nullable(),
  state: z.string().nullable(),
  postalCode: z.string().nullable(),
  country: z.string().nullable(),
  createdAt: z.iso.datetime(),
});

export const SendStatusSchema = z
  .enum(["created", "sent", "delivered", "opened", "bounced", "declined", "accepted"])
  .describe("Furthest point this send has reached; never moves backwards.");

export const SendSchema = z.object({
  id: z.int(),
  status: SendStatusSchema,
  documentUrl: z.url().describe("The unique per-recipient URL for this agreement."),
  superseded: z
    .boolean()
    .describe(
      "The agreement behind this send has been replaced. Derived and read-only: computed from " +
        "the document, not a status value and not writable here. While true, documentUrl " +
        "serves a replacement message naming the agreement in force instead of a signing " +
        "page, and the recipient-facing accept and decline and the operator re-send all " +
        "refuse. Creating a new send against a superseded document is the 409: POST /sends " +
        "with a documentSlug naming one returns a conflict error. Reversible: republishing " +
        "the document puts it back in force and restores its links. An acceptance recorded " +
        "before the supersede is untouched and still readable at documentUrl.",
    ),
  origin: z
    .enum(SEND_ORIGINS)
    .nullable()
    .describe(
      "Which door created this send: \"operator\" for the /sends/new screen, \"api\" for " +
        "POST /sends, \"snail-mail\" for a send the Snail Mail action minted so a letter " +
        "could carry a live link (the recipient's earlier send was superseded, or they " +
        "had never been sent this agreement). Null means NOT RECORDED — a send created " +
        "before this field existed — and is deliberately not read as \"operator\": no " +
        "backfill ran, because a send is acceptance evidence and a guessed provenance on " +
        "one would be a fact nobody observed. Add-only and read-only; set at creation " +
        "and never changed.",
    ),
  document: z.object({ slug: z.string(), title: z.string(), version: z.int() }),
  contact: ContactSchema,
  createdAt: z.iso.datetime(),
  sentAt: z.iso.datetime().nullable(),
  acceptedAt: z.iso.datetime().nullable(),
  acceptance: z
    .object({ acceptedAt: z.iso.datetime(), acceptorName: z.string().nullable() })
    .nullable(),
});

export const DeliveryInfoSchema = z.object({
  attempted: z.boolean(),
  ok: z.boolean(),
  error: z.string().nullable().describe("Why the email could not be sent (the send and its URL still exist)."),
});

export const SendCreatedSchema = SendSchema.extend({ delivery: DeliveryInfoSchema });

/**
 * Why `POST /sends/{id}/deliver` mailed nothing (SHA-5959 / GH #51 §3).
 *
 * The SAME object the operator screens render as a row chip —
 * `BulkSkipReason` in src/lib/sends/selection.ts — published field for field,
 * because #51 says a skip is "a defined response, not a 500: return the skip
 * reason the same way the UI gets it". `code` is the stable half; the two
 * sentences are the operator's wording and may be reworded.
 *
 * The `code` enum is GENERATED from that union rather than copied, so a
 * seventh skip reason added to the eligibility rules is published here
 * automatically instead of reaching an integration undocumented.
 */
export const SendSkipSchema = z.object({
  code: z
    .enum(BULK_SKIP_CODES)
    .describe("Stable machine-readable reason — branch on this, not the sentences."),
  label: z.string().describe("The operator-facing chip, e.g. “Skipped: already sent”."),
  title: z.string().describe("Why, in a sentence, including what to do instead."),
});

export const SendDeliveredSchema = SendSchema.extend({
  delivery: DeliveryInfoSchema,
  skipped: SendSkipSchema.nullable().describe(
    "Null when delivery was attempted. Non-null when an eligibility rule refused it, in which case `delivery` reads attempted:false and carries the same reason.",
  ),
});

export const SendEventSchema = z.object({
  // Enumerated from the one vocabulary (SHA-5898): a caller reacting to this
  // trail has to know `reminder_sent` exists and that it is not a `sent`.
  type: z
    .enum(SEND_EVENT_TYPES)
    .describe(
      "What happened. `clicked` and `viewed` are stronger evidence than `opened` and all " +
        "three report as status `opened`. `reminder_sent` is a reminder WE sent: it changes " +
        "the send's status not at all, it is not a second `sent`, and it does not count in " +
        "any Sent figure. `reminder_stopped` is the recipient asking for no more reminders " +
        "about this one send: also no status change, and NOT a `declined` — the agreement " +
        "is still open and their link still works. `letter_created` and `letter_status` are " +
        "a printed letter about the same agreement (only ever a LIVE one; a test run writes " +
        "no event): no status change either, and `letter_status` is NOT a `delivered` — it " +
        "carries the print vendor's own progress for an envelope, where `delivered` here " +
        "means this install's email reached a mail server.",
    ),
  occurredAt: z.iso.datetime(),
  meta: z
    .record(z.string(), z.unknown())
    .describe(
      "Per-type detail. Free-form, but never an agreement body: a declined event " +
        "freezes the document as presented, and this surface reports it as " +
        "bodyMarkdownChars plus bodyHash rather than the text. Fetch the text from " +
        "the operator-gated evidence download.",
    ),
});

export const DocumentVersionSchema = z.object({
  version: z.int(),
  changelog: z.string().nullable(),
  published: z.boolean(),
  publishedAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});

export const DocumentSchema = z.object({
  slug: z.string(),
  title: z.string(),
  kind: z.string(),
  currentVersion: z.int().nullable().describe("Highest published version, or null while all versions are drafts."),
  retiredAt: z.iso.datetime().nullable().describe("When this document was SUPERSEDED by another of the same kind, or null when it is in force. A superseded agreement keeps its published URL and its citable publicId, but drops out of /legal, the embed and the send picker, and POST /sends refuses it."),
});

export const WebhookSchema = z.object({
  id: z.int(),
  url: z.string(),
  events: z.array(z.string()).describe("[] means all events."),
  active: z.boolean(),
  createdAt: z.iso.datetime(),
});

export const WebhookCreatedSchema = WebhookSchema.extend({
  secret: z.string().describe("HMAC-SHA256 signing secret. Shown ONCE; store it to verify deliveries."),
});

export const WebhookDeliverySchema = z.object({
  id: z.int(),
  event: z.string(),
  status: z.enum(["pending", "delivered", "exhausted"]),
  attempts: z.int(),
  nextAttemptAt: z.iso.datetime().nullable(),
  lastStatusCode: z.int().nullable(),
  lastError: z.string().nullable(),
  deliveredAt: z.iso.datetime().nullable(),
  createdAt: z.iso.datetime(),
});

export const VisitStatsSchema = z.object({
  total: z.int().describe("Visits in range."),
  totalSeconds: z.int().describe("Accrued read-time seconds across those visits."),
  embedded: z.int().describe("Visits arriving through the MSP-site embed."),
  groups: z
    .array(z.object({ key: z.string(), visits: z.int(), seconds: z.int() }))
    .describe("Per-day (YYYY-MM-DD) or per-region buckets, depending on groupBy."),
});

export const ErrorSchema = z.object({
  error: z.object({
    code: z.string().describe("Stable machine-readable code — branch on this, not the message."),
    message: z.string(),
    details: z.array(z.object({ path: z.string(), message: z.string() })).optional(),
  }),
});

export { API_SCOPES };
