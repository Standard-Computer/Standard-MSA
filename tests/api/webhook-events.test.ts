// The send-event vocabulary's mirrors (SHA-5898 / GH #52 Part A).
//
// `SEND_EVENT_TYPES` is copied into several places by hand: the webhook event
// list, the published OpenAPI document, and the Prisma schema comment (that
// last one is asserted in tests/sends/lifecycle.test.ts). Adding
// `reminder_sent` meant finding all of them, and the only way the NEXT event
// type does not get added to two of three is a test that walks the mirrors.

import "../email/setup";

import { test } from "node:test";
import assert from "node:assert/strict";

import { SEND_EVENT_TYPES } from "../../src/lib/sends/lifecycle";
import { WEBHOOK_EVENT_TYPES, isWebhookEventType } from "../../src/lib/api/webhooks";
import { SendEventSchema, WebhookCreateSchema } from "../../src/lib/api/schemas";
import { buildOpenApiDocument } from "../../src/lib/api/openapi";

test("every send event type has a `send.<type>` webhook, and every send.* has an event type", () => {
  // Both directions. One direction alone lets an event reach the trail with
  // no webhook to carry it (subscribers silently miss it), and the other lets
  // a subscription exist for something that can never fire.
  const expected = SEND_EVENT_TYPES.map((type) => `send.${type}`);
  const actual = WEBHOOK_EVENT_TYPES.filter((e) => e.startsWith("send."));
  assert.deepEqual([...actual].sort(), [...expected].sort());
  assert.ok(isWebhookEventType("send.reminder_sent"));
});

test("the non-send webhook events are exactly the ones we mean to have", () => {
  // A floor, so the test above cannot be satisfied by deleting entries: it
  // pins what is left over after the send.* mirror is accounted for.
  assert.deepEqual(
    WEBHOOK_EVENT_TYPES.filter((e) => !e.startsWith("send.")),
    ["document.published"],
  );
});

test("reminder_sent is in the SendEvent type enum the OpenAPI document publishes", () => {
  const doc = buildOpenApiDocument("https://msa.example.test") as {
    components: { schemas: Record<string, { properties?: { type?: { enum?: string[] } } }> };
  };
  const published = doc.components.schemas.SendEvent.properties?.type?.enum;
  assert.deepEqual([...(published ?? [])].sort(), [...SEND_EVENT_TYPES].sort());
  assert.ok(published?.includes("reminder_sent"));
  // The schema object itself agrees — it is what produced the enum above.
  assert.equal(SendEventSchema.shape.type.safeParse("reminder_sent").success, true);
  assert.equal(SendEventSchema.shape.type.safeParse("teleported").success, false);
});

test("a caller can subscribe to send.reminder_sent, and not to a type that does not exist", () => {
  assert.equal(
    WebhookCreateSchema.safeParse({
      url: "https://psa.example.test/hook",
      events: ["send.reminder_sent"],
    }).success,
    true,
  );
  assert.equal(
    WebhookCreateSchema.safeParse({
      url: "https://psa.example.test/hook",
      events: ["send.teleported"],
    }).success,
    false,
  );
});

// ── The letter events' mirrors (SHA-5899 / GH #54 § A2) ───────────────────
//
// The two-direction test at the top of this file already covers them by
// construction — that is the point of walking the mirrors rather than listing
// them. These are the by-name assertions for the specific pair, because a
// test that only ever checks a set equality passes just as happily when BOTH
// lists lost an entry.

test("letter_created and letter_status reach every mirror of the vocabulary", () => {
  const doc = buildOpenApiDocument("https://msa.example.test") as {
    info: { description?: string };
    components: { schemas: Record<string, { properties?: { type?: { enum?: string[] } } }> };
  };
  const published = doc.components.schemas.SendEvent.properties?.type?.enum ?? [];

  for (const type of ["letter_created", "letter_status"]) {
    // 1. the vocabulary itself
    assert.ok((SEND_EVENT_TYPES as readonly string[]).includes(type), `${type} is not a send event`);
    // 2. the webhook list
    assert.ok(isWebhookEventType(`send.${type}`), `send.${type} is not a webhook event`);
    // 3. the published OpenAPI enum
    assert.ok(published.includes(type), `${type} is not in the published SendEvent enum`);
    // 4. the schema that produced it
    assert.equal(SendEventSchema.shape.type.safeParse(type).success, true);
    // 5. and the prose a subscriber reads to find the event at all
    assert.ok(
      (doc.info.description ?? "").includes(`send.${type}`),
      `the published description does not mention send.${type}`,
    );
    // 6. subscribable for real
    assert.equal(
      WebhookCreateSchema.safeParse({
        url: "https://psa.example.test/hook",
        events: [`send.${type}`],
      }).success,
      true,
    );
  }
});

test("the published SendEvent prose says a letter event is not a delivery", () => {
  // GH #54 § 3's sharpest confusion, promised to integrators in the spec:
  // Stannp's "delivered" is an envelope at an address, and `delivered` on
  // this trail is this install's email reaching a mail server. A subscriber
  // folding the two records postal progress as email progress, in a column
  // that only moves forward.
  const doc = buildOpenApiDocument("https://msa.example.test") as {
    components: { schemas: Record<string, { properties?: { type?: { description?: string } } }> };
  };
  const described = doc.components.schemas.SendEvent.properties?.type?.description ?? "";
  assert.match(described, /letter_created/);
  assert.match(described, /letter_status/);
  assert.match(described, /NOT a `delivered`/);
  // And that a test run writes no event at all, which is the isolation rule
  // the whole test/live split rests on.
  assert.match(described, /test run writes\s+no event/);
});

test("the OpenAPI security prose lists the reminder event for subscribers to find", () => {
  const doc = buildOpenApiDocument("https://msa.example.test") as {
    info: { description?: string };
  };
  // The description is built from WEBHOOK_EVENT_TYPES, so this asserts the
  // list actually reaches the published prose rather than only the enum.
  assert.match(doc.info.description ?? "", /send\.reminder_sent/);
});
