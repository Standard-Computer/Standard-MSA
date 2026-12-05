import { Prisma } from "@prisma/client";
import { enqueueSendEventWebhooks } from "@/lib/api/webhooks";
import { prisma } from "@/lib/db";
import {
  EMPTY_RECIPIENT_INPUT,
  normalizeRecipientInput,
  type RecipientInput,
  type RecipientInputLike,
} from "./fields";
import { SEND_LIST_ORDER } from "./filters";
import { advanceStatus, type SendEventType } from "./lifecycle";
import { recipientMergeVars } from "./merge";
import type { SendOrigin } from "./origin";
import { newSendToken } from "./tokens";

// Send persistence (SHA-2959). The ONLY writer of Send, SendEvent and
// Recipient — every lifecycle fact in the app arrives through
// `appendSendEvent` below, so there is one place where "what does this event
// do to the send?" is answered.
//
// No `server-only` marker, matching the email lane's DB modules (queue.ts,
// webhooks.ts, send.ts): this code is acceptance evidence and has to be
// reachable from the DB-backed tests, which run under plain node where
// `server-only` throws on import. The client-bundle boundary is held where
// it actually is — the progressive send form imports only the PURE modules
// in this directory (fields, merge, lifecycle, audience), never this one.

/** Accepts either the client or a transaction client, so acceptance can write
 *  its event and its evidence record in ONE transaction. */
type Db = Prisma.TransactionClient;

const SEND_INCLUDE = {
  recipient: true,
  acceptance: true,
  events: { orderBy: { occurredAt: "asc" } },
  documentVersion: { include: { document: true } },
  // SHA-6061 / GH #54 § B7: the letter chips' predicates read these, and a
  // FilterableSend must cost no query — same contract as every include here.
  snailMailLetters: { orderBy: { createdAt: "asc" } },
} satisfies Prisma.SendInclude;

export type SendWithTrail = Prisma.SendGetPayload<{ include: typeof SEND_INCLUDE }>;

export type AppendEventInput = {
  type: SendEventType;
  ip?: string | null;
  userAgent?: string | null;
  meta?: Record<string, unknown>;
  /** Provider-supplied time for projected events; defaults to now. */
  occurredAt?: Date;
};

/**
 * Append one lifecycle event and roll the send's derived status forward.
 *
 * SendEvent is append-only (it is evidence), so this never edits or removes
 * an event, and `advanceStatus` guarantees the status column only ever moves
 * forward — a late bounce webhook cannot un-accept a signed agreement.
 *
 * A missing send is a no-op rather than a throw: the callers are a public
 * beacon and a webhook projection, and neither should 500 because a row was
 * removed between read and write.
 */
export async function appendSendEvent(
  sendId: number,
  input: AppendEventInput,
  db: Db = prisma,
): Promise<void> {
  const send = await db.send.findUnique({
    where: { id: sendId },
    select: { status: true, sentAt: true, acceptedAt: true },
  });
  if (!send) return;

  const occurredAt = input.occurredAt ?? new Date();
  await db.sendEvent.create({
    data: {
      sendId,
      type: input.type,
      occurredAt,
      ip: input.ip ?? null,
      userAgent: input.userAgent?.slice(0, 400) ?? null,
      metaJson: JSON.stringify(input.meta ?? {}),
    },
  });

  const data: Prisma.SendUpdateInput = {};
  const nextStatus = advanceStatus(send.status, input.type);
  if (nextStatus !== send.status) data.status = nextStatus;
  // First occurrence wins for both stamps: a re-send or a replayed signal
  // must not rewrite when this agreement went out or when it was accepted.
  if (input.type === "sent" && !send.sentAt) data.sentAt = occurredAt;
  if (input.type === "accepted" && !send.acceptedAt) data.acceptedAt = occurredAt;
  if (Object.keys(data).length > 0) {
    await db.send.update({ where: { id: sendId }, data });
  }

  // Row writes only (SHA-2960): queue `send.<type>` for any webhook
  // subscriptions; the network happens later in the delivery sweep. The
  // meta rides along for the letter events, whose payload is ids-only
  // (SHA-6061 — see LETTER_EVENT_TYPES in webhooks.ts).
  await enqueueSendEventWebhooks(sendId, input.type, db, input.meta ?? {});
}

/**
 * RecipientInput -> column values ("" becomes NULL, which is what empty means).
 *
 * Derived from EMPTY_RECIPIENT_INPUT's keys rather than hand-listed, because
 * the hand-listed version is how SHA-5899's six structured address columns
 * would have been accepted by the API, validated, and then silently dropped
 * on the way to the database. `email` is lifted out: it is the one required
 * column and must never be nulled.
 */
function toRecipientRow(input: RecipientInput) {
  const row: Record<string, string | null> = { email: input.email };
  for (const field of Object.keys(EMPTY_RECIPIENT_INPUT) as (keyof RecipientInput)[]) {
    if (field === "email") continue;
    row[field] = input[field] || null;
  }
  return row as { email: string } & Record<Exclude<keyof RecipientInput, "email">, string | null>;
}

/** Whatever a Recipient row holds — every optional column, possibly null. */
type ExistingRecipient = Partial<
  Record<Exclude<keyof RecipientInput, "email">, string | null>
>;

/**
 * Non-destructive merge of a new submission over what we already hold. A
 * second send that captured more details enriches the recipient; one that
 * captured fewer does NOT blank what the first one learned, because an
 * operator who leaves a field empty is declining to retype it, not asserting
 * that we should forget it.
 *
 * Key-driven for the same reason `toRecipientRow` is: a field missing from a
 * hand-written list here would be dropped on every repeat send to a contact,
 * which is the half an "it saved the first time" test does not see.
 */
function mergeRecipient(
  input: RecipientInput,
  existing: ExistingRecipient | null,
): RecipientInput {
  const merged = { ...EMPTY_RECIPIENT_INPUT, email: input.email };
  for (const field of Object.keys(EMPTY_RECIPIENT_INPUT) as (keyof RecipientInput)[]) {
    if (field === "email") continue;
    merged[field] = input[field] || existing?.[field] || "";
  }
  return merged;
}

/**
 * Reuse-or-create the recipient for `input.email` with the non-destructive
 * merge above. The one write path for Recipient — the send flow and the
 * API's POST /contacts (SHA-2960) both come through here, so they cannot
 * disagree about what a repeat email does.
 *
 * NORMALIZES what it is given (SHA-5899), rather than trusting the caller to
 * have done it. `createSend` always had; `POST /api/v1/contacts` never did,
 * and handed its request body through untouched — so that door stored
 * untrimmed values, and would have stored a `country` of "us" against a
 * published contract that says the column holds an upper-cased code. One
 * write path is only one set of rules if the rules are applied here.
 *
 * `normalizeRecipientInput` is idempotent, so the already-normalizing caller
 * is unaffected.
 */
export async function upsertRecipient(raw: RecipientInputLike, db: Db = prisma) {
  const input = normalizeRecipientInput(raw);
  const existing = await db.recipient.findFirst({
    where: { email: input.email },
    orderBy: { id: "asc" },
  });
  const merged = mergeRecipient(input, existing);
  return existing
    ? db.recipient.update({ where: { id: existing.id }, data: toRecipientRow(merged) })
    : db.recipient.create({ data: toRecipientRow(merged) });
}

/**
 * Does the reminder policy say to turn reminders on for a new send?
 * (SHA-5999 / GH #52 §4.)
 *
 * READ HERE, with a narrow select, rather than through `reminderPolicy()` —
 * and that is the one deliberate duplication in this module. `policy.ts`
 * carries `import "server-only"`, and this file does not (see the header): it
 * is acceptance evidence, every DB-backed test imports it, and taking a
 * `server-only` dependency would put that marker on the module the whole send
 * lane is built from. The default is the same one `REMINDER_POLICY_DEFAULTS`
 * carries — a missing row is `false`, the only safe answer for a setting whose
 * yes means "start emailing people" — and
 * tests/sends/reminders-autoenable-db.test.ts asserts this function and
 * `reminderPolicy().autoEnableNewSends` agree in all three states, so the two
 * cannot drift.
 */
export async function autoEnableNewSends(): Promise<boolean> {
  const row = await prisma.reminderPolicy.findFirst({
    orderBy: { id: "asc" },
    select: { autoEnableNewSends: true },
  });
  return row?.autoEnableNewSends ?? false;
}

export type CreatedSend = {
  send: SendWithTrail;
  /** The recipient values as merged into this send. */
  merged: RecipientInput;
};

/**
 * Create one unique send: reuse-or-create the recipient, mint an unguessable
 * token, FREEZE the merge variables onto the row, and log `created`.
 *
 * Freezing matters for evidence. The recipient row can be enriched by a
 * later send, but what this agreement says must be what was rendered when it
 * was sent — so the document merges `mergedVarsJson`, never a live re-read
 * of the recipient.
 *
 * `origin` is REQUIRED and has no default (SHA-5893 / GH #50). Sean could not
 * tell his API-created sends apart from operator ones, and a defaulted
 * parameter is how a third creation door would silently inherit the wrong
 * answer. There are exactly two callers — `createAndSendAction`
 * (src/app/sends/actions.ts) and `POST /api/v1/sends` — and both must say
 * which door they are. Existing rows keep NULL; nothing backfills them.
 */
export async function createSend(
  documentVersionId: number,
  raw: RecipientInputLike,
  origin: SendOrigin,
): Promise<CreatedSend> {
  const input = normalizeRecipientInput(raw);
  // #52 §4's "Also turn reminders on for sends created from now on", honoured
  // HERE and not in the two callers (SHA-5999). A checkbox that stores a value
  // nothing reads is the failure mode this setting invites, and both creation
  // doors — the /sends/new action and `POST /api/v1/sends` — come through this
  // function, so reading it once here is the only place it cannot be forgotten.
  const autoEnable = await autoEnableNewSends();
  const sendId = await prisma.$transaction(async (tx) => {
    const recipient = await upsertRecipient(input, tx);
    const merged = normalizeRecipientInput(recipient);

    const send = await tx.send.create({
      data: {
        token: newSendToken(),
        documentVersionId,
        recipientId: recipient.id,
        origin,
        mergedVarsJson: JSON.stringify(recipientMergeVars(merged)),
        // Stamped at creation, not at the first `sent` event: the sweep orders
        // its per-tick cap by `reminderEnabledAt` ascending so the
        // longest-waiting sends cannot be starved, and the day offsets are
        // measured from the `sent` event regardless — so a send enabled here
        // and mailed a week later still gets day 3 three days after the EMAIL.
        ...(autoEnable ? { reminderEnabledAt: new Date() } : {}),
      },
    });
    await appendSendEvent(send.id, { type: "created" }, tx);
    return send.id;
  });

  const send = await sendById(sendId);
  if (!send) {
    // The transaction above committed this row; an absence here means the
    // database went away mid-request, which is not something to paper over.
    throw new Error(`Send ${sendId} vanished immediately after creation.`);
  }
  return { send, merged: normalizeRecipientInput(send.recipient) };
}

export async function sendById(id: number): Promise<SendWithTrail | null> {
  return prisma.send.findUnique({ where: { id }, include: SEND_INCLUDE });
}

export async function sendByToken(token: string): Promise<SendWithTrail | null> {
  return prisma.send.findUnique({ where: { token }, include: SEND_INCLUDE });
}

/** Every send, newest first — the update-notice and evidence readers. */
export async function allSends(): Promise<SendWithTrail[]> {
  return prisma.send.findMany({ include: SEND_INCLUDE, orderBy: SEND_LIST_ORDER });
}

/**
 * One page of sends matching `where`, newest first — the operator list
 * (SHA-5893 / GH #50).
 *
 * The `where` is built from filters.ts's fragments by its caller, which is
 * why this takes one rather than a filter vocabulary of its own: the list,
 * the chip counts and (in Part B) the bulk actions all have to be selecting
 * from the same definition, and a second vocabulary here is how they would
 * drift apart.
 *
 * `SEND_LIST_ORDER` is `createdAt desc, id desc`, not `createdAt` alone —
 * see the note on it for why OFFSET paging needs the tiebreak.
 */
export async function allSendsWhere(
  where: Prisma.SendWhereInput,
  skip: number,
  take: number,
): Promise<SendWithTrail[]> {
  return prisma.send.findMany({ where, include: SEND_INCLUDE, orderBy: SEND_LIST_ORDER, skip, take });
}

/** Sends of any version of one document — the update-notice audience pool. */
export async function sendsForDocument(documentId: number): Promise<SendWithTrail[]> {
  return prisma.send.findMany({
    where: { documentVersion: { documentId } },
    include: SEND_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
}
