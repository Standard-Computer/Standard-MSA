// The selection form's wire contract (SHA-5908 / GH #50 §2). PURE.
//
// Three things have to agree about the names in one `<form>`: the /sends
// screen that renders the checkboxes, the client component that enhances them
// (header select-all, indeterminate, shift-range, live count), and the page
// that receives the submission. They are three files, and one of them is a
// client component — so these names cannot live in selection.ts, which
// imports the Prisma client and must never reach the browser bundle.
//
// PURE and import-free on purpose: this is the one module all three sides may
// import. selection.ts re-reads these same constants rather than spelling the
// strings again.

/** Row checkbox name — one per selected send id. */
export const SELECTED_ID_PARAM = "id";

/**
 * Every reason a bulk action skips a selected row, as a VALUE (SHA-5959).
 *
 * `BulkSkipReason` in ./selection.ts derives its `code` union from this, and
 * `SendSkipSchema` in src/lib/api/schemas.ts publishes it as the enum
 * `POST /sends/{id}/deliver` answers with — so the operator's chips and the
 * API's machine-readable reason are one vocabulary, and a seventh reason is
 * published automatically rather than reaching an integration undocumented.
 *
 * It lives HERE and not beside the type for this module's existing reason:
 * ./selection.ts imports the Prisma client, and the API schema module must
 * not. Same split, same file, as the four form names above.
 */
export const BULK_SKIP_CODES = [
  "signed",
  "superseded",
  "hasSend",
  "alreadySent",
  "inFlight",
  "noAddress",
  // "Enable reminders"' own two (SHA-5999 / GH #52 §4). Sean's eligibility is
  // "sent, not signed, not declined, not superseded": `signed` and
  // `superseded` are already above, and these are the other two.
  //
  // Added to THIS list, which `SendSkipSchema` publishes as the enum for
  // `POST /sends/{id}/deliver`, even though that endpoint cannot answer with
  // them — exactly as `hasSend` (the "No send yet" list's reason) has never
  // been answerable there either. The list is "every reason a bulk action
  // skips a selected row", one vocabulary across the actions, and the
  // alternative is a second skip type per action, which is a second chip for
  // the screens to keep in step with this one.
  "notSent",
  "declined",
] as const;

/**
 * "Select all that match this filter" checkbox name. Its VALUE is the count
 * the operator was shown, which is what the server re-evaluates against; see
 * `resolveSendSelection` in ./selection.ts.
 */
export const SELECT_ALL_MATCHING_PARAM = "all";

/**
 * The header checkbox, marked by a data attribute rather than a name.
 *
 * It must NOT be submitted: it means "every row on this page", which the row
 * checkboxes already say, and a stray `selectPage=on` in the query string
 * would be a third thing the receiving page has to decide how to read.
 */
export const SELECT_PAGE_MARKER = "data-select-page";

/** Where the send list's selection form submits: the one action it ships. */
export const COPY_EMAILS_PATH = "/sends/emails";

/**
 * Where the "No send yet" list's selection form submits (SHA-5933 / GH #50 §6).
 *
 * Its own path rather than a `subject=` parameter on the one above, because
 * the two selections are over DIFFERENT TABLES: `id=7` means send 7 on one
 * and recipient 7 on the other, and one screen reading both would have to
 * decide which from a parameter it is also parsing the ids out of. Two paths,
 * two resolvers (`resolveSendSelection` / `resolveNoSendSelection`), no
 * ambiguity about what an id is.
 */
export const COPY_NO_SEND_EMAILS_PATH = "/sends/contacts/emails";

/**
 * Where bulk "Send now" confirms before it sends (SHA-5945 / GH #51 §1).
 *
 * A SECOND destination for the SAME form, reached by a submit button's
 * `formAction` — which is why it is a path here beside the one above rather
 * than a form of its own. One form means one selection: the row checkboxes
 * and the all-that-match box are read identically by both screens, so "Copy
 * emails" and "Send now" can never disagree about what was selected, and
 * neither needs JavaScript.
 *
 * A PAGE, not a server action, for the three reasons at the top of
 * src/app/sends/emails/page.tsx — and here the first one is the whole point:
 * the confirm step is a READ. Nothing is sent until the operator submits the
 * form that screen renders.
 */
export const SEND_NOW_PATH = "/sends/send-now";

/**
 * Where the selection bar's "Preview / send a test" goes (SHA-5959 / GH #51 §2).
 *
 * A THIRD destination for the same form, by the same `formAction` trick as
 * `SEND_NOW_PATH`, and for the same reason: one form means one selection, so
 * every action in the Actions menu reads the same checkboxes through the same
 * parser.
 *
 * It is a REDIRECTOR and not the screen itself. The preview lives at
 * `/sends/{id}/preview` — the id is in the PATH, and a GET form submits the
 * selection as a query string, so something has to resolve "the one row that
 * is ticked" into that path. That something is a page (src/app/sends/preview),
 * which resolves the selection server-side exactly as the confirm screen does
 * and then redirects; it sends no email and writes nothing.
 */
export const PREVIEW_ONE_PATH = "/sends/preview";

/**
 * How many sends "Preview / send a test" takes: ONE.
 *
 * #51 §2 asks for the route "when exactly one row is selected", and the
 * preview is one recipient's copy — there is no such thing as a preview of
 * 37 agreements. Passed to `resolveSendSelection` as its limit so an
 * all-that-match selection is refused by the shared gate with the real
 * numbers, rather than by silently previewing whichever row came first.
 */
export const PREVIEW_ONE_LIMIT = 1;

/**
 * How many sends one bulk "Send now" will mail.
 *
 * GH #51's own number ("a cap per action (e.g. 200)"), and it is a REFUSAL
 * above the cap rather than a chunk: `resolveSendSelection` names both
 * numbers and tells the operator to narrow the filter. 200 sequential
 * provider round-trips is already the long end of what a single request
 * should own, and the set above it is a filter that has not been narrowed
 * yet.
 */
export const SEND_NOW_LIMIT = 200;

/**
 * Where "Enable reminders" / "Disable reminders" confirm before writing
 * (SHA-5999 / GH #52 §4).
 *
 * A FOURTH destination for the same form, by the same `formAction` trick as
 * `SEND_NOW_PATH`, and for the same reason: one form means one selection, so
 * every action in the Actions menu reads the same checkboxes through the same
 * parser. Which direction is asked for travels as `REMINDER_MODE_PARAM`,
 * carried by the submit button's own `name`/`value` — one path, because both
 * directions resolve the same selection, show the same counts and differ only
 * in what the confirmed write puts in `Send.reminderEnabledAt`.
 *
 * A PAGE, not a server action, for the three reasons at the top of
 * src/app/sends/send-now/page.tsx, and here #52 asks for it by name: "Show
 * the count and the skipped reasons in a confirm step before applying."
 */
export const REMINDERS_ENABLE_PATH = "/sends/reminders/enable";

/**
 * The Reminder schedule panel (SHA-5999 / GH #52 §4).
 *
 * #52 asks for a panel reached from `/sends`, and it is its OWN SCREEN rather
 * than a section of that page for the reason the card gives: that page already
 * carries two list subjects in well over a thousand lines, and a settings form
 * is a third concern. `/sends/notices` is the precedent — a settings-ish
 * screen reached from the list, server component plus server action, no client
 * state.
 */
export const REMINDERS_PANEL_PATH = "/sends/reminders";

/**
 * Which screen the master switch returns to after it is flipped.
 *
 * The switch renders in two places — the panel and the `/sends` toolbar — and
 * an operator who flipped it from the list wants to be back on the list. The
 * action matches this field against a CLOSED list of two literals, because a
 * path taken out of a form field and redirected to is an open redirect
 * otherwise.
 */
export const REMINDER_RETURN_PARAM = "from";

/** `enable` / `disable` — see `REMINDERS_ENABLE_PATH`. */
export const REMINDER_MODE_PARAM = "mode";

/**
 * How many sends one "Enable reminders" will write.
 *
 * Higher than `SEND_NOW_LIMIT` (200) on purpose, and the difference is the
 * cost of the action: bulk Send now is 200 sequential provider round-trips,
 * while this is one `UPDATE … WHERE id IN (…)` over a column. The cap is
 * still a REFUSAL above the limit rather than a chunk — `resolveSendSelection`
 * names both numbers and tells the operator to narrow the filter — because a
 * set this size is a filter that has not been narrowed, and because enabling
 * reminders across a back catalogue is how an install mails a thousand people
 * on the next tick.
 */
export const REMINDER_ENABLE_LIMIT = 2000;

/**
 * Where "Snail Mail…" confirms before anything is posted (SHA-6073 / GH #54
 * Part C).
 *
 * A FIFTH destination for the same form, by the same `formAction` trick as
 * `SEND_NOW_PATH`, and for the same reason: one form means one selection, so
 * every action in the Actions menu reads the same checkboxes through the same
 * parser. A PAGE, not a dialog, for the three reasons at the top of
 * src/app/sends/send-now/page.tsx — and here the first one is the whole
 * point twice over: the pre-flight is a READ, and the step that spends money
 * must be a server-computed screen, not a client dialog whose counts can be
 * edited.
 */
export const SNAIL_MAIL_PATH = "/sends/snail-mail";

/**
 * How many sends one Snail Mail confirm screen will resolve and classify.
 *
 * The LETTER cap is SNAIL_MAIL_BATCH_CAP (50) in src/lib/snailmail/batch.ts,
 * which bounds what a run may spend; this bounds what the screen will plan,
 * because classifying a recipient is per-row database work and a selection
 * past it is a filter that has not been narrowed. Same number and same
 * rationale as SEND_NOW_LIMIT: sequential vendor round-trips.
 */
export const SNAIL_MAIL_SELECTION_LIMIT = 200;

/**
 * How many addresses "Copy emails" will resolve in one go.
 *
 * A "select all that match" selection is bounded only by the filter, so the
 * caller has to name a limit (see `resolveSendSelection`) — and over it the
 * action is REFUSED with both numbers rather than truncated. 2000 is the
 * point past which the textarea stops being something a human pastes
 * anywhere; a bigger set is a filter that has not been narrowed yet.
 */
export const COPY_EMAILS_LIMIT = 2000;
