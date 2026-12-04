// What the operator selected on /sends, and the gate every bulk action must
// pass through (SHA-5908 / GH #50 §2).
//
// Sean: "give the option to click multiple or all then perform a bulk action".
// "All" is the hard half. A selection of 50 checkboxes is 50 ids in the
// request and means exactly what it says; "select all 214 that match this
// filter" CANNOT be a list of ids — the other 164 were never rendered, and
// serialising them would mean loading every matching row just to build a URL.
// So that choice travels as THE FILTER plus the count the operator was shown,
// and this module re-evaluates the filter when the action runs:
//
//   - the count still matches  → proceed over the re-evaluated set
//   - the count has changed    → refuse, and do nothing
//
// The refusal is the point, not defensiveness. Between the render and the
// submit, another operator can send, a webhook can land a bounce, and the
// `GET /api/v1/sends` caller can create a row. "Send now to all 214 that
// match" firing at 216 rows would send two agreements nobody confirmed, and
// at 212 it would silently skip two. Neither is recoverable: a send is an
// email to a customer.
//
// IMPURE (it counts and reads rows), so the parsing half below is kept
// separate and total, and every predicate it leans on comes from filters.ts
// and superseded.ts rather than being spelled out again here. This module
// adds NO filter vocabulary of its own: it consumes `parseSendListQuery` and
// `sendListWhere`, which is what makes "the bulk action can only touch rows
// the list would have shown" structural rather than hopeful.

import { prisma } from "@/lib/db";
import {
  SEND_LIST_ORDER,
  SEND_PAGE_SIZE,
  parseSendListQuery,
  parseSendListScope,
  sendListWhere,
  type SendFilterContext,
  type SendListQuery,
  type SendListScope,
} from "./filters";
import { resolveDeliveryFailedIds } from "./list";
import { NO_SEND_LIST_ORDER, noSendListWhere } from "./noSend";
import {
  BULK_SKIP_CODES,
  SELECT_ALL_MATCHING_PARAM,
  SELECTED_ID_PARAM,
} from "./selectionForm";
import { isSupersededSend } from "./superseded";

/** What the operator chose. */
export type SendSelection =
  /** These exact rows, from one page's checkboxes. */
  | { mode: "ids"; ids: number[] }
  /** Everything matching `query`, as counted at `confirmedCount`. */
  | { mode: "matching"; query: SendListQuery; confirmedCount: number };

export type ParsedSendSelection =
  | { ok: true; selection: SendSelection }
  | { ok: false; error: string };

/** A positive integer, or null. Total: no throw, no NaN leaking out. */
function positiveInt(raw: string | null): number | null {
  if (raw === null || !/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * What the request says WITHOUT saying what kind of row it is about — the
 * half both list subjects share.
 *
 * Both forms submit under the same two parameter names from the same two
 * controls (`SELECTED_ID_PARAM`, `SELECT_ALL_MATCHING_PARAM`), so the mode
 * resolution, the id hygiene and the two refusals are one piece of code with
 * one set of tests. What differs between the subjects is only the QUERY a
 * matching selection carries, which the callers below attach.
 */
type SelectionShape = { mode: "ids"; ids: number[] } | { mode: "matching"; confirmedCount: number };

/** What a subject's rows are called, so a refusal reads in the operator's words. */
type SelectionNoun = {
  /** "send" / "contact" — used after a number, pluralised with a bare "s". */
  singular: string;
  /** The all-that-match checkbox's own label, quoted back at the operator. */
  allLabel: string;
};

/**
 * `all` WINS over the id list when both are present, and that is the whole
 * reason it carries its own count. The "select all that match" checkbox sits
 * in the same form as the row checkboxes, so a browser submits both: 50 ids
 * AND `all=214`. Reading the ids there would act on 50 rows while the
 * operator had just said "all 214" — the exact confusion this parameter
 * exists to remove.
 *
 * TOTAL except for two REFUSALS, which are refusals rather than silent
 * repairs because both mean the request does not say what to act on:
 *   - no selection at all
 *   - more ids than a page can hold, which cannot have come from one page's
 *     checkboxes. Truncating to the first 50 would act on a set the operator
 *     never confirmed; the "all that match" form is how a bigger set is
 *     expressed.
 */
function parseSelectionShape(
  params: URLSearchParams,
  noun: SelectionNoun,
): { ok: true; shape: SelectionShape } | { ok: false; error: string } {
  const confirmedCount = params.get(SELECT_ALL_MATCHING_PARAM);
  if (confirmedCount !== null) {
    const count = positiveInt(confirmedCount);
    if (count === null) {
      return {
        ok: false,
        error: `That link does not say how many ${noun.singular}s were selected. Select them again.`,
      };
    }
    return { ok: true, shape: { mode: "matching", confirmedCount: count } };
  }

  const ids: number[] = [];
  const seen = new Set<number>();
  for (const raw of params.getAll(SELECTED_ID_PARAM)) {
    const id = positiveInt(raw);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (ids.length === 0) {
    return {
      ok: false,
      error: `Nothing was selected. Tick the ${noun.singular}s you want, then try again.`,
    };
  }
  if (ids.length > SEND_PAGE_SIZE) {
    return {
      ok: false,
      error:
        `${ids.length} ${noun.singular}s were listed individually, and a page holds at most ` +
        `${SEND_PAGE_SIZE}. Use “${noun.allLabel}” instead, ` +
        "which carries the filter rather than the ids.",
    };
  }
  return { ok: true, shape: { mode: "ids", ids } };
}

const SEND_NOUN: SelectionNoun = {
  singular: "send",
  allLabel: "Select all sends that match this filter",
};

/** The operator's send selection from a request's query parameters. */
export function parseSendSelection(params: URLSearchParams): ParsedSendSelection {
  const parsed = parseSelectionShape(params, SEND_NOUN);
  if (!parsed.ok) return parsed;
  if (parsed.shape.mode === "ids") {
    return { ok: true, selection: { mode: "ids", ids: parsed.shape.ids } };
  }
  return {
    ok: true,
    // The SAME parser the list screen and GET /api/v1/sends use, over the
    // same parameter names, so "all that match this filter" cannot mean a
    // different set here than the rows the operator was looking at. `page`
    // is parsed and then ignored by `sendListWhere` — a selection spans
    // every page of its filter by definition.
    selection: {
      mode: "matching",
      query: parseSendListQuery(params),
      confirmedCount: parsed.shape.confirmedCount,
    },
  };
}

/**
 * Why a bulk action must skip a row, in the operator's words.
 *
 * Shared by both list subjects AND by each action's own extra rules:
 * `signed` and `superseded` are reasons a SEND is skipped by any bulk action
 * (`bulkSkipReason`), `hasSend` is the one reason a contact on the "No send
 * yet" list is (`noSendSkipReason`), and `alreadySent` / `inFlight` /
 * `noAddress` are bulk "Send now"'s own three (`sendNowSkipReason` in
 * ./sendNow.ts). ONE type because #51, #52 and #54 each act over these
 * subjects and render this the same way in all of them — a second skip type
 * per action would be a second chip to keep in step with this one.
 */
export type BulkSkipReason = {
  /**
   * Derived from `BULK_SKIP_CODES` rather than spelled out again (SHA-5959):
   * `POST /sends/{id}/deliver` publishes that list as the enum it answers
   * with, so a code added to one and not the other is a typecheck failure
   * instead of an undocumented API response.
   */
  code: (typeof BULK_SKIP_CODES)[number];
  /** The row's chip. */
  label: string;
  /** The chip's title attribute — why, in a sentence. */
  title: string;
};

/**
 * Each code in two or three words, for a COUNT BREAKDOWN rather than a chip.
 *
 * GH #51 asks a confirm screen for "2 skipped (already sent: 1, superseded:
 * 1)", which needs the reason as a noun phrase and not as the row's own
 * sentence — `label` already starts with "Skipped:", so "(Skipped: already
 * sent: 1)" would read as a stutter.
 *
 * An exhaustive `Record` on purpose: a seventh code added to the union
 * without a name here fails typecheck, rather than reaching an operator as
 * `undefined: 1`.
 */
export const BULK_SKIP_CODE_NAME: Record<BulkSkipReason["code"], string> = {
  signed: "already signed",
  superseded: "superseded",
  hasSend: "now has a send",
  alreadySent: "already sent",
  inFlight: "already queued",
  noAddress: "no usable address",
  notSent: "not sent yet",
  declined: "declined",
};

/**
 * Would a bulk action skip this send, and why? (GH #50 §2.)
 *
 * #50: "A voided/superseded or already-signed send CAN be selected but every
 * bulk action must skip it with a visible reason". Selectable on purpose —
 * excluding the rows an operator can see is how a selection count stops
 * matching the screen — so the reason has to be shown ON THE ROW and carried
 * through to whatever acts on it. One definition, here, because #51 (Send
 * now), #52 (reminders) and #54 (Snail Mail) all enforce the same two rules,
 * and three copies would be three chances to disagree with the chip.
 *
 * `signed` is tested FIRST and is not the same question as `superseded`: a
 * recipient who signed before the agreement was replaced keeps a live link to
 * their own copy (`isVoidedLink` is false for them), and "already signed" is
 * the reason an operator needs — re-sending it would ask for a second
 * signature on something already executed.
 *
 * PURE, and typed on the two fields it reads, so it costs no query: both are
 * already loaded by `SEND_INCLUDE` and both are in the narrow select below.
 */
export function bulkSkipReason(send: {
  acceptance: object | null;
  documentVersion: { document: { retiredAt: Date | null } };
}): BulkSkipReason | null {
  if (send.acceptance !== null) {
    return {
      code: "signed",
      // "Skipped" and not just "Signed": the Status and Outcome columns
      // already say this send was accepted, and what this chip adds is what
      // SELECTION does about it.
      label: "Skipped: already signed",
      title:
        "This agreement has been accepted, so bulk actions skip it — asking again " +
        "would invite a second signature on something already executed. Its " +
        "evidence is on the send's own page.",
    };
  }
  if (isSupersededSend(send)) {
    return {
      code: "superseded",
      // Distinct from the Version cell's "Superseded" marker, which is about
      // the signature link being dead. This one is about the selection.
      label: "Skipped: superseded",
      title:
        "The agreement behind this send has been replaced, so its signature link no " +
        "longer works and bulk actions skip it. Send the agreement now in force instead.",
    };
  }
  return null;
}

/** One selected send, with everything an action over the set needs. */
export type SelectedSend = {
  id: number;
  email: string;
  fullName: string | null;
  companyName: string | null;
  /** Null when a bulk action would act on this row. */
  skip: BulkSkipReason | null;
};

export type ResolvedSendSelection =
  | {
      ok: true;
      mode: SendSelection["mode"];
      /** In the list's own order — newest first — so a copied set reads like the screen. */
      sends: SelectedSend[];
    }
  | { ok: false; error: string };

/**
 * The columns a selection needs, which are deliberately NOT `SEND_INCLUDE`.
 *
 * A selection can span every page of a filter, so loading each row's whole
 * event trail to answer "what is this recipient's address" would make a bulk
 * action cost more memory the more rows it covers. These five fields answer
 * the address and both skip rules.
 */
const SELECTION_SELECT = {
  id: true,
  recipient: { select: { email: true, fullName: true, companyName: true } },
  acceptance: { select: { sendId: true } },
  documentVersion: { select: { document: { select: { retiredAt: true } } } },
} as const;

type SelectionRow = {
  id: number;
  recipient: { email: string; fullName: string | null; companyName: string | null };
  acceptance: { sendId: number } | null;
  documentVersion: { document: { retiredAt: Date | null } };
};

function toSelected(row: SelectionRow): SelectedSend {
  return {
    id: row.id,
    email: row.recipient.email,
    fullName: row.recipient.fullName,
    companyName: row.recipient.companyName,
    skip: bulkSkipReason(row),
  };
}

/**
 * Resolve a selection into rows, re-evaluating the filter if that is what it
 * carries. THE gate: every bulk action over /sends goes through here.
 *
 * `limit` is required and has no default. A "matching" selection is bounded
 * only by the filter, so the caller — which knows what it is about to do with
 * the rows — has to say how many it can take, and a set over that is REFUSED
 * with the real numbers rather than quietly truncated. A bulk action that
 * silently did the first 2000 of 5000 rows would report success for 3000
 * customers it never touched.
 *
 * The id form is NOT re-counted against anything: the operator pointed at
 * specific rows, so a row deleted since then is simply absent, and this
 * reports what it found. What it does do is INTERSECT nothing — ids are taken
 * as given, because they came from checkboxes the list rendered.
 */
export async function resolveSendSelection(
  selection: SendSelection,
  limit: number,
): Promise<ResolvedSendSelection> {
  if (selection.mode === "ids") {
    const rows = await prisma.send.findMany({
      where: { id: { in: selection.ids } },
      select: SELECTION_SELECT,
      orderBy: SEND_LIST_ORDER,
    });
    if (rows.length === 0) {
      return { ok: false, error: "None of those sends exist any more. Reload the list." };
    }
    return { ok: true, mode: "ids", sends: rows.map(toSelected) };
  }

  const context: SendFilterContext = { deliveryFailedIds: await resolveDeliveryFailedIds() };
  const where = sendListWhere(selection.query, context);
  const count = await prisma.send.count({ where });
  if (count !== selection.confirmedCount) {
    // Nothing has happened at this point, and the message says so: the
    // operator's next move is to look at the list again, not to wonder which
    // half of their action went through.
    return {
      ok: false,
      error:
        `The list changed while this was open. You selected all ${selection.confirmedCount} ` +
        `sends matching this filter, and ${count} match now. Nothing has been done — go ` +
        "back to the list and select again.",
    };
  }
  if (count > limit) {
    return {
      ok: false,
      error:
        `${count} sends match this filter, and this action takes at most ${limit} at a ` +
        "time. Nothing has been done — narrow the filter (by document, search or created " +
        "date) and try again.",
    };
  }
  const rows = await prisma.send.findMany({
    where,
    select: SELECTION_SELECT,
    orderBy: SEND_LIST_ORDER,
  });
  // The count above and this read are two statements, so the set can still
  // move between them. The ROWS are what an action would run on, so they are
  // what the operator's confirmed number has to agree with — otherwise the
  // guard would be satisfied by a count that was true a moment before the
  // rows were fetched.
  if (rows.length !== selection.confirmedCount) {
    return {
      ok: false,
      error:
        `The list changed while this was running. You selected all ` +
        `${selection.confirmedCount} sends matching this filter, and ${rows.length} were ` +
        "found. Nothing has been done — go back to the list and select again.",
    };
  }
  return { ok: true, mode: "matching", sends: rows.map(toSelected) };
}

// ── The second subject: recipients with no send (GH #50 §6) ─────────────────
//
// Everything above is about rows in the `Send` table. This half is the same
// gate over the OTHER subject the /sends screen lists — recipients that have
// no send at all — and it exists before the action that will use it, because
// #51 hangs bulk "Send now" off this selection and creating an agreement for
// a customer is not recoverable. The parsing is literally shared
// (`parseSelectionShape`); what is not shared is the table, the query and the
// skip rule, which are the three things that make it a different subject.

/** What the operator chose on the "No send yet" list. Recipient ids. */
export type NoSendSelection =
  | { mode: "ids"; ids: number[] }
  | { mode: "matching"; query: SendListScope; confirmedCount: number };

export type ParsedNoSendSelection =
  | { ok: true; selection: NoSendSelection }
  | { ok: false; error: string };

const NO_SEND_NOUN: SelectionNoun = {
  singular: "contact",
  allLabel: "Select all contacts with no send that match this search",
};

/** The operator's "No send yet" selection from a request's query parameters. */
export function parseNoSendSelection(params: URLSearchParams): ParsedNoSendSelection {
  const parsed = parseSelectionShape(params, NO_SEND_NOUN);
  if (!parsed.ok) return parsed;
  if (parsed.shape.mode === "ids") {
    return { ok: true, selection: { mode: "ids", ids: parsed.shape.ids } };
  }
  return {
    ok: true,
    // The list screen's own scope parser, over the same parameter names, so
    // "all that match" here cannot mean a different set than the rows the
    // operator was looking at.
    selection: {
      mode: "matching",
      query: parseSendListScope(params),
      confirmedCount: parsed.shape.confirmedCount,
    },
  };
}

/**
 * Why a bulk action must skip a contact on this list, and why.
 *
 * `bulkSkipReason`'s twin, and #50 §6's "bulkSkipReason's equivalent". A
 * recipient with no send has nothing to skip — which is the point of the
 * subject — so this returns null for the ordinary row, and the list shows
 * `NO_SEND_STATUS_LABEL` in the Status cell rather than a blank: the original
 * bug was that nothing said anything at all about these contacts.
 *
 * The one case it DOES catch is the race this subject is uniquely exposed to.
 * A selection of ids is taken as given (the operator pointed at rows the list
 * rendered), but between that render and the action, the very thing that would
 * remove a row from this subject can happen: somebody sends them an
 * agreement. #51's "Send now" over a stale tick would then create a SECOND
 * agreement for a customer who already has one outstanding. So membership in
 * the subject is re-read at action time and reported ON THE ROW, exactly as a
 * superseded send's reason is.
 *
 * PURE, and typed on the one field it reads, so it costs no extra query: the
 * narrow select below already asks for it.
 */
export function noSendSkipReason(recipient: {
  sends: readonly object[];
}): BulkSkipReason | null {
  if (recipient.sends.length === 0) return null;
  return {
    code: "hasSend",
    label: "Skipped: now has a send",
    title:
      "An agreement was created for this contact after this list was loaded, so they are " +
      "no longer a contact with no send and bulk actions skip them — creating another " +
      "would leave two outstanding agreements for one customer. Their send is on the " +
      "sends list.",
  };
}

/** One selected contact with no send, with everything an action over the set needs. */
export type SelectedNoSendRecipient = {
  id: number;
  email: string;
  fullName: string | null;
  companyName: string | null;
  /** Null when a bulk action would act on this row. */
  skip: BulkSkipReason | null;
};

export type ResolvedNoSendSelection =
  | {
      ok: true;
      mode: NoSendSelection["mode"];
      /** In the list's own order — newest first. */
      recipients: SelectedNoSendRecipient[];
    }
  | { ok: false; error: string };

/**
 * The columns this selection needs. `sends: { select: { id: true } }` rather
 * than a `_count`, because `noSendSkipReason` is a pure predicate over a
 * loaded row and `take: 1` is all it can ever need: the question is "any at
 * all", and loading every send of a contact who has fifty would cost memory
 * to answer a boolean.
 */
const NO_SEND_SELECTION_SELECT = {
  id: true,
  email: true,
  fullName: true,
  companyName: true,
  sends: { select: { id: true }, take: 1 },
} as const;

type NoSendSelectionRow = {
  id: number;
  email: string;
  fullName: string | null;
  companyName: string | null;
  sends: { id: number }[];
};

function toSelectedRecipient(row: NoSendSelectionRow): SelectedNoSendRecipient {
  return {
    id: row.id,
    email: row.email,
    fullName: row.fullName,
    companyName: row.companyName,
    skip: noSendSkipReason(row),
  };
}

/**
 * Resolve a "No send yet" selection into rows, re-evaluating the search if
 * that is what it carries. THE gate for every bulk action over this subject.
 *
 * Same SEMANTICS as `resolveSendSelection` — refuse a moved count in either
 * direction having done nothing, refuse a set over the caller's `limit` with
 * both real numbers — but ONE QUERY rather than that function's count-then-
 * read pair, and that difference is deliberate.
 *
 * `resolveSendSelection` counts, compares, reads, and then compares again,
 * because its count and its read are two statements and the set can move
 * between them. The second comparison is the right instinct and it leaves two
 * problems: the window is narrowed rather than closed, and the branch is
 * unreachable from any test that does not interleave a write inside the
 * function — a guard nothing can prove bites. So this reads the rows ONCE,
 * capped at `limit + 1`, and asks both questions of that single snapshot:
 *
 *   - `rows.length > limit` → the set is too big for this action. Only then
 *     is a `count` run, to report the real number rather than the cap.
 *   - otherwise `rows.length` IS the matching total, so comparing it to the
 *     operator's confirmed count is the whole re-evaluation.
 *
 * The limit is therefore asked FIRST, which is the one ordering difference
 * from the send twin: above the cap `rows.length` is not a total at all, and
 * reporting "4 were found" when 10 matched would be a refusal that lies about
 * why. Both refusals stay reachable, and
 * tests/sends/no-send-db.test.ts kills a mutant of each.
 *
 * Memory is bounded by `limit + 1` narrow rows, which is the caller's own
 * stated ceiling.
 *
 * `limit` is required and has no default, for `resolveSendSelection`'s reason:
 * only the caller knows how many rows it can take, and a set over that is
 * refused with both real numbers rather than quietly truncated.
 */
export async function resolveNoSendSelection(
  selection: NoSendSelection,
  limit: number,
): Promise<ResolvedNoSendSelection> {
  if (selection.mode === "ids") {
    const rows = await prisma.recipient.findMany({
      where: { id: { in: selection.ids } },
      select: NO_SEND_SELECTION_SELECT,
      orderBy: NO_SEND_LIST_ORDER,
    });
    if (rows.length === 0) {
      return { ok: false, error: "None of those contacts exist any more. Reload the list." };
    }
    // NOT filtered to `sends: { none: {} }`. A contact who gained a send since
    // the list was rendered is REPORTED, with the skip reason above, rather
    // than silently dropped: an action that quietly acted on 49 of 50 ticked
    // rows would report success for a contact it never touched.
    return { ok: true, mode: "ids", recipients: rows.map(toSelectedRecipient) };
  }

  const where = noSendListWhere(selection.query);
  // `limit + 1` is what makes "is this set too big" answerable from the same
  // read as "has it moved": at `limit` rows the two questions are
  // indistinguishable, and one more row is all it takes to tell them apart.
  const rows = await prisma.recipient.findMany({
    where,
    select: NO_SEND_SELECTION_SELECT,
    orderBy: NO_SEND_LIST_ORDER,
    take: limit + 1,
  });
  if (rows.length > limit) {
    // The only place a second query is worth running: above the cap
    // `rows.length` is not the total, and a refusal has to name the real
    // number for the operator to know how much narrowing it needs.
    const count = await prisma.recipient.count({ where });
    return {
      ok: false,
      error:
        `${count} contacts with no send match this search, and this action takes at most ` +
        `${limit} at a time. Nothing has been done — narrow the search (by text or created ` +
        "date) and try again.",
    };
  }
  if (rows.length !== selection.confirmedCount) {
    // Nothing has happened at this point, and the message says so: the
    // operator's next move is to look at the list again, not to wonder which
    // half of their action went through.
    return {
      ok: false,
      error:
        `The list changed while this was open. You selected all ${selection.confirmedCount} ` +
        `contacts with no send, and ${rows.length} match now. Nothing has been done — go ` +
        "back to the list and select again.",
    };
  }
  return { ok: true, mode: "matching", recipients: rows.map(toSelectedRecipient) };
}
