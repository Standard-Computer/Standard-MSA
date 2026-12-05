// The {{token}} catalog (SHA-5946 / GH #48 Part A).
//
// The acceptance line this file exists for: "the test fails if a token is
// added to variables.ts / merge.ts without a catalog entry". A help panel
// that lists a contract's variables is only worth having if it cannot fall
// behind the code that renders them, so the pin is held in BOTH directions
// and the derivations are asserted against the renderer's real behaviour
// rather than against a second copy of the list.

import { test } from "node:test";
import assert from "node:assert/strict";

import {
  TOKEN_CATALOG,
  TOKEN_GROUP_LABELS,
  TOKEN_GROUP_ORDER,
  TOKEN_RESOLUTION_ORDER,
  allDerivedTokenNames,
  catalogTokenNames,
  derivedTokenNames,
  mspTokensFilledBy,
  notCapturedTokenNames,
  tokenResolutionState,
  tokenEntry,
  tokensInGroup,
  tokensUsedIn,
} from "../../src/lib/legal/tokenCatalog";
import { STARTER_TEMPLATES } from "../../src/lib/legal/templates";
import {
  GENERIC_PUBLIC,
  MSP_TOKEN_RESOLVERS,
  renderLegalBody,
  type MspValues,
} from "../../src/lib/legal/variables";
import { recipientMergeVars } from "../../src/lib/sends/merge";

const IDENTITY: MspValues = {
  mspName: "Northwind IT",
  mspLegalName: "Northwind IT LLC",
  mspAddress: "100 Harbor Street",
  mspOwnerName: "Dana Reyes",
  mspEmail: "ops@northwind.invalid",
  mspPhone: "+1 402 555 0100",
  mspSupportEmail: "support@northwind.invalid",
  mspSupportHours: "Mon–Fri 8am–6pm CT",
  mspLegalUrl: "https://northwind.invalid/legal",
  mspWebsite: "https://northwind.invalid",
  venue: "the State of Nebraska",
};

// ── The completeness pin, both directions ───────────────────────────────────

test("every token the renderer or merge code knows has a catalog entry", () => {
  const described = new Set(catalogTokenNames());
  const missing = allDerivedTokenNames().filter((name) => !described.has(name));
  assert.deepEqual(
    missing,
    [],
    `these tokens are rendered but undescribed — add them to TOKEN_PROSE in ` +
      `src/lib/legal/tokenCatalog.ts: ${missing.join(", ")}`,
  );
});

test("every catalog entry is a token the renderer or merge code actually knows", () => {
  const derived = new Set(allDerivedTokenNames());
  const stale = catalogTokenNames().filter((name) => !derived.has(name));
  assert.deepEqual(
    stale,
    [],
    `these tokens are described but nothing renders them — remove them or ` +
      `add the source: ${stale.join(", ")}`,
  );
});

test("the catalog is non-trivial and every entry is complete", () => {
  // A pin between two empty sets passes. These are the floors that make the
  // two directions above mean something.
  assert.ok(TOKEN_CATALOG.length >= 40, `catalog has only ${TOKEN_CATALOG.length} entries`);
  assert.equal(TOKEN_CATALOG.length, catalogTokenNames().length);
  assert.equal(new Set(TOKEN_CATALOG.map((e) => e.name)).size, TOKEN_CATALOG.length);

  for (const entry of TOKEN_CATALOG) {
    for (const field of ["meaning", "source", "publicRendering", "sendRendering", "example"] as const) {
      assert.notEqual(entry[field].trim(), "", `${entry.name}.${field} is empty`);
    }
    // Written as a token in a body, which is what the panel shows and copies.
    assert.match(entry.name, /^[a-z0-9_]+$/, `${entry.name} is not a legal token name`);
    assert.ok(TOKEN_GROUP_ORDER.includes(entry.group), `${entry.name} has an unlisted group`);
    // Only an MSP token has a screen that sets it.
    assert.equal(
      entry.settingsHref,
      entry.group === "msp" ? "/settings/identity" : null,
      `${entry.name} links the wrong settings screen`,
    );
  }

  // Every group is populated and labelled — an empty group renders as a
  // heading with nothing under it.
  for (const group of TOKEN_GROUP_ORDER) {
    assert.ok(tokensInGroup(group).length > 0, `group ${group} is empty`);
    assert.notEqual(TOKEN_GROUP_LABELS[group]?.trim(), "", `group ${group} has no label`);
  }
  assert.equal(
    TOKEN_CATALOG.length,
    TOKEN_GROUP_ORDER.reduce((n, g) => n + tokensInGroup(g).length, 0),
    "some entry is in no rendered group",
  );
});

// ── The derivations are the code's own answers, not a copy ──────────────────

test("the MSP group is exactly the resolver table's keys", () => {
  assert.deepEqual(
    tokensInGroup("msp").map((e) => e.name),
    Object.keys(MSP_TOKEN_RESOLVERS),
  );
  // Derived, not typed: it moves on its own when a resolver is added.
  assert.ok(Object.keys(MSP_TOKEN_RESOLVERS).length >= 11);
});

test("the recipient-fillable names are the ones recipientMergeVars really produces", () => {
  // The probe in the catalog has to agree with the merge code's fallback
  // chains. Measured here with a different fake, so a probe that only
  // happened to work for one recipient shape would show up.
  const produced = Object.keys(
    recipientMergeVars({
      email: "someone@example.invalid",
      fullName: "Someone Else",
      companyName: "Other Co",
      legalName: "Other Co Inc",
      address: "9 Other Road",
      phone: "+1 555 0000",
      // SHA-5899 / GH #54: different fakes from the catalog's own probe, for
      // the reason this test exists — a probe that only happened to work for
      // one recipient shape has to show up here.
      addressLine1: "9 Other Road",
      addressLine2: "",
      city: "Othertown",
      state: "OT",
      postalCode: "99999",
      country: "XX",
    }),
  );
  assert.deepEqual(derivedTokenNames().recipient.sort(), produced.sort());
});

test("not-captured-yet is computed from the sources, and is exactly GH #48's set", () => {
  // SHA-5899 / GH #54 Part A removed three names from this list by CAPTURING
  // them: `client_city`, `client_state` and `client_zip` now come off the
  // recipient's structured address. That is the flip the comment below
  // promised would need no catalog edit, and the proof it happened is that
  // these three are gone from here rather than still listed as unfillable.
  assert.deepEqual(notCapturedTokenNames().sort(), [
    "client_dba",
    "quote_number",
    "signer_email",
    "signer_title",
  ]);
  // Stated the other way so the deletion above cannot be read as a trim: the
  // three are fillable now, and a regression that stopped filling them would
  // put them back in the computed list and red this.
  for (const name of ["client_city", "client_state", "client_zip"]) {
    assert.equal(
      notCapturedTokenNames().includes(name),
      false,
      `${name} is captured since SHA-5899 and must not read as "not captured yet"`,
    );
    assert.equal(tokenEntry(name)?.status, "available");
    assert.doesNotMatch(
      tokenEntry(name)?.source ?? "",
      /not captured/,
      `${name}'s authored source prose still says it is not captured`,
    );
  }

  // And it is COMPUTED: each one is a token the public surface has wording
  // for that no MSP resolver, no recipient merge and no acceptance merge can
  // fill. That is the property, stated independently of the list above, so
  // the capture lane landing flips this panel with no edit to the catalog.
  const derived = derivedTokenNames();
  const fillable = new Set([...derived.msp, ...derived.recipient, ...derived.acceptance]);
  assert.deepEqual(
    Object.keys(GENERIC_PUBLIC).filter((name) => !fillable.has(name)).sort(),
    notCapturedTokenNames().sort(),
  );

  // Each one still renders as readable prose publicly rather than a blank —
  // the honest claim the panel makes about them.
  for (const name of notCapturedTokenNames()) {
    const entry = tokenEntry(name);
    assert.ok(entry, `${name} has no entry`);
    assert.equal(entry!.publicRendering, GENERIC_PUBLIC[name]);
    assert.ok(
      entry!.sendRendering.startsWith(GENERIC_PUBLIC[name]),
      `${name} must say a send still prints the generic wording`,
    );
    assert.doesNotMatch(entry!.publicRendering, /\[unset:/, `${name} must not read as a blank`);
  }

  // The available half must not be empty either, or the computation above
  // could pass by calling everything uncaptured.
  assert.ok(TOKEN_CATALOG.filter((e) => e.status === "available").length >= 30);
});

test("a client token's public wording is quoted from GENERIC_PUBLIC, not retyped", () => {
  for (const entry of TOKEN_CATALOG) {
    if (!Object.hasOwn(GENERIC_PUBLIC, entry.name)) continue;
    assert.equal(
      entry.publicRendering,
      GENERIC_PUBLIC[entry.name],
      `${entry.name} quotes wording the public surface does not use`,
    );
  }
});

// ── The resolution order the panel prints is the renderer's ─────────────────

test("the printed resolution order is the one renderLegalBody implements", () => {
  // Measured, layer by layer, rather than read off a comment: each step
  // removes the winning layer and shows the next one taking over.
  const msp = renderLegalBody("{{msp_name}}", "filled", IDENTITY, { msp_name: "default" }, { msp_name: "recipient" });
  assert.equal(msp, "Northwind IT", "MSP identity must win outright");

  const recipient = renderLegalBody("{{client_name}}", "filled", IDENTITY, { client_name: "default" }, { client_name: "Harbor Dental" });
  assert.equal(recipient, "Harbor Dental", "a recipient value must beat a version default");

  const defaulted = renderLegalBody("{{client_name}}", "filled", IDENTITY, { client_name: "default" });
  assert.equal(defaulted, "default", "a version default must beat the generic wording");

  const generic = renderLegalBody("{{client_name}}", "filled", IDENTITY);
  assert.equal(generic, GENERIC_PUBLIC.client_name, "the generic wording must beat the blank");

  const unset = renderLegalBody("{{no_such_token}}", "filled", IDENTITY);
  assert.equal(unset, "[unset: no_such_token]", "the labelled blank is last");

  // Five layers measured, five sentences printed, in that order.
  assert.deepEqual(TOKEN_RESOLUTION_ORDER, [
    "your MSP identity",
    "the recipient (on a send only)",
    "this version's variable defaults",
    "the generic public wording",
    "a visible [unset: token] blank",
  ]);
});

test("the panel's promises about tokens hold in the renderer", () => {
  // Case-insensitive, as the panel says.
  assert.equal(renderLegalBody("{{MSP_Name}}", "public", IDENTITY), "Northwind IT");
  // An unknown token is visible, never silently dropped.
  assert.match(renderLegalBody("a {{mystery}} b", "public", IDENTITY), /\[unset: mystery\]/);
  // And a recipient value cannot reach the public surface.
  assert.equal(
    renderLegalBody("{{client_name}}", "public", IDENTITY, {}, { client_name: "Harbor Dental" }),
    GENERIC_PUBLIC.client_name,
  );
});

// ── The MSP refactor changed no behaviour ───────────────────────────────────

test("the MSP resolvers keep the fallbacks, and the deliberate absences", () => {
  const blank: MspValues = {
    mspName: "Northwind IT",
    mspLegalName: null,
    mspAddress: null,
    mspOwnerName: null,
    mspEmail: "ops@northwind.invalid",
    mspPhone: null,
    mspSupportEmail: null,
    mspSupportHours: null,
    mspLegalUrl: null,
    mspWebsite: null,
    venue: null,
  };
  // The one fallback that exists: the legal entity reads as the trading name.
  assert.equal(MSP_TOKEN_RESOLVERS.msp_legal_name(blank), "Northwind IT");
  // The two that must NOT exist. msp_support_email printing mspEmail would
  // put the liveness-alert inbox into an agreement; msp_phone printing an
  // email address would answer the wrong question. Both fall through to the
  // labelled blank instead.
  assert.equal(MSP_TOKEN_RESOLVERS.msp_support_email(blank), null);
  assert.equal(MSP_TOKEN_RESOLVERS.msp_phone(blank), null);
  assert.match(renderLegalBody("{{msp_phone}}", "public", blank), /\[unset: msp_phone\]/);
  assert.match(renderLegalBody("{{msp_support_email}}", "public", blank), /\[unset: msp_support_email\]/);
});

test("a token name that is an Object prototype key still renders as a blank", () => {
  // TOKEN_RE admits `constructor`, and the resolvers are now a table rather
  // than a switch. An unguarded lookup would find Object's own constructor
  // and render it into an agreement.
  assert.equal(renderLegalBody("{{constructor}}", "public", IDENTITY), "[unset: constructor]");
});

// ── Starter token usage (GH #48 §A4) ────────────────────────────────────────

test("tokensUsedIn reads a body the way the renderer does", () => {
  assert.deepEqual(tokensUsedIn("{{client_name}} and {{msp_name}}"), ["client_name", "msp_name"]);
  // Case-insensitive and deduplicated, matching renderLegalBody.
  assert.deepEqual(tokensUsedIn("{{Client_Name}} {{client_name}}"), ["client_name"]);
  // Whitespace inside the braces is allowed, exactly as TOKEN_RE allows it.
  assert.deepEqual(tokensUsedIn("{{  venue  }}"), ["venue"]);
  // Not a token: a single brace, or a name with illegal characters.
  assert.deepEqual(tokensUsedIn("{client_name} {{client-name}} {{}}"), []);
  assert.deepEqual(tokensUsedIn("no tokens here"), []);
});

test("every token every bundled starter uses is described in the catalog", () => {
  const described = new Set(catalogTokenNames());
  for (const template of STARTER_TEMPLATES) {
    const used = tokensUsedIn(template.bodyMarkdown);
    assert.ok(used.length > 0, `${template.slug}'s body uses no tokens at all — scan broken?`);
    const undescribed = used.filter((name) => !described.has(name));
    assert.deepEqual(
      undescribed,
      [],
      `${template.slug} uses tokens the New Document panel cannot explain: ${undescribed.join(", ")}`,
    );
  }
});

test("a starter's shipped defaults are tokens its own body actually uses", () => {
  // The other direction for the per-starter section: a default for a token
  // the body never mentions is dead weight an operator is asked to fill in.
  for (const template of STARTER_TEMPLATES) {
    const used = new Set(tokensUsedIn(template.bodyMarkdown));
    const unused = Object.keys(template.variables).filter((name) => !used.has(name));
    assert.deepEqual(
      unused,
      [],
      `${template.slug} ships defaults for tokens its body does not use: ${unused.join(", ")}`,
    );
  }
});

// ── The draft editor's per-token states (GH #48 §A5) ───────────────────────

test("mspTokensFilledBy asks the resolvers, including the one fallback", () => {
  assert.deepEqual(mspTokensFilledBy(IDENTITY).sort(), Object.keys(MSP_TOKEN_RESOLVERS).sort());

  // A bare install: only the trading name is set. msp_legal_name counts as
  // filled because its resolver falls back to it — which is why this is
  // asked of the resolvers rather than inferred from the fields.
  const bare: MspValues = {
    mspName: "Northwind IT",
    mspLegalName: null,
    mspAddress: null,
    mspOwnerName: null,
    mspEmail: null,
    mspPhone: null,
    mspSupportEmail: null,
    mspSupportHours: null,
    mspLegalUrl: null,
    mspWebsite: null,
    venue: null,
  };
  assert.deepEqual(mspTokensFilledBy(bare).sort(), ["msp_legal_name", "msp_name"]);
  // An empty trading name fills nothing — `|| null` in the resolver.
  assert.deepEqual(mspTokensFilledBy({ ...bare, mspName: "" }), []);
});

test("every reported token state is the layer the renderer really used", () => {
  // The property: for one body and one set of inputs, what the panel SAYS
  // about each token must match what renderLegalBody DID with it. Measured
  // by rendering the token on its own and comparing against each layer's
  // value, so a reordered check in tokenResolutionState reds here.
  const bare: MspValues = {
    mspName: "Northwind IT",
    mspLegalName: null,
    mspAddress: null,
    mspOwnerName: null,
    mspEmail: null,
    mspPhone: null,
    mspSupportEmail: null,
    mspSupportHours: null,
    mspLegalUrl: null,
    mspWebsite: null,
    venue: null,
  };
  const defaults = { cure_period_days: "30", msp_address: "A default address", blank_one: "  " };
  const body =
    "{{msp_name}} {{msp_address}} {{msp_support_email}} {{client_legal_name}} " +
    "{{accepted_date}} {{cure_period_days}} {{signer_title}} {{blank_one}} {{totally_unknown}}";
  const rendered = renderLegalBody(body, "public", bare, defaults);
  const unresolved = [...new Set([...rendered.matchAll(/\[unset: ([a-z0-9_]+)\]/g)].map((m) => m[1]))];
  const mspFilled = mspTokensFilledBy(bare);
  const context = { unresolved, mspFilled, defaults };

  for (const name of tokensUsedIn(body)) {
    const state = tokenResolutionState(name, context);
    const one = renderLegalBody(`{{${name}}}`, "public", bare, defaults);
    switch (state) {
      case "unset":
        assert.equal(one, `[unset: ${name}]`, `${name} reported unset but rendered "${one}"`);
        break;
      case "identity":
        assert.equal(
          one,
          MSP_TOKEN_RESOLVERS[name](bare),
          `${name} reported identity but did not render the identity value`,
        );
        break;
      case "default":
        assert.equal(
          one,
          defaults[name as keyof typeof defaults],
          `${name} reported default but did not render the default`,
        );
        break;
      case "generic":
        assert.equal(
          one,
          GENERIC_PUBLIC[name],
          `${name} reported generic but did not render the generic wording`,
        );
        break;
    }
  }

  // And the states are the ones an operator should see, named.
  assert.equal(tokenResolutionState("msp_name", context), "identity");
  // msp_address is blank in the identity AND has a default: the default wins,
  // because an MSP token is not automatically identity-filled.
  assert.equal(tokenResolutionState("msp_address", context), "default");
  assert.equal(tokenResolutionState("cure_period_days", context), "default");
  // A client/date token resolves, but NOT from the identity — reporting it
  // as identity-filled would send an operator to Settings for nothing.
  assert.equal(tokenResolutionState("client_legal_name", context), "generic");
  assert.equal(tokenResolutionState("accepted_date", context), "generic");
  assert.equal(tokenResolutionState("signer_title", context), "generic");
  // No value anywhere, and a whitespace-only default is not a value.
  assert.equal(tokenResolutionState("msp_support_email", context), "unset");
  assert.equal(tokenResolutionState("totally_unknown", context), "unset");
  assert.equal(tokenResolutionState("blank_one", context), "unset");

  // A filled MSP value beats a default for the SAME token — the renderer's
  // order, asserted in the polarity the previous case cannot reach.
  const withAddress = { ...bare, mspAddress: "100 Harbor Street" };
  assert.equal(
    tokenResolutionState("msp_address", {
      unresolved: [],
      mspFilled: mspTokensFilledBy(withAddress),
      defaults,
    }),
    "identity",
  );
  assert.equal(renderLegalBody("{{msp_address}}", "public", withAddress, defaults), "100 Harbor Street");

  // An Object prototype key is not a default.
  assert.equal(tokenResolutionState("constructor", { unresolved: ["constructor"], mspFilled, defaults }), "unset");
});
