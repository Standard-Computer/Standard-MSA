// Login throttle (SHA-3047, re-keyed in SHA-3068).
//
// One shared password on a reachable instance is a guessing target, and the
// login form is the only place in this app where an attacker gets an oracle.
// Failures are counted per client IP in memory: a single-container self-host
// (docker-compose.yml) is one process, so a table would buy durability across
// restarts and nothing else — and a restart-to-reset is a far smaller hole
// than an unlimited guess rate.
//
// SHA-3068 — WHICH IP. This module used to be handed `clientIpFrom`, the
// visitor-log helper, which returns the LEFTMOST x-forwarded-for element.
// Proxies append, so that element is caller-supplied: an attacker rotating
// the header earned a fresh allowance per attempt and MAX_FAILURES never
// bit. Callers now pass `trustedClientIpFrom` (./client-ip.ts), which yields
// an address only when a trusted proxy vouched for it and `null` otherwise —
// and `null` here means the GLOBAL FLOOR, not a bucket of its own.
//
// The floor is what stops an unattributable deployment from being a free
// oracle, and it is deliberately looser than the per-IP limit: a shared
// bucket is also a lockout that anyone can trip, so the number has to sit
// above the typos one operator makes in a window and below the volume a
// dictionary needs. Setting TRUSTED_PROXY_HOPS is what moves an instance off
// the floor onto per-caller counting; see docs/SELF-HOSTING.md.
//
// The decisions are pure functions so they can be tested without a clock.

/** Failures tolerated in a window before the lockout starts. */
export const MAX_FAILURES = 5;

/**
 * Failures tolerated across ALL unattributable callers before they are
 * refused — the floor that applies when no trusted proxy named the client.
 *
 * Ten times MAX_FAILURES: beyond the handful of typos one operator produces
 * in a 15-minute window, and far below the thousands of guesses a dictionary
 * needs against the >=12-character minimum (./config.ts), which stays the
 * primary mitigation.
 */
export const MAX_GLOBAL_FAILURES = 50;
/** How long a locked-out client waits. */
export const LOCKOUT_MS = 15 * 60 * 1000;
/** Failures older than this are forgotten, so an honest typo never accumulates. */
export const FAILURE_WINDOW_MS = 15 * 60 * 1000;
/** Ceiling on tracked clients, so the map cannot be grown without bound. */
export const MAX_TRACKED_CLIENTS = 1024;

export interface AttemptState {
  readonly failures: number;
  /** When the current window started. */
  readonly windowStartedAt: number;
  /** Epoch ms until which this client is refused; 0 when not locked. */
  readonly lockedUntil: number;
}

export const FRESH: AttemptState = { failures: 0, windowStartedAt: 0, lockedUntil: 0 };

/** Milliseconds a client must still wait, or 0 when it may try. */
export function lockoutRemainingMs(state: AttemptState, nowMs: number): number {
  return Math.max(0, state.lockedUntil - nowMs);
}

/**
 * Fold one failed attempt into a client's state.
 *
 * `maxFailures` is a parameter because the global floor tolerates more than
 * one caller does (MAX_GLOBAL_FAILURES); it defaults to the per-client
 * limit, which is every caller of this function outside the floor.
 */
export function recordFailure(
  state: AttemptState,
  nowMs: number,
  maxFailures: number = MAX_FAILURES,
): AttemptState {
  // A lapsed window (or a lapsed lockout) starts the count over rather than
  // adding to a stale total, so the lockout tracks a burst and not a year.
  const stale = state.windowStartedAt === 0 || nowMs - state.windowStartedAt >= FAILURE_WINDOW_MS;
  const base: AttemptState = stale
    ? { failures: 0, windowStartedAt: nowMs, lockedUntil: 0 }
    : state;
  const failures = base.failures + 1;
  return {
    failures,
    windowStartedAt: base.windowStartedAt,
    lockedUntil: failures >= maxFailures ? nowMs + LOCKOUT_MS : 0,
  };
}

/** True once a state is old enough to drop entirely. */
export function isExpired(state: AttemptState, nowMs: number): boolean {
  return (
    lockoutRemainingMs(state, nowMs) === 0 && nowMs - state.windowStartedAt >= FAILURE_WINDOW_MS
  );
}

// ── Process-local store ─────────────────────────────────────────────────────

// Keyed by an address a trusted proxy vouched for. Since SHA-3068 an
// unattributable caller is NOT given a key here — it goes to `globalFloor`
// below — so this map can only be grown by distinct real client addresses,
// which is what MAX_TRACKED_CLIENTS was always meant to bound.
const attempts = new Map<string, AttemptState>();

/**
 * The floor: every failure this process sees, attributable or not.
 *
 * Held outside `attempts` rather than under a reserved key, so it can never
 * collide with an address, be evicted by the MAX_TRACKED_CLIENTS cap, or be
 * counted against it.
 */
let globalFloor: AttemptState = FRESH;

function prune(nowMs: number): void {
  for (const [id, state] of attempts) {
    if (isExpired(state, nowMs)) attempts.delete(id);
  }
  if (isExpired(globalFloor, nowMs)) globalFloor = FRESH;
}

/**
 * How long this client must wait before another attempt is accepted.
 *
 * A trusted address answers from its own bucket. An unattributable caller
 * (`null`) answers from the floor — the only bucket it is in, because it
 * cannot be told apart from any other unattributable caller. The floor does
 * NOT gate a trusted address: a burst of unattributable guesses must not be
 * able to lock out an operator whose own proxy names them.
 *
 * Deliberate consequence, so a future reader does not file it as a bug: for a
 * trusted address the floor is WRITE-ONLY. `noteFailedLogin` keeps counting
 * every attributable failure into it (see there for why) and this function
 * never reads it for such a caller, so an attacker spread across many real
 * trusted addresses is not floor-limited. Gating them instead would turn
 * MAX_GLOBAL_FAILURES into a 50-failure denial of service against the only
 * login form on the box, and would lock out the operator their own proxy
 * names — the worse failure for a self-host. The >=12-character password
 * minimum (./config.ts) is the mitigation for the distributed case.
 */
export function throttleRemainingMs(ip: string | null, nowMs: number = Date.now()): number {
  if (ip === null) return lockoutRemainingMs(globalFloor, nowMs);
  const state = attempts.get(ip);
  return state ? lockoutRemainingMs(state, nowMs) : 0;
}

/** Count a failed sign-in, returning the wait it earned (0 if none yet). */
export function noteFailedLogin(ip: string | null, nowMs: number = Date.now()): number {
  prune(nowMs);
  // The floor counts EVERY failure, including attributable ones: a spread of
  // real addresses is exactly the attack a per-IP bucket cannot see, and
  // leaving those uncounted would make the floor trivial to walk around.
  globalFloor = recordFailure(globalFloor, nowMs, MAX_GLOBAL_FAILURES);
  if (ip === null) return lockoutRemainingMs(globalFloor, nowMs);

  // Only refuse a NEW client once there is room; an attacker cycling source
  // addresses must never be able to evict a real operator's lockout.
  if (!attempts.has(ip) && attempts.size >= MAX_TRACKED_CLIENTS) return 0;
  const next = recordFailure(attempts.get(ip) ?? FRESH, nowMs);
  attempts.set(ip, next);
  return lockoutRemainingMs(next, nowMs);
}

/**
 * Forget a client's failures — called on a successful sign-in.
 *
 * Clears the floor too: whoever just signed in proved they hold the
 * password, so the burst that raised it was not a breach in progress, and an
 * operator who gets in should not stay subject to a lockout they just
 * disproved. Reaching here at all requires the password, so this is not a
 * reset an attacker can reach for.
 */
export function clearFailedLogins(ip: string | null): void {
  if (ip !== null) attempts.delete(ip);
  globalFloor = FRESH;
}

/** Test seam: drop all tracked state. */
export function resetThrottleForTests(): void {
  attempts.clear();
  globalFloor = FRESH;
}
