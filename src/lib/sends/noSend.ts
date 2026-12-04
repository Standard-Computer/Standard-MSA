// The /sends screen's SECOND list subject: recipients with no send at all
// (SHA-5933 / GH #50 §6). PURE.
//
// ── Why this is a subject and not a chip ────────────────────────────────────
//
// Sean: "On the API, I was able to add some 'MSA Sends' that had not sent yet
// and they were not visable in the application." #50 lists three candidate
// explanations and this is the most concrete of them: `POST /api/v1/contacts`
// calls `upsertRecipient` and creates NO SEND, so a contact added that way is
// invisible on every operator screen — not mislabelled, not buried on page 4,
// absent.
//
// It cannot be a chip on the existing query, and the reason is structural
// rather than aesthetic. "Has no send" is a fact about a RECIPIENT, and the
// list's filters are `Prisma.SendWhereInput` fragments evaluated over the
// `Send` table (filters.ts). There is no `SendWhereInput` that selects a row
// which does not exist. `{ sends: { none: {} } }` expresses it exactly — as a
// `Prisma.RecipientWhereInput`, over a different table, returning a different
// kind of row with no document, no version, no trail and no evidence.
//
// So this module is the `filters.ts` of that second subject: the query
// vocabulary, the SQL, the order, and what a row SAYS. Its loader is
// `loadNoSendList` (./list.ts) and its selection gate is
// `resolveNoSendSelection` (./selection.ts), each sitting beside the send
// equivalent in the same file, so the two subjects stay visibly parallel.
//
// It deliberately invents NO new query vocabulary: the scope it filters on is
// `SendListScope` from filters.ts, parsed by that module's own parser. An
// operator who has typed a company name and switched subject has not stopped
// meaning it.
//
// `import type { Prisma }` is TYPE-ONLY, so this module stays pure and
// unit-testable with no database — the same stance filters.ts takes.

import type { Prisma } from "@prisma/client";
import {
  parseSendListScope,
  sendListScopeParams,
  type SendListScope,
} from "./filters";

/** Which list subject `/sends` is showing. */
export type SendListSubject = "sends" | "no-send";

/** The URL parameter that chooses the subject. */
export const SEND_SUBJECT_PARAM = "subject";

/** The non-default subject's value in the URL. */
export const NO_SEND_SUBJECT = "no-send";

/**
 * The subject a URL asks for.
 *
 * TOTAL, and defaults to `sends` for anything else — `?subject=banana` is the
 * send list, not a 404, for the same reason `?page=banana` is page 1: this
 * parses a URL an operator may have edited or bookmarked.
 */
export function parseSendListSubject(params: URLSearchParams): SendListSubject {
  return params.get(SEND_SUBJECT_PARAM) === NO_SEND_SUBJECT ? NO_SEND_SUBJECT : "sends";
}

/**
 * What a row in this subject reads in its Status cell.
 *
 * #50 §6: "shown as rows with status 'No send yet'". A CONSTANT rather than a
 * blank cell, which is the lesson Part A's "Not sent" chip encodes — the
 * original bug was not that these rows said the wrong thing, it was that
 * nothing said anything at all.
 */
export const NO_SEND_STATUS_LABEL = "No send yet";

/** Why that is the status, in a sentence — the cell's title attribute. */
export const NO_SEND_STATUS_TITLE =
  "This contact exists with their details, and no agreement has ever been created for " +
  "them — so there is no link, no email and no trail. A contact added through " +
  "POST /api/v1/contacts lands here. Creating the send is GH #51's bulk “Send now”.";

/** The name of this subject, for a tab and a heading. */
export const NO_SEND_SUBJECT_LABEL = "No send yet";

/**
 * The `Recipient` rows this subject is about.
 *
 * `sends: { none: {} }` IS the subject — everything else is the shared scope.
 * Note what the scope clauses look like here versus in `sendListWhere`: the
 * same three facts, but read off the recipient directly rather than through a
 * `recipient:` relation, because this query's root table is the recipient.
 */
export function noSendListWhere(scope: SendListScope): Prisma.RecipientWhereInput {
  const clauses: Prisma.RecipientWhereInput[] = [{ sends: { none: {} } }];
  if (scope.search !== "") {
    clauses.push({
      OR: [
        { email: { contains: scope.search } },
        { fullName: { contains: scope.search } },
        { companyName: { contains: scope.search } },
      ],
    });
  }
  if (scope.createdFrom !== null) {
    clauses.push({ createdAt: { gte: new Date(`${scope.createdFrom}T00:00:00.000Z`) } });
  }
  if (scope.createdTo !== null) {
    // Inclusive, like the send list's: the same day in both boxes means that
    // day, not its first instant.
    clauses.push({ createdAt: { lte: new Date(`${scope.createdTo}T23:59:59.999Z`) } });
  }
  return { AND: clauses };
}

/**
 * This subject's order: newest first, `id` breaking ties.
 *
 * The same shape and the same reason as `SEND_LIST_ORDER` — `createdAt` alone
 * is not unique, and two contacts created in the same millisecond by one
 * import would leave SQLite free to repeat a row on page 1 and skip it on
 * page 2.
 */
export const NO_SEND_LIST_ORDER: Prisma.RecipientOrderByWithRelationInput[] = [
  { createdAt: "desc" },
  { id: "desc" },
];

/**
 * The canonical query string for this subject — scope plus the subject marker.
 *
 * The chips and the document are dropped on purpose, not forgotten: neither
 * is answerable about a recipient with no send, and carrying `notSigned=true`
 * into a URL that ignores it would promise a narrowing that is not happening.
 * The screen says so where it switches subject.
 */
export function noSendListParams(scope: SendListScope): URLSearchParams {
  const params = sendListScopeParams(scope);
  params.set(SEND_SUBJECT_PARAM, NO_SEND_SUBJECT);
  return params;
}

/** `/sends?subject=no-send…` for a scope, ready for an href. */
export function noSendListHref(scope: SendListScope, path = "/sends"): string {
  return `${path}?${noSendListParams(scope).toString()}`;
}

/** The scope half of a URL — this subject's whole query. */
export function parseNoSendListQuery(params: URLSearchParams): SendListScope {
  return parseSendListScope(params);
}
