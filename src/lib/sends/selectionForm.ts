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
 * How many addresses "Copy emails" will resolve in one go.
 *
 * A "select all that match" selection is bounded only by the filter, so the
 * caller has to name a limit (see `resolveSendSelection`) — and over it the
 * action is REFUSED with both numbers rather than truncated. 2000 is the
 * point past which the textarea stops being something a human pastes
 * anywhere; a bigger set is a filter that has not been narrowed yet.
 */
export const COPY_EMAILS_LIMIT = 2000;
