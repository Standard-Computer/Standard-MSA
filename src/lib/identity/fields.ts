// MSP identity fields: shape, validation, venue composition (SHA-2956).
//
// PURE on purpose — no Prisma, no React, no server-only — following the
// posture of ShadowPSA's src/lib/legal/variables.ts: the wizard's client
// component, the server action and the tests all need the same rules, and
// they must never disagree. Anything that touches the database lives in
// ./identity.ts instead.

export type MspIdentityInput = {
  /** Trading name — what customers call the MSP. */
  name: string;
  /** Legal entity name — the party the contract header names. */
  legalName: string;
  /** Street address used in the parties / signature blocks. */
  address: string;
  /** Owner / CEO — the MSP-side signatory. */
  ownerName: string;
  /** Notification address (liveness alerts etc. — C3 reads this). */
  email: string;
  /**
   * Public contact number, backing {{msp_phone}} (SHA-4708).
   *
   * OPTIONAL, like `address`: an install that skipped onboarding must keep
   * working, and the public /legal intro drops its contact clause rather
   * than printing a blank. No format validation — "+44 20 7946 0958",
   * "(501) 224-0050 x2" and "call the on-call line" are all things an MSP
   * legitimately puts here, and a regex that rejects one of them would be
   * wrong more often than the typo it caught.
   */
  phone: string;
  /**
   * Support address, backing {{msp_support_email}} (SHA-5805).
   *
   * OPTIONAL, and deliberately NOT the same field as `email`: that one is
   * where this tool sends the operator alerts, and an agreement that tells a
   * client to write to the alerting inbox is wrong. Validated as an address
   * only when non-empty — a blank one renders its labelled blank, which is
   * how the gap stays visible.
   */
  supportEmail: string;
  /**
   * Support hours, backing {{msp_support_hours}} (SHA-5805).
   *
   * Free text, because "Mon-Fri 9-6 Pacific", "24/7" and "business hours,
   * on-call out of hours" are all true answers. The operator supplies the
   * TIMEZONE as part of it; nothing here defaults to one, since a zone this
   * repo picked would be a term in somebody else's contract.
   */
  supportHours: string;
  /**
   * The absolute public URL where this install publishes its agreements,
   * backing {{msp_legal_url}} (SHA-5805).
   *
   * OPTIONAL: left blank, the token resolves to this deploy's own /legal
   * (src/lib/legal/embedAssemble.ts). Set it when the agreements are read on
   * the MSP's own site via the embed, which is the usual case.
   */
  legalUrl: string;
  /** Public website; also where the /legal embed will live. */
  website: string;
  /** Governing-law venue, part 1: state or province. */
  venueState: string;
  /** Governing-law venue, part 2: country. */
  venueCountry: string;
};

export const EMPTY_IDENTITY_INPUT: MspIdentityInput = {
  name: "",
  legalName: "",
  address: "",
  ownerName: "",
  email: "",
  phone: "",
  supportEmail: "",
  supportHours: "",
  legalUrl: "",
  website: "",
  venueState: "",
  venueCountry: "",
};

/** Staff-facing labels, shared by the wizard, the settings page and the
 *  re-run diff so a field is called the same thing everywhere. */
export const IDENTITY_FIELD_LABELS: Record<keyof MspIdentityInput, string> = {
  name: "MSP name",
  legalName: "MSP legal name",
  address: "MSP address",
  ownerName: "Owner / CEO",
  email: "Notification email",
  phone: "Phone",
  supportEmail: "Support email",
  supportHours: "Support hours",
  legalUrl: "Public legal page URL",
  website: "Website",
  venueState: "Venue state/province",
  venueCountry: "Venue country",
};

/**
 * The venue line the contract renders — "Lonoke County, AR" shape, ported
 * from ShadowPSA's sta9063_legal_venue (venue is OUR fact, one line, same
 * for every recipient). Composed from the two collected parts; the parts
 * are what the wizard edits, the composed line is what {venue} fills.
 */
export function composeVenue(venueState: string, venueCountry: string): string {
  const parts = [venueState.trim(), venueCountry.trim()].filter((p) => p !== "");
  return parts.join(", ");
}

/**
 * Things that must never be templated into a jurisdiction clause silently
 * (the issue's "surface bad venue values" requirement). Braces are the
 * ShadowPSA lesson twice over: "{venue}" inside a venue value would recurse
 * a token into the rendered contract, and doubled braces were the exact
 * mistake sta9063 §2 documents. Control characters and newlines would break
 * the one-line venue clause.
 *
 * SHA-5805 reuses it unchanged for `supportHours`, which is the other
 * single-line free-text field that renders straight into contract prose. The
 * brace message therefore names "the agreement" rather than the jurisdiction
 * clause specifically — the rule was never about venue, it was about any
 * value that lands in rendered prose, and the caller prefixes the field name.
 */
export function venueValueProblems(value: string): string[] {
  const problems: string[] = [];
  if (/[{}]/.test(value)) {
    problems.push("must not contain braces — a brace would render into the agreement verbatim");
  }
  if (/[\n\r\t]/.test(value)) {
    problems.push("must be a single line");
  }
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) {
    problems.push("contains control characters");
  }
  return problems;
}

/** True when the string parses as an absolute http(s) URL with a hostname. */
export function isValidWebsiteUrl(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  // "http://x" parses; require a dot or localhost so a bare word is caught.
  return url.hostname === "localhost" || url.hostname.includes(".");
}

/** Pragmatic parse check — the real test is whether mail arrives, which is
 *  SHA-2958's job. One non-space local part, one @, a dotted domain. */
export function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim());
}

export type IdentityFieldErrors = Partial<Record<keyof MspIdentityInput, string>>;

/**
 * Validate a wizard submission. Returns an empty object when saveable.
 *
 * Required: name, legal name (the issue is explicit), notification email
 * (C3's alerting is dead without it), website (Sean named it, and the
 * /legal embed needs somewhere to live), and both venue parts (a contract
 * with a blank jurisdiction clause is the thing this wizard exists to
 * prevent). Address, owner/CEO and phone (SHA-4708) are prompted for but
 * may be left blank — the header preview renders their labeled blank, which
 * is how the gap stays visible (the variables.ts "show the hole" posture),
 * and the public intro elides its contact clause entirely.
 *
 * SHA-5805's three are optional on the same precedent, and NOTHING here may
 * ever become required: an existing install re-submitting this form must
 * keep saving. What they do get is format checking WHEN NON-EMPTY, because
 * all three render into contract prose — see the brace note below.
 */
export function validateIdentityInput(input: MspIdentityInput): IdentityFieldErrors {
  const errors: IdentityFieldErrors = {};

  if (input.name.trim() === "") errors.name = "MSP name is required.";
  if (input.legalName.trim() === "") errors.legalName = "Legal name is required — it is the party the contract names.";

  if (input.email.trim() === "") {
    errors.email = "Notification email is required — alerts have nowhere to go without it.";
  } else if (!isValidEmail(input.email)) {
    errors.email = "That does not parse as an email address.";
  }

  if (input.website.trim() === "") {
    errors.website = "Website is required.";
  } else if (!isValidWebsiteUrl(input.website)) {
    errors.website = "Enter an absolute http(s) URL, e.g. https://example.com.";
  }

  // SHA-5805. Optional, so a blank is never an error — but a non-empty value
  // that cannot be what it claims to be is caught here rather than printed
  // into an agreement.
  if (input.supportEmail.trim() !== "" && !isValidEmail(input.supportEmail)) {
    errors.supportEmail = "That does not parse as an email address.";
  }

  if (input.legalUrl.trim() !== "" && !isValidWebsiteUrl(input.legalUrl)) {
    errors.legalUrl = "Enter an absolute http(s) URL, e.g. https://example.com/legal.";
  }

  // Free text, but not ARBITRARY text: this one renders into contract prose,
  // so it is held to the same three rules as a venue value. A brace is the
  // reason — "{{msp_name}}" typed into support hours would recurse a token
  // into a signed agreement, which is sta9063's defect exactly.
  if (input.supportHours.trim() !== "") {
    const problems = venueValueProblems(input.supportHours);
    if (problems.length > 0) {
      errors.supportHours = `Support hours ${problems.join("; ")}.`;
    }
  }

  for (const key of ["venueState", "venueCountry"] as const) {
    const value = input[key];
    if (value.trim() === "") {
      errors[key] =
        key === "venueState"
          ? "Venue state/province is required — the jurisdiction clause names it."
          : "Venue country is required — the jurisdiction clause names it.";
      continue;
    }
    const problems = venueValueProblems(value);
    if (problems.length > 0) {
      errors[key] = `Venue ${key === "venueState" ? "state/province" : "country"} ${problems.join("; ")}.`;
    }
  }

  return errors;
}

/**
 * What a BROWSER posted, which is not the same thing as an
 * `MspIdentityInput`: during a deploy a tab still running the previous
 * bundle submits the shape it was built with, so every field this release
 * adds simply is not there. Typed as partial because that is the truth of
 * the boundary — `saveIdentityAction` is a POST endpoint, not a function
 * call — and because the alternative is `input.supportEmail.trim()` raising
 * a TypeError where the operator should have seen a field error (SHA-5805
 * review, note 1; same shape `phone` carried from SHA-4708).
 */
export type PostedIdentityInput = Partial<MspIdentityInput>;

/**
 * Trim every field once, at the boundary, so storage and preview agree —
 * and complete it, so a missing key reads as the empty value an optional
 * field already means rather than throwing. Every caller validates the
 * RESULT (`validateIdentityInput` runs on the normalized object in
 * src/app/onboarding/actions.ts), so a required field that arrived missing
 * still comes back as its own field error.
 */
export function normalizeIdentityInput(input: PostedIdentityInput): MspIdentityInput {
  return {
    name: (input.name ?? "").trim(),
    legalName: (input.legalName ?? "").trim(),
    address: (input.address ?? "").trim(),
    ownerName: (input.ownerName ?? "").trim(),
    email: (input.email ?? "").trim(),
    phone: (input.phone ?? "").trim(),
    supportEmail: (input.supportEmail ?? "").trim(),
    supportHours: (input.supportHours ?? "").trim(),
    legalUrl: (input.legalUrl ?? "").trim(),
    website: (input.website ?? "").trim(),
    venueState: (input.venueState ?? "").trim(),
    venueCountry: (input.venueCountry ?? "").trim(),
  };
}
