import "server-only";

// The template list, cached IN MEMORY for the mapping dropdown
// (SHA-5896, GH #53 § 2: "on success shows the template count and caches the
// template list in memory for the mapping dropdown").
//
// Why a cache rather than a call per render: the dropdown is on a settings
// page an operator reloads while mapping four agreements, and listing
// templates is an outbound HTTPS request to Stannp carrying the API key.
// Making every page load do that would put a third party in the render path
// of a screen that must still work when Stannp is down — and, worse, would
// make "open the settings page" a credential use.
//
// So the list is fetched by the explicit Test connection action and read from
// here. That is also what makes the typed-id fallback honest: when the cache
// is empty the screen SAYS the list has not been loaded and offers the id
// field, rather than rendering an empty dropdown that looks like an account
// with no templates.
//
// IN MEMORY, with everything that implies, stated rather than papered over:
// it is per process, it does not survive a restart or a redeploy, and on a
// multi-instance deploy one process's Test connection does not populate
// another's. None of that costs anything here — the consequence of a miss is
// the typed-id field, not a failure — and the alternative (a database table of
// third-party template names) is operator data this app has no reason to keep.

import type { StannpTemplate } from "./stannp";

/**
 * How long a cached list is offered.
 *
 * Long enough to map several agreements in one sitting, short enough that a
 * template renamed in Stannp does not stay wrong on this screen for a day.
 */
export const TEMPLATE_CACHE_TTL_MS = 10 * 60 * 1000;

interface Entry {
  readonly templates: readonly StannpTemplate[];
  /** `Date.now()` at the moment of the successful call. */
  readonly at: number;
}

let entry: Entry | null = null;

/** Remember a successful template list. Called only by the Test connection action. */
export function cacheTemplates(templates: readonly StannpTemplate[]): void {
  entry = { templates, at: Date.now() };
}

/**
 * The cached list, or null when there is none or it has expired.
 *
 * Null is a FIRST-CLASS answer here, not a degraded one: the screen renders
 * the typed-id field for it, which GH #53 § 2 asks for by name.
 */
export function cachedTemplates(): readonly StannpTemplate[] | null {
  if (entry === null) return null;
  if (Date.now() - entry.at > TEMPLATE_CACHE_TTL_MS) {
    entry = null;
    return null;
  }
  return entry.templates;
}

/**
 * Forget the cached list.
 *
 * Called when the key changes or is removed: a list fetched under the old key
 * is a list from an account this instance may no longer be talking to, and
 * offering it would invite an operator to map a template id that does not
 * exist on the new account.
 */
export function forgetTemplates(): void {
  entry = null;
}
