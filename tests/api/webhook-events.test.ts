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

test("the OpenAPI security prose lists the reminder event for subscribers to find", () => {
  const doc = buildOpenApiDocument("https://msa.example.test") as {
    info: { description?: string };
  };
  // The description is built from WEBHOOK_EVENT_TYPES, so this asserts the
  // list actually reaches the published prose rather than only the enum.
  assert.match(doc.info.description ?? "", /send\.reminder_sent/);
});
