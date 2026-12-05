// The request-surface registry (SHA-3047).
//
// docs/ARCHITECTURE.md § Request surfaces already divides this app into
// "public, no auth" and "operator UI — everything else". Before this lane
// that split lived only in prose, so `/sends/[id]` shipped the accept token
// on an enumerable integer path and nothing failed. This file makes the
// split executable, and tests/auth/coverage.test.ts holds the file system to
// it: every route under src/app must be matched by an entry here, and every
// `operator` entry must actually call the guard.
//
// Deny by default is the point. An unrecognised path classifies as operator,
// so a route that nobody thought about is refused rather than served.

/** How a surface is authorised. */
export type SurfaceKind =
  /** No auth by design — the recipient token or the public legal site. */
  | "public"
  /** Operator-only: a human session (see ./session.ts). */
  | "operator"
  /** Machine caller carrying its own credential (bearer, webhook secret, uuid). */
  | "machine";

/** What an operator surface returns to a caller without a session. */
export type RefusalStyle =
  /** A browser screen: send it to the login page. */
  | "redirect"
  /** A download or data response: 401 with no body worth having. */
  | "status";

export interface Surface {
  /**
   * A Next route path, dynamic segments in `[param]` form, optionally ending
   * in `/**` to cover everything below it.
   */
  readonly pattern: string;
  readonly kind: SurfaceKind;
  /** Only meaningful when `kind` is `operator`. */
  readonly refusal?: RefusalStyle;
  /** Why it needs no operator session. Required for public/machine entries. */
  readonly because?: string;
}

/**
 * Every request surface in the app.
 *
 * Order matters: the FIRST matching entry wins, so a specific path can carve
 * itself out of a `/**` entry above it. Keep specific before general.
 */
export const SURFACES: readonly Surface[] = [
  // ── Public by design ──────────────────────────────────────────────────────
  {
    pattern: "/login",
    kind: "public",
    because: "The sign-in screen itself. Renders no operator data.",
  },
  {
    pattern: "/setup",
    kind: "public",
    because:
      "First boot (SHA-4455). Necessarily reachable without a session — it is " +
      "where the first session comes from — and it closes itself the moment a " +
      "credential exists. What closes it is requireUnclaimed() " +
      "(src/lib/auth/gate.ts), asked by the screen, by its action, and by " +
      "claimOperatorPassword() itself, with the credential table's fixed " +
      "primary key as the backstop under all three. Not enforced by this " +
      "entry. Renders no operator data.",
  },
  {
    pattern: "/msa/**",
    kind: "public",
    because:
      "The recipient's own agreement. The 256-bit send token IS the authorisation " +
      "here (src/lib/sends/tokens.ts) — there is deliberately no recipient login.",
  },
  {
    pattern: "/legal/[slug]/pdf",
    kind: "public",
    because:
      "A PDF of the CURRENT published version (SHA-4501) — the download of " +
      "the page above it, for a visitor who wants to keep what they read. " +
      "Rendered in `public` mode through src/lib/legal/pdfDocument.ts, which " +
      "takes no mode argument and resolves the version through " +
      "publishedDocument(), so a draft has no more existence here than on " +
      "the page. Listed ahead of /legal/** only to say so; the entry below " +
      "would classify it the same way.",
  },
  {
    pattern: "/legal/[slug]/[version]/pdf",
    kind: "public",
    because:
      "The same download for one historical PUBLISHED version (SHA-4501). A " +
      "customer who accepted v1 can keep a copy of v1; publishedVersion() " +
      "refuses a draft.",
  },
  {
    pattern: "/legal/**",
    kind: "public",
    because: "The MSP's public legal site, including the embed script and frame.",
  },
  {
    pattern: "/legal",
    kind: "public",
    because: "The MSP's public legal index.",
  },

  // ── Machine callers: credential carried in the request ────────────────────
  {
    pattern: "/api/health",
    kind: "machine",
    because:
      "Liveness probe for a platform healthcheck (SHA-4455). Carries no " +
      "credential by design and needs none: it returns a fixed {\"ok\":true} " +
      "and reveals nothing about this instance — no version, no state, no " +
      "data. See src/app/api/health/route.ts.",
  },
  {
    pattern: "/api/cron/**",
    kind: "machine",
    because: "CRON_SECRET bearer token, checked in the handler.",
  },
  {
    pattern: "/api/email/webhooks/[provider]",
    kind: "machine",
    because: "EMAIL_WEBHOOK_SECRET / SendGrid signature, checked in the handler.",
  },
  {
    pattern: "/api/email/open/[id]",
    kind: "machine",
    because:
      "Tracking pixel keyed on the EmailOutbound uuid — unguessable, and the " +
      "recipient's mail client is the caller.",
  },
  {
    pattern: "/api/email/click/[id]/[index]",
    kind: "machine",
    because:
      "Click redirect keyed on the EmailOutbound uuid — unguessable, and the " +
      "recipient clicking their own link is the caller.",
  },
  {
    pattern: "/api/legal/visit",
    kind: "machine",
    because: "Visit beacon from the public legal site / embed frame.",
  },
  {
    pattern: "/api/sends/view",
    kind: "machine",
    because: "Read-ping beacon from the recipient's own /msa/[token] page.",
  },
  {
    pattern: "/api/v1/**",
    kind: "machine",
    because: "Public REST API: `Authorization: Bearer <api key>` (SHA-2960).",
  },
  {
    pattern: "/api/**",
    kind: "machine",
    because:
      "Fallback for the machine surface. A new /api route must authenticate " +
      "its own caller; it gets no operator session from a browser cookie.",
  },

  // ── Operator UI: everything else ──────────────────────────────────────────
  { pattern: "/", kind: "operator", refusal: "redirect" },
  { pattern: "/onboarding", kind: "operator", refusal: "redirect" },
  { pattern: "/embed", kind: "operator", refusal: "redirect" },
  { pattern: "/settings/**", kind: "operator", refusal: "redirect" },
  { pattern: "/documents", kind: "operator", refusal: "redirect" },
  // Specific before general, as with the evidence download below: a PDF is a
  // file, so an unauthenticated caller gets a 401 rather than a 303 to an
  // HTML form it cannot use (SHA-4501).
  {
    pattern: "/documents/[slug]/versions/[version]/pdf",
    kind: "operator",
    refusal: "status",
  },
  { pattern: "/documents/**", kind: "operator", refusal: "redirect" },
  { pattern: "/sends", kind: "operator", refusal: "redirect" },
  { pattern: "/sends/new", kind: "operator", refusal: "redirect" },
  { pattern: "/sends/notices", kind: "operator", refusal: "redirect" },
  // Before /sends/[id], which is the same shape and would otherwise swallow
  // it: "emails" is a literal segment and `[id]` matches any single one, so
  // the first-match-wins order above is what keeps this a screen of its own
  // (SHA-5908). Next's own router prefers the static segment the same way.
  { pattern: "/sends/emails", kind: "operator", refusal: "redirect" },
  // Bulk "Send now"'s confirm screen (SHA-5945 / GH #51 §1), for the reason
  // above: "send-now" is a literal segment that `/sends/[id]` would swallow,
  // and it is listed rather than left to UNMATCHED because it resolves a
  // selection of real sends and renders their addresses — "deny by default
  // happening to be right" is not the same as having decided. A SCREEN, so
  // `redirect`: the thing that sends is the server action its form posts.
  { pattern: "/sends/send-now", kind: "operator", refusal: "redirect" },
  // The same screen over the "No send yet" subject (SHA-5933 / GH #50 §6).
  // Two segments deep, so `/sends/[id]` cannot swallow it, but listed beside
  // its twin rather than left to UNMATCHED for the twin's reason: it resolves
  // a selection of real contacts and renders their addresses.
  { pattern: "/sends/contacts/emails", kind: "operator", refusal: "redirect" },
  // Specific before general: the evidence downloads are data, not screens.
  // Both are refused as `status`, and the PDF is listed first because the
  // JSON entry above it is three segments and would not match a four-segment
  // path anyway — leaving the PDF to UNMATCHED, which classifies it as an
  // operator SCREEN and would answer a download with a 303 (SHA-5823).
  { pattern: "/sends/[id]/evidence/pdf", kind: "operator", refusal: "status" },
  { pattern: "/sends/[id]/evidence", kind: "operator", refusal: "status" },
  // The selection bar's route INTO that preview (SHA-5959 / GH #51 §2), and
  // it has to be listed for the ordering reason above and not merely because
  // it should be: "preview" is a literal segment that `/sends/[id]` below
  // would otherwise swallow, so leaving it out does not fall through to
  // UNMATCHED at all — it is silently classified as the send DETAIL screen.
  // Measured: with this entry removed, tests/auth/coverage.test.ts stays
  // green. The two happen to want the same answer today, which is exactly
  // what makes the accident invisible; the pattern pin in
  // tests/auth/surfaces.test.ts is what holds the order.
  { pattern: "/sends/preview", kind: "operator", refusal: "redirect" },
  // The Reminders panel and its confirm screen (SHA-5999 / GH #52 §4). Both
  // listed, and the ORDER is the point for the first one — measured, exactly
  // as the `/sends/preview` note above was: with the `/sends/reminders` entry
  // removed, `classifyPath("/sends/reminders")` answers
  // `{pattern: "/sends/[id]", …}` and tests/auth/coverage.test.ts stays GREEN
  // (fail 0). So leaving it out does not fall through to UNMATCHED at all; it
  // is silently classified as the send DETAIL screen, and nothing catches it.
  // The two happen to want the same answer today, which is what makes the
  // accident invisible; the pattern pin in tests/auth/surfaces.test.ts is what
  // holds the order.
  //
  // The second is three segments that no `[id]` pattern here matches, so it
  // really would fall to UNMATCHED — that is the one coverage.test.ts flagged.
  // It is listed because it resolves a selection of real sends and renders
  // their addresses, and because "deny by default happening to be right" is
  // not a decision.
  //
  // SCREENS, so `redirect`: neither writes anything. What writes is the
  // server action each one's form posts.
  { pattern: "/sends/reminders/enable", kind: "operator", refusal: "redirect" },
  { pattern: "/sends/reminders", kind: "operator", refusal: "redirect" },
  // The Snail Mail confirm screen (SHA-6073 / GH #54 Part C), for exactly the
  // `/sends/preview` and `/sends/reminders` reason: "snail-mail" is a literal
  // segment that `/sends/[id]` below would otherwise swallow, so leaving it
  // out does not fall through to UNMATCHED — it is silently classified as the
  // send DETAIL screen, and tests/auth/coverage.test.ts stays green because
  // the two happen to want the same answer today (measured; SHA-6075 review,
  // blocking 2). This screen resolves a selection of real sends, renders
  // their postal addresses and fronts the action that SPENDS MONEY; the
  // inventory mis-describing it as the detail page is not a decision. The
  // pattern pin in tests/auth/surfaces.test.ts is what holds the order. A
  // SCREEN, so `redirect`: the things that post letters are the server
  // actions its forms post, each behind its own requireOperator().
  { pattern: "/sends/snail-mail", kind: "operator", refusal: "redirect" },
  // The operator's read-only preview of the recipient's copy (SHA-5908 /
  // GH #50 §4). Listed explicitly, not left to UNMATCHED: it renders the
  // agreement body prepared for one named recipient, so "deny by default"
  // happening to be right is not the same as having decided.
  { pattern: "/sends/[id]/preview", kind: "operator", refusal: "redirect" },
  { pattern: "/sends/[id]", kind: "operator", refusal: "redirect" },
  { pattern: "/visits/export", kind: "operator", refusal: "status" },
  { pattern: "/visits", kind: "operator", refusal: "redirect" },
] as const;

/** What an unmatched path gets: operator, refused as a screen. Deny by default. */
export const UNMATCHED: Surface = { pattern: "*", kind: "operator", refusal: "redirect" };

function segments(path: string): string[] {
  return path.split("/").filter((s) => s !== "");
}

/**
 * Does `pattern` cover `pathname`?
 *
 * Segment-wise, so matching is prefix-safe by construction: `/legal` never
 * matches `/legalish`, and `/sends/**` never matches `/sendsx/1`. A `[param]`
 * segment matches exactly one non-empty segment; a trailing `/**` matches one
 * or more further segments.
 */
export function matchesPattern(pattern: string, pathname: string): boolean {
  const want = segments(pattern);
  const got = segments(pathname);
  const deep = want[want.length - 1] === "**";
  const fixed = deep ? want.slice(0, -1) : want;

  if (deep ? got.length <= fixed.length : got.length !== fixed.length) return false;

  for (let i = 0; i < fixed.length; i++) {
    const w = fixed[i];
    if (w.startsWith("[") && w.endsWith("]")) continue; // one dynamic segment
    if (w !== got[i]) return false;
  }
  return true;
}

/** The governing surface for a request path. Never null — unknown is operator. */
export function classifyPath(pathname: string): Surface {
  // Normalise away the query/hash and any trailing slash, so `/sends/` and
  // `/sends?ok=1` classify as `/sends` rather than falling through to
  // UNMATCHED (which is safe, but would refuse as the wrong style).
  const path = pathname.split("?")[0].split("#")[0];
  for (const surface of SURFACES) {
    if (matchesPattern(surface.pattern, path)) return surface;
  }
  return UNMATCHED;
}

/** True when a request to `pathname` needs an operator session. */
export function requiresOperator(pathname: string): boolean {
  return classifyPath(pathname).kind === "operator";
}

/**
 * Is `target` a safe place to send someone after they sign in?
 *
 * Only a same-origin operator SCREEN qualifies. This rejects `//evil.test`
 * and `https://evil.test` (open redirect), and rejects public and machine
 * paths so the login form cannot be used to bounce a visitor somewhere
 * surprising. Anything else falls back to the console root.
 */
export function safeRedirectTarget(target: unknown, fallback = "/"): string {
  if (typeof target !== "string") return fallback;
  if (!target.startsWith("/") || target.startsWith("//")) return fallback;
  // A backslash is a path separator to some browsers; refuse rather than guess.
  if (target.includes("\\")) return fallback;
  const surface = classifyPath(target);
  if (surface.kind !== "operator" || surface.refusal !== "redirect") return fallback;
  return target;
}
