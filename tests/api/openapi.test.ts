// SHA-2960: the published OpenAPI document — structural validity, every
// $ref resolvable, and the paths table pinned to the route files on disk in
// BOTH directions, so neither the spec nor the routes can drift alone.

import "../email/setup";

import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { buildOpenApiDocument } from "../../src/lib/api/openapi";
import {
  ContactCreateSchema,
  DocumentCreateSchema,
  IDEMPOTENCY_KEY_MAX_LENGTH,
} from "../../src/lib/api/schemas";
import { DOCUMENT_KIND_MAX_LENGTH, resolveDocumentKind } from "../../src/lib/legal/authoringRules";
import {
  serializeContact,
  serializeDocument,
  serializeSend,
} from "../../src/lib/api/serializers";
import { SEND_FILTERS, SEND_FILTER_PARAM_SPECS } from "../../src/lib/sends/filters";
import { BULK_SKIP_CODE_NAME } from "../../src/lib/sends/selection";
import { BULK_SKIP_CODES } from "../../src/lib/sends/selectionForm";
import { SEND_ORIGINS } from "../../src/lib/sends/origin";

const doc = buildOpenApiDocument("https://msa.example.com") as {
  openapi: string;
  servers: { url: string }[];
  paths: Record<string, Record<string, { security?: unknown[]; responses?: Record<string, unknown> }>>;
  components: { schemas: Record<string, unknown> };
};

test("document basics: version, server, JSON round-trip", () => {
  assert.equal(doc.openapi, "3.1.0");
  assert.equal(doc.servers[0].url, "https://msa.example.com/api/v1");
  // Whatever we serve must survive serialization losslessly.
  assert.deepEqual(JSON.parse(JSON.stringify(doc)), doc);
});

test("every $ref in the document resolves to a component schema", () => {
  const names = new Set(Object.keys(doc.components.schemas));
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (node && typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (key === "$ref") {
          assert.equal(typeof value, "string");
          const m = /^#\/components\/schemas\/(.+)$/.exec(value as string);
          assert.ok(m, `unexpected $ref target ${String(value)}`);
          assert.ok(names.has(m![1]), `$ref to missing schema ${m![1]}`);
        } else {
          walk(value);
        }
      }
    }
  };
  walk(doc);
});

test("every operation requires the API key and documents its error envelope", () => {
  for (const [p, ops] of Object.entries(doc.paths)) {
    for (const [method, op] of Object.entries(ops)) {
      assert.ok(op.security?.length, `${method.toUpperCase()} ${p} must declare security`);
      assert.ok(op.responses?.["401"], `${method.toUpperCase()} ${p} must document 401`);
      assert.ok(op.responses?.["429"], `${method.toUpperCase()} ${p} must document 429`);
      const success = Object.keys(op.responses ?? {}).some((s) => s.startsWith("2"));
      assert.ok(success, `${method.toUpperCase()} ${p} must document a success response`);
    }
  }
});

test("spec paths and route files pin each other, both directions", () => {
  const apiRoot = path.join(process.cwd(), "src/app/api/v1");

  // Spec path -> the route file Next would serve it from.
  const routeFileFor = (specPath: string) =>
    path.join(apiRoot, ...specPath.replace(/^\//, "").split("/").map((seg) => {
      const m = /^\{(.+)\}$/.exec(seg);
      return m ? `[${m[1]}]` : seg;
    }), "route.ts");

  // The paths walked here are derived from this repo's own spec constants,
  // not from input — the suppressions below are the embedRoutes.test.ts
  // precedent for test code reading its own tree.
  for (const [specPath, ops] of Object.entries(doc.paths)) {
    const file = routeFileFor(specPath);
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    assert.ok(existsSync(file), `spec path ${specPath} has no route file at ${file}`);
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    const source = readFileSync(file, "utf8");
    for (const method of Object.keys(ops)) {
      assert.ok(
        source.includes(`export const ${method.toUpperCase()}`),
        `${file} does not export ${method.toUpperCase()} but the spec documents it`,
      );
    }
  }

  // Route file -> a spec entry (openapi.json itself is the one exemption).
  const walkRoutes = (dir: string): string[] => {
    const out: string[] = [];
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      // eslint-disable-next-line security/detect-non-literal-fs-filename
      if (statSync(full).isDirectory()) out.push(...walkRoutes(full));
      else if (entry === "route.ts") out.push(full);
    }
    return out;
  };
  const specFiles = new Set(Object.keys(doc.paths).map(routeFileFor));
  for (const file of walkRoutes(apiRoot)) {
    if (file.includes("openapi.json")) continue;
    assert.ok(specFiles.has(file), `route file ${file} is not documented in the OpenAPI spec`);
  }
});

test("the published `kind` description is the rule createDocument actually applies", () => {
  // SHA-5946 / GH #48 §10. `kind` stays a free-form string in the schema
  // because normalization belongs to createDocument, which the form and this
  // endpoint share. That makes the DESCRIPTION the only place an integrator
  // learns what will be stored — so it is pinned to the behaviour in both
  // directions: every claim the sentence makes is asserted against
  // resolveDocumentKind, and a rule that changed without the sentence
  // changing reds here.
  const described = (
    doc.components.schemas.DocumentCreate as {
      properties: { kind: { description: string; maxLength?: number } };
    }
  ).properties.kind;

  // 1. The kebab normalization, by its own example.
  assert.match(described.description, /lowercase-kebab/);
  assert.match(described.description, /"Statement of Work" is stored as "statement-of-work"/);
  const typed = resolveDocumentKind("Statement of Work");
  assert.equal(typed.ok && typed.kind, "statement-of-work");

  // 2. The 40-character limit, described as what the ENDPOINT actually does.
  //
  // This is the one place the two surfaces differ, so the sentence has to be
  // exact: the schema caps the field at 40, which means a longer typed name
  // is REFUSED by validation before createDocument's normalizer ever sees
  // it — not truncated, which is what the form does with its 200-character
  // box. A description promising "capped at 40" would send an integrator
  // looking for a truncated kind that never arrives.
  assert.match(described.description, /At most 40 characters/);
  assert.match(described.description, /refused here rather than truncated/);
  assert.equal(described.maxLength, DOCUMENT_KIND_MAX_LENGTH);
  assert.equal(DOCUMENT_KIND_MAX_LENGTH, 40);
  assert.equal(DocumentCreateSchema.safeParse({ slug: "x", title: "X", kind: "a".repeat(41) }).success, false);
  assert.equal(DocumentCreateSchema.safeParse({ slug: "x", title: "X", kind: "a".repeat(40) }).success, true);
  // The normalizer still caps, for the form's longer box.
  const long = resolveDocumentKind("A".repeat(60) + " Agreement");
  assert.ok(long.ok && long.kind.length <= DOCUMENT_KIND_MAX_LENGTH);

  // 3. The known-kind collision, by its own example.
  assert.match(described.description, /"Master Service Agreement" → "msa"/);
  const aliased = resolveDocumentKind("Master Service Agreement");
  assert.equal(aliased.ok && aliased.kind, "msa");

  // 4. `other` is refused — the acceptance line, promised to API callers.
  assert.match(described.description, /The literal "other" is rejected/);
  assert.equal(resolveDocumentKind("other").ok, false);

  // 5. And the documented default still holds for an omitted kind.
  assert.match(described.description, /default "msa"/);
  const omitted = resolveDocumentKind("");
  assert.equal(omitted.ok && omitted.kind, "msa");
});

test("the Document schema describes exactly what serializeDocument emits", () => {
  // SHA-5853 / GH #42. `retiredAt` was added to the serializer because an
  // integration could not otherwise tell a superseded MSA from the one in
  // force; the spec is what tells it the field exists. The two are hand-kept
  // in different files, so this pins them to each other in both directions:
  // a field emitted but undescribed is an undocumented contract, and a field
  // described but not emitted is a promise the install does not keep.
  const emitted = serializeDocument(
    { slug: "msa", title: "Master Service Agreement", kind: "msa", retiredAt: null },
    1,
  );
  const described = doc.components.schemas.Document as {
    properties: Record<string, unknown>;
  };
  assert.deepEqual(Object.keys(emitted).sort(), Object.keys(described.properties).sort());
  assert.ok("retiredAt" in emitted, "serializeDocument dropped retiredAt");

  // `versions` is the documented OPTIONAL half, emitted only when the caller
  // asked for it, so it is absent above and present here.
  const withVersions = serializeDocument(
    { slug: "msa", title: "Master Service Agreement", kind: "msa", retiredAt: new Date(0) },
    1,
    [],
  );
  assert.equal(withVersions.retiredAt, "1970-01-01T00:00:00.000Z");
  assert.deepEqual(Object.keys(withVersions).filter((k) => !(k in emitted)), ["versions"]);
});

/**
 * A Recipient row with every column null but the two that cannot be
 * (SHA-5899). Shared by the Contact and Send pins below so one fixture
 * answers for both, and so a column added to `ContactRow` lands in one place.
 */
const CONTACT_ROW = {
  id: 2,
  email: "someone@example.test",
  fullName: null,
  companyName: null,
  legalName: null,
  address: null,
  phone: null,
  addressLine1: null,
  addressLine2: null,
  city: null,
  state: null,
  postalCode: null,
  country: null,
  createdAt: new Date(0),
};

test("the Contact schema describes exactly what serializeContact emits", () => {
  // SHA-5899 / GH #54. The structured address is ACCEPTED by POST /contacts
  // and POST /sends and RETURNED here, and the two halves are hand-kept in
  // different files (schemas.ts and serializers.ts) — so they are pinned to
  // each other in both directions, the same way Document and Send are below.
  // An emitted-but-undescribed field is an undocumented contract, and a
  // described-but-unemitted one is a promise the install does not keep.
  const emitted = serializeContact(CONTACT_ROW);
  const described = doc.components.schemas.Contact as { properties: Record<string, unknown> };
  assert.deepEqual(Object.keys(emitted).sort(), Object.keys(described.properties).sort());

  // And the six are really there, by name: the deepEqual above would also
  // pass if BOTH sides had quietly dropped them.
  for (const field of ["addressLine1", "addressLine2", "city", "state", "postalCode", "country"]) {
    assert.ok(field in emitted, `serializeContact does not emit ${field}`);
    assert.ok(field in described.properties, `the Contact schema does not describe ${field}`);
  }

  // Null survives as null rather than becoming "": "not captured" is a real
  // answer for an address the operator never gave us, and the schema says so.
  assert.equal(emitted.city, null);
  assert.equal(serializeContact({ ...CONTACT_ROW, city: "Lincoln" }).city, "Lincoln");

  // The REQUEST side accepts the same names, so a caller does not have to
  // learn two vocabularies for one address.
  const request = doc.components.schemas.ContactCreate as {
    properties: Record<string, unknown>;
  };
  for (const field of ["addressLine1", "addressLine2", "city", "state", "postalCode", "country"]) {
    assert.ok(field in request.properties, `ContactCreate does not accept ${field}`);
  }

  // Add-only, asserted at the schema: email alone is still a valid create.
  assert.equal(ContactCreateSchema.safeParse({ email: "a@b.co" }).success, true);

  // And `country` is documented as never defaulted — the claim GH #54 makes
  // about not inventing a country to print on an envelope.
  const country = request.properties.country as { description?: string };
  assert.match(country.description ?? "", /NEVER defaulted/);
});

test("the Send schema describes exactly what serializeSend emits", () => {
  // SHA-5875 / GH #45. `superseded` was added to the serializer so an
  // integration can see that a send's link has been voided without inferring
  // it; the spec is what tells it the field exists. Same two-way pin as the
  // Document one above, and for the same reason — these are hand-kept in
  // different files.
  const row = {
    id: 1,
    token: "a".repeat(32),
    status: "sent",
    origin: null as string | null,
    createdAt: new Date(0),
    sentAt: null,
    acceptedAt: null,
    recipient: CONTACT_ROW,
    documentVersion: {
      version: 1,
      document: { slug: "msa", title: "Master Service Agreement", retiredAt: null },
    },
    acceptance: null,
  };
  const emitted = serializeSend(row, "https://msa.example.com");
  const described = doc.components.schemas.Send as { properties: Record<string, unknown> };
  assert.deepEqual(Object.keys(emitted).sort(), Object.keys(described.properties).sort());

  // And the field tracks the document, in BOTH polarities — a pin that only
  // ever saw `false` would pass against a serializer that hard-coded it.
  assert.equal(emitted.superseded, false);
  assert.equal(
    serializeSend(
      { ...row, documentVersion: { ...row.documentVersion, document: { ...row.documentVersion.document, retiredAt: new Date(0) } } },
      "https://msa.example.com",
    ).superseded,
    true,
  );

  // SHA-5893 / GH #50: `origin` the same way. NULL has to survive the
  // serializer as null rather than being coerced to a default — "we did not
  // record which door created this send" is a real third answer, and the
  // schema promises it is nullable.
  assert.equal(emitted.origin, null);
  assert.equal(serializeSend({ ...row, origin: "api" }, "https://msa.example.com").origin, "api");
  assert.equal(
    serializeSend({ ...row, origin: "operator" }, "https://msa.example.com").origin,
    "operator",
  );
  const originSchema = described.properties.origin as { anyOf?: { enum?: string[] }[]; enum?: string[] };
  // The published enum is the vocabulary the two creators write, not a
  // hand-copied pair of strings. z.enum().nullable() renders as an anyOf of
  // the enum and a null type, so read whichever branch carries the values.
  const publishedValues = originSchema.enum ?? originSchema.anyOf?.find((b) => b.enum)?.enum ?? [];
  assert.deepEqual([...publishedValues].sort(), [...SEND_ORIGINS].sort());

  // SendCreated is Send plus `delivery`, so the same pin covers it.
  const createdProps = (doc.components.schemas.SendCreated as { properties: Record<string, unknown> })
    .properties;
  assert.deepEqual(
    Object.keys(createdProps).filter((k) => !(k in emitted)),
    ["delivery"],
  );
});

test("GET /sends publishes every send filter, and only in polarities that exist", () => {
  // SHA-5893 / GH #50. The operator chips and this endpoint answer the same
  // questions from one predicate table, so the spec is GENERATED from that
  // table. What this pins is the two ways that can still go wrong: a filter
  // the screen offers and the API never documents, and a documented
  // polarity the route would refuse at runtime.
  const params =
    (doc.paths["/sends"].get as { parameters?: { name: string; schema?: { enum?: string[] } }[] })
      .parameters ?? [];

  for (const spec of SEND_FILTER_PARAM_SPECS) {
    const published = params.find((p) => p.name === spec.name);
    assert.ok(published, `GET /sends does not document the ${spec.name} filter`);
    assert.deepEqual(
      published!.schema?.enum,
      [...spec.values],
      `${spec.name} publishes values the route does not answer`,
    );
    assert.ok(spec.values.length > 0, `${spec.name} documents no usable value`);
  }

  // Every chip on the screen is reachable over the API — the parity half of
  // section 5. A filter present in SEND_FILTERS but in no param's
  // description is one an operator can click and an integration cannot ask
  // for, which is the drift this lane exists to prevent.
  const descriptions = SEND_FILTER_PARAM_SPECS.map((s) => s.description).join(" ");
  for (const filter of SEND_FILTERS) {
    assert.ok(
      descriptions.includes(`"${filter.label}"`),
      `the "${filter.label}" filter is not reachable through any documented query parameter`,
    );
  }
});

test("POST /sends/{id}/deliver publishes the same delivery object POST /sends does", () => {
  // SHA-5959 / GH #51 §3: "it returns the same `delivery` object POST
  // /api/v1/sends returns — same shape, not a new one." The two schemas are
  // hand-kept in the same file but as separate extends, so this pins them to
  // each other: `SendDelivered` must be `SendCreated` plus exactly `skipped`.
  const created = doc.components.schemas.SendCreated as { properties: Record<string, unknown> };
  const delivered = doc.components.schemas.SendDelivered as {
    properties: Record<string, unknown>;
  };
  assert.deepEqual(
    Object.keys(delivered.properties).filter((k) => !(k in created.properties)),
    ["skipped"],
    "SendDelivered answers with fields SendCreated does not",
  );
  assert.deepEqual(
    Object.keys(created.properties).filter((k) => !(k in delivered.properties)),
    [],
    "SendDelivered dropped a field SendCreated promises",
  );
  assert.deepEqual(created.properties.delivery, delivered.properties.delivery);

  // And the endpoint is documented as idempotent, which is what #51 asks for
  // ("idempotent in the same way the other creates are").
  const params =
    (doc.paths["/sends/{id}/deliver"].post as { parameters?: { name: string }[] }).parameters ?? [];
  assert.ok(
    params.some((p) => p.name === "Idempotency-Key"),
    "POST /sends/{id}/deliver does not document Idempotency-Key",
  );
});

test("the published skip codes are the eligibility rules' own codes", () => {
  // SHA-5959. `POST /sends/{id}/deliver` hands `BulkSkipReason` straight out
  // of src/lib/sends/sendNow.ts, so the published enum is GENERATED from
  // `BULK_SKIP_CODES` rather than copied. What this pins is the drift that
  // generation does not prevent on its own: a code the rules can answer with
  // and the spec does not list would reach an integration undocumented, and a
  // listed code no rule produces is a promise nothing keeps.
  const skip = doc.components.schemas.SendSkip as {
    properties: { code: { enum?: string[] }; label: object; title: object };
  };
  assert.deepEqual([...(skip.properties.code.enum ?? [])].sort(), [...BULK_SKIP_CODES].sort());
  // Every code has an operator-facing name, which is the exhaustive Record
  // the screens render from — so the two vocabularies are the same size.
  assert.deepEqual(Object.keys(BULK_SKIP_CODE_NAME).sort(), [...BULK_SKIP_CODES].sort());
  // The published object is the same three fields the UI gets.
  assert.deepEqual(Object.keys(skip.properties).sort(), ["code", "label", "title"]);
});

test("the published Idempotency-Key maxLength is the enforced limit, not a copy", () => {
  const params = (doc.paths["/sends"].post as { parameters?: { name: string; schema?: { maxLength?: number } }[] }).parameters ?? [];
  const header = params.find((p) => p.name === "Idempotency-Key");
  assert.ok(header, "POST /sends documents the Idempotency-Key header");
  assert.equal(header!.schema?.maxLength, IDEMPOTENCY_KEY_MAX_LENGTH);
});
