// Central redaction (SHA-2958, stored credentials SHA-5815). Every error
// path, settings echo and log line that could carry provider output goes
// through here, so a key value can never leak into the delivery log, the UI,
// or a thrown message.
//
// redactSecrets() stays SYNCHRONOUS and reads only process.env for itself. A
// stored credential is unreachable from there — it needs a database read and
// a decrypt, both async — so it arrives through `extraSecrets`, built by
// secretsFrom(config) below. Making this function async instead would push a
// database round trip onto every error path in the app, including the ones
// that are failing because the database is unavailable.

// SMTP_USERNAME is deliberately absent: it is not a secret, and common
// values ("apikey" for SendGrid, "postmaster") would shred the very
// diagnostics the delivery log exists to keep.
//
// STANNP_API_KEY (SHA-5896, GH #53) is an integration secret rather than an
// email one, and this list is still where it belongs: redactSecrets() is the
// app's ONE redactor, and the alternative — a second redactor on a neutral
// path — would mean every error string in the app has to pick the right one.
// The file stays here for the same reason: moving it would touch every email
// call site for no behavioural gain.
const SECRET_ENV_VARS = [
  "SMTP2GO_API_KEY",
  "SENDGRID_API_KEY",
  "SMTP_PASSWORD",
  "EMAIL_WEBHOOK_SECRET",
  "CRON_SECRET",
  "STANNP_API_KEY",
] as const;

// Provider key shapes, caught even if the value reached us some way other
// than our own env (e.g. echoed back inside a provider error payload).
//
// There is deliberately NO Stannp pattern here. Stannp documents no key
// shape, and a guessed pattern is strictly worse than none: it shreds the
// diagnostics these strings exist for while giving no guarantee about the key
// it was guessed for — the same call the SMTP_USERNAME note above makes. A
// Stannp key is redacted by VALUE instead, from the env var above and from
// `extraSecrets` when it is stored (src/lib/snailmail/stannp.ts passes the
// resolved key on every error and log path).
const SECRET_PATTERNS: RegExp[] = [
  /SG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}/g, // SendGrid API key
  /api-[A-Za-z0-9]{24,}/g, // SMTP2GO API key
];

export const REDACTED = "[redacted]";

// Values worth masking while KEEPING the surrounding shape, so the delivery
// log still says what kind of thing was removed.
const MASKED_PATTERNS: readonly { readonly pattern: RegExp; readonly mask: string }[] = [
  // A send token inside an agreement link (SHA-3047). The token is the whole
  // authorisation to read and accept one agreement; the MSA email body
  // carries it verbatim, and an SMTP rejection routinely quotes the message
  // back at us — which would park it in EmailOutbound.lastError, which the
  // operator UI renders. Anchored on the /msa/ path so only our own links
  // match and ordinary base64-ish provider noise is left readable.
  { pattern: /(\/msa\/)[A-Za-z0-9_-]{22,64}/g, mask: `$1${REDACTED}` },
];

/** Replace any known secret value or secret-shaped substring with [redacted]. */
export function redactSecrets(text: string, extraSecrets: string[] = []): string {
  let out = text;
  const values = [
    ...extraSecrets,
    ...SECRET_ENV_VARS.map((name) => process.env[name]),
  ].filter((v): v is string => typeof v === "string" && v.length >= 6);
  // Longest first so a value that contains another is fully removed.
  values.sort((a, b) => b.length - a.length);
  for (const value of values) {
    out = out.split(value).join(REDACTED);
  }
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, REDACTED);
  }
  for (const { pattern, mask } of MASKED_PATTERNS) {
    out = out.replace(pattern, mask);
  }
  return out;
}

/**
 * Every resolved secret value in a config, for `extraSecrets`.
 *
 * The reason this exists rather than each call site listing the fields it
 * thinks matter: a STORED credential is unreachable from process.env, so
 * redactSecrets() cannot find it on its own, and the adapters/queue are
 * exactly the paths that quote provider output into a durable column. One
 * helper means adding a secret to ResolvedEmailConfig covers every call site
 * at once instead of leaving one of them silently unredacted.
 */
export function secretsFrom(config: {
  secrets: Record<string, string | undefined>;
}): string[] {
  return Object.values(config.secrets).filter((v): v is string => typeof v === "string");
}

/**
 * Presence-only echo for an env-only secret: never the value, and no longer
 * its LENGTH either. `set (14 chars)` is mild for an API key and a real hint
 * for a password, and the presence contract GH #37 item 3 fixes is
 * set / last-4 / date — none of which needs a length.
 */
export function describeSecret(value: string | undefined): string {
  return value ? "set" : "not set";
}

/** Which sources hold one provider credential right now. Values never enter. */
export interface CredentialPresence {
  /** Set when a credential is stored for this provider. */
  readonly stored?: { readonly last4: string; readonly savedAt: Date };
  /** Whether this provider's fallback env var is set. Never its value. */
  readonly envSet: boolean;
  /**
   * True when the stored row exists but this instance's key cannot decrypt it.
   * Ignored unless `stored` is set — there is nothing to be unreadable about.
   */
  readonly unreadable?: boolean;
}

/**
 * What an unreadable stored row says instead of a presence.
 *
 * Leads with the fault rather than appending it: the whole defect (SHA-5828)
 * was a row nothing can use rendering as a cheerful `set · ••••1234 · saved …`,
 * and an operator who reads "set" first has already stopped reading. It names
 * Clear because that is the recovery, and Clear is on this same screen.
 */
export const CREDENTIAL_UNREADABLE_NOTE =
  "stored but UNREADABLE — this instance's encryption key cannot decrypt it. " +
  "Clear it below and re-paste it.";

/**
 * The settings screen's presence sentence for one provider credential.
 *
 * Says which source is ACTIVE (GH #37 item 4), and stored wins — so when both
 * exist it says so rather than letting an operator read a stored credential
 * and assume their env var is in use.
 */
export function describeCredentialPresence(presence: CredentialPresence): string {
  if (presence.stored) {
    const { last4, savedAt } = presence.stored;
    const hint = last4 ? ` · ••••${last4}` : "";
    // ISO date: an operator-facing day with no locale dependence, so the
    // string is the same in a test, a screenshot and a support ticket.
    const saved = ` · saved ${savedAt.toISOString().slice(0, 10)}`;
    // The last-4 and the date stay: they are how an operator recognises WHICH
    // credential has gone unreadable before clearing it.
    if (presence.unreadable) return `${CREDENTIAL_UNREADABLE_NOTE}${hint}${saved}`;
    const shadowed = presence.envSet ? " (the environment value is ignored)" : "";
    return `set${hint}${saved}${shadowed}`;
  }
  return presence.envSet ? "set (from environment)" : "not set";
}
