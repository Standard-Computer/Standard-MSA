// Recipient fields for the ad-hoc send form (SHA-2959). PURE: the progressive
// client form and the server action share this file, so the two cannot
// disagree about what is required.
//
// Sean's bar is "as little as a customer email address" — email is the ONLY
// required field. Everything else is asked for, optional, and merged into the
// document only when present (see ./merge.ts).

import { isEmailShape, normalizeEmail } from "@/lib/email/address";

export type RecipientInput = {
  email: string;
  fullName: string;
  companyName: string;
  legalName: string;
  address: string;
  phone: string;
  // SHA-5899 / GH #54: the structured address, beside the free-text `address`
  // above and never instead of it. See STRUCTURED_ADDRESS_FIELDS below for
  // why these are a sub-group rather than six more "optional details".
  addressLine1: string;
  addressLine2: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
};

export const RECIPIENT_FIELD_LABELS: Record<keyof RecipientInput, string> = {
  email: "Email address",
  fullName: "Contact full name",
  companyName: "Company name",
  legalName: "Legal entity name",
  address: "Address",
  phone: "Phone",
  addressLine1: "Street address",
  addressLine2: "Street address line 2",
  city: "City",
  state: "State / province",
  postalCode: "ZIP / postal code",
  country: "Country code",
};

/** The fields beyond email, in the order the progressive form reveals them. */
export const OPTIONAL_RECIPIENT_FIELDS: (keyof RecipientInput)[] = [
  "fullName",
  "companyName",
  "legalName",
  "address",
  "phone",
];

/**
 * The structured address parts (SHA-5899 / GH #54), a SUB-GROUP and
 * deliberately NOT members of OPTIONAL_RECIPIENT_FIELDS above.
 *
 * That list drives the "we captured N of 5 extra details" line on the send
 * screens, and the question it answers is "how much do we know about this
 * client". Folding six address parts into it would answer a different
 * question badly: an operator who typed a complete address into the free-text
 * `address` box would read "1 of 11 captured" and conclude we are missing ten
 * things about a client we hold a full postal address for. These six are one
 * fact — the address — written in the parts an envelope needs, and they are
 * counted as their own group for exactly that reason.
 *
 * The two lists are asserted DISJOINT in tests/sends/fields.test.ts, and
 * their union plus `email` is asserted to be every key of RecipientInput — so
 * a seventh field cannot arrive in neither group and go uncounted by both.
 */
export const STRUCTURED_ADDRESS_FIELDS = [
  "addressLine1",
  "addressLine2",
  "city",
  "state",
  "postalCode",
  "country",
  // `as const satisfies` — the same idiom as REQUIRED_LETTER_ADDRESS_FIELDS
  // in src/lib/snailmail/letterPayload.ts — so readers like the Snail Mail
  // inline address editor (SHA-6073) can index StructuredAddress-shaped
  // objects with these keys: the element type is the six literals, not the
  // whole `keyof RecipientInput`.
] as const satisfies readonly (keyof RecipientInput)[];

export const EMPTY_RECIPIENT_INPUT: RecipientInput = {
  email: "",
  fullName: "",
  companyName: "",
  legalName: "",
  address: "",
  phone: "",
  addressLine1: "",
  addressLine2: "",
  city: "",
  state: "",
  postalCode: "",
  country: "",
};

/** Field length caps. A contract merges these, so an absurd value is a
 *  document defect, not just a wide table cell. */
const MAX_LENGTH: Record<keyof RecipientInput, number> = {
  email: 320, // RFC 3696 practical maximum
  fullName: 200,
  companyName: 200,
  legalName: 200,
  address: 500,
  phone: 60,
  // Sized for what a printed envelope actually holds rather than for the
  // 500-character free-text box: these go to a print vendor one line at a
  // time, and a 500-character "city" is a defect worth clamping early.
  addressLine1: 200,
  addressLine2: 200,
  city: 100,
  state: 100,
  postalCode: 20,
  // NOT 2, even though the target is an ISO 3166-1 alpha-2 code. A cap of 2
  // would silently turn a typed "Canada" into "Ca" — a wrong country code
  // printed on an envelope, invented by a truncation nobody saw. So the typed
  // value is kept whole and GH #54's pre-flight refuses an invalid country as
  // a named skip reason, which is a thing an operator can fix.
  country: 60,
};

/**
 * Fields canonicalised beyond a trim, and what to.
 *
 * `country` is upper-cased because the value is an alpha-2 code that gets
 * PRINTED and handed to a print vendor whose field is documented as one: a
 * stored "us" and a stored "US" are the same answer, and settling that at the
 * single intake point beats every reader downstream remembering to. A longer
 * typed value is left exactly as typed — see the cap above — so nothing is
 * mangled into a code it never was.
 */
function canonicalize(field: keyof RecipientInput, trimmed: string): string {
  return field === "country" ? trimmed.toUpperCase() : trimmed;
}

/**
 * Anything recipient-shaped: a posted form, or a Recipient row whose
 * optional columns are `null`. Both are normalized the same way, so a
 * caller never has to coalesce nulls before calling.
 */
export type RecipientInputLike = Partial<Record<keyof RecipientInput, string | null | undefined>>;

/** Trim every field, canonicalise the email, and clamp to the caps above. */
export function normalizeRecipientInput(raw: RecipientInputLike): RecipientInput {
  const out = { ...EMPTY_RECIPIENT_INPUT };
  for (const field of Object.keys(EMPTY_RECIPIENT_INPUT) as (keyof RecipientInput)[]) {
    const value = typeof raw[field] === "string" ? raw[field] : "";
    const trimmed = field === "email" ? normalizeEmail(value) : canonicalize(field, value.trim());
    out[field] = trimmed.slice(0, MAX_LENGTH[field]);
  }
  return out;
}

export type RecipientValidation =
  | { ok: true; input: RecipientInput }
  | { ok: false; field: keyof RecipientInput; error: string };

/**
 * Validate a normalized input. Only the email can fail — that is the whole
 * point of the one-field bar. Returns the normalized input on success so a
 * caller never has to remember to normalize first.
 */
export function validateRecipientInput(raw: RecipientInputLike): RecipientValidation {
  const input = normalizeRecipientInput(raw);
  if (input.email === "") {
    return { ok: false, field: "email", error: "An email address is required to send an MSA." };
  }
  if (!isEmailShape(input.email)) {
    return { ok: false, field: "email", error: `"${input.email}" is not a valid email address.` };
  }
  return { ok: true, input };
}

/** Optional fields the operator actually filled in — for the "we captured N
 *  of 5 extra details" line on the send screens. Counts the five contact and
 *  company details ONLY; the address sub-group has its own helper below, so
 *  that line keeps meaning what it says. */
export function filledOptionalFields(input: RecipientInput): (keyof RecipientInput)[] {
  return OPTIONAL_RECIPIENT_FIELDS.filter((f) => input[f] !== "");
}

/** The structured address parts captured, in envelope order (SHA-5899). */
export function filledAddressFields(input: RecipientInput): (keyof RecipientInput)[] {
  return STRUCTURED_ADDRESS_FIELDS.filter((f) => input[f] !== "");
}
