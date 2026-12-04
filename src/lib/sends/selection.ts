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
  sendListWhere,
  type SendFilterContext,
  type SendListQuery,
} from "./filters";
import { resolveDeliveryFailedIds } from "./list";
import { SELECT_ALL_MATCHING_PARAM, SELECTED_ID_PARAM } from "./selectionForm";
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
 * The operator's selection from a request's query parameters.
 *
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
export function parseSendSelection(params: URLSearchParams): ParsedSendSelection {
  const confirmedCount = params.get(SELECT_ALL_MATCHING_PARAM);
  if (confirmedCount !== null) {
    const count = positiveInt(confirmedCount);
    if (count === null) {
      return {
        ok: false,
        error: "That link does not say how many sends were selected. Select them again.",
      };
    }
    return {
      ok: true,
      // The SAME parser the list screen and GET /api/v1/sends use, over the
      // same parameter names, so "all that match this filter" cannot mean a
      // different set here than the rows the operator was looking at. `page`
      // is parsed and then ignored by `sendListWhere` — a selection spans
      // every page of its filter by definition.
      selection: { mode: "matching", query: parseSendListQuery(params), confirmedCount: count },
    };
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
    return { ok: false, error: "Nothing was selected. Tick the sends you want, then try again." };
  }
  if (ids.length > SEND_PAGE_SIZE) {
    return {
      ok: false,
      error:
        `${ids.length} sends were listed individually, and a page holds at most ` +
        `${SEND_PAGE_SIZE}. Use “Select all sends that match this filter” instead, ` +
        "which carries the filter rather than the ids.",
    };
  }
  return { ok: true, selection: { mode: "ids", ids } };
}

/** Why a bulk action must skip a send, in the operator's words. */
export type BulkSkipReason = {
  code: "signed" | "superseded";
  /** The row's chip. */
  label: string;
  /** The chip's title attribute — why, in a sentence. */
  title: string;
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
