// The send list's filters — one definition, three consumers (SHA-5893 / GH #50). PURE.
//
// Sean asked for '"Not sent" "Not Clicked" "Not Signed" and so on', each with
// a count, combinable, and later driving bulk actions. That is three readers
// of one question: the SQL that fetches the page, the SQL that counts each
// chip, and (in Part B) the server action that re-evaluates a selection at
// action time. If any two of them disagree, the operator is shown a count
// that does not match the rows, or a bulk action hits rows the filter never
// showed.
//
// So each filter is declared ONCE here, carrying both halves:
//   - `predicate`  — a pure test over an already-loaded send
//   - `where`      — the `Prisma.SendWhereInput` fragment that selects the
//                    same set in SQL
// and tests/sends/list-filters-db.test.ts asserts, per filter, that the two
// return the SAME SET OF IDS over a fixture covering every state. Two tests
// that each pass separately would not prove that; one cross-check does.
//
// Everything here is DERIVED FROM THE TRAIL AND THE RECORDS, never from
// `Send.status`. That column is a monotonic cache which folds `clicked` and
// `viewed` onto `opened` (see EVENT_STATUS in lifecycle.ts), so it physically
// cannot answer "not clicked".
//
// `import type { Prisma }` is a TYPE-ONLY import: this module stays pure, has
// no runtime dependency on the Prisma client, and is unit-testable without a
// database — the same stance src/lib/api/serializers.ts takes.

import type { Prisma } from "@prisma/client";
import { isVoidedLink } from "./superseded";

/** Rows per page on the operator list and in the chip counts. */
export const SEND_PAGE_SIZE = 50;

/** The longest text search we will turn into a LIKE. */
const SEARCH_MAX_LENGTH = 200;

/** Event types that mean a human opened the email or loaded the page. */
const OPEN_SIGNAL_EVENTS = ["opened", "clicked", "viewed"] as const;

/** Event types that mean a human reached the agreement itself. */
const CLICK_SIGNAL_EVENTS = ["clicked", "viewed"] as const;

/**
 * The send shape the predicates read — every field named, nothing more.
 *
 * `SEND_INCLUDE` in sends.ts already loads all of it, so a predicate costs no
 * query. The one fact that is NOT reachable from a loaded send is whether an
 * `EmailOutbound` for it failed (there is no FK — see `deliveryFailedIds`
 * below), which is why that arrives in the context instead.
 */
export type FilterableSend = {
  id: number;
  events: readonly { type: string }[];
  acceptance: object | null;
  documentVersion: { document: { retiredAt: Date | null } };
  /**
   * Null = reminders are off for this send (SHA-5999 / GH #52 §4).
   *
   * A COLUMN, which is why the reminder chips are the only two here that are
   * not derived from the trail: "are reminders on for this send" is an
   * operator's own per-send setting, not something that happened to it. The
   * header's rule still holds — nothing is read off `Send.status`.
   */
  reminderEnabledAt: Date | null;
  /**
   * This send's letters (SHA-6061 / GH #54 § B7), the two fields the
   * letter predicates read. Loaded by SEND_INCLUDE like every relation
   * here, so a predicate still costs no query.
   */
  snailMailLetters: readonly { testMode: boolean; stannpLetterId: string | null }[];
};

/**
 * Facts a filter needs that a loaded send cannot carry.
 *
 * `deliveryFailedIds` is the resolved set of sends with a `failed` or
 * `bounced` `EmailOutbound`. `Send` has no relation to `EmailOutbound` at
 * all: the join is `toAddress` plus `refJson` as a JSON STRING holding
 * `{"sendId":n}` (see refSendId in projection.ts), which no relation filter
 * can express. So the set is resolved once, in one query, and fed in — to
 * the predicate as a set and to the SQL as `id: { in: [...] }`. That is also
 * why the predicate takes a context rather than pretending it can read the
 * answer off the send: a predicate that lied about being self-sufficient
 * would be the one place the cross-check could not catch.
 */
export type SendFilterContext = {
  deliveryFailedIds: ReadonlySet<number>;
};

export const SEND_FILTER_KEYS = [
  "notSent",
  "sent",
  "letterMailed",
  "deliveryFailed",
  "notOpened",
  "notClicked",
  "notSigned",
  "signed",
  "declined",
  "superseded",
  "remindersOn",
  "remindersOff",
] as const;

export type SendFilterKey = (typeof SEND_FILTER_KEYS)[number];

export type SendFilter = {
  key: SendFilterKey;
  label: string;
  /** Plain-words explanation, shown as the chip's title attribute. */
  tooltip: string;
  predicate: (send: FilterableSend, context: SendFilterContext) => boolean;
  where: (context: SendFilterContext) => Prisma.SendWhereInput;
  /** True when this filter needs `deliveryFailedIds` resolved. */
  needsDeliveryFailed?: true;
};

const hasEvent = (send: FilterableSend, type: string): boolean =>
  send.events.some((event) => event.type === type);

const hasAnyEvent = (send: FilterableSend, types: readonly string[]): boolean =>
  send.events.some((event) => types.includes(event.type));

const SENT_IN_SQL: Prisma.SendWhereInput = { events: { some: { type: "sent" } } };

/**
 * A letter was mailed for this send (SHA-6061 / GH #54 § B7): a LIVE row
 * Stannp confirmed, i.e. testMode false AND a Stannp id. Deliberately
 * narrow in both directions:
 *   - test rows never count — they dispatch nothing and charge nothing;
 *   - an unknown-outcome claim (live, no id) never counts — "Letter
 *     mailed" must not assert a letter nobody can show exists. Such a send
 *     stays in "Not sent", whose tooltip has always promised rows with an
 *     attempt in flight and whose actions re-check before sending — and
 *     what a bulk action over it would send is an EMAIL, which is fine
 *     either way; the double-LETTER guard is the unique index, not a chip.
 *
 * EXPORTED since SHA-6073: the /sends row badge renders off this same
 * predicate, so the badge and the chip cannot disagree about a row.
 */
export const letterMailed = (send: FilterableSend): boolean =>
  send.snailMailLetters.some((letter) => !letter.testMode && letter.stannpLetterId !== null);

/** The SQL twin of `letterMailed`, shared by the three chips that read it. */
const LETTER_MAILED_SOME: Prisma.SnailMailLetterWhereInput = {
  testMode: false,
  stannpLetterId: { not: null },
};

const LETTER_MAILED_IN_SQL: Prisma.SendWhereInput = {
  snailMailLetters: { some: LETTER_MAILED_SOME },
};

/**
 * Every filter, in display order.
 *
 * Ordered "did it go out" → "did they read it" → "did they sign", because
 * that is the order an operator debugging a stalled agreement asks the
 * questions in.
 */
export const SEND_FILTERS: readonly SendFilter[] = [
  {
    key: "notSent",
    label: "Not sent",
    // This string is PUBLISHED: SEND_FILTER_PARAM_SPECS renders it into the
    // `notSent` / `sent` parameter descriptions in GET /api/v1/openapi.json,
    // so it is read by integrators as well as hovered by operators. It
    // therefore has to describe the predicate — "no `sent` event" — and not
    // the narrower thing the words naturally suggest, because the predicate
    // deliberately also collects mail that is still queued and mail whose
    // only attempt was rejected. #51's bulk "Send Now" is built on this
    // chip, and a description that implied "nothing has been tried" would
    // invite it to re-send a row with an attempt pending.
    tooltip:
      "No \"sent\" event has ever been recorded for this send AND no letter has been mailed for it: it exists with its unique link, and nobody has been told about it. A posted letter counts as sent here (GH #54) — the recipient HAS been told, just on paper. This is where a send created over the API with \"deliver\": false lands — and, deliberately, also where mail still QUEUED for its first attempt and mail whose delivery FAILED before any attempt succeeded land, because neither of those reached the recipient either. The Delivery column is what tells the three apart (\"Not sent\", \"Queued\", \"Delivery failed\"), so a row here may have an attempt already in flight: anything acting over this set must re-check that before sending.",
    predicate: (send) => !hasEvent(send, "sent") && !letterMailed(send),
    where: () => ({
      AND: [
        { events: { none: { type: "sent" } } },
        { snailMailLetters: { none: LETTER_MAILED_SOME } },
      ],
    }),
  },
  {
    key: "sent",
    label: "Sent",
    tooltip:
      "An email has gone out for this send at least once, or a letter has been mailed for it. The two chips stay exact complements: every send is in \"Sent\" or in \"Not sent\", never both, never neither.",
    predicate: (send) => hasEvent(send, "sent") || letterMailed(send),
    where: () => ({ OR: [SENT_IN_SQL, LETTER_MAILED_IN_SQL] }),
  },
  {
    key: "letterMailed",
    label: "Letter mailed",
    tooltip:
      "A letter has been posted for this send through Stannp — a live letter Stannp confirmed, counted from the letter records. Test letters never count: they dispatch nothing and charge nothing. A create whose outcome is unknown (\"check Stannp\") does not count either, because this chip must not assert a letter nobody can show exists — those rows stay visible on the send itself.",
    predicate: (send) => letterMailed(send),
    where: () => LETTER_MAILED_IN_SQL,
  },
  {
    key: "deliveryFailed",
    label: "Delivery failed",
    tooltip:
      "The email bounced or ran out of delivery attempts. The reason shown is the provider's, already redacted of any credentials.",
    predicate: (send, context) => context.deliveryFailedIds.has(send.id),
    where: (context) => ({ id: { in: [...context.deliveryFailedIds] } }),
    needsDeliveryFailed: true,
  },
  {
    key: "notOpened",
    label: "Not opened",
    tooltip:
      "Sent, but we have seen no sign of it being read: no tracking-pixel open, no link click, and the agreement page never loaded.",
    predicate: (send) => hasEvent(send, "sent") && !hasAnyEvent(send, OPEN_SIGNAL_EVENTS),
    where: () => ({
      AND: [SENT_IN_SQL, { events: { none: { type: { in: [...OPEN_SIGNAL_EVENTS] } } } }],
    }),
  },
  {
    key: "notClicked",
    label: "Not clicked",
    tooltip:
      "Sent, and nobody has reached the agreement itself. A page load counts as a click here on purpose: the open-tracking pixel is unreliable — plenty of mail clients fetch images for the recipient, and plenty block them — but the agreement page actually loading is not something a mail client does by accident.",
    predicate: (send) => hasEvent(send, "sent") && !hasAnyEvent(send, CLICK_SIGNAL_EVENTS),
    where: () => ({
      AND: [SENT_IN_SQL, { events: { none: { type: { in: [...CLICK_SIGNAL_EVENTS] } } } }],
    }),
  },
  {
    key: "notSigned",
    label: "Not signed",
    tooltip:
      "No acceptance has been recorded. Superseded sends are deliberately INCLUDED and stay labelled: an outstanding-signature list that quietly drops them is wrong about who still owes you a signature.",
    predicate: (send) => send.acceptance === null,
    where: () => ({ acceptance: { is: null } }),
  },
  {
    key: "signed",
    label: "Signed",
    tooltip: "An acceptance record exists — this agreement was signed.",
    predicate: (send) => send.acceptance !== null,
    where: () => ({ acceptance: { isNot: null } }),
  },
  {
    key: "declined",
    label: "Declined",
    tooltip:
      "The recipient declined and has not since signed. A decline followed by an acceptance is not listed here — both stay visible in the Outcome column, which never drops the decline.",
    predicate: (send) => hasEvent(send, "declined") && send.acceptance === null,
    where: () => ({
      AND: [{ events: { some: { type: "declined" } } }, { acceptance: { is: null } }],
    }),
  },
  {
    key: "superseded",
    label: "Superseded",
    tooltip:
      "The agreement behind this send has been replaced, so its signature link no longer works. A recipient who had already signed keeps a working link to their own copy, and is not counted here.",
    // `isVoidedLink` is the codebase's ONE `retiredAt !== null` test
    // (src/lib/sends/superseded.ts explains why it is derived and not a
    // column). The SQL twin below is the same two facts in Prisma's
    // vocabulary, and the cross-check test is what holds them together —
    // the alternative would be a second inlined `retiredAt` test, which is
    // exactly what that module exists to prevent.
    predicate: (send) => isVoidedLink(send),
    where: () => ({
      AND: [
        { documentVersion: { document: { retiredAt: { not: null } } } },
        { acceptance: { is: null } },
      ],
    }),
  },
  // #52 §4's "Reminders on / off filter", which #50 left as a placeholder.
  // Both polarities are chips with counts, like Not sent / Sent, because the
  // operator's two questions are symmetrical: "who am I nagging" and "who did
  // I forget to turn this on for".
  //
  // The predicate reads the COLUMN and nothing else — not the policy's master
  // switch. A chip that went empty the moment reminders were switched off
  // would hide the very set an operator switching them back on needs to
  // check; what the master switch does is suppress SENDING, and the row's own
  // indicator says so per row.
  {
    key: "remindersOn",
    label: "Reminders on",
    tooltip:
      "Reminders are turned on for this send, so the scheduler will nag the recipient on each day in the Reminder schedule until they click or sign — whichever the stop rule says. This is the per-send setting only: if the master switch under Reminders is off, nothing is sent for any send and each row's indicator says so.",
    predicate: (send) => send.reminderEnabledAt !== null,
    where: () => ({ reminderEnabledAt: { not: null } }),
  },
  {
    key: "remindersOff",
    label: "Reminders off",
    tooltip:
      "Reminders are not turned on for this send, so it is nagged about nothing. This is the default for every send created before reminders existed and for every send created while “Also turn reminders on for sends created from now on” is unchecked. Turning them on later resumes the full schedule — nothing has been spent.",
    predicate: (send) => send.reminderEnabledAt === null,
    where: () => ({ reminderEnabledAt: null }),
  },
];

export const SEND_FILTER_BY_KEY: Record<SendFilterKey, SendFilter> = Object.fromEntries(
  SEND_FILTERS.map((filter) => [filter.key, filter]),
) as Record<SendFilterKey, SendFilter>;

export function isSendFilterKey(raw: unknown): raw is SendFilterKey {
  return typeof raw === "string" && (SEND_FILTER_KEYS as readonly string[]).includes(raw);
}

/** Do any of these filters need the delivery-failure set resolved first? */
export function needsDeliveryFailedIds(keys: readonly SendFilterKey[]): boolean {
  return keys.some((key) => SEND_FILTER_BY_KEY[key].needsDeliveryFailed === true);
}

// ── Query parsing ───────────────────────────────────────────────────────────

/**
 * The part of the /sends query that is NOT about sends.
 *
 * Both list subjects on that screen share exactly these four: the free-text
 * search over email / name / company, the created-date range, and the page.
 * They are split out because the second subject — recipients with no send at
 * all (GH #50 §6, src/lib/sends/noSend.ts) — is a different table and can
 * share no chip and no document, but MUST share these: an operator who has
 * typed a company name and switched tabs has not stopped meaning it, and a
 * second spelling of `q` / `from` / `to` / `page` would be a second set of
 * parsing bugs. One parser, one serialiser, both subjects.
 */
export type SendListScope = {
  /** Trimmed free text over recipient email / name / company; "" when absent. */
  search: string;
  /** Inclusive `YYYY-MM-DD` bounds on createdAt, in UTC. */
  createdFrom: string | null;
  createdTo: string | null;
  /** 1-based. */
  page: number;
};

export type SendListQuery = SendListScope & {
  /** Active chips, deduplicated and in SEND_FILTER_KEYS order. */
  filters: SendFilterKey[];
  documentSlug: string | null;
};

export const EMPTY_SEND_LIST_SCOPE: SendListScope = {
  search: "",
  createdFrom: null,
  createdTo: null,
  page: 1,
};

export const EMPTY_SEND_LIST_QUERY: SendListQuery = {
  ...EMPTY_SEND_LIST_SCOPE,
  filters: [],
  documentSlug: null,
};

/**
 * `?name=true|false` → the filter each polarity selects.
 *
 * The chip keys are the canonical names and the operator screen's URL uses
 * them, so a link an operator shares and a call an integration makes are the
 * same vocabulary. The positive aliases (`opened`, `clicked`) exist because
 * `clicked=false` is how GH #50 writes the API form of "Not clicked", and
 * reading that as its own param name would have been a second vocabulary.
 *
 * A polarity with no filter behind it is `null` rather than silently
 * dropped — `deliveryFailed=false` is "every send whose mail did not fail",
 * which is not one of Sean's chips and therefore has no predicate, and no
 * SQL fragment may exist here that the cross-check test cannot verify. The
 * UI ignores such a param; the API rejects it (see `parseSendFilterParams`).
 */
const FILTER_PARAM_POLARITY: Record<string, { onTrue: SendFilterKey | null; onFalse: SendFilterKey | null }> = {
  notSent: { onTrue: "notSent", onFalse: "sent" },
  sent: { onTrue: "sent", onFalse: "notSent" },
  // One polarity only, like `deliveryFailed`: "every send with no letter"
  // is not one of Sean's chips, so it has no predicate and no SQL fragment
  // the cross-check test could verify.
  letterMailed: { onTrue: "letterMailed", onFalse: null },
  deliveryFailed: { onTrue: "deliveryFailed", onFalse: null },
  notOpened: { onTrue: "notOpened", onFalse: null },
  opened: { onTrue: null, onFalse: "notOpened" },
  notClicked: { onTrue: "notClicked", onFalse: null },
  clicked: { onTrue: null, onFalse: "notClicked" },
  notSigned: { onTrue: "notSigned", onFalse: "signed" },
  signed: { onTrue: "signed", onFalse: "notSigned" },
  declined: { onTrue: "declined", onFalse: null },
  superseded: { onTrue: "superseded", onFalse: null },
  // Both polarities of one question, under one param name as well as two, the
  // way `notSent`/`sent` are: `reminders=false` is the natural API spelling of
  // "Reminders off", and an integration should not have to learn which of two
  // key names this install happens to call the negative one.
  reminders: { onTrue: "remindersOn", onFalse: "remindersOff" },
  remindersOn: { onTrue: "remindersOn", onFalse: "remindersOff" },
  remindersOff: { onTrue: "remindersOff", onFalse: "remindersOn" },
};

/** Every query-parameter name a filter may be expressed under. */
export const SEND_FILTER_PARAM_NAMES: readonly string[] = Object.keys(FILTER_PARAM_POLARITY);

export type SendFilterParamSpec = {
  name: string;
  /** The values this parameter answers. Anything else is not a filter. */
  values: readonly ("true" | "false")[];
  /** What each answered value selects, in words. */
  description: string;
};

/**
 * The published description of the filter query parameters — DERIVED from
 * the table above, never written out again.
 *
 * `src/lib/api/openapi.ts` renders these into the spec and
 * `tests/api/openapi.test.ts` pins the spec, so a filter added here appears
 * in the published contract without anybody remembering to document it, and
 * a polarity removed here stops being promised.
 */
export const SEND_FILTER_PARAM_SPECS: readonly SendFilterParamSpec[] =
  SEND_FILTER_PARAM_NAMES.map((name) => {
    const polarity = FILTER_PARAM_POLARITY[name];
    const values: ("true" | "false")[] = [];
    const parts: string[] = [];
    for (const [value, key] of [
      ["true", polarity.onTrue],
      ["false", polarity.onFalse],
    ] as const) {
      if (key === null) continue;
      values.push(value);
      const filter = SEND_FILTER_BY_KEY[key];
      parts.push(`\`${name}=${value}\` selects "${filter.label}": ${filter.tooltip}`);
    }
    return { name, values, description: parts.join(" ") };
  });

export type ParsedSendFilterParams = {
  filters: SendFilterKey[];
  /** Params that named a filter polarity nothing here can answer. */
  unsupported: string[];
};

/**
 * Filter chips from query parameters, with the unanswerable ones reported
 * rather than hidden.
 *
 * The two callers want different things from a bad param and both are right:
 * the operator screen must never 500 on a mangled URL (a stale bookmark is
 * not an error page), while the REST list must never quietly return a set
 * the caller did not ask for. So this reports and neither decides.
 *
 * An unrecognised VALUE is ignored outright — `signed=yes` is not a request
 * for `signed=false`, and guessing which the caller meant is how a filter
 * silently inverts.
 */
export function parseSendFilterParams(params: URLSearchParams): ParsedSendFilterParams {
  const selected = new Set<SendFilterKey>();
  const unsupported: string[] = [];
  for (const name of SEND_FILTER_PARAM_NAMES) {
    const raw = params.get(name);
    if (raw === null) continue;
    const polarity = FILTER_PARAM_POLARITY[name];
    if (raw === "true") {
      if (polarity.onTrue === null) unsupported.push(`${name}=true`);
      else selected.add(polarity.onTrue);
    } else if (raw === "false") {
      if (polarity.onFalse === null) unsupported.push(`${name}=false`);
      else selected.add(polarity.onFalse);
    }
  }
  return {
    filters: SEND_FILTER_KEYS.filter((key) => selected.has(key)),
    unsupported,
  };
}

/** A `YYYY-MM-DD` string, or null if it is not one (2026-02-30 is not one). */
function isoDay(raw: string | null): string | null {
  if (raw === null || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  // Rejects the days JS rolls over (2026-02-30 -> March 2nd), so a bad date
  // is dropped rather than silently filtering on a different day.
  return parsed.toISOString().slice(0, 10) === raw ? raw : null;
}

/**
 * The search / date / page part of a list query, for either subject.
 *
 * TOTAL: every malformed or unknown input is dropped and the result is
 * always usable, because this parses a URL an operator may have edited,
 * bookmarked before a rename, or had mangled by a mail client. `page=0`,
 * `page=abc` and `page=-3` are all page 1.
 */
export function parseSendListScope(params: URLSearchParams): SendListScope {
  const page = Number(params.get("page") ?? "");
  return {
    search: (params.get("q") ?? "").trim().slice(0, SEARCH_MAX_LENGTH),
    createdFrom: isoDay(params.get("from")),
    createdTo: isoDay(params.get("to")),
    page: Number.isInteger(page) && page >= 1 ? page : 1,
  };
}

/** The canonical query string for a scope — the inverse of the parser. */
export function sendListScopeParams(scope: SendListScope): URLSearchParams {
  const params = new URLSearchParams();
  if (scope.search !== "") params.set("q", scope.search);
  if (scope.createdFrom !== null) params.set("from", scope.createdFrom);
  if (scope.createdTo !== null) params.set("to", scope.createdTo);
  // Omitted at 1 so the unfiltered screen's URL stays `/sends`.
  if (scope.page > 1) params.set("page", String(scope.page));
  return params;
}

/**
 * The whole list query from a URL's parameters. TOTAL, as above.
 */
export function parseSendListQuery(params: URLSearchParams): SendListQuery {
  const { filters } = parseSendFilterParams(params);
  const slug = params.get("document");
  return {
    ...parseSendListScope(params),
    filters,
    documentSlug: slug !== null && slug !== "" ? slug : null,
  };
}

/**
 * The canonical query string for a list query — the inverse of the parser.
 *
 * Both the chips and the pager link through here, so a URL the screen emits
 * always parses back to the query it was built from. `page=1` is omitted so
 * the unfiltered screen's URL stays `/sends`.
 */
export function sendListParams(query: SendListQuery): URLSearchParams {
  const params = new URLSearchParams();
  for (const key of query.filters) params.set(key, "true");
  if (query.documentSlug !== null) params.set("document", query.documentSlug);
  if (query.search !== "") params.set("q", query.search);
  if (query.createdFrom !== null) params.set("from", query.createdFrom);
  if (query.createdTo !== null) params.set("to", query.createdTo);
  if (query.page > 1) params.set("page", String(query.page));
  return params;
}

/** `/sends` or `/sends?…` for a query, ready for an href. */
export function sendListHref(query: SendListQuery, path = "/sends"): string {
  const params = sendListParams(query).toString();
  return params === "" ? path : `${path}?${params}`;
}

/** The same query with one chip toggled, back on page 1. */
export function toggleSendFilter(query: SendListQuery, key: SendFilterKey): SendListQuery {
  const on = query.filters.includes(key);
  return {
    ...query,
    filters: SEND_FILTER_KEYS.filter((k) => (k === key ? !on : query.filters.includes(k))),
    // Page 1: the row that was at offset 150 under the old filter set is not
    // the row an operator expects to land on after narrowing it.
    page: 1,
  };
}

/** The same query with one more chip applied — what a chip's count means. */
export function withSendFilter(query: SendListQuery, key: SendFilterKey): SendListQuery {
  return {
    ...query,
    filters: SEND_FILTER_KEYS.filter((k) => k === key || query.filters.includes(k)),
  };
}

// ── SQL ─────────────────────────────────────────────────────────────────────

/**
 * The non-chip half of the query: document, text search, created range.
 *
 * Here rather than in the page so the chip counts apply it too. A count
 * computed without the active search would tell an operator who had typed a
 * company name that 214 sends are unsigned when 3 of their rows are.
 */
function scopeWhere(query: SendListQuery): Prisma.SendWhereInput[] {
  const clauses: Prisma.SendWhereInput[] = [];
  if (query.documentSlug !== null) {
    clauses.push({ documentVersion: { document: { slug: query.documentSlug } } });
  }
  if (query.search !== "") {
    clauses.push({
      recipient: {
        OR: [
          { email: { contains: query.search } },
          { fullName: { contains: query.search } },
          { companyName: { contains: query.search } },
        ],
      },
    });
  }
  if (query.createdFrom !== null) {
    clauses.push({ createdAt: { gte: new Date(`${query.createdFrom}T00:00:00.000Z`) } });
  }
  if (query.createdTo !== null) {
    // Inclusive: an operator who types the same day in both boxes means
    // "that day", not "the first instant of it".
    clauses.push({ createdAt: { lte: new Date(`${query.createdTo}T23:59:59.999Z`) } });
  }
  return clauses;
}

/**
 * One `where` for a whole list query — chips ANDed with each other and with
 * the document / search / date scope.
 *
 * AND is Sean's semantic ("click multiple"): narrowing. An empty query is
 * `{}`, which is every send — the screen's default, and the behaviour the
 * list had before this lane.
 */
export function sendListWhere(
  query: SendListQuery,
  context: SendFilterContext,
): Prisma.SendWhereInput {
  const clauses = [
    ...query.filters.map((key) => SEND_FILTER_BY_KEY[key].where(context)),
    ...scopeWhere(query),
  ];
  return clauses.length === 0 ? {} : { AND: clauses };
}

/**
 * Does a loaded send match a whole chip set? The predicate twin of
 * `sendListWhere`'s chip half.
 *
 * Only the chips: the document, search and date scope are expressed in SQL
 * and have no predicate, because they are not part of what a bulk action
 * re-evaluates and inventing predicates for them would add two more
 * untested fragments. The cross-check test therefore drives this with chips
 * and an empty scope, which is precisely the pairing it can prove.
 */
export function matchesSendFilters(
  send: FilterableSend,
  keys: readonly SendFilterKey[],
  context: SendFilterContext,
): boolean {
  return keys.every((key) => SEND_FILTER_BY_KEY[key].predicate(send, context));
}

/**
 * The list's order: newest first, `id` breaking ties.
 *
 * `createdAt` alone is NOT unique — two sends created in the same
 * millisecond are ordinary, and a seeded fixture or a bulk import makes it
 * routine — so ordering by it alone leaves SQLite free to return page 1 and
 * page 2 in orders that repeat one row and skip another. The `id` tiebreak
 * is what makes OFFSET paging stable, and prisma/schema.prisma indexes the
 * pair.
 */
export const SEND_LIST_ORDER: Prisma.SendOrderByWithRelationInput[] = [
  { createdAt: "desc" },
  { id: "desc" },
];
