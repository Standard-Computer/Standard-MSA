// Trustworthy client IP for security decisions (SHA-3068).
//
// `clientIpFrom` (src/lib/visits/visits.ts) takes the LEFTMOST
// x-forwarded-for element. That is the right answer for the visitor log —
// best-effort attribution of an anonymous page view — and the wrong answer
// for a rate limit, because proxies APPEND: the leftmost element is whatever
// the caller sent, so an attacker rotating the header gets a fresh allowance
// per attempt and defeats the login throttle entirely.
//
// The fix is to count hops from the RIGHT. The entry a trusted proxy wrote
// is the only part of the header the caller could not choose, so the client
// address is the one the OUTERMOST trusted proxy recorded — and how many
// trusted proxies there are is a fact about the operator's deployment, not
// something the request can tell us. Hence TRUSTED_PROXY_HOPS.
//
// It FAILS CLOSED, the same posture as ./config.ts: anything we cannot prove
// a trusted proxy wrote resolves to `null`, which ./throttle.ts counts
// against a global floor instead of a per-caller bucket. An unset variable
// therefore yields a throttle that is shared and blunt, never one that is
// silently bypassable.

type Env = Record<string, string | undefined>;

/**
 * Trusted reverse proxies between the public internet and this process.
 *
 * 0 (the default) means "the app is reached directly, so x-forwarded-for is
 * entirely caller-supplied and none of it may be believed". 1 is the common
 * self-host: one Caddy/nginx/Traefik in front, or Cloudflare alone.
 */
export const DEFAULT_TRUSTED_PROXY_HOPS = 0;

/**
 * Ceiling on the configured hop count. It bounds the MAGNITUDE of a typo and
 * nothing more — it does not make a large value safe, and raising it would
 * only widen the hazard. Past the number of proxies actually in front, the
 * index moves off the suffix our proxies wrote and onto an entry the CALLER
 * wrote, which the caller reaches by padding the header: over-counting is a
 * bypass, not merely a loss of attribution (see `trustedClientIpFrom`).
 */
export const MAX_TRUSTED_PROXY_HOPS = 16;

/** Longest address string we keep, matching `clientIpFrom`'s own clamp. */
const MAX_IP_LENGTH = 64;

export type TrustedProxyConfig =
  | { hops: number; valid: true }
  | { hops: number; valid: false; reason: string };

/**
 * Pure resolution of TRUSTED_PROXY_HOPS from env.
 *
 * An unparseable or out-of-range value resolves to the DEFAULT — trust
 * nothing — and carries the reason, so a misconfiguration degrades to the
 * blunt-but-safe throttle rather than to an unprotected one. Callers that
 * only want the number can use `trustedProxyHops()`.
 */
export function resolveTrustedProxyHops(env: Env): TrustedProxyConfig {
  const raw = env.TRUSTED_PROXY_HOPS;
  if (raw === undefined || raw.trim() === "") {
    return { hops: DEFAULT_TRUSTED_PROXY_HOPS, valid: true };
  }
  const text = raw.trim();
  // Plain decimal digits only.
  //
  // Stricter than parseInt, which is the trap that matters: Number("1abc") is
  // NaN but parseInt("1abc") is 1, and quietly reading a truncated hop count
  // out of a typo is how a throttle ends up trusting one hop too few.
  //
  // Stricter than Number() as well, which is the trap that BITES: Number()
  // accepts "0x10" as 16, "0o7" as 7, "1e1" as 10, "0b1" as 1, "2." as 2 and
  // "+1" as 1. The first three resolve ABOVE any realistic proxy chain, and
  // over-counting is the bypassing direction, not a cosmetic one — the index
  // leaves the proxy-written suffix and the caller pads the header to choose
  // its own key (see `trustedClientIpFrom`). MAX_TRUSTED_PROXY_HOPS bounds
  // the magnitude; it cannot make such a value safe. So a typo must degrade
  // to the blunt-but-safe default rather than to a trusted index the caller
  // controls. Digits-only also makes a negative unreachable below.
  if (!/^\d+$/.test(text)) {
    return {
      hops: DEFAULT_TRUSTED_PROXY_HOPS,
      valid: false,
      reason:
        `TRUSTED_PROXY_HOPS is "${text}", which is not a whole number written ` +
        "in plain decimal digits, so no x-forwarded-for hop is trusted and " +
        "login failures are counted against one shared global floor. Set it " +
        "to the number of reverse proxies in front of this instance (1 for a " +
        "single Caddy/nginx).",
    };
  }
  // Digits-only above, so this is a non-negative integer and only the upper
  // bound can fail. A long enough digit string overflows to Infinity, which
  // this catches too.
  const parsed = Number(text);
  if (parsed > MAX_TRUSTED_PROXY_HOPS) {
    return {
      hops: DEFAULT_TRUSTED_PROXY_HOPS,
      valid: false,
      reason:
        `TRUSTED_PROXY_HOPS is ${parsed}, outside 0..${MAX_TRUSTED_PROXY_HOPS}, so no ` +
        "x-forwarded-for hop is trusted and login failures are counted " +
        "against one shared global floor.",
    };
  }
  return { hops: parsed, valid: true };
}

/** The live hop count for this process. */
export function trustedProxyHops(env: Env = process.env): number {
  return resolveTrustedProxyHops(env).hops;
}

/**
 * Headers → the client address a trusted proxy vouched for, or `null`.
 *
 * With `hops` trusted proxies in front, the rightmost `hops` entries of
 * x-forwarded-for are the ones those proxies appended, and the client is the
 * `hops`-th element counted from the right. Worked through for one proxy P1
 * and a client C:
 *
 *   honest    "C"             → n=1, hops=1 → index 0 → C
 *   spoofed   "spoof, C"      → n=2, hops=1 → index 1 → C   (spoof ignored)
 *
 * and for two proxies, where P2 is the one the client reaches:
 *
 *   honest    "C, P2"         → n=2, hops=2 → index 0 → C
 *   spoofed   "spoof, C, P2"  → n=3, hops=2 → index 1 → C
 *
 * Both worked examples set `hops` to the real chain length. Given that, the
 * caller can prepend as many entries as it likes and only ever pushes its
 * own true address further left; it cannot move the index. Precondition 2
 * below is what makes that hold — it is false if `hops` overshoots.
 *
 * Returns `null` — not trustworthy, caller must fall back to a global
 * counter — when `hops` is 0, when the header is missing, or when it carries
 * FEWER than `hops` entries. That last case is a header shorter than the
 * trusted chain: a MISCONFIGURED `hops`, or a direct caller that did not
 * bother to pad.
 *
 * PRECONDITION 1 — reachability, and the limit of what this function can do:
 * with `hops` above 0, the app must not be reachable except THROUGH those
 * proxies. A caller that connects to this process directly writes the whole
 * header, so it can send exactly `hops` entries and be believed — the
 * short-header check does NOT catch that, and raising `hops` does not either,
 * because the caller just pads (measured at `hops` 1, 2 and 3: each returned
 * an attacker-chosen entry). No value closes it; nothing in a request
 * distinguishes "my proxy appended this" from "I typed this". Network
 * isolation is the only mitigation — see docs/SELF-HOSTING.md § "Login
 * throttle".
 *
 * PRECONDITION 2 — `hops` must not EXCEED the number of proxies actually in
 * front. The two directions of a wrong value are asymmetric, and only one of
 * them is safe:
 *
 *   hops <  chain   The index stays inside the suffix our proxies wrote, so
 *                   it is one of their own addresses. Fail-closed: a caller
 *                   cannot move it, and the only cost is bluntness, since
 *                   everyone behind that proxy shares a bucket.
 *   hops == chain   The client, as worked through above.
 *   hops >  chain   The index moves OFF the proxy-written suffix and onto an
 *                   entry the CALLER wrote, which the caller reaches by
 *                   padding the header. This is a bypass, and it is reached
 *                   THROUGH the honest proxy — precondition 1 can hold in
 *                   full and it still works. Measured against a real
 *                   one-proxy chain: at hops=2, 25 rotated pads produced 25
 *                   distinct attacker-chosen keys, and hops of 2, 3, 7, 10
 *                   and 16 each returned the caller's own element.
 *
 * So when the chain length is uncertain, UNDER-count: low is blunt, high is
 * bypassable. What IS closed, for a caller arriving through the proxies, is
 * the index itself whenever `hops` does not exceed the real chain — padding
 * only pushes such a caller's own true address further left.
 */
export function trustedClientIpFrom(
  get: (name: string) => string | null,
  hops: number,
): string | null {
  if (!Number.isInteger(hops) || hops < 1) return null;

  const xff = get("x-forwarded-for");
  if (xff !== null && xff.trim() !== "") {
    const parts = xff
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part !== "");
    // Shorter than the trusted chain, so the entry at the index below would
    // be one no proxy of ours wrote. Catches a misconfigured `hops` and a
    // careless direct caller; a direct caller that sends exactly `hops`
    // entries is NOT caught and cannot be — see the precondition above.
    if (parts.length < hops) return null;
    const candidate = parts[parts.length - hops];
    // The ternary is load-bearing, not dead code: do not "simplify" it away.
    // It is the reason dropping the `hops < 1` guard above stays safe, since
    // `parts[parts.length - 0]` is `undefined`.
    return candidate ? candidate.slice(0, MAX_IP_LENGTH) : null;
  }

  // x-real-ip is a single value the NEAREST proxy overwrites, so it names
  // that proxy's own peer. That is the client only when there is exactly one
  // trusted hop; with two or more it names the inner proxy, and keying a
  // throttle on it would put every caller in one bucket.
  if (hops === 1) {
    const real = get("x-real-ip");
    if (real !== null && real.trim() !== "") return real.trim().slice(0, MAX_IP_LENGTH);
  }
  return null;
}
