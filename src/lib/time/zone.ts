// The install's declared local time zone (SHA-5823, GH #39).
//
// Every timestamp this app has stored or shown until now is UTC, and that
// does not change: UTC is what the database holds and what the operator
// tables print. The evidence PDF additionally has to say what time it was
// WHERE THE MSP IS — "16:14 UTC" is not what a reader of a dispute file in
// Arkansas recognises as the moment their customer signed.
//
// GH #39 is explicit that the zone must be a documented install setting and
// that nothing may "silently assume CST". So:
//
//   · the zone comes from one env var, MSP_TIME_ZONE, named in .env.example
//     and docs/SELF-HOSTING.md;
//   · an unset or unparseable value resolves to UTC, never to a guess and
//     never to the container's own TZ — a Railway box in whatever region
//     the platform chose is not evidence of where an MSP works;
//   · when the zone IS UTC, the local column is simply UTC. There is no
//     second rendering of the same instant pretending to be local time.
//
// Everything here is pure apart from `installTimeZone()`, which performs the
// one documented env read — the same shape as the single env read in
// src/lib/visits/visits.ts. That helper is deliberately not NAMED here:
// tests/legal/salt-exposure.test.ts counts every file in src/ that so much as
// mentions it, by symbol, to prove the IP-hash salt has exactly three
// readers. A comment is enough to make this file a fourth, which is a fence
// doing its job on prose rather than a false positive to work around.

/** The env var that carries the install's IANA zone, e.g. "America/Chicago". */
export const INSTALL_TIME_ZONE_VAR = "MSP_TIME_ZONE";

/** The fallback, and the zone every stored timestamp is already in. */
export const UTC = "UTC";

/**
 * Is `zone` a zone this runtime can actually format in?
 *
 * Asked of the runtime rather than matched against a pattern: the IANA list
 * is not something to hard-code, and `Intl` throws a RangeError on a name it
 * does not know, which is exactly the question being asked.
 */
export function isTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat("en-CA", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A configured value to a usable zone. Anything unusable resolves to UTC. */
export function resolveTimeZone(raw: string | null | undefined): string {
  const zone = (raw ?? "").trim();
  if (zone === "" || !isTimeZone(zone)) return UTC;
  return zone;
}

/** The install's zone, from `MSP_TIME_ZONE`. UTC when unset or unusable. */
export function installTimeZone(): string {
  return resolveTimeZone(process.env[INSTALL_TIME_ZONE_VAR]);
}

/**
 * One instant in one zone as `YYYY-MM-DD HH:mm:ss ZZZ`.
 *
 * Assembled from `formatToParts` rather than from a format string, for two
 * reasons. It keeps the ISO-ish field order the rest of this app prints
 * regardless of the locale ICU would pick, and it keeps the output to plain
 * ASCII — a locale-formatted time can contain a narrow no-break space, and
 * the base-14 PDF fonts in src/lib/legal/pdfRender.ts cannot draw one.
 *
 * The zone label is whatever the runtime calls the zone at that instant
 * ("CST" / "CDT", or "GMT-6" where there is no abbreviation), so a stamp
 * taken in summer is not labelled with the winter offset.
 */
export function formatInZone(date: Date, zone: string): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: zone,
    hour12: false,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZoneName: "short",
  }).formatToParts(date);

  const at = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((p) => p.type === type)?.value ?? "";
  // `hour12: false` renders midnight as "24" in some ICU builds.
  const hour = at("hour") === "24" ? "00" : at("hour");
  const label = at("timeZoneName").replace(/[^\x20-\x7e]/g, "");
  return `${at("year")}-${at("month")}-${at("day")} ${hour}:${at("minute")}:${at("second")}${
    label === "" ? "" : ` ${label}`
  }`;
}

/** `YYYY-MM-DD HH:mm:ss UTC`, sliced off the ISO form so it cannot drift. */
export function formatUtc(date: Date): string {
  return `${date.toISOString().replace("T", " ").slice(0, 19)} UTC`;
}

/**
 * The UTC stamp and the install-local stamp of one instant.
 *
 * `local` is null when the install zone IS UTC: printing the same clock time
 * twice under two headings reads as a formatting bug, and invites a reader to
 * believe the second column means something it does not.
 */
export function stamps(date: Date, zone: string): { utc: string; local: string | null } {
  return {
    utc: formatUtc(date),
    local: zone === UTC ? null : formatInZone(date, zone),
  };
}
