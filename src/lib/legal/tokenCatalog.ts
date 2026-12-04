// The {{token}} catalog (SHA-5946 / GH #48 Part A). PURE.
//
// Sean: "I would like all variables used surfaced in the 'New Document'
// creation page so that users can know what the variables are and how to use
// them." This module is the single thing the authoring screens read in order
// to answer that, and it is deliberately NOT a hand-written list.
//
// WHY IT DERIVES ITS NAMES. Before this lane the vocabulary lived in four
// places — ./variables.ts's MSP resolvers and GENERIC_PUBLIC, and
// ../sends/merge.ts's recipient and acceptance merges — with nothing holding
// them together. A hand-copied fifth list on a help panel is the one that
// goes stale fastest, and a help panel that lies about a contract's
// variables is worse than no panel. So:
//
//   - the NAMES come from the code that renders them (`derivedTokenNames`),
//   - the PROSE (what a token means, where its value comes from) is authored
//     here, because no code knows it,
//   - and `status` / `group` / the renderings are COMPUTED from the same
//     sources, so nothing a later lane changes needs a second edit here.
//
// tests/legal/tokenCatalog.test.ts pins the two sets to each other in both
// directions: add a token to variables.ts or merge.ts without a catalog
// entry and the suite goes red, and so does an entry for a token the
// renderer does not know. That test is the reason this stays honest.
//
// No DB, no React, no `server-only`: a server component renders it and the
// unit tests import it under plain node.

import { acceptanceMergeVars, recipientMergeVars } from "../sends/merge";
import type { RecipientInput } from "../sends/fields";
import { STARTER_TEMPLATES } from "./templates";
import { GENERIC_PUBLIC, MSP_TOKEN_RESOLVERS, type MspValues } from "./variables";

export type TokenGroup = "msp" | "client" | "dates" | "template-defaults";

/**
 * `not-captured-yet` is a token the public surface has wording for and
 * NOTHING can currently fill — the recipient form does not capture it, so a
 * send prints the generic wording too. It is computed, never typed, so the
 * capture lane (#38) landing later flips this panel's wording with no edit
 * here.
 */
export type TokenStatus = "available" | "not-captured-yet";

export type TokenEntry = {
  /** The token name, written `{{name}}` in a body. */
  name: string;
  group: TokenGroup;
  /** What the token stands for, in plain English. */
  meaning: string;
  /** Where the value comes from, in the words of the screen that sets it. */
  source: string;
  /** What a reader of /legal or the embed sees. */
  publicRendering: string;
  /** What the recipient of a send sees. */
  sendRendering: string;
  example: string;
  status: TokenStatus;
  /** The screen that sets this value, when an operator can set one. */
  settingsHref: string | null;
};

export const TOKEN_GROUP_LABELS: Record<TokenGroup, string> = {
  msp: "Your MSP details",
  client: "Client and signer",
  dates: "Dates",
  "template-defaults": "Template defaults",
};

export const TOKEN_GROUP_ORDER: readonly TokenGroup[] = [
  "msp",
  "client",
  "dates",
  "template-defaults",
];

/**
 * The resolution order `renderLegalBody` documents and implements, as the
 * panel prints it. Kept here so the test can hold the sentence to the
 * renderer's own comment rather than to a copy in a .tsx file.
 */
export const TOKEN_RESOLUTION_ORDER: readonly string[] = [
  "your MSP identity",
  "the recipient (on a send only)",
  "this version's variable defaults",
  "the generic public wording",
  "a visible [unset: token] blank",
];

/**
 * A recipient with every field filled, used ONLY to ask
 * `recipientMergeVars` which token names it can produce.
 *
 * A probe rather than a copied list: the fallback chains in merge.ts mean
 * the answer is "which keys survive when nothing is blank", which only that
 * function knows. Obvious fakes — this never reaches a document.
 */
const PROBE_RECIPIENT: RecipientInput = {
  email: "probe@example.invalid",
  fullName: "Probe Person",
  companyName: "Probe Company",
  legalName: "Probe Company LLC",
  address: "1 Probe Way, Probeville",
  phone: "+1-555-0100",
  // SHA-5899 / GH #54: the structured address, filled here for the same
  // reason every other field is — the probe asks "which tokens CAN be
  // produced", so a blank would answer "none of the address ones".
  addressLine1: "1 Probe Way",
  addressLine2: "Probe Suite",
  city: "Probeville",
  state: "PB",
  postalCode: "00000",
  country: "ZZ",
};

/** A fixed date, so the acceptance-token probe is deterministic. */
const PROBE_ACCEPTED_AT = new Date("2026-01-02T03:04:05.000Z");

/** The token names each source of values can actually produce or render. */
export function derivedTokenNames(): {
  msp: string[];
  /** Names the public surface has generic wording for. */
  generic: string[];
  /** Names a send can fill from its recipient. */
  recipient: string[];
  /** Names acceptance fills. */
  acceptance: string[];
  /** Names the bundled starters ship defaults for. */
  templateDefaults: string[];
} {
  return {
    msp: Object.keys(MSP_TOKEN_RESOLVERS),
    generic: Object.keys(GENERIC_PUBLIC),
    recipient: Object.keys(recipientMergeVars(PROBE_RECIPIENT)),
    acceptance: Object.keys(acceptanceMergeVars(PROBE_ACCEPTED_AT)),
    templateDefaults: [
      ...new Set(STARTER_TEMPLATES.flatMap((template) => Object.keys(template.variables))),
    ],
  };
}

/** Every name the catalog must describe, in group order and deduplicated. */
export function allDerivedTokenNames(): string[] {
  const derived = derivedTokenNames();
  return [
    ...new Set([
      ...derived.msp,
      ...derived.acceptance,
      ...derived.generic,
      ...derived.recipient,
      ...derived.templateDefaults,
    ]),
  ];
}

/**
 * Which group a token belongs to, derived from which source knows it.
 *
 * Dates are tested before the generic table on purpose: `accepted_date` and
 * `effective_date` appear in BOTH (they have public wording and an
 * acceptance-time value), and they are dates.
 */
function groupFor(name: string, derived: ReturnType<typeof derivedTokenNames>): TokenGroup | null {
  if (derived.msp.includes(name)) return "msp";
  if (derived.acceptance.includes(name)) return "dates";
  if (derived.generic.includes(name) || derived.recipient.includes(name)) return "client";
  if (derived.templateDefaults.includes(name)) return "template-defaults";
  return null;
}

/** The starter default shipped for a token, if one is. */
function shippedDefault(name: string): string | null {
  for (const template of STARTER_TEMPLATES) {
    if (Object.hasOwn(template.variables, name)) {
      return template.variables[name];
    }
  }
  return null;
}

/** The generic public wording for a token, if the public surface has one. */
function genericWording(name: string): string | null {
  if (!Object.hasOwn(GENERIC_PUBLIC, name)) return null;
  return GENERIC_PUBLIC[name];
}

/**
 * The authored half: what a token means and where its value comes from.
 *
 * Keyed by token name. The completeness test holds these keys to
 * `allDerivedTokenNames()` in both directions, so this table cannot quietly
 * fall behind the renderer and cannot describe a token that does not exist.
 *
 * `filled` is what the token reads as once it HAS a value — one field
 * because for an MSP token the public page and a send print the same thing
 * (that is the structural fact of public mode: MSP values fill identically
 * in both), and for a client token it is what the send shows.
 */
const TOKEN_PROSE: Record<string, { meaning: string; source: string; filled: string }> = {
  // ── Your MSP details ──────────────────────────────────────────────────
  msp_name: {
    meaning: "Your trading name — what you call yourself to clients.",
    source: "Settings → Identity → MSP name",
    filled: "Northwind IT",
  },
  msp_legal_name: {
    meaning: "The legal entity that is a party to the agreement.",
    source: "Settings → Identity → Legal name (falls back to your MSP name if blank)",
    filled: "Northwind IT LLC",
  },
  msp_address: {
    meaning: "Your business address, for notices.",
    source: "Settings → Identity → Address",
    filled: "100 Harbor Street, Lincoln, NE 68508",
  },
  msp_owner_name: {
    meaning: "The person who signs for you.",
    source: "Settings → Identity → Owner name",
    filled: "Dana Reyes",
  },
  msp_email: {
    meaning:
      "Your notification inbox — where this install emails you. NOT the address to tell a client to write to; use msp_support_email for that.",
    source: "Settings → Identity → Email",
    filled: "ops@northwind.example",
  },
  msp_phone: {
    meaning: "Your phone number.",
    source: "Settings → Identity → Phone",
    filled: "+1 402 555 0100",
  },
  msp_support_email: {
    meaning: "The address an agreement tells a client to write to for support.",
    source: "Settings → Identity → Support email",
    filled: "support@northwind.example",
  },
  msp_support_hours: {
    meaning: "Your support hours, in your own words — include the timezone.",
    source: "Settings → Identity → Support hours",
    filled: "Mon–Fri 8am–6pm CT",
  },
  msp_legal_url: {
    meaning: "Where your agreements are published.",
    source: "Settings → Identity → Legal URL, or this install's own /legal if blank",
    filled: "https://northwind.example/legal",
  },
  msp_website: {
    meaning: "Your website.",
    source: "Settings → Identity → Website",
    filled: "https://northwind.example",
  },
  venue: {
    meaning: "The state or jurisdiction whose law governs, for the governing-law clause.",
    source: "Settings → Identity → Venue",
    filled: "the State of Nebraska",
  },

  // ── Client and signer ─────────────────────────────────────────────────
  client_name: {
    meaning: "What to call the client in the body.",
    source: "the recipient on a send (their contact name, company, or legal name)",
    filled: "Probe Company",
  },
  client_legal_name: {
    meaning: "The client's legal entity — the counterparty to the agreement.",
    source: "the recipient on a send (their legal name, else company name)",
    filled: "Harbor Dental LLC",
  },
  client_company: {
    meaning: "The client's company name.",
    source: "the recipient on a send",
    filled: "Harbor Dental",
  },
  client_address: {
    meaning: "The client's address, for notices.",
    source: "the recipient on a send (the Address box, else their postal address in parts)",
    filled: "22 Bay Road, Lincoln, NE 68502",
  },
  client_email: {
    meaning: "The client's email address.",
    source: "the recipient on a send",
    filled: "office@harbordental.example",
  },
  client_phone: {
    meaning: "The client's phone number.",
    source: "the recipient on a send",
    filled: "+1 402 555 0199",
  },
  client_dba: {
    meaning: "The client's trading name, when it differs from the legal entity.",
    source: "not captured yet — the recipient form has no field for it",
    filled: "Harbor Dental",
  },
  // SHA-5899 / GH #54 Part A is the lane that filled these three. They were
  // "not captured yet" for as long as a recipient's address was ONE free-text
  // box; the send form and the API now capture it in parts as well, so these
  // read from the structured columns. `status` flips on its own — it is
  // computed from what `recipientMergeVars` really emits — and what had to
  // change here is the one thing no code knows: where the value comes from.
  //
  // Never parsed back out of the free-text box: that is a guess, and GH #54
  // keeps it a proposal an operator confirms (src/lib/sends/address.ts).
  client_city: {
    meaning: "The city in the client's address.",
    source: "the recipient on a send (their postal address in parts)",
    filled: "Lincoln",
  },
  client_state: {
    meaning: "The state or province in the client's address.",
    source: "the recipient on a send (their postal address in parts)",
    filled: "NE",
  },
  client_zip: {
    meaning: "The postal code in the client's address.",
    source: "the recipient on a send (their postal address in parts)",
    filled: "68502",
  },
  signer_name: {
    meaning: "The person authorized to sign for the client.",
    source: "the recipient on a send (their contact name — a company is not a signatory)",
    filled: "Probe Person",
  },
  signer_title: {
    meaning: "The signer's job title.",
    source: "not captured yet — the recipient form has no field for it",
    filled: "Practice Manager",
  },
  signer_email: {
    meaning: "The signer's email address, when it differs from the client's.",
    source: "not captured yet — the recipient form captures one email",
    filled: "manager@harbordental.example",
  },
  quote_number: {
    meaning: "The quote or order form this agreement covers.",
    source: "not captured yet — this install does not hold quotes",
    filled: "Q-2026-0142",
  },

  // ── Dates ─────────────────────────────────────────────────────────────
  accepted_date: {
    meaning: "The date the client accepted.",
    source: "the acceptance itself — there is no value before one",
    filled: "2026-01-02",
  },
  effective_date: {
    meaning: "The date the agreement takes effect. This install uses the acceptance date.",
    source: "the acceptance itself — there is no value before one",
    filled: "2026-01-02",
  },

  // ── Template defaults ─────────────────────────────────────────────────
  // Numbers and amounts a starter ships an editable default for. They are
  // yours to change in the draft's Variable defaults box — they are examples,
  // not this install's terms.
  nonsolicit_liquidated_damages: {
    meaning: "Liquidated damages if the client hires one of your staff away.",
    source: "typed in this draft's Variable defaults box",
    filled: "$150,000.00",
  },
  vendor_cost_increase_multiplier: {
    meaning: "The multiplier applied when a third-party vendor raises its price.",
    source: "typed in this draft's Variable defaults box",
    filled: "1.3",
  },
  minimum_annual_increase_percent: {
    meaning: "The smallest annual price increase the agreement allows.",
    source: "typed in this draft's Variable defaults box",
    filled: "5",
  },
  maximum_annual_increase_percent: {
    meaning: "The largest annual price increase the agreement allows.",
    source: "typed in this draft's Variable defaults box",
    filled: "20",
  },
  early_termination_percent: {
    meaning: "The share of the remaining term payable if the client terminates early.",
    source: "typed in this draft's Variable defaults box",
    filled: "90",
  },
  facility_temperature_range_f: {
    meaning: "The temperature range, in Fahrenheit, the client's equipment room must stay within.",
    source: "typed in this draft's Variable defaults box",
    filled: "60-80",
  },
  facility_maximum_humidity_percent: {
    meaning: "The humidity ceiling for the client's equipment room.",
    source: "typed in this draft's Variable defaults box",
    filled: "75",
  },
  emergency_hourly_rate: {
    meaning: "The hourly rate for out-of-hours emergency work.",
    source: "typed in this draft's Variable defaults box",
    filled: "$180",
  },
  late_interest_percent: {
    meaning: "The annual interest rate on an overdue invoice.",
    source: "typed in this draft's Variable defaults box",
    filled: "10",
  },
  late_finance_charge_monthly_percent: {
    meaning: "The monthly finance charge on an overdue invoice.",
    source: "typed in this draft's Variable defaults box",
    filled: "1.5",
  },
  late_finance_charge_apr_percent: {
    meaning: "The same finance charge stated as an annual rate.",
    source: "typed in this draft's Variable defaults box",
    filled: "18",
  },
  service_quality_reduction_percent: {
    meaning:
      "How far service levels may fall before the client has a remedy, as a percentage.",
    source: "typed in this draft's Variable defaults box",
    filled: "20",
  },
  vendor_support_preapproval_threshold: {
    meaning: "The spend above which third-party vendor support needs the client's approval first.",
    source: "typed in this draft's Variable defaults box",
    filled: "$100",
  },
  client_insurance_minimum: {
    meaning: "The insurance cover the client must carry.",
    source: "typed in this draft's Variable defaults box",
    filled: "$1,000,000",
  },
  covered_person_liquidated_damages_percent: {
    meaning: "Liquidated damages for soliciting a covered person, as a percentage of their salary.",
    source: "typed in this draft's Variable defaults box",
    filled: "50",
  },
  change_of_control_voting_equity_percent: {
    meaning: "The share of voting equity whose transfer counts as a change of control.",
    source: "typed in this draft's Variable defaults box",
    filled: "50",
  },
  breach_notice_days: {
    meaning: "Days to notify the other party of a breach (BAA).",
    source: "typed in this draft's Variable defaults box",
    filled: "30",
  },
  cure_period_days: {
    meaning: "Days to cure a breach before the agreement can be terminated.",
    source: "typed in this draft's Variable defaults box",
    filled: "30",
  },
  terms_change_notice_days: {
    meaning: "Days' notice before a material change to website terms takes effect.",
    source: "typed in this draft's Variable defaults box",
    filled: "14",
  },
};

/** Build one entry: authored prose plus everything the code already knows. */
function entryFor(
  name: string,
  group: TokenGroup,
  prose: { meaning: string; source: string; filled: string },
  derived: ReturnType<typeof derivedTokenNames>,
): TokenEntry {
  const generic = genericWording(name);
  const fillable = derived.msp.includes(name)
    || derived.recipient.includes(name)
    || derived.acceptance.includes(name)
    || derived.templateDefaults.includes(name);
  const status: TokenStatus = fillable ? "available" : "not-captured-yet";
  return {
    name,
    group,
    meaning: prose.meaning,
    source: prose.source,
    // The public wording is READ from GENERIC_PUBLIC rather than copied, so
    // the panel quotes the words a reader actually sees.
    publicRendering:
      group === "msp"
        ? prose.filled
        : generic ?? shippedDefault(name) ?? `a visible [unset: ${name}] blank`,
    sendRendering:
      status === "not-captured-yet"
        ? // Honest about the gap (GH #48 §A2): a send prints the generic
          // wording too, because nothing fills these yet.
          `${generic ?? `[unset: ${name}]`} — still, until a send captures it`
        : group === "dates"
          ? `${prose.filled} once accepted; ${generic ?? "generic wording"} before that`
          : prose.filled,
    example: prose.filled,
    status,
    settingsHref: group === "msp" ? "/settings/identity" : null,
  };
}

/**
 * Every token, described. Built from the authored table so a stale entry is
 * visible to the completeness test; grouped and ordered for the panel.
 */
export const TOKEN_CATALOG: readonly TokenEntry[] = (() => {
  const derived = derivedTokenNames();
  const entries: TokenEntry[] = [];
  for (const [name, prose] of Object.entries(TOKEN_PROSE)) {
    const group = groupFor(name, derived);
    // A described token no source knows is a stale entry. It is KEPT, with
    // the group it was authored under unavailable, so the completeness test
    // reports it by name instead of it vanishing silently.
    if (group === null) continue;
    entries.push(entryFor(name, group, prose, derived));
  }
  return entries;
})();

/** The token names the catalog describes — the other half of the pin. */
export function catalogTokenNames(): string[] {
  return Object.keys(TOKEN_PROSE);
}

export function tokensInGroup(group: TokenGroup): TokenEntry[] {
  return TOKEN_CATALOG.filter((entry) => entry.group === group);
}

/** The tokens nothing can fill yet, computed. */
export function notCapturedTokenNames(): string[] {
  return TOKEN_CATALOG.filter((entry) => entry.status === "not-captured-yet").map((e) => e.name);
}

/**
 * The `{{token}}` names used in a body, deduplicated and lowercased.
 *
 * The same shape and case-insensitivity `renderLegalBody` uses — a body
 * writing `{{Client_Name}}` is writing `client_name` — so the "variables
 * used in this body" list on the draft editor cannot disagree with what the
 * renderer will resolve.
 */
export function tokensUsedIn(body: string): string[] {
  const used = new Set<string>();
  for (const match of body.matchAll(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi)) {
    used.add(match[1].toLowerCase());
  }
  return [...used].sort();
}

/** A catalog entry by name, or null for a token nothing describes. */
export function tokenEntry(name: string): TokenEntry | null {
  return TOKEN_CATALOG.find((entry) => entry.name === name.toLowerCase()) ?? null;
}

/**
 * The MSP tokens THIS install's identity actually fills.
 *
 * Asked of the resolvers rather than inferred from which fields look set, so
 * the answer includes msp_legal_name's fallback and excludes the tokens whose
 * resolvers deliberately have none. The draft editor needs this to say which
 * layer a token in the body is resolving from: being an MSP token is not the
 * same as being a FILLED MSP token, and an MSP token left blank in Settings
 * falls through to the version default like any other.
 */
export function mspTokensFilledBy(msp: MspValues): string[] {
  return Object.entries(MSP_TOKEN_RESOLVERS)
    .filter(([, resolve]) => {
      const value = resolve(msp);
      return typeof value === "string" && value !== "";
    })
    .map(([name]) => name);
}

/**
 * Which LAYER a token in a body is resolving from, named for an operator.
 *
 * Four answers, not three: "it resolved" is not the same as "it resolved
 * from your identity". {{client_legal_name}} and {{accepted_date}} resolve
 * perfectly well and have nothing to do with the identity screen — they read
 * as generic wording until a send fills them — so calling them
 * identity-filled would send an operator to Settings to fix what is not
 * broken.
 *
 * Here rather than in the panel component so it can be held to
 * `renderLegalBody`'s real output by a test
 * (tests/legal/tokenCatalog.test.ts). The checks are in the renderer's own
 * order, which is the property that test asserts.
 */
export type TokenResolutionState = "identity" | "default" | "generic" | "unset";

export function tokenResolutionState(
  name: string,
  context: {
    /** Tokens the render left as `[unset: …]`. */
    unresolved: readonly string[];
    /** MSP tokens this identity fills (`mspTokensFilledBy`). */
    mspFilled: readonly string[];
    /** This version's parsed variable defaults. */
    defaults: Readonly<Record<string, string>>;
  },
): TokenResolutionState {
  if (context.unresolved.includes(name)) return "unset";
  // An MSP value beats a version default, so a FILLED MSP token reports the
  // identity even when the defaults box also names it.
  if (context.mspFilled.includes(name)) return "identity";
  const fromDefaults = Object.hasOwn(context.defaults, name)
    ? context.defaults[name]
    : undefined;
  if (typeof fromDefaults === "string" && fromDefaults.trim() !== "") return "default";
  return "generic";
}
