// The operator send list: filter, count and page IN SQL (SHA-5893 / GH #50).
//
// What this replaces: `/sends` loaded EVERY send with its whole event trail,
// ran `projectDeliverySignalsForSends()` across all of them, and grouped the
// result in memory — on every request, because the page is force-dynamic. A
// filtered, paginated list cannot be built on top of that: the memory cost
// and the projection cost both scale with the table, not with what the
// operator is looking at.
//
// So the filtering, the counting and the paging all happen in the database,
// through the fragments in filters.ts, and only the visible page is loaded
// with its trail.
//
// ── The projection hazard, and where it is actually fixed ───────────────────
//
// Email signals (delivered / opened / clicked / bounced) reach a send's
// trail ONLY by projection, and these filters read the trail. So a SQL
// filter evaluated before projection would bucket a send into "Not opened"
// while an `opened` row sat unprojected in EmailDeliveryEvent — paginating
// without addressing that would have made the filters quietly wrong, which
// is worse than the slow page it replaced.
//
// The fix is at the source, not here: every creator of an
// EmailDeliveryEvent now projects onto the send as it writes the row
// (ingestWebhook, the queue's attemptDelivery, the open pixel and the click
// redirect — see projectSignalsForOutbound in projection.ts). A signal is
// therefore on the trail before any page can ask a question about it.
//
// The per-page projection below is kept as a BACKSTOP for signals that
// arrived before this lane shipped, and it is deliberately only the visible
// page. Note what that leaves and what it does not: before this change the
// list projected everything on every load, so an install that has ever
// opened /sends is fully projected up to that moment, and after this change
// new signals project at birth. The residue is the window between an
// install's last pre-upgrade list render and its deploy, and those rows
// project the first time they appear on a page.

import { prisma } from "@/lib/db";
import { funnelFor, remindedSendCount, type Funnel } from "./lifecycle";
import { SEND_EMAIL_KIND } from "./constants";
import { deliveryStateFor, FAILED_OUTBOUND_STATUSES, type DeliveryDisplay, type OutboundSummary } from "./deliveryState";
import {
  EMPTY_SEND_LIST_QUERY,
  SEND_FILTER_KEYS,
  SEND_PAGE_SIZE,
  sendListWhere,
  withSendFilter,
  type SendFilterContext,
  type SendFilterKey,
  type SendListQuery,
  type SendListScope,
} from "./filters";
import { NO_SEND_LIST_ORDER, noSendListWhere } from "./noSend";
import { projectDeliverySignalsForSends, refSendId } from "./projection";
import { ELIGIBLE_REMINDER_FILTERS } from "./reminders/enableFor";
import { reminderIndicator, type ReminderIndicator } from "./reminders/indicator";
import { liveReminderSteps, reminderPolicy } from "./reminders/policy";
import { isStopMode } from "./reminders/steps";
import { allSendsWhere, type SendWithTrail } from "./sends";
import { isSupersededSend } from "./superseded";

/**
 * Every send with a `failed` or `bounced` outbound email.
 *
 * One query, and the only way to answer that question: `Send` has no
 * relation to `EmailOutbound` — the join is `toAddress` plus `refJson` as a
 * JSON string — so no relation filter can express it and the set has to be
 * resolved and fed in as ids.
 *
 * Resolved on EVERY list render rather than only when the chip is active,
 * which is a deliberate widening of GH #50's note: the chip has to SHOW A
 * COUNT, and a count nobody can compute is a chip that lies. It stays cheap
 * because it asks only for failures — `@@index([status, nextAttemptAt])`
 * covers the predicate, and the select is one column. The size of the answer
 * is the number of permanently failed send emails on the install, which is a
 * number an operator can see and act on, not a function of table growth.
 */
export async function resolveDeliveryFailedIds(): Promise<Set<number>> {
  const rows = await prisma.emailOutbound.findMany({
    where: { kind: SEND_EMAIL_KIND, status: { in: [...FAILED_OUTBOUND_STATUSES] } },
    select: { refJson: true },
  });
  const ids = new Set<number>();
  for (const row of rows) {
    const id = refSendId(row.refJson);
    if (id !== null) ids.add(id);
  }
  return ids;
}

/**
 * The outbound email rows behind a page of sends, keyed by send id.
 *
 * One query for the whole page — the derived delivery column needs each
 * row's channel state, and the alternative is `outboundsForSend` per row,
 * which is the N+1 this lane exists to remove.
 */
export async function outboundSummariesForSends(
  sends: readonly SendWithTrail[],
): Promise<Map<number, OutboundSummary[]>> {
  const byId = new Map<number, OutboundSummary[]>();
  if (sends.length === 0) return byId;
  const rows = await prisma.emailOutbound.findMany({
    where: { toAddress: { in: sends.map((s) => s.recipient.email) }, kind: SEND_EMAIL_KIND },
    select: { refJson: true, status: true, lastError: true },
    orderBy: { createdAt: "desc" },
  });
  for (const row of rows) {
    const id = refSendId(row.refJson);
    if (id === null) continue;
    const held = byId.get(id);
    const summary: OutboundSummary = { status: row.status, lastError: row.lastError };
    if (held) held.push(summary);
    else byId.set(id, [summary]);
  }
  return byId;
}

/**
 * Documents that have at least one send — the list's Document dropdown.
 *
 * Retired documents are deliberately INCLUDED. A superseded agreement is
 * exactly the one an operator goes looking for ("who never signed the old
 * MSA?"), and #45 already ruled that its sends stay on the screen; a dropdown
 * built from `publishedDocuments()` would have made those rows unreachable by
 * filter while still listing them.
 */
export async function documentsWithSends(): Promise<{ slug: string; title: string }[]> {
  return prisma.legalDocument.findMany({
    where: { versions: { some: { sends: { some: {} } } } },
    select: { slug: true, title: true },
    orderBy: { title: "asc" },
  });
}

/**
 * Which reminder steps a page of sends has already resolved, keyed by send id.
 *
 * ONE query for the whole page, the same shape `outboundSummariesForSends`
 * takes, and for the same reason: the alternative is a `reminders` include on
 * `SEND_INCLUDE`, which every other reader of a send would then pay for — the
 * evidence rebuild, the recipient's own page, `GET /api/v1/sends/{id}`. The
 * row indicator is the only consumer, so it is the only thing that loads it.
 *
 * `stepId` is all that is read: the indicator asks "which rungs are spent",
 * and a row of ANY status — `sent`, `skipped`, or the sweep's `pending` claim
 * — spends its rung. See `nextUnspent` in ./reminders/indicator.ts.
 */
export async function reminderLedgerForSends(
  sends: readonly SendWithTrail[],
): Promise<Map<number, number[]>> {
  const byId = new Map<number, number[]>();
  if (sends.length === 0) return byId;
  const rows = await prisma.sendReminder.findMany({
    where: { sendId: { in: sends.map((send) => send.id) } },
    select: { sendId: true, stepId: true },
  });
  for (const row of rows) {
    const held = byId.get(row.sendId);
    if (held) held.push(row.stepId);
    else byId.set(row.sendId, [row.stepId]);
  }
  return byId;
}

/**
 * How many sends "all eligible" would cover (SHA-5999 / GH #52 §4).
 *
 * The number the Actions menu's "all eligible" entry carries as its confirmed
 * count, and it is deliberately NOT scoped by the operator's current search,
 * date range or chips: #52's three scopes are the selection, THE CURRENT
 * FILTER, and all eligible — so an "all eligible" that silently honoured the
 * filter would be the second scope wearing the third one's label.
 *
 * Through `sendListWhere` over `ELIGIBLE_REMINDER_FILTERS`, so the count, the
 * link's query string and the set the confirm screen re-counts are one
 * definition. Needs no `SendFilterContext` entries: neither chip in that list
 * asks for the delivery-failure set.
 */
export async function countEligibleForReminders(): Promise<number> {
  return prisma.send.count({
    where: sendListWhere(
      { ...EMPTY_SEND_LIST_QUERY, filters: [...ELIGIBLE_REMINDER_FILTERS] },
      { deliveryFailedIds: new Set() },
    ),
  });
}

export type SendListRow = {
  send: SendWithTrail;
  delivery: DeliveryDisplay;
  /** #52 §4's per-row reading: "Reminders on, next: day 7 (Dec 10)". */
  reminder: ReminderIndicator;
};

export type SendListResult = {
  /** The query as applied — `page` clamped into range. */
  query: SendListQuery;
  rows: SendListRow[];
  /** Sends matching the whole filter set, across every page. */
  total: number;
  pageCount: number;
  /** Per chip: how many rows you would get by ADDING it to what is selected. */
  counts: Record<SendFilterKey, number>;
  /** Stage counts for THE VISIBLE PAGE. The screen says so next to them. */
  pageFunnel: Funnel;
  /**
   * #52's separate "Reminded" figure: sends on the VISIBLE PAGE that have
   * been nagged at least once. Same page scope as `pageFunnel` so the two
   * can be read side by side, and deliberately NOT one of its rungs — see
   * the Reminded block in ./lifecycle.ts.
   */
  pageReminded: number;
};

/**
 * Load one page of the filtered list, with every chip's count.
 *
 * Each count is computed with THE OTHER ACTIVE FILTERS STILL APPLIED, so it
 * answers the question an operator is actually asking of a chip — "how many
 * rows would I have if I clicked this?" — rather than "how many rows in the
 * whole table match this one condition", which reads as a bug the moment two
 * chips are on.
 */
export async function loadSendList(
  requested: SendListQuery,
  now: Date = new Date(),
): Promise<SendListResult> {
  const context: SendFilterContext = { deliveryFailedIds: await resolveDeliveryFailedIds() };
  const where = sendListWhere(requested, context);

  let total = await prisma.send.count({ where });
  let pageCount = Math.max(1, Math.ceil(total / SEND_PAGE_SIZE));
  // Clamping rather than serving an empty page: narrowing the filters while
  // on page 4 would otherwise land the operator on a blank screen whose only
  // way out is editing the URL.
  let page = Math.min(requested.page, pageCount);
  let sends = await allSendsWhere(where, (page - 1) * SEND_PAGE_SIZE, SEND_PAGE_SIZE);

  // Backstop projection, visible page only (see the header note). It can
  // append events — a projected `sent` is exactly the case — and those
  // events change what the filters select, so the page is re-read rather
  // than patched: the count, the clamp and the rows have to agree with each
  // other, and with the trail as it now stands.
  if ((await projectDeliverySignalsForSends(sends)) > 0) {
    total = await prisma.send.count({ where });
    pageCount = Math.max(1, Math.ceil(total / SEND_PAGE_SIZE));
    page = Math.min(requested.page, pageCount);
    sends = await allSendsWhere(where, (page - 1) * SEND_PAGE_SIZE, SEND_PAGE_SIZE);
  }

  const counts = {} as Record<SendFilterKey, number>;
  await Promise.all(
    SEND_FILTER_KEYS.map(async (key) => {
      counts[key] = await prisma.send.count({
        where: sendListWhere(withSendFilter(requested, key), context),
      });
    }),
  );

  const outbounds = await outboundSummariesForSends(sends);
  // The reminder indicator's three install-wide inputs, read ONCE for the
  // page. `reminderPolicy()` + `liveReminderSteps()` rather than
  // `reminderPolicyWithSteps()`, deliberately: that accessor SEEDS day 3 /
  // day 7 on first use, and loading a list is not an operator writing the
  // policy — a screen that created rows by being looked at would put a
  // schedule on an install whose operator has never opened Reminders.
  const [policy, steps, ledger] = await Promise.all([
    reminderPolicy(),
    liveReminderSteps(),
    reminderLedgerForSends(sends),
  ]);

  return {
    query: { ...requested, page },
    rows: sends.map((send) => ({
      send,
      delivery: deliveryStateFor(send, outbounds.get(send.id) ?? []),
      reminder: reminderIndicator({
        now,
        policy,
        steps,
        send: {
          // The first `sent` EVENT, never `Send.sentAt` — the column is a
          // cache that an API-created or pre-column row can carry
          // differently, and the offsets have to be measured from the thing
          // the engine measures them from. Events arrive ascending from
          // `SEND_INCLUDE`, so the first match is the earliest.
          sentAt: send.events.find((event) => event.type === "sent")?.occurredAt ?? null,
          eventTypes: send.events.map((event) => event.type),
          reminderEnabledAt: send.reminderEnabledAt,
          reminderStopMode: isStopMode(send.reminderStopMode) ? send.reminderStopMode : null,
          recipientEmail: send.recipient.email,
          // AS OF NOW, on every render. #52: re-publishing a retired document
          // clears `retiredAt` and the links come back, so a cached verdict
          // would leave a live agreement reading "Stopped: superseded"
          // forever.
          superseded: isSupersededSend(send),
          deliveryFailed: context.deliveryFailedIds.has(send.id),
        },
        ledgerStepIds: ledger.get(send.id) ?? [],
      }),
    })),
    total,
    pageCount,
    counts,
    pageFunnel: funnelFor(sends),
    pageReminded: remindedSendCount(sends),
  };
}

// ── The second subject: recipients with no send (GH #50 §6) ─────────────────

/**
 * How many sends match a scope with NO status chip applied.
 *
 * The number on the screen's "Sends" subject tab. Deliberately chip-free:
 * the tab is a subject switch, not a filter, so it has to mean the same thing
 * from either subject — and a chip has no counterpart on the other side to
 * compare against. The screen says so in the tab's title attribute.
 *
 * Needs no `SendFilterContext`, because a chip-free query asks no question
 * that requires the delivery-failure set resolved.
 */
export async function countSendsForScope(scope: SendListScope): Promise<number> {
  return prisma.send.count({
    where: sendListWhere({ ...scope, filters: [], documentSlug: null }, { deliveryFailedIds: new Set() }),
  });
}

/** One row of the "No send yet" list. */
export type NoSendRow = {
  id: number;
  email: string;
  fullName: string | null;
  companyName: string | null;
  createdAt: Date;
};

export type NoSendListResult = {
  /** The scope as applied — `page` clamped into range. */
  query: SendListScope;
  rows: NoSendRow[];
  /** Recipients matching the whole scope, across every page. */
  total: number;
  pageCount: number;
};

/**
 * The five columns a "No send yet" row shows. Narrow on purpose: there is no
 * trail to load and no delivery to project, which is the whole point of the
 * subject, and `select`ing the recipient's address and phone would put
 * contact details on a screen that has no use for them.
 */
const NO_SEND_SELECT = {
  id: true,
  email: true,
  fullName: true,
  companyName: true,
  createdAt: true,
} as const;

/**
 * How many recipients have no send at all, under a scope.
 *
 * Its own count, separate from the loader, because the /sends screen shows it
 * on the subject tab WHILE displaying the other subject — "No send yet (3)"
 * is how an operator learns the list exists at all, which is the half of
 * Sean's complaint a hidden tab would not fix.
 */
export async function countNoSendRecipients(scope: SendListScope): Promise<number> {
  return prisma.recipient.count({ where: noSendListWhere(scope) });
}

/**
 * Load one page of the "No send yet" list.
 *
 * Simpler than `loadSendList` by exactly the things this subject does not
 * have: no chip counts (no chip is answerable about a row with no send), and
 * no backstop projection (projection writes email signals onto a SEND's
 * trail, and these recipients have none). The paging, the clamp and the
 * ordering are deliberately the same, so the two lists behave alike where
 * they overlap.
 */
export async function loadNoSendList(requested: SendListScope): Promise<NoSendListResult> {
  const where = noSendListWhere(requested);
  const total = await prisma.recipient.count({ where });
  const pageCount = Math.max(1, Math.ceil(total / SEND_PAGE_SIZE));
  // Clamped rather than served empty, for the reason `loadSendList` clamps:
  // narrowing the search while on page 4 would otherwise land the operator on
  // a blank screen whose only way out is editing the URL.
  const page = Math.min(requested.page, pageCount);
  const rows = await prisma.recipient.findMany({
    where,
    select: NO_SEND_SELECT,
    orderBy: NO_SEND_LIST_ORDER,
    skip: (page - 1) * SEND_PAGE_SIZE,
    take: SEND_PAGE_SIZE,
  });
  return { query: { ...requested, page }, rows, total, pageCount };
}
