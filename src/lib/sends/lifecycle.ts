// Send lifecycle vocabulary and status roll-up (SHA-2959). PURE.
//
// SendEvent is append-only — it is acceptance evidence, so an event is never
// edited or deleted. Send.status is therefore a DERIVED cache of "furthest
// along this send has got", and the only legal move on it is forward.
//
// Monotonic ranks are what make that true. The alternative — "last event
// wins" — lets a provider's late bounce webhook for the notification email
// un-accept a signed agreement, which is a data-loss bug in the one table
// that exists to be evidence.

/**
 * Every type that may appear in SendEvent.type (matches the schema comment,
 * asserted in tests/sends/lifecycle.test.ts).
 *
 * `reminder_sent` (SHA-5898 / GH #52) is the first member with NO status
 * effect, `reminder_stopped` (Part B) the second, and `letter_created` /
 * `letter_status` (SHA-5899 / GH #54) the third and fourth — see EVENT_STATUS
 * below.
 */
export const SEND_EVENT_TYPES = [
  "created",
  "sent",
  "delivered",
  "opened",
  "clicked",
  "viewed",
  "accepted",
  "declined",
  "bounced",
  "reminder_sent",
  "reminder_stopped",
  "letter_created",
  "letter_status",
] as const;

export type SendEventType = (typeof SEND_EVENT_TYPES)[number];

export function isSendEventType(raw: unknown): raw is SendEventType {
  return typeof raw === "string" && (SEND_EVENT_TYPES as readonly string[]).includes(raw);
}

/** Statuses Send.status may hold (matches the schema comment). */
export const SEND_STATUSES = [
  "created",
  "sent",
  "delivered",
  "opened",
  "bounced",
  "declined",
  "accepted",
] as const;

export type SendStatus = (typeof SEND_STATUSES)[number];

/**
 * How each status is WRITTEN on an operator screen (SHA-5823, GH #39).
 *
 * Sean read a report whose Status column said `declined` in lower case and
 * whose Outcome column said "—", and asked for the decline to be "listed in
 * the report as Declined". The stored value stays the lower-case schema
 * vocabulary — it is in the database, in the API's serializers and in the
 * evidence blobs — so this is a DISPLAY map and nothing else. One map, here
 * next to the vocabulary it labels, rather than a capitalisation helper that
 * each screen reaches for differently.
 */
export const SEND_STATUS_LABEL: Record<SendStatus, string> = {
  created: "Created",
  sent: "Sent",
  delivered: "Delivered",
  opened: "Opened",
  bounced: "Bounced",
  declined: "Declined",
  accepted: "Accepted",
};

/**
 * The label for a stored status value.
 *
 * An unrecognised value is capitalised rather than dropped or replaced with a
 * placeholder: `advanceStatus` already treats an unknown stored status as
 * behind everything and heals it on the next event, so a hand-edited row
 * should still read as what it says while it waits.
 */
export function sendStatusLabel(status: string): string {
  if (status in SEND_STATUS_LABEL) return SEND_STATUS_LABEL[status as SendStatus];
  return status === "" ? "—" : status.charAt(0).toUpperCase() + status.slice(1);
}

/**
 * How far along each status is. Terminal outcomes outrank delivery progress,
 * and `accepted` outranks everything: once an agreement is signed, no later
 * channel signal describes the send better than that.
 */
const STATUS_RANK: Record<SendStatus, number> = {
  created: 0,
  sent: 1,
  delivered: 2,
  opened: 3,
  bounced: 4,
  declined: 5,
  accepted: 6,
};

/**
 * The status an event implies, or NULL when it implies none.
 *
 * `clicked` and `viewed` map onto `opened`: both are strictly stronger
 * evidence of a human reading it, but the status vocabulary has no rung
 * between opened and the terminal outcomes, and inventing one here would put
 * a value in the column that no other reader of this schema expects.
 *
 * `reminder_sent` maps to NULL (SHA-5898 / GH #52), and the null is the whole
 * point rather than a missing entry. A reminder is something WE did, not
 * something the recipient did, so there is no rung for it: mapping it onto
 * `sent` would make a nagged send read as freshly sent and would inflate the
 * funnel's Sent count, and mapping it onto `created` would try to move the
 * column backwards. A declared null is also why the type stays `Record<
 * SendEventType, …>` rather than a partial map — a new event type still has
 * to state its status effect, and "I forgot" cannot read as "no effect".
 *
 * `reminder_stopped` (Part B) maps to NULL too, and for a sharper reason
 * than "it is also about reminders". It is the recipient clicking "Stop
 * these reminders" in a reminder email, and it says NOTHING about the
 * agreement: they have not read it, signed it or refused it, and the link
 * still works. The nearest tempting rung is `declined`, which would be a lie
 * in the one table that is evidence — "stop emailing me about this" is not
 * "I will not sign this", and a terminal status recorded on an agreement
 * somebody is still thinking about would be unrecoverable, because status
 * only moves forward.
 *
 * `letter_created` and `letter_status` (SHA-5899 / GH #54) map to NULL, and
 * `letter_created` is the one worth being careful about: the tempting rung is
 * `sent`, and it is wrong for the same reason `reminder_sent` is. This column
 * tracks how far the AGREEMENT got, and a posted letter is a second channel
 * WE pushed the same agreement down — the recipient has not received it, read
 * it or signed it, and the status it already holds (`sent` from the email, or
 * `accepted`) is the truer answer. Mapping it to `sent` would also make a
 * letter about a send whose email bounced read as freshly sent, hiding the
 * bounce behind our own action.
 *
 * `letter_status` carries Stannp's own progress strings (dispatched,
 * delivered…) and NONE of them is the send's status either. The nearest
 * collision is the worst one: Stannp's "delivered" means an envelope reached
 * an address, and `delivered` in this column means the agreement's EMAIL was
 * accepted by the recipient's mail server. Folding the first into the second
 * would put postal progress into the funnel's email rung, where the two can
 * never be told apart again. GH #54 keeps the letter's own progress in
 * `SnailMailLetter.status`, which is the column that means it.
 */
const EVENT_STATUS: Record<SendEventType, SendStatus | null> = {
  created: "created",
  sent: "sent",
  delivered: "delivered",
  opened: "opened",
  clicked: "opened",
  viewed: "opened",
  accepted: "accepted",
  declined: "declined",
  bounced: "bounced",
  reminder_sent: null,
  reminder_stopped: null,
  letter_created: null,
  letter_status: null,
};

/** The status this event implies, or null when it implies no change. */
export function statusForEvent(type: SendEventType): SendStatus | null {
  return EVENT_STATUS[type];
}

export function statusRank(status: string): number {
  return status in STATUS_RANK ? STATUS_RANK[status as SendStatus] : -1;
}

/**
 * The status after `type` lands on a send currently at `current`. Never goes
 * backwards; an unrecognised stored status is treated as behind everything,
 * so a hand-edited row heals on the next event instead of freezing.
 *
 * An event with no status effect returns `current` UNCHANGED — identity, not
 * a recomputation. That is what keeps `rollUpStatus` (the evidence rebuild
 * path) and the AcceptanceRecord snapshot byte-identical whether or not a
 * reminder sits in the trail.
 */
export function advanceStatus(current: string, type: SendEventType): SendStatus {
  const next = statusForEvent(type);
  if (next === null) return current as SendStatus;
  return statusRank(next) > statusRank(current) ? next : (current as SendStatus);
}

/** The status implied by a whole event trail — the rebuild path for evidence. */
export function rollUpStatus(events: readonly { type: string }[]): SendStatus {
  let status: SendStatus = "created";
  for (const event of events) {
    if (isSendEventType(event.type)) status = advanceStatus(status, event.type);
  }
  return status;
}

// ── Funnel ──────────────────────────────────────────────────────────────────

/** Funnel stages, in display order. */
export const FUNNEL_STAGES = [
  "sent",
  "delivered",
  "opened",
  "clicked",
  "viewed",
  "accepted",
  "declined",
  "bounced",
] as const;

export type FunnelStage = (typeof FUNNEL_STAGES)[number];

/**
 * How each funnel rung is written (SHA-5823).
 *
 * Written out rather than derived from SEND_STATUS_LABEL: two of these rungs
 * — `clicked` and `viewed` — are event types with no status of their own, so
 * there is nothing to derive them from, and a partial map plus a fallback is
 * how one of them would silently start rendering a raw value again.
 */
export const FUNNEL_LABEL: Record<FunnelStage, string> = {
  sent: "Sent",
  delivered: "Delivered",
  opened: "Opened",
  clicked: "Clicked",
  viewed: "Viewed",
  accepted: "Accepted",
  declined: "Declined",
  bounced: "Bounced",
};

export type Funnel = Record<FunnelStage, number> & { total: number };

export function emptyFunnel(): Funnel {
  const funnel = { total: 0 } as Funnel;
  for (const stage of FUNNEL_STAGES) funnel[stage] = 0;
  return funnel;
}

/**
 * How many sends REACHED each stage — counted from the event trail, not from
 * the status column. A send that was opened and then accepted must count in
 * both rungs, which a status tally cannot express since a row holds one
 * status. Each stage is counted at most once per send, so three opens of the
 * same email are one opened send.
 */
export function funnelFor(sends: readonly { events: readonly { type: string }[] }[]): Funnel {
  const funnel = emptyFunnel();
  funnel.total = sends.length;
  for (const send of sends) {
    const reached = new Set<string>();
    for (const event of send.events) reached.add(event.type);
    for (const stage of FUNNEL_STAGES) {
      if (reached.has(stage)) funnel[stage] += 1;
    }
  }
  return funnel;
}

// ── Reminded (SHA-5898 / GH #52) ────────────────────────────────────────────
//
// #52 asks for reminders to "count in the funnel as a separate 'Reminded'
// figure, not as `Sent`". Both halves of that sentence are load-bearing and
// they pull in opposite directions, which is why this is a pair of plain
// functions beside the funnel rather than a ninth entry in FUNNEL_STAGES:
//
//   - NOT as `Sent` is why `reminder_sent` is absent from FUNNEL_STAGES and
//     maps to a null status above. A nag is something WE did; counting it as
//     a rung would inflate Sent and make a nagged send read as fresh. Both
//     pins for that absence live in ONE file: the null status at
//     tests/sends/lifecycle.test.ts:63, the FUNNEL_STAGES absence at :106.
//     Trim that file and this property has no guard left — do not read this
//     comment as redundant coverage. (An earlier revision of it also named
//     tests/sends/reminder-stop-db.test.ts. That file pins `reminder_stopped`,
//     a different event type, and contains no occurrence of `reminder_sent`.)
//   - SEPARATE figure is this. The rungs answer "how far did the recipient
//     get", under a heading that says `Stages reached`; a reminder is not a
//     stage anybody reached, so it cannot be rendered by that loop without
//     making the heading false. It gets its own figure, counted the same way
//     the rungs are so the two can sit next to each other and be compared.
//
// Counted from the trail, never from a column: `reminder_sent` moves no
// status, so the only record that a send was ever nagged IS the event log.

/** How many reminders went to one send. Each `reminder_sent` is one email. */
export function reminderCountFor(send: { events: readonly { type: string }[] }): number {
  return send.events.filter((event) => event.type === "reminder_sent").length;
}

/**
 * How many of these sends have been reminded at least once.
 *
 * At most once per send, which is the rule `funnelFor` uses for its rungs —
 * three reminders to one recipient are one reminded send, not three, so this
 * figure is comparable with the `Sent` beside it instead of being a tally of
 * emails that could exceed the page size and read as a bug.
 */
export function remindedSendCount(
  sends: readonly { events: readonly { type: string }[] }[],
): number {
  return sends.filter((send) => reminderCountFor(send) > 0).length;
}

/** The label for the separate Reminded figure, beside FUNNEL_LABEL's rungs. */
export const REMINDED_LABEL = "Reminded";

// ── Per-recipient trail columns (SHA-4504 / GH #21) ─────────────────────────
//
// The status column cannot show "clicked" — clicked and viewed fold onto
// opened above, on purpose. These helpers are the other read of the same
// append-only trail: WHEN each stage first happened, per recipient, derived
// on render and never stored, so the evidence rules and the monotonic
// roll-up stay untouched.

/** First time each event type occurred in a trail, or null when it never did. */
export type FirstEventTimes = Record<SendEventType, Date | null>;

/**
 * Earliest occurrence per event type. Scans for the minimum rather than
 * trusting trail order, so a provider webhook projected late with an earlier
 * `occurredAt` still reports the true first time.
 */
export function firstEventTimes(
  events: readonly { type: string; occurredAt: Date }[],
): FirstEventTimes {
  const first = {} as FirstEventTimes;
  for (const type of SEND_EVENT_TYPES) first[type] = null;
  for (const event of events) {
    if (!isSendEventType(event.type)) continue;
    const held = first[event.type];
    if (held === null || event.occurredAt < held) first[event.type] = event.occurredAt;
  }
  return first;
}

/**
 * The per-recipient timestamp columns on /sends, in display order. "Received"
 * is Sean's word for the `delivered` event and "Signed" for `accepted`; the
 * labels are UI vocabulary, the events are the schema's. Declined and bounced
 * are deliberately not columns — they are rare terminal outcomes, shown as a
 * compact per-recipient trail cell instead.
 */
export const RECIPIENT_COLUMNS = [
  { label: "Sent", event: "sent" },
  { label: "Received", event: "delivered" },
  { label: "Opened", event: "opened" },
  { label: "Clicked", event: "clicked" },
  { label: "Viewed", event: "viewed" },
  { label: "Signed", event: "accepted" },
] as const satisfies readonly { label: string; event: SendEventType }[];

// ── Outcome (SHA-5823, GH #39) ──────────────────────────────────────────────

/**
 * The event types the Outcome column answers for, as terminal dispositions.
 *
 * `accepted` is in this list even though the Signed column already carries
 * its time, and that is the fix rather than a duplication. Sean's report had
 * "—" under Outcome on the row that HAD been accepted, which teaches a reader
 * that an empty Outcome means "nothing to see" — and that reading is exactly
 * what would hide a decline. Outcome answers one question, "how did this
 * end", for every ending it has.
 *
 * It also makes accept-after-decline fall out of the same rule instead of
 * needing a special case: both events are terminal, both are kept, and
 * `outcomeEntries` returns both in the order they happened. The decline
 * cannot be erased by the later acceptance, which is the property GH #39
 * asks for, because nothing here consults `Send.status` — where `accepted`
 * legitimately outranks `declined`.
 */
export const OUTCOME_EVENTS = ["declined", "accepted", "bounced"] as const satisfies
  readonly SendEventType[];

export type OutcomeEvent = (typeof OUTCOME_EVENTS)[number];

export type OutcomeEntry = { event: OutcomeEvent; label: string; at: Date };

/**
 * Every terminal disposition a trail reached, oldest first.
 *
 * Empty for a send still in flight, which is the only case the Outcome column
 * shows "—" for. Ties break on the OUTCOME_EVENTS order so the result is
 * deterministic when two dispositions share a timestamp to the millisecond.
 */
export function outcomeEntries(first: FirstEventTimes): OutcomeEntry[] {
  const entries: OutcomeEntry[] = [];
  for (const event of OUTCOME_EVENTS) {
    const at = first[event];
    if (at !== null) entries.push({ event, label: SEND_STATUS_LABEL[event], at });
  }
  return entries.sort((a, b) => a.at.getTime() - b.at.getTime());
}

/**
 * The meta keys that hold a whole agreement body (SHA-5823).
 *
 * A declined event now freezes the presented document into its own meta, so
 * `metaJson` can be tens of kilobytes. The operator's Detail cell used to
 * print `metaJson` verbatim; left alone it would ship an entire contract into
 * one `<td>` per declined row. Elided by key here, with its length kept, so
 * the cell still says the body was frozen and how much of it there is.
 *
 * EVERY surface that renders `metaJson` outward shares this list — see
 * `elideBulkyMeta`. The first round of this lane applied the elision to the
 * `<td>` only, and `GET /api/v1/sends/{id}/events` went on returning the
 * frozen body verbatim: a merged contract, with the recipient's legal name
 * and address inside it, readable with a `sends:read`-only key, on an
 * endpoint whose summary is "lifecycle log" and where no `/api/v1` response
 * had ever carried a document body. Two surfaces reading one column need one
 * list, or the next bulky key repeats that.
 */
const BULKY_META_KEYS: readonly string[] = ["bodyMarkdown"];

/**
 * One event's meta with every bulky key replaced by its length (SHA-5823).
 *
 * The companion to `summarizeEventMeta` for callers that need meta as an
 * OBJECT rather than a line of cell text — today the REST event serializer.
 *
 * `<key>Chars` keeps the fact and the size and drops the content: a client
 * still learns a body was frozen and how big it was, and fetches the text
 * itself from the operator-gated evidence download, which is the
 * full-fidelity path by design. A non-string under a bulky key counts 0
 * rather than being passed through, so a malformed blob cannot smuggle the
 * value back out under an elided key.
 */
export function elideBulkyMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (BULKY_META_KEYS.includes(key)) {
      out[`${key}Chars`] = typeof value === "string" ? value.length : 0;
      continue;
    }
    out[key] = value;
  }
  return out;
}

/**
 * One event's meta as a short line for a table cell.
 *
 * Never the authority on what meta holds — the evidence JSON and the PDF
 * carry it in full. This is the Detail column, so an unparseable blob is
 * shown as itself (truncated) rather than hidden: a malformed value an
 * operator can see is a bug they can report.
 */
export function summarizeEventMeta(metaJson: string, limit = 160): string {
  const clip = (s: string): string => (s.length <= limit ? s : `${s.slice(0, limit - 1)}…`);
  if (metaJson === "" || metaJson === "{}") return "—";
  let parsed: unknown;
  try {
    parsed = JSON.parse(metaJson);
  } catch {
    return clip(metaJson);
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return clip(metaJson);
  }
  const parts: string[] = [];
  for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (BULKY_META_KEYS.includes(key)) {
      parts.push(`${key}: ${typeof value === "string" ? value.length : 0} chars`);
      continue;
    }
    parts.push(`${key}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
  }
  return parts.length === 0 ? "—" : clip(parts.join(" · "));
}

/** Total read time across a send's `viewed` events, in seconds. */
export function readSeconds(events: readonly { type: string; metaJson: string }[]): number {
  let total = 0;
  for (const event of events) {
    if (event.type !== "viewed") continue;
    try {
      const meta: unknown = JSON.parse(event.metaJson);
      if (meta && typeof meta === "object" && !Array.isArray(meta)) {
        const seconds = (meta as { seconds?: unknown }).seconds;
        if (typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0) {
          total += Math.floor(seconds);
        }
      }
    } catch {
      // A malformed meta blob costs this one event's contribution, nothing more.
    }
  }
  return total;
}
