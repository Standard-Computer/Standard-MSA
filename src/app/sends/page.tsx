import Link from "next/link";

import { SelectionBar } from "@/components/sends/SendSelection";
import {
  FUNNEL_STAGES,
  RECIPIENT_COLUMNS,
  FUNNEL_LABEL,
  REMINDED_LABEL,
  firstEventTimes,
  outcomeEntries,
  readSeconds,
  sendStatusLabel,
  type Funnel,
  type OutcomeEvent,
} from "@/lib/sends/lifecycle";
import type { DeliveryState } from "@/lib/sends/deliveryState";
import {
  EMPTY_SEND_LIST_SCOPE,
  SEND_FILTERS,
  SEND_PAGE_SIZE,
  letterMailed,
  parseSendListQuery,
  parseSendListScope,
  sendListHref,
  sendListParams,
  toggleSendFilter,
} from "@/lib/sends/filters";
import {
  countEligibleForReminders,
  countNoSendRecipients,
  countSendsForScope,
  documentsWithSends,
  loadNoSendList,
  loadSendList,
} from "@/lib/sends/list";
import { ELIGIBLE_REMINDER_FILTERS } from "@/lib/sends/reminders/enableFor";
import type { ReminderTone } from "@/lib/sends/reminders/indicator";
import { reminderPolicy } from "@/lib/sends/reminders/policy";
import {
  NO_SEND_STATUS_LABEL,
  NO_SEND_STATUS_TITLE,
  NO_SEND_SUBJECT,
  NO_SEND_SUBJECT_LABEL,
  SEND_SUBJECT_PARAM,
  noSendListHref,
  noSendListParams,
  parseSendListSubject,
} from "@/lib/sends/noSend";
import { listNoticeCandidates } from "@/lib/sends/notices";
import { sendOriginLabel } from "@/lib/sends/origin";
import { bulkSkipReason } from "@/lib/sends/selection";
import { NO_SEND_SELECTION_WORDS, SEND_SELECTION_WORDS } from "@/lib/sends/selectionBar";
import {
  COPY_EMAILS_PATH,
  COPY_NO_SEND_EMAILS_PATH,
  PREVIEW_ONE_PATH,
  REMINDER_MODE_PARAM,
  REMINDER_RETURN_PARAM,
  REMINDERS_ENABLE_PATH,
  REMINDERS_PANEL_PATH,
  SELECT_ALL_MATCHING_PARAM,
  SELECT_PAGE_MARKER,
  SELECTED_ID_PARAM,
  SEND_NOW_PATH,
  SNAIL_MAIL_PATH,
} from "@/lib/sends/selectionForm";
import { isVoidedLink } from "@/lib/sends/superseded";
import { snailMailActionState } from "@/lib/snailmail/screen";
import { snailMailConfigured, stannpSettings } from "@/lib/snailmail/settings";
import { requireOperator } from "@/lib/auth/page";
import { setReminderMasterAction } from "./reminders/actions";

// Operator screen: the send funnel per recipient (SHA-2959), filtered,
// counted and paged in SQL (SHA-5893 / GH #50).
//
// Sean: "I was able to add some MSA Sends that had not sent yet and they were
// not visable in the application… I need a set of filters as well." Three
// things changed here, and each answers a different half of that:
//
//   1. ONE TABLE with a Document column, instead of a section per document.
//      "Show me everyone who has not signed" is a question across documents,
//      and a per-document grouping cannot express it.
//   2. A SOURCE and a DELIVERY column. An API-created send WAS listed before
//      this lane — Status "Created", every stage cell a dash — which is
//      indistinguishable from a row where nothing happened, and from one
//      whose email failed five attempts ago. Three different next actions,
//      one appearance.
//   3. FILTER CHIPS WITH COUNTS, a document picker, a text search and a
//      created-date range, all in the URL query, so a view is shareable and
//      survives back and refresh.
//
// Still a plain server component: the chips are links and the rest is a GET
// form, which is what keeps the filter state in the URL by construction
// rather than by a hook that syncs it.
//
// SHA-5908 / Part B added the fourth thing Sean asked for — "selection
// (select all) buttons on the left" — in the same grain. The selection is a
// GET form of real checkboxes submitting to /sends/emails, so it works with
// JavaScript off; `SelectionBar` only ENHANCES it with the header select-all,
// the indeterminate state, shift-click ranges and the live count. Nothing the
// server acts on comes from client state, and the markup below stays
// server-rendered for the reason in the note further down.
//
// The table is three columns wider than the SHA-4504 layout, which was built
// to just fit 1440px, so it now scrolls inside its `overflow-x-auto`. Nothing
// was removed to make room: every column, the Superseded marker, the Outcome
// cell and both evidence links are the ones that were here.
//
// SHA-5933 / Part C closed the last two clauses of #50, and the first one
// changes the shape of this screen:
//
//   5. TWO LIST SUBJECTS, chosen by `?subject=`. The send list is one; the
//      other is RECIPIENTS WITH NO SEND AT ALL (#50 §6), which is where a
//      contact created through `POST /api/v1/contacts` has always landed —
//      invisible, because `upsertRecipient` creates no send and no operator
//      screen listed recipients. It cannot be a chip: "has no send" is a
//      `Prisma.RecipientWhereInput` over a different table, and no
//      `SendWhereInput` can select a row that does not exist (see the header
//      of src/lib/sends/noSend.ts). So it is a second subject with its own
//      loader, count and selection gate, reached from the tabs below and
//      sharing this screen's search, date range and paging.
//   6. THE SELECTION COLUMN IS STICKY — #50's "the table fits at 1440px or
//      scrolls cleanly with the checkbox column sticky". Part A chose to
//      scroll and left the column scrolling with it, so at a narrow width an
//      operator ticking boxes could not see which row they were on. See
//      STICKY_CELL below for the stacking order that makes it work.
export const dynamic = "force-dynamic";

/**
 * The selection column's cells — the `<th>` and every `<td>` (#50, SHA-5933).
 *
 * Three things have to be true at once, and each is load-bearing:
 *
 *   - `sticky left-0` on the CELLS, not on a wrapper. A `position: sticky`
 *     ancestor inside `overflow-x-auto` would scroll with the content; the
 *     cells are the only elements in the right containing block.
 *   - `bg-white`, because a sticky cell with a transparent background has the
 *     row's other columns slide UNDER it and show through its text.
 *   - `z-10`, which is BELOW the filter/count bar's `z-30`. Both are sticky
 *     and both are in the same stacking context, so at equal z-index the
 *     paint order is DOM order and these cells — which come later — would
 *     slide over the bar on a vertical scroll. The bar was raised from the
 *     `z-10` Part A gave it for exactly this reason, and the Actions panel
 *     nested inside it keeps its own `z-20`, which is relative to the bar's
 *     context and therefore still above both.
 *
 * The right-hand edge is a `shadow` rather than a `border-r`: this table is
 * `border-collapse`, where a cell's borders belong to the table's border
 * model and do not travel with a sticky cell, so a border here disappears the
 * moment the table scrolls. A box-shadow is painted by the cell itself.
 */
const STICKY_CELL = "sticky left-0 z-10 bg-white shadow-[1px_0_0_0_#e2e8f0]";

/**
 * The rungs, plus #52's separate Reminded figure.
 *
 * Reminded is rendered after the loop and divided off from it, not added to
 * FUNNEL_STAGES: every rung above it is a stage the RECIPIENT reached, which
 * is what the heading promises, and a reminder is something the operator's
 * own scheduler did. Kept in the same `dl` so it is legible as part of the
 * same summary, and given the count's own wording so nobody reads it as a
 * ninth rung of the journey.
 */
function FunnelRow({ funnel, reminded }: { funnel: Funnel; reminded: number }) {
  return (
    <dl className="mt-2 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs">
      {FUNNEL_STAGES.map((stage) => (
        <div key={stage} className="flex gap-1">
          <dt className="text-slate-500">{FUNNEL_LABEL[stage]}</dt>
          <dd className={funnel[stage] > 0 ? "font-medium text-slate-900" : "text-slate-400"}>
            {funnel[stage]}
          </dd>
        </div>
      ))}
      <div
        className="flex gap-1 border-l border-slate-200 pl-5"
        title="Sends on this page that have had at least one reminder. Counted separately from the stages above: a reminder is something this install sent, not a step the recipient took, so it is never part of Sent."
      >
        <dt className="text-slate-500">{REMINDED_LABEL}</dt>
        <dd className={reminded > 0 ? "font-medium text-slate-900" : "text-slate-400"}>
          {reminded}
        </dd>
      </div>
    </dl>
  );
}

const STATUS_CLASS: Record<string, string> = {
  accepted: "text-green-700",
  declined: "text-amber-700",
  bounced: "text-red-700",
};

/** The Outcome cell's ink, per disposition. Amber is already the decline's
 *  colour on this screen; green and red match the Status column's. */
const OUTCOME_CLASS: Record<OutcomeEvent, string> = {
  accepted: "text-green-700",
  declined: "text-amber-700",
  bounced: "text-red-700",
};

/**
 * The Delivery cell's ink. A failure takes the Status column's red; "Not
 * sent" and "Queued" are amber — not errors, but an agreement that has
 * reached nobody yet, which is exactly the state this column exists to stop
 * hiding. Mail that went is ordinary body text.
 */
const DELIVERY_CLASS: Record<DeliveryState, string> = {
  failed: "text-red-700",
  notSent: "text-amber-700",
  queued: "text-amber-700",
  sent: "text-slate-700",
};

/**
 * The Reminders cell's ink (SHA-5999 / GH #52 §4).
 *
 * Deliberately NOT the amber/red grammar the Delivery and Status columns use:
 * nothing in this column is a problem. "Reminders off" is the default for
 * every send that existed before this feature, and "Stopped" is the feature
 * working — the recipient read their agreement, which is the outcome the
 * whole stop rule exists to detect. So "on" takes the one colour that means
 * something is actively happening, and the other two are ordinary body text,
 * with the slate-500 tier for the state that is merely absent.
 */
const REMINDER_CLASS: Record<ReminderTone, string> = {
  on: "text-green-700",
  off: "text-slate-500",
  stopped: "text-slate-700",
};

/** UTC timestamp to the minute, same shape as the Created column has always used. */
function utc(date: Date): string {
  return date.toISOString().replace("T", " ").slice(0, 16);
}

/**
 * Month-to-minute form for the timestamp cells. Seven of these sit side by
 * side, so the year moves onto each cell's title attribute.
 */
function utcShort(date: Date): string {
  return utc(date).slice(5);
}

/**
 * `searchParams` as `URLSearchParams`, so this screen and `GET /api/v1/sends`
 * parse the same filter vocabulary through the same function.
 *
 * A repeated parameter keeps its FIRST value. Next hands those over as an
 * array, and joining them would turn `?q=a&q=b` into a search for the literal
 * "a,b"; the first value is at least something the operator's own link said.
 */
function toSearchParams(raw: Record<string, string | string[] | undefined>): URLSearchParams {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") params.set(key, value);
    else if (Array.isArray(value) && value.length > 0) params.set(key, value[0]);
  }
  return params;
}

// Everything below renders INLINE in the page's own tree, deliberately — no
// `<SendRow>` or `<FilterFields>` sub-component, however much the row markup
// would like to be one. The DB-backed screen tests walk the element tree a
// server component returns and do not invoke function components (see
// walkTree in tests/sends/superseded-links-db.test.ts, which explains why:
// a client component built on hooks would throw outside a renderer). A row
// extracted into a component is therefore invisible to the assertion that
// a superseded send stays ON the report — the test would go green by seeing
// nothing. The markup stays where the tests can read it.

export default async function SendsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const raw = await searchParams;
  await requireOperator("/sends");
  const params = toSearchParams(raw);
  // Malformed input is DROPPED, never a 500: a stale bookmark, a link a mail
  // client mangled, `?page=banana` or `?subject=banana` all render the send
  // list (parseSendListQuery, parseSendListSubject).
  const subject = parseSendListSubject(params);
  const requested = parseSendListQuery(params);
  // The scope BOTH subjects share, which is what makes the tabs keep an
  // operator's search and date range when they switch.
  const scope = parseSendListScope(params);
  const ok = typeof raw.ok === "string" ? raw.ok : undefined;
  const msg = typeof raw.msg === "string" ? raw.msg : undefined;

  // Only the ACTIVE subject's page is loaded; the other's count is one query,
  // because the tab has to say how many rows are waiting on the other side.
  // That number is what tells an operator the "No send yet" list exists at
  // all, which is the half of Sean's complaint a silent tab would not fix.
  const [
    list,
    noSendList,
    sendScopeTotal,
    noSendTotal,
    candidates,
    documents,
    reminders,
    eligibleForReminders,
    stannpConfigured,
    stannp,
  ] = await Promise.all([
    subject === "sends" ? loadSendList(requested) : null,
    subject === NO_SEND_SUBJECT ? loadNoSendList(scope) : null,
    countSendsForScope(scope),
    countNoSendRecipients(scope),
    listNoticeCandidates(),
    documentsWithSends(),
    // The master switch's own state, for the toolbar control (#52 §4). The
    // NON-SEEDING accessor: `reminderPolicyWithSteps()` creates Sean's day 3 /
    // day 7 rows on first use, and a list render is not an operator writing
    // the policy — only /sends/reminders counts as that.
    reminderPolicy(),
    // The number "all eligible" would act on, for the Actions menu's own
    // entry. Unscoped by the operator's filter on purpose: #52's three scopes
    // are the selection, THE CURRENT FILTER, and all eligible, so an "all
    // eligible" that honoured the filter would be the second one wearing the
    // third one's label.
    countEligibleForReminders(),
    // The Snail Mail action's two gates (SHA-6073 / GH #54 Part C): can a
    // Stannp call be made at all, and is the action offered. Read here so the
    // menu below renders the action disabled WITH ITS REASON rather than
    // hidden — the acceptance state on an install with no key.
    snailMailConfigured(),
    stannpSettings(),
  ]);
  const snailMail = snailMailActionState({
    configured: stannpConfigured,
    enabled: stannp.enabled,
  });

  // Per subject: the query as APPLIED (page clamped), the rows, and the two
  // numbers the selection controls need. Read off whichever loader ran, so
  // nothing below has to ask which subject it is in to get the count right.
  const applied = list?.query ?? noSendList?.query ?? scope;
  const total = list?.total ?? noSendList?.total ?? 0;
  const pageCount = list?.pageCount ?? noSendList?.pageCount ?? 1;
  const rowsOnPage = list?.rows.length ?? noSendList?.rows.length ?? 0;
  const firstOnPage = rowsOnPage === 0 ? 0 : (applied.page - 1) * SEND_PAGE_SIZE + 1;
  const lastOnPage = firstOnPage === 0 ? 0 : firstOnPage + rowsOnPage - 1;
  const scoped = scope.search !== "" || scope.createdFrom !== null || scope.createdTo !== null;
  const filtered =
    scoped || (subject === "sends" && (requested.filters.length > 0 || requested.documentSlug !== null));

  // Where this screen's own links go, in the subject the operator is in — so
  // the pager, "Clear all filters" and the tabs cannot drop the subject and
  // silently bounce them back to the send list.
  const hrefHere = (page: number): string =>
    subject === NO_SEND_SUBJECT
      ? noSendListHref({ ...applied, page })
      : sendListHref({ ...requested, page });
  // The hidden fields the selection form carries, so "all that match" means
  // the query this page was rendered from. `page` is dropped in both: a
  // selection spans every page of its query by definition.
  const selectionFields = [
    ...(subject === NO_SEND_SUBJECT
      ? noSendListParams({ ...applied, page: 1 })
      : sendListParams({ ...requested, page: 1 })
    ).entries(),
  ];

  const query = list?.query ?? requested;
  const rows = list?.rows ?? [];
  const counts = list?.counts ?? null;
  const pageFunnel = list?.pageFunnel ?? null;
  const pageReminded = list?.pageReminded ?? 0;

  return (
    // max-w-7xl, wider than the other operator screens: this table carries a
    // timestamp column per lifecycle stage (SHA-4504).
    <main className="mx-auto max-w-7xl px-6 py-16">
      <div className="flex items-baseline justify-between">
        <h1 className="text-3xl font-semibold">MSA sends</h1>
        <Link href="/sends/new" className="rounded bg-slate-900 px-4 py-2 text-sm text-white">
          Send an MSA
        </Link>
      </div>
      {subject === NO_SEND_SUBJECT ? (
        <>
          <p className="mt-2 text-slate-600">
            {total} contact{total === 1 ? "" : "s"} with no send
            {filtered ? " match this search" : ""} · nobody has ever been sent an agreement
            for {total === 1 ? "this one" : "these"}, so there is no link, no email and no
            trail to show.
          </p>
          <p className="mt-1 text-sm text-slate-500">
            This is where a contact created through <code>POST /api/v1/contacts</code> lands:
            that endpoint records the contact and creates no send, so until now they appeared
            on no operator screen at all. Creating the agreement in bulk from here arrives with{" "}
            <strong>GH #51</strong>; today you can select them and copy their addresses, or{" "}
            <Link href="/sends/new" className="text-blue-700">
              send one an MSA
            </Link>
            .
          </p>
        </>
      ) : (
        <>
          <p className="mt-2 text-slate-600">
            {total} send{total === 1 ? "" : "s"}
            {filtered ? " match these filters" : ""} · every open, click, read, acceptance and
            decline is logged against its own unique link. Each column shows the first time that
            stage happened, in UTC.
          </p>
          {/* The one rule this table cannot show in a cell: `accepted` outranks
              `declined` in the Status column, so a recipient who declined and
              then changed their mind reads as Accepted there. Outcome keeps both,
              and this says so — otherwise the decline looks like it vanished
              (SHA-5823, GH #39). */}
          <p className="mt-1 text-sm text-slate-500">
            Status is the furthest point a send reached. Delivery is what its email actually did — a
            send with no email at all reads <strong>Not sent</strong>. Outcome lists how it ended: a
            recipient who declines and later accepts keeps both entries, and the decline is never
            removed. Evidence is downloadable for an acceptance <em>and</em> for a decline.
          </p>
        </>
      )}

      {msg ? (
        <div
          className={`mt-4 rounded-lg border p-3 text-sm ${
            ok === "1" ? "border-green-300 bg-green-50" : "border-red-300 bg-red-50"
          }`}
        >
          {msg}
        </div>
      ) : null}

      {candidates.length > 0 ? (
        <div className="mt-6 rounded-lg border border-blue-300 bg-blue-50 p-4 text-sm">
          <p className="font-medium text-blue-900">
            {candidates.length} document{candidates.length === 1 ? " has" : "s have"} prior
            recipients on an older version.
          </p>
          <p className="mt-1 text-blue-900">
            Nothing has been sent. Notifying them is your call —{" "}
            <Link href="/sends/notices" className="font-medium underline">
              review the changes and choose an audience
            </Link>
            .
          </p>
        </div>
      ) : null}

      {/* ── Subject tabs ────────────────────────────────────────────────────
          #50 §6. Links, like the chips, so the subject lives in the URL and a
          view of either list is shareable and survives back/refresh. Each
          carries the SHARED SCOPE — an operator who has typed a company name
          has not stopped meaning it — and each shows its own count under that
          scope, so the "No send yet" list announces itself instead of hiding
          behind a tab nobody clicks.

          `aria-current="page"` and not `aria-pressed`, for the reason the
          chips below use `aria-current`: these are links, and `aria-pressed`
          is only defined for button-like roles. "page" rather than "true"
          because these two really are different views of this screen. */}
      <nav className="mt-6 flex flex-wrap gap-2 text-sm" aria-label="List subject">
        {[
          {
            key: "sends" as const,
            label: "Sends",
            count: sendScopeTotal,
            href: sendListHref({ ...scope, filters: [], documentSlug: null, page: 1 }),
            title:
              "Every send, newest first. This count ignores the status chips and the document " +
              "picker — it is the number of sends under your search and date range, so it " +
              "means the same thing from either list.",
          },
          {
            key: NO_SEND_SUBJECT,
            label: NO_SEND_SUBJECT_LABEL,
            count: noSendTotal,
            href: noSendListHref({ ...scope, page: 1 }),
            title: NO_SEND_STATUS_TITLE,
          },
        ].map((tab) => {
          const active = subject === tab.key;
          return (
            <Link
              key={tab.key}
              href={tab.href}
              title={tab.title}
              aria-current={active ? "page" : undefined}
              className={`rounded-t border-b-2 px-3 py-1.5 ${
                active
                  ? "border-slate-900 font-medium text-slate-900"
                  : "border-transparent text-slate-700"
              }`}
            >
              {tab.label} <span className="text-slate-500">{tab.count}</span>
            </Link>
          );
        })}
      </nav>

      {/* ── Reminders ───────────────────────────────────────────────────────
          #52 §4's first bullet: "A Reminders control in the /sends toolbar
          with an On / Off switch (the master switch)". The switch posts the
          SAME action the panel's does, with `REMINDER_RETURN_PARAM` naming
          this screen, so there is one writer of `policy.enabled` and the two
          controls cannot disagree about what Off means.

          ITS OWN FORM, outside both the filter GET form below and the
          selection form further down — nested forms are not a thing, and this
          one is a POST while both of those are GETs over the query string.

          Rendered on both subjects: the master switch is install-wide, and an
          operator on the "No send yet" tab who has just been told reminders
          exist should not have to find the other tab to turn them on. The
          per-send action is in the send list's Actions menu, where the
          selection lives. */}
      <section
        className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-slate-200 p-4 text-sm"
        aria-label="Reminders"
      >
        <span className="font-medium">
          Reminders{" "}
          <span className={reminders.enabled ? "text-green-700" : "text-amber-700"}>
            {reminders.enabled ? "on" : "off"}
          </span>
        </span>
        <form action={setReminderMasterAction}>
          <input type="hidden" name={REMINDER_RETURN_PARAM} value="/sends" />
          <input type="hidden" name="enabled" value={reminders.enabled ? "0" : "1"} />
          <button
            type="submit"
            className="rounded border border-slate-900 px-2 py-1 text-xs text-slate-900"
            title={
              reminders.enabled
                ? "Stops every reminder immediately. Nothing is deleted and no reminder step is spent, so turning it back on resumes the schedule."
                : "Turns reminders on for every send that has reminders enabled. A send past its first reminder day is emailed on the next scheduler run."
            }
          >
            Turn {reminders.enabled ? "off" : "on"}
          </button>
        </form>
        <Link href={REMINDERS_PANEL_PATH} className="text-xs text-blue-700">
          Reminder schedule, stop rule and &ldquo;last ran&rdquo; →
        </Link>
        <span className="text-xs text-slate-700">
          {reminders.enabled
            ? "Only sends with reminders turned on are nagged — the Reminders column says which, and when the next one is due."
            : "Off means nothing is sent for any send. Every setting is kept."}
        </span>
      </section>

      {/* ── Filters ─────────────────────────────────────────────────────────
          Chips are links, so every filter change is an ordinary navigation
          and the whole state lives in the URL. Each count is computed WITH
          THE OTHER ACTIVE CHIPS APPLIED, so it answers the question actually
          being asked of it — "how many rows would I have if I clicked this?"
          — rather than "how many rows in the table match this alone", which
          reads as a bug the moment two chips are on.

          The chips, and the document picker in the form below, belong to the
          send list ONLY: every one of them is a question about a send's trail,
          its document or its evidence, and a contact with no send has none of
          those. They are therefore not rendered on the other subject rather
          than rendered dead — a chip that cannot narrow anything is worse
          than no chip. The search and the date range ARE shared, and the
          switch note under the tabs says what is dropped. */}
      <section className="mt-4 rounded-lg border border-slate-200 p-4" aria-label="Filters">
        {subject === NO_SEND_SUBJECT ? (
          <p className="text-xs text-slate-700">
            The status chips and the document picker are the send list&apos;s: they ask about a
            trail, a document and an acceptance, and a contact with no send has none of those.
            Your search and date range carry across both lists.
          </p>
        ) : null}
        {subject === NO_SEND_SUBJECT || counts === null ? null : (
        <div className="flex flex-wrap gap-2">
          {SEND_FILTERS.map((filter) => {
            const active = query.filters.includes(filter.key);
            return (
              <Link
                key={filter.key}
                href={sendListHref(toggleSendFilter(query, filter.key))}
                title={filter.tooltip}
                // `aria-current`, NOT `aria-pressed`: a chip is a Link, so it
                // has role=link, and `aria-pressed` is only defined for
                // button-like roles — a screen reader is told nothing by it,
                // which made the active chip indistinguishable from the rest
                // (my round-1 review of #56). `aria-current="true"` is the
                // supported spelling for "this is the view you are in", and
                // it is omitted rather than set to "false" on the others,
                // because `aria-current="false"` is announced as nothing and
                // the attribute's absence already means that.
                aria-current={active ? "true" : undefined}
                className={`rounded-full border px-3 py-1 text-xs ${
                  active
                    ? "border-slate-900 bg-slate-900 font-medium text-slate-100"
                    : "border-slate-300 text-slate-700"
                }`}
              >
                {filter.label}{" "}
                <span className={active ? "text-slate-200" : "text-slate-500"}>
                  {counts[filter.key]}
                </span>
              </Link>
            );
          })}
        </div>
        )}

        <form method="get" action="/sends" className="mt-4 flex flex-wrap items-end gap-3">
          {/* The active chips as hidden fields, so pressing Apply keeps them.
              Without these the GET would submit only the form's own inputs:
              narrowing by company name would silently clear the status
              filter, which is the kind of thing an operator blames on
              themselves. On the other subject the one hidden field is the
              SUBJECT: without it, Apply would submit a search and land the
              operator back on the send list, having thrown away the list they
              were looking at. */}
          {subject === NO_SEND_SUBJECT ? (
            <input type="hidden" name={SEND_SUBJECT_PARAM} value={NO_SEND_SUBJECT} />
          ) : (
            query.filters.map((key) => <input key={key} type="hidden" name={key} value="true" />)
          )}
          {subject === NO_SEND_SUBJECT ? null : (
          <label className="text-xs text-slate-700">
            <span className="block">Document</span>
            <select
              name="document"
              defaultValue={query.documentSlug ?? ""}
              className="mt-1 rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
            >
              <option value="">All documents</option>
              {documents.map((doc) => (
                <option key={doc.slug} value={doc.slug}>
                  {doc.title}
                </option>
              ))}
            </select>
          </label>
          )}
          <label className="text-xs text-slate-700">
            <span className="block">Search</span>
            <input
              type="search"
              name="q"
              defaultValue={scope.search}
              placeholder="Email, name or company"
              className="mt-1 w-56 rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
            />
          </label>
          <label className="text-xs text-slate-700">
            <span className="block">Created from</span>
            <input
              type="date"
              name="from"
              defaultValue={scope.createdFrom ?? ""}
              className="mt-1 rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
            />
          </label>
          <label className="text-xs text-slate-700">
            <span className="block">Created to</span>
            <input
              type="date"
              name="to"
              defaultValue={scope.createdTo ?? ""}
              className="mt-1 rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
            />
          </label>
          <button type="submit" className="rounded bg-slate-900 px-3 py-1.5 text-xs text-white">
            Apply
          </button>
          {filtered ? (
            <Link
              href={
                subject === NO_SEND_SUBJECT
                  ? noSendListHref({ ...EMPTY_SEND_LIST_SCOPE })
                  : "/sends"
              }
              className="py-1.5 text-xs text-blue-700"
            >
              {subject === NO_SEND_SUBJECT ? "Clear the search" : "Clear all filters"}
            </Link>
          ) : null}
        </form>

        {/* #50: "Selection works without breaking when filters change (clear
            it, and say so)". Every filter control on this screen is a link or
            a GET submit, so a filter change is a navigation and the ticked
            boxes go with the old document — which is the safe direction, and
            the one an operator must not be surprised by while holding a
            selection of 50 rows. Said here, next to the controls that do it,
            rather than only in the selection bar below. */}
        <p className="mt-3 text-xs text-slate-700">
          Changing a filter, searching or turning the page reloads the list and{" "}
          <strong>clears your selection</strong> — a bulk action never runs against rows you
          are no longer looking at.
        </p>
      </section>

      {subject === NO_SEND_SUBJECT || pageFunnel === null ? null : rows.length === 0 ? (
        <p className="mt-8 text-sm text-slate-600">
          {filtered ? (
            <>
              No send matches these filters.{" "}
              <Link href="/sends" className="text-blue-700">
                Clear them
              </Link>{" "}
              to see every send.
            </>
          ) : (
            <>
              Nothing sent yet.{" "}
              <Link href="/sends/new" className="text-blue-700">
                Send the first MSA
              </Link>
              .
            </>
          )}
        </p>
      ) : (
        <section className="mt-8 rounded-lg border border-slate-200 p-4">
          {/* Which rows the funnel counts, said out loud. `funnelFor` runs
              over the loaded page, and a summary that silently meant
              something other than the rows beneath it would be worse than no
              summary. The filter set's own total is in the header above. */}
          <h2 className="font-medium">
            Stages reached{" "}
            <span className="text-sm font-normal text-slate-500">
              · by the {rows.length} send{rows.length === 1 ? "" : "s"} on this page (
              {firstOnPage}–{lastOnPage} of {total})
            </span>
          </h2>
          <FunnelRow funnel={pageFunnel} reminded={pageReminded} />

          {/* ── Selection ──────────────────────────────────────────────────
              A plain GET form of real checkboxes. The two modes #50 asks for
              are the two controls in it: the row boxes (and the header box
              that ticks the page) submit `?id=…&id=…`, and the
              all-that-match box submits the FILTER plus the count the
              operator was shown. `SelectionBar` is a client component that
              only enhances what is rendered here — see the note at the top
              of src/components/sends/SendSelection.tsx for why none of this
              markup lives inside it. */}
          <form method="get" action={COPY_EMAILS_PATH}>
            {/* The active filter as hidden fields, so the all-that-match box
                carries the same query this page was rendered from. `page` is
                dropped: a selection spans every page of its filter, and
                leaving it in would put a misleading `?page=3` on an action
                that ignores it. */}
            {selectionFields.map(([name, value]) => (
              <input key={`${name}=${value}`} type="hidden" name={name} value={value} />
            ))}

            <div className="sticky top-0 z-30 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-slate-200 bg-white py-2 text-xs">
              <SelectionBar pageSize={rows.length} total={total} words={SEND_SELECTION_WORDS} />
              <button
                type="reset"
                className="rounded border border-slate-300 px-2 py-1 text-slate-700"
              >
                Clear
              </button>
              {/* A real disclosure widget, so the menu needs no JavaScript
                  either. "Copy emails" and "Send now" are real; the two bulk
                  actions still to come are rendered DISABLED and named with
                  their issue, rather than left out, so the menu an operator
                  is promised is the menu they see.

                  TWO DESTINATIONS, ONE FORM (SHA-5945 / GH #51 §1): the
                  Send now button carries `formAction`, so both submits read
                  the same checkboxes through the same parser and cannot
                  disagree about what was selected. The default submit stays
                  "Copy emails" — the harmless one — which is also what a
                  stray Enter keypress in the form does. */}
              <details className="relative">
                <summary className="cursor-pointer rounded border border-slate-300 px-2 py-1 text-slate-700">
                  Actions
                </summary>
                <div className="absolute left-0 z-20 mt-1 w-72 space-y-1 rounded border border-slate-200 bg-white p-2 shadow-lg">
                  <button
                    type="submit"
                    className="w-full rounded bg-slate-900 px-2 py-1 text-left text-white"
                    title="Opens the selected recipients' email addresses in one list, ready to copy. Records nothing and sends nothing."
                  >
                    Copy emails
                  </button>
                  <button
                    type="submit"
                    formAction={SEND_NOW_PATH}
                    className="w-full rounded border border-slate-900 px-2 py-1 text-left text-slate-900"
                    title="Shows what a bulk send would do — how many would be sent, and which rows are skipped and why — and sends nothing until you confirm on that screen."
                  >
                    Send now
                  </button>
                  {/* SHA-5959 / GH #51 §2: the route to the preview screen
                      and its test-send form. A THIRD destination for the same
                      form; it takes exactly one row, and says so both in the
                      title here and in the refusal that screen renders when
                      more are ticked. */}
                  <button
                    type="submit"
                    formAction={PREVIEW_ONE_PATH}
                    className="w-full rounded border border-slate-900 px-2 py-1 text-left text-slate-900"
                    title="Opens one recipient's copy read-only, and lets you email yourself a test of the message they would get. Takes exactly one selected row. Records nothing and sends nothing to the recipient."
                  >
                    Preview / send a test
                  </button>
                  {/* SHA-5999 / GH #52 §4: the per-send reminder switch, as
                      a FOURTH destination for this same form. Both directions
                      go to one confirm screen and the direction travels as
                      the submit button's own name/value — which is also why
                      neither of them can be the form's default submit: a
                      stray Enter keypress stays on "Copy emails", the
                      harmless one.

                      The confirm screen shows the count and every skipped row
                      with its reason, and writes nothing until it is
                      submitted. #52 asks for that step by name, because
                      enabling reminders across a back catalogue is what makes
                      the next five-minute tick mail all of them. */}
                  <button
                    type="submit"
                    formAction={REMINDERS_ENABLE_PATH}
                    name={REMINDER_MODE_PARAM}
                    value="enable"
                    className="w-full rounded border border-slate-900 px-2 py-1 text-left text-slate-900"
                    title="Shows how many of the selected sends would have reminders turned on, and which rows are skipped and why — not sent, already signed, declined or superseded. Writes nothing until you confirm on that screen, and sends no email."
                  >
                    Enable reminders
                  </button>
                  <button
                    type="submit"
                    formAction={REMINDERS_ENABLE_PATH}
                    name={REMINDER_MODE_PARAM}
                    value="disable"
                    className="w-full rounded border border-slate-900 px-2 py-1 text-left text-slate-900"
                    title="Turns reminders off for the selected sends, after a confirm step. “Off for this send”, not “stopped”: no unsent reminder is spent, so turning them back on resumes the schedule."
                  >
                    Disable reminders
                  </button>
                  {/* #52's THIRD scope — "all eligible sends" — which cannot
                      be a submit on this form: the form carries the
                      operator's current filter, and "all eligible" is
                      deliberately the whole install. So it is a LINK whose
                      query string IS an all-that-match selection over the
                      eligible filter, resolved by the same parser and the
                      same gate. If the count has moved by the time it is
                      confirmed, `resolveSendSelection` refuses it with both
                      numbers, exactly as it does for the filter scope. */}
                  <Link
                    href={`${REMINDERS_ENABLE_PATH}?${new URLSearchParams([
                      [REMINDER_MODE_PARAM, "enable"],
                      [SELECT_ALL_MATCHING_PARAM, String(eligibleForReminders)],
                      ...ELIGIBLE_REMINDER_FILTERS.map((key) => [key, "true"] as [string, string]),
                    ]).toString()}`}
                    className="block w-full rounded border border-slate-300 px-2 py-1 text-left text-slate-900"
                    title="Every send that has gone out and has not been signed, across the whole install — ignoring the filter you are looking at. The confirm screen shows which of them are declined or superseded and skips those."
                  >
                    Enable for all {eligibleForReminders} eligible
                    <span className="block text-slate-500">
                      sent and not signed · ignores your filter
                    </span>
                  </Link>
                  {/* SHA-6073 / GH #54 Part C: post the selection as paper
                      letters through Stannp, via its own confirm screen — a
                      FIFTH destination for this same form. When Stannp is not
                      configured (no key yet — the expected state until Sean
                      provides one) or the offer switch is off, the action is
                      VISIBLE, DISABLED, AND SAYS WHY, in the markup and not
                      only in a hover title: GH #54's acceptance names that
                      state, and a tooltip is invisible to a keyboard. */}
                  {snailMail.offered ? (
                    <button
                      type="submit"
                      formAction={SNAIL_MAIL_PATH}
                      className="w-full rounded border border-slate-900 px-2 py-1 text-left text-slate-900"
                      title="Shows what posting the selected sends as paper letters would do — which recipients get a letter, which are skipped and why, and the estimated cost — and posts nothing until you confirm on that screen."
                    >
                      Snail Mail…
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled
                      className="w-full cursor-not-allowed rounded border border-slate-200 px-2 py-1 text-left text-slate-500"
                      title={snailMail.reason}
                    >
                      Snail Mail…
                      <span className="block text-slate-500">{snailMail.reason}</span>
                    </button>
                  )}
                </div>
              </details>
            </div>

            {/* #50's "50 selected. Select all 214 sends that match this
                filter." The CHECKBOX is server-rendered, so the wider set is
                reachable with JavaScript off; the sentence above it is the
                live half. Its VALUE is the count — the server re-evaluates
                the filter when the action runs and REFUSES if the number has
                moved, so an action can never run on a set the operator did
                not confirm (resolveSendSelection in src/lib/sends/selection.ts). */}
            {total > rows.length ? (
              <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                <label className="flex items-center gap-2 text-slate-900">
                  <input
                    type="checkbox"
                    name={SELECT_ALL_MATCHING_PARAM}
                    value={total}
                    className="h-4 w-4"
                  />
                  Select all {total} sends that match this filter
                </label>
                <span className="text-slate-700">
                  Carries the filter, not the {rows.length} rows on this page. The count is
                  re-checked when the action runs, and the action is refused if it has
                  changed.
                </span>
              </div>
            ) : null}

            <div className="overflow-x-auto">
              <table className="mt-4 w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-300 text-slate-500">
                    {/* Selection on the LEFT, which is what Sean asked for.
                        No name: the header box means "every row on this page",
                        which the row boxes already say once it has ticked
                        them, so submitting it too would be a third thing the
                        receiving page has to reconcile. The data attribute is
                        how the client enhancement finds it; the computed key
                        keeps that string in one place
                        (src/lib/sends/selectionForm.ts). */}
                    <th scope="col" className={`px-1.5 py-2 ${STICKY_CELL}`}>
                      <input
                        type="checkbox"
                        {...{ [SELECT_PAGE_MARKER]: "" }}
                        aria-label={`Select all ${rows.length} sends on this page`}
                        className="h-4 w-4 align-middle"
                      />
                    </th>
                    <th className="px-1.5 py-2">Recipient</th>
                    <th className="px-1.5 py-2">Document</th>
                    <th className="px-1.5 py-2">Version</th>
                    <th className="px-1.5 py-2" title="Which door created this send.">
                      Source
                    </th>
                    <th
                      className="px-1.5 py-2"
                      title="What this send's email actually did. “Not sent” means no email has gone out at all."
                    >
                      Delivery
                    </th>
                    <th className="px-1.5 py-2">Status</th>
                    {/* #52 §4's row indicator. Next to Status and Delivery
                        because it answers the same kind of question — what is
                        this send doing now — and because the three read
                        together: a send that is "Sent · Not opened ·
                        Reminders on, next: day 7" is one glance. */}
                    <th
                      className="px-1.5 py-2"
                      title="Whether this send is being reminded about, and when the next reminder is due. Derived on every load: a replaced agreement that gets published again resumes, so nothing here is cached."
                    >
                      Reminders
                    </th>
                    <th className="px-1.5 py-2">Created (UTC)</th>
                    {RECIPIENT_COLUMNS.map((column) => (
                      <th key={column.event} className="px-1.5 py-2">
                        {column.label}
                      </th>
                    ))}
                    <th className="px-1.5 py-2">Outcome</th>
                    <th className="px-1.5 py-2">Evidence</th>
                    <th
                      className="px-1.5 py-2"
                      title="The recipient's own copy of this agreement, read-only. Opening it records nothing against the send and notifies nobody."
                    >
                      Preview
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map(({ send, delivery, reminder }) => {
                    const first = firstEventTimes(send.events);
                    const seconds = readSeconds(send.events);
                    const outcomes = outcomeEntries(first);
                    const doc = send.documentVersion.document;
                    // #50: a superseded or already-signed send IS selectable —
                    // hiding rows an operator can see is how a count stops
                    // matching the screen — so the reason a bulk action will
                    // skip it is shown ON THE ROW instead. One definition,
                    // shared with whatever acts on the selection.
                    const skip = bulkSkipReason(send);
                    return (
                      <tr key={send.id} className="border-b border-slate-100">
                        <td className={`px-1.5 py-2 align-top ${STICKY_CELL}`}>
                          <input
                            type="checkbox"
                            name={SELECTED_ID_PARAM}
                            value={send.id}
                            aria-label={`Select the send to ${send.recipient.email}`}
                            className="h-4 w-4"
                          />
                          {skip ? (
                            <div
                              className="mt-1 font-medium text-amber-700"
                              title={skip.title}
                            >
                              {skip.label}
                            </div>
                          ) : null}
                        </td>
                        <td className="px-1.5 py-2">
                          <Link href={`/sends/${send.id}`} className="text-blue-700">
                            {send.recipient.email}
                          </Link>
                          {send.recipient.fullName ? (
                            <span className="text-slate-500"> · {send.recipient.fullName}</span>
                          ) : null}
                        </td>
                        {/* The Document column is what replaced the
                            per-document sections: one table is the only shape a
                            cross-document filter can take. */}
                        <td className="px-1.5 py-2">
                          <Link href={`/legal/${doc.slug}`} className="text-blue-700">
                            {doc.title}
                          </Link>
                        </td>
                        {/* The document version, plus the derived void
                            (SHA-5875, GH #45). A voided send STAYS on this
                            screen — hiding it would make an operator's
                            outstanding-signature list silently wrong, which is
                            also why the "Not signed" filter includes it — and
                            the marker sits here, on the cell that already
                            carries what was sent, deliberately NOT in Outcome:
                            Outcome answers "how did the recipient end this",
                            and a supersede is something the OPERATOR did. Not
                            in Status either, which is the furthest point the
                            send reached. */}
                        <td className="px-1.5 py-2">
                          v{send.documentVersion.version}
                          {isVoidedLink(send) ? (
                            <div
                              className="font-medium text-amber-700"
                              title="The agreement behind this send has been superseded, so its signature link no longer works. Re-sending it is refused."
                            >
                              Superseded
                            </div>
                          ) : null}
                        </td>
                        {/* Which door created it (SHA-5893). "—" for a send
                            that predates the column; no backfill guessed a
                            provenance onto an evidence row. */}
                        <td className="px-1.5 py-2 whitespace-nowrap text-slate-700">
                          {sendOriginLabel(send.origin)}
                        </td>
                        {/* What the email did, derived on render from the trail
                            and the outbound rows (SHA-5893). `detail` is the
                            provider's reason, which queue.ts had already
                            redacted of credentials before storing it. */}
                        <td className={`px-1.5 py-2 font-medium ${DELIVERY_CLASS[delivery.state]}`}>
                          {delivery.label}
                          {delivery.detail !== null ? (
                            <div className="font-normal text-slate-700">{delivery.detail}</div>
                          ) : null}
                          {/* The Letter mailed badge (SHA-6073 / GH #54 § 3)
                              — the per-row twin of the chip above, off the
                              SAME predicate, so the two cannot disagree. In
                              this cell because the question it answers is
                              this column's — did anything reach them — and
                              the email states alone would read "Not sent" on
                              a recipient holding the agreement on paper. */}
                          {letterMailed(send) ? (
                            <div
                              className="font-medium text-slate-700"
                              title="A live letter Stannp confirmed has been posted for this send. Details — template, status, cost — are on the send's own page. Test letters and unconfirmed outcomes never show this badge."
                            >
                              Letter mailed
                            </div>
                          ) : null}
                        </td>
                        <td
                          className={`px-1.5 py-2 font-medium ${STATUS_CLASS[send.status] ?? "text-slate-700"}`}
                        >
                          {sendStatusLabel(send.status)}
                        </td>
                        {/* #52 §4: "Reminders on, next: day 7 (Dec 10)" /
                            "Reminders off" / "Stopped: …". Composed by
                            `reminderIndicator` out of the engine's own
                            predicates, so this cell cannot claim a different
                            precedence than the sweep; the `title` carries the
                            full UTC timestamp, as every other date cell on
                            this page does. */}
                        <td
                          className={`px-1.5 py-2 font-medium ${REMINDER_CLASS[reminder.tone]}`}
                          title={reminder.title}
                        >
                          {reminder.label}
                        </td>
                        <td className="px-1.5 py-2 whitespace-nowrap">
                          <span title={send.createdAt.toISOString()}>
                            {utcShort(send.createdAt)}
                          </span>
                        </td>
                        {RECIPIENT_COLUMNS.map((column) => {
                          const at = first[column.event];
                          return (
                            <td key={column.event} className="px-1.5 py-2 whitespace-nowrap">
                              {at ? (
                                <>
                                  <span title={at.toISOString()}>{utcShort(at)}</span>
                                  {column.event === "viewed" && seconds > 0 ? (
                                    <span className="text-slate-500"> · {seconds}s</span>
                                  ) : null}
                                </>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                          );
                        })}
                        {/* Every terminal disposition this send reached, in the
                            order it happened (SHA-5823). A decline is named
                            "Declined" with its time, and a later acceptance is
                            listed beneath it rather than replacing it — the
                            Status column shows the furthest point reached,
                            which is Accepted, so Outcome is where the decline
                            stays visible. */}
                        <td className="px-1.5 py-2 whitespace-nowrap">
                          {outcomes.length === 0 ? (
                            <span className="text-slate-400">—</span>
                          ) : (
                            outcomes.map((outcome) => (
                              <div
                                key={outcome.event}
                                className={`font-medium ${OUTCOME_CLASS[outcome.event]}`}
                                title={outcome.at.toISOString()}
                              >
                                {outcome.label} {utcShort(outcome.at)}
                              </div>
                            ))
                          )}
                        </td>
                        {/* A declined send has evidence too: what was shown and
                            refused, by whom, from where (SHA-5823). The
                            condition is `evidenceOutcomeOf`'s, spelled out
                            against the same two facts — an acceptance RECORD or
                            a declined event — so this cell cannot offer a link
                            the route would 404, or withhold one it would
                            serve. */}
                        <td className="px-1.5 py-2 whitespace-nowrap">
                          {send.acceptance !== null ||
                          outcomes.some((o) => o.event === "declined") ? (
                            <>
                              <Link
                                href={`/sends/${send.id}/evidence/pdf`}
                                className="text-blue-700"
                              >
                                PDF
                              </Link>
                              <span className="text-slate-400"> · </span>
                              <Link href={`/sends/${send.id}/evidence`} className="text-blue-700">
                                JSON
                              </Link>
                            </>
                          ) : (
                            <span className="text-slate-400">—</span>
                          )}
                        </td>
                        {/* #50 §4: the recipient's rendered copy, read-only
                            and operator-gated. A separate screen rather than
                            the recipient's own /msa/[token] URL, because
                            loading that one is a `viewed` event — the operator
                            checking what was sent must not land in the
                            recipient's evidence trail. */}
                        <td className="px-1.5 py-2 whitespace-nowrap">
                          <Link href={`/sends/${send.id}/preview`} className="text-blue-700">
                            Preview
                          </Link>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </form>

          {/* Server-side paging: 50 rows per page, filtered and ordered in
              SQL as `createdAt desc, id desc`, so no row is shown twice or
              skipped across a page boundary. */}
          {pageCount > 1 ? (
            <nav className="mt-4 flex items-center gap-4 text-xs" aria-label="Pagination">
              {applied.page > 1 ? (
                <Link href={hrefHere(applied.page - 1)} className="text-blue-700" rel="prev">
                  ← Newer
                </Link>
              ) : (
                <span className="text-slate-400">← Newer</span>
              )}
              <span className="text-slate-700">
                Page {applied.page} of {pageCount}
              </span>
              {applied.page < pageCount ? (
                <Link href={hrefHere(applied.page + 1)} className="text-blue-700" rel="next">
                  Older →
                </Link>
              ) : (
                <span className="text-slate-400">Older →</span>
              )}
            </nav>
          ) : null}
        </section>
      )}

      {/* ── "No send yet" ───────────────────────────────────────────────────
          #50 §6, and its acceptance line: "A contact created through POST
          /api/v1/contacts appears under 'No send yet'."

          A second table rather than a chip, because `{ sends: { none: {} } }`
          is a RecipientWhereInput and no SendWhereInput can select a row that
          does not exist — the reasoning is in src/lib/sends/noSend.ts. It
          deliberately mirrors the send table above where it can: the same
          left-side sticky checkbox column, the same `aria-label` shape, the
          same header select-all, the same all-that-match box carrying the
          query and the count, the same page size and the same clamped pager.

          Written INLINE, like the send rows, and for the same reason: the
          DB-backed screen tests walk the element tree a server component
          returns and do NOT invoke function components (see the note above
          the page component). A row extracted into a `<NoSendRow>` would be
          invisible to the assertion that an API-created contact is listed,
          and that test would go green by seeing nothing. */}
      {subject === NO_SEND_SUBJECT && noSendList !== null ? (
        noSendList.rows.length === 0 ? (
          <p className="mt-8 text-sm text-slate-600">
            {filtered ? (
              <>
                No contact without a send matches this search.{" "}
                <Link href={noSendListHref(EMPTY_SEND_LIST_SCOPE)} className="text-blue-700">
                  Clear it
                </Link>{" "}
                to see every one.
              </>
            ) : (
              <>
                Every contact has at least one send. Contacts added through{" "}
                <code>POST /api/v1/contacts</code> appear here until an agreement is created
                for them.
              </>
            )}
          </p>
        ) : (
          <section className="mt-8 rounded-lg border border-slate-200 p-4">
            <h2 className="font-medium">
              {NO_SEND_SUBJECT_LABEL}{" "}
              <span className="text-sm font-normal text-slate-500">
                · {noSendList.rows.length} contact{noSendList.rows.length === 1 ? "" : "s"} on
                this page ({firstOnPage}–{lastOnPage} of {total})
              </span>
            </h2>

            <form method="get" action={COPY_NO_SEND_EMAILS_PATH}>
              {selectionFields.map(([name, value]) => (
                <input key={`${name}=${value}`} type="hidden" name={name} value={value} />
              ))}

              <div className="sticky top-0 z-30 mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-slate-200 bg-white py-2 text-xs">
                <SelectionBar
                  pageSize={noSendList.rows.length}
                  total={total}
                  words={NO_SEND_SELECTION_WORDS}
                />
                <button
                  type="reset"
                  className="rounded border border-slate-300 px-2 py-1 text-slate-700"
                >
                  Clear
                </button>
                <details className="relative">
                  <summary className="cursor-pointer rounded border border-slate-300 px-2 py-1 text-slate-700">
                    Actions
                  </summary>
                  <div className="absolute left-0 z-20 mt-1 w-72 space-y-1 rounded border border-slate-200 bg-white p-2 shadow-lg">
                    <button
                      type="submit"
                      className="w-full rounded bg-slate-900 px-2 py-1 text-left text-white"
                      title="Opens the selected contacts' email addresses in one list, ready to copy. Records nothing and sends nothing."
                    >
                      Copy emails
                    </button>
                    {/* Named and disabled rather than left out, as on the
                        send list: "Send now" over this subject is the one
                        #51 is actually about — it creates the send on the
                        in-force MSA — and an operator promised a menu should
                        see which actions are coming. */}
                    <button
                      type="button"
                      disabled
                      className="w-full cursor-not-allowed rounded border border-slate-200 px-2 py-1 text-left text-slate-500"
                      title="Not built yet — this action arrives with GH #51, which creates the send on the MSA now in force. This card ships the selection it will run on, including the re-check that refuses if this list has moved."
                    >
                      Send now <span className="text-slate-500">· GH #51</span>
                    </button>
                  </div>
                </details>
              </div>

              {total > noSendList.rows.length ? (
                <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 rounded border border-slate-200 bg-slate-50 px-3 py-2 text-xs">
                  <label className="flex items-center gap-2 text-slate-900">
                    <input
                      type="checkbox"
                      name={SELECT_ALL_MATCHING_PARAM}
                      value={total}
                      className="h-4 w-4"
                    />
                    Select all {total} contacts with no send that match this search
                  </label>
                  <span className="text-slate-700">
                    Carries the search, not the {noSendList.rows.length} rows on this page. The
                    count is re-checked when the action runs, and the action is refused if it
                    has changed.
                  </span>
                </div>
              ) : null}

              <div className="overflow-x-auto">
                <table className="mt-4 w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-300 text-slate-500">
                      <th scope="col" className={`px-1.5 py-2 ${STICKY_CELL}`}>
                        <input
                          type="checkbox"
                          {...{ [SELECT_PAGE_MARKER]: "" }}
                          aria-label={`Select all ${noSendList.rows.length} contacts on this page`}
                          className="h-4 w-4 align-middle"
                        />
                      </th>
                      <th className="px-1.5 py-2">Contact</th>
                      <th className="px-1.5 py-2">Company</th>
                      <th className="px-1.5 py-2">Status</th>
                      <th className="px-1.5 py-2">Added (UTC)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {noSendList.rows.map((recipient) => (
                      <tr key={recipient.id} className="border-b border-slate-100">
                        {/* The same `aria-label` shape as the send rows'
                            "Select the send to …", so a screen-reader
                            operator hears what the box takes rather than
                            "checkbox" five times. */}
                        <td className={`px-1.5 py-2 align-top ${STICKY_CELL}`}>
                          <input
                            type="checkbox"
                            name={SELECTED_ID_PARAM}
                            value={recipient.id}
                            aria-label={`Select the contact ${recipient.email}`}
                            className="h-4 w-4"
                          />
                        </td>
                        <td className="px-1.5 py-2">
                          {recipient.email}
                          {recipient.fullName ? (
                            <span className="text-slate-500"> · {recipient.fullName}</span>
                          ) : null}
                        </td>
                        <td className="px-1.5 py-2">
                          {recipient.companyName ?? <span className="text-slate-400">—</span>}
                        </td>
                        {/* #50 §6: "shown as rows with status 'No send yet'".
                            A constant, not a blank cell — the whole bug was
                            that nothing said anything about these contacts. */}
                        <td
                          className="px-1.5 py-2 font-medium whitespace-nowrap text-amber-700"
                          title={NO_SEND_STATUS_TITLE}
                        >
                          {NO_SEND_STATUS_LABEL}
                        </td>
                        <td className="px-1.5 py-2 whitespace-nowrap">
                          <span title={recipient.createdAt.toISOString()}>
                            {utcShort(recipient.createdAt)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </form>

            {pageCount > 1 ? (
              <nav className="mt-4 flex items-center gap-4 text-xs" aria-label="Pagination">
                {applied.page > 1 ? (
                  <Link href={hrefHere(applied.page - 1)} className="text-blue-700" rel="prev">
                    ← Newer
                  </Link>
                ) : (
                  <span className="text-slate-400">← Newer</span>
                )}
                <span className="text-slate-700">
                  Page {applied.page} of {pageCount}
                </span>
                {applied.page < pageCount ? (
                  <Link href={hrefHere(applied.page + 1)} className="text-blue-700" rel="next">
                    Older →
                  </Link>
                ) : (
                  <span className="text-slate-400">Older →</span>
                )}
              </nav>
            ) : null}
          </section>
        )
      ) : null}
    </main>
  );
}
