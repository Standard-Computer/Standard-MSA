import "server-only";

import { headers } from "next/headers";

import { originFromHeaders } from "./requestOrigin";

// The public origin for a SERVER COMPONENT (SHA-5805).
//
// `requestOrigin(req)` in ./requestOrigin.ts is the route-handler half: it
// has a Request. A page does not, so it reaches for next/headers instead.
// Same split, and the same reason, as src/lib/visits/record.ts (Request vs
// next/headers) and src/lib/auth/guard.ts against src/lib/auth/page.ts.
//
// The DECISION is not duplicated: both halves delegate to the pure
// `originFromHeaders`, so the validation that keeps a wildcard bind
// (0.0.0.0) and a malformed forwarded host out of a published document is
// written once. That validation is the reason this exists at all — the value
// resolved here can end up inside {{msp_legal_url}} in an agreement
// somebody keeps.
//
// Returns null when nothing reachable can be determined, which callers must
// treat as "cite no URL", per src/lib/legal/pdfDocument.ts: a dead citation
// is worse than none.

/**
 * The origin this render was reached on, or null.
 *
 * `headers()` throws outside a request scope, which is how a test calling a
 * page function directly behaves. That is caught rather than propagated, for
 * record.ts's reason: a missing origin degrades one optional citation, and
 * must never be what takes a page down.
 */
export async function pageOrigin(): Promise<string | null> {
  let get: (name: string) => string | null;
  try {
    const h = await headers();
    get = (name) => h.get(name);
  } catch {
    get = () => null;
  }
  return originFromHeaders(get, { configuredBaseUrl: process.env.APP_BASE_URL || null });
}
