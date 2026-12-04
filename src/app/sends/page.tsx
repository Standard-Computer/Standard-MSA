import Link from "next/link";

import {
  FUNNEL_STAGES,
  RECIPIENT_COLUMNS,
  FUNNEL_LABEL,
  firstEventTimes,
  outcomeEntries,
  readSeconds,
  sendStatusLabel,
  type Funnel,
  type OutcomeEvent,
} from "@/lib/sends/lifecycle";
import type { DeliveryState } from "@/lib/sends/deliveryState";
import {
  SEND_FILTERS,
  SEND_PAGE_SIZE,
  parseSendListQuery,
  sendListHref,
  toggleSendFilter,
} from "@/lib/sends/filters";
import { documentsWithSends, loadSendList } from "@/lib/sends/list";
import { listNoticeCandidates } from "@/lib/sends/notices";
import { sendOriginLabel } from "@/lib/sends/origin";
import { isVoidedLink } from "@/lib/sends/superseded";
import { requireOperator } from "@/lib/auth/page";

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
// Still a plain server component with no client JavaScript: the chips are
// links and the rest is a GET form, which is what keeps the filter state in
// the URL by construction rather than by a hook that syncs it. The selection
// UI Sean also asked for needs real client state and is Part B.
//
// The table is three columns wider than the SHA-4504 layout, which was built
// to just fit 1440px, so it now scrolls inside its `overflow-x-auto`. Nothing
// was removed to make room: every column, the Superseded marker, the Outcome
// cell and both evidence links are the ones that were here.
export const dynamic = "force-dynamic";

function FunnelRow({ funnel }: { funnel: Funnel }) {
  return (
    <dl className="mt-2 flex flex-wrap gap-x-5 gap-y-1 text-xs">
      {FUNNEL_STAGES.map((stage) => (
        <div key={stage} className="flex gap-1">
          <dt className="text-slate-500">{FUNNEL_LABEL[stage]}</dt>
          <dd className={funnel[stage] > 0 ? "font-medium text-slate-900" : "text-slate-400"}>
            {funnel[stage]}
          </dd>
        </div>
      ))}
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
  // Malformed input is DROPPED, never a 500: a stale bookmark, a link a mail
  // client mangled, or `?page=banana` all render the list (parseSendListQuery).
  const requested = parseSendListQuery(toSearchParams(raw));
  const ok = typeof raw.ok === "string" ? raw.ok : undefined;
  const msg = typeof raw.msg === "string" ? raw.msg : undefined;

  const [list, candidates, documents] = await Promise.all([
    loadSendList(requested),
    listNoticeCandidates(),
    documentsWithSends(),
  ]);
  const { query, rows, total, pageCount, counts, pageFunnel } = list;
  const firstOnPage = rows.length === 0 ? 0 : (query.page - 1) * SEND_PAGE_SIZE + 1;
  const lastOnPage = firstOnPage === 0 ? 0 : firstOnPage + rows.length - 1;
  const filtered =
    query.filters.length > 0 ||
    query.documentSlug !== null ||
    query.search !== "" ||
    query.createdFrom !== null ||
    query.createdTo !== null;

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

      {/* ── Filters ─────────────────────────────────────────────────────────
          Chips are links, so every filter change is an ordinary navigation
          and the whole state lives in the URL. Each count is computed WITH
          THE OTHER ACTIVE CHIPS APPLIED, so it answers the question actually
          being asked of it — "how many rows would I have if I clicked this?"
          — rather than "how many rows in the table match this alone", which
          reads as a bug the moment two chips are on. */}
      <section className="mt-6 rounded-lg border border-slate-200 p-4" aria-label="Filters">
        <div className="flex flex-wrap gap-2">
          {SEND_FILTERS.map((filter) => {
            const active = query.filters.includes(filter.key);
            return (
              <Link
                key={filter.key}
                href={sendListHref(toggleSendFilter(query, filter.key))}
                title={filter.tooltip}
                aria-pressed={active}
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

        <form method="get" action="/sends" className="mt-4 flex flex-wrap items-end gap-3">
          {/* The active chips as hidden fields, so pressing Apply keeps them.
              Without these the GET would submit only the form's own inputs:
              narrowing by company name would silently clear the status
              filter, which is the kind of thing an operator blames on
              themselves. */}
          {query.filters.map((key) => (
            <input key={key} type="hidden" name={key} value="true" />
          ))}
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
          <label className="text-xs text-slate-700">
            <span className="block">Search</span>
            <input
              type="search"
              name="q"
              defaultValue={query.search}
              placeholder="Email, name or company"
              className="mt-1 w-56 rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
            />
          </label>
          <label className="text-xs text-slate-700">
            <span className="block">Created from</span>
            <input
              type="date"
              name="from"
              defaultValue={query.createdFrom ?? ""}
              className="mt-1 rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
            />
          </label>
          <label className="text-xs text-slate-700">
            <span className="block">Created to</span>
            <input
              type="date"
              name="to"
              defaultValue={query.createdTo ?? ""}
              className="mt-1 rounded border border-slate-300 px-2 py-1 text-xs focus:border-slate-500"
            />
          </label>
          <button type="submit" className="rounded bg-slate-900 px-3 py-1.5 text-xs text-white">
            Apply
          </button>
          {filtered ? (
            <Link href="/sends" className="py-1.5 text-xs text-blue-700">
              Clear all filters
            </Link>
          ) : null}
        </form>
      </section>

      {rows.length === 0 ? (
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
          <FunnelRow funnel={pageFunnel} />

          <div className="overflow-x-auto">
            <table className="mt-4 w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-slate-300 text-slate-500">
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
                  <th className="px-1.5 py-2">Created (UTC)</th>
                  {RECIPIENT_COLUMNS.map((column) => (
                    <th key={column.event} className="px-1.5 py-2">
                      {column.label}
                    </th>
                  ))}
                  <th className="px-1.5 py-2">Outcome</th>
                  <th className="px-1.5 py-2">Evidence</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ send, delivery }) => {
                  const first = firstEventTimes(send.events);
                  const seconds = readSeconds(send.events);
                  const outcomes = outcomeEntries(first);
                  const doc = send.documentVersion.document;
                  return (
                    <tr key={send.id} className="border-b border-slate-100">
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
                      </td>
                      <td
                        className={`px-1.5 py-2 font-medium ${STATUS_CLASS[send.status] ?? "text-slate-700"}`}
                      >
                        {sendStatusLabel(send.status)}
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
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Server-side paging: 50 rows per page, filtered and ordered in
              SQL as `createdAt desc, id desc`, so no row is shown twice or
              skipped across a page boundary. */}
          {pageCount > 1 ? (
            <nav className="mt-4 flex items-center gap-4 text-xs" aria-label="Pagination">
              {query.page > 1 ? (
                <Link
                  href={sendListHref({ ...query, page: query.page - 1 })}
                  className="text-blue-700"
                  rel="prev"
                >
                  ← Newer
                </Link>
              ) : (
                <span className="text-slate-400">← Newer</span>
              )}
              <span className="text-slate-700">
                Page {query.page} of {pageCount}
              </span>
              {query.page < pageCount ? (
                <Link
                  href={sendListHref({ ...query, page: query.page + 1 })}
                  className="text-blue-700"
                  rel="next"
                >
                  Older →
                </Link>
              ) : (
                <span className="text-slate-400">Older →</span>
              )}
            </nav>
          ) : null}
        </section>
      )}
    </main>
  );
}
