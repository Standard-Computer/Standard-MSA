// The ONE `CRON_SECRET` check behind every /api/cron/* route (SHA-5898 /
// GH #52 § 3, which asks for the extraction by name).
//
// There were three hand-rolled copies — `/api/cron/email`,
// `/api/cron/webhooks` and `/api/cron/liveness` — and the fourth route this
// lane adds would have been a fourth. They had already drifted: email and
// webhooks answered 503 for an unset secret and compared in constant time;
// liveness answered 401 and compared with `===`. An operator cannot debug a
// guard that gives two different answers to the same mistake, and a
// timing-safe comparison that only two of three doors use is not a property
// of the surface.
//
// This file is dependency-free apart from node's crypto, so it stays usable
// from a route that has no database at all.
//
// WHY 503 AND NOT 401 FOR AN UNSET SECRET. "You sent the wrong token" and
// "this install has no token, so these endpoints are switched off" are
// different problems with different fixes, and the second one is the
// operator's own configuration rather than a failed request. An install that
// answered 401 would have its own cron retrying forever against a door that
// is never going to open.

import { timingSafeEqual } from "node:crypto";

/** The status an install with no `CRON_SECRET` answers: the routes are off. */
export const CRON_DISABLED_STATUS = 503;

export const CRON_DISABLED_BODY = {
  error: "CRON_SECRET is not set; cron routes are disabled.",
} as const;

export const CRON_UNAUTHORIZED_BODY = { error: "Unauthorized." } as const;

export type CronGuardOptions = {
  /**
   * Also accept `?secret=<CRON_SECRET>`.
   *
   * ONE route sets this: `/api/cron/liveness`, which has accepted the query
   * form since SHA-2957 and whose one-liner is documented that way in
   * README § Liveness monitor. Dropping it here would silently break every
   * crontab already written against it, so it survives as an explicit
   * opt-in rather than as a quiet asymmetry — and it is off for the three
   * routes that never had it, including the one this lane adds.
   *
   * The README's warning stands and is the reason this is not the default:
   * a secret in a URL lands in proxy and access logs.
   */
  allowQueryParamSecret?: boolean;
};

/** Constant-time string compare that cannot leak a length through a throw. */
function secretMatches(supplied: string, secret: string): boolean {
  const a = Buffer.from(supplied);
  const b = Buffer.from(secret);
  // `timingSafeEqual` THROWS on a length mismatch, so the length is compared
  // first. That does leak the length of the expected secret, which is the
  // trade every constant-time comparison of variable-length inputs makes and
  // is worth far less to an attacker than the per-byte oracle it removes.
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * The response to answer with, or null when the request is authorised.
 *
 * Returning the FAILURE rather than a boolean is what keeps the two bodies
 * and the two statuses in one place: a route cannot authorise correctly and
 * then describe the refusal in its own words.
 */
export function cronGuard(req: Request, options: CronGuardOptions = {}): Response | null {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return Response.json(CRON_DISABLED_BODY, { status: CRON_DISABLED_STATUS });
  }

  const supplied = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (secretMatches(supplied, secret)) return null;

  if (options.allowQueryParamSecret) {
    // Parsed from the URL rather than taken from a framework-specific
    // `nextUrl`, so this helper works for a plain `Request` too.
    const fromQuery = new URL(req.url).searchParams.get("secret") ?? "";
    if (secretMatches(fromQuery, secret)) return null;
  }

  return Response.json(CRON_UNAUTHORIZED_BODY, { status: 401 });
}
