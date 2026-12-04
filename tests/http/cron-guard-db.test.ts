// The ONE CRON_SECRET guard, asserted through all FOUR routes
// (SHA-5898 / GH #52 § 3).
//
// #52 asks for the extraction by name, and the reason it is worth a test
// file rather than trusting the refactor is that the three copies it
// replaced HAD ALREADY DRIFTED: `/api/cron/email` and `/api/cron/webhooks`
// answered 503 for an unset secret and compared in constant time, while
// `/api/cron/liveness` answered 401 and compared with `===`. A guard that
// gives two different answers to the same operator mistake is not one guard.
//
// So this is a MATRIX OVER THE ROUTES, not a test of the helper: the helper
// being right proves nothing about a route that forgot to call it, and the
// fourth route this lane adds is exactly the place that mistake would have
// been made. Every case below is asserted for every route, by name.
//
// Real route handlers against a real database, because three of the four do
// database work the moment they are authorised — a mocked guard would not
// catch a route that authorises and then throws.

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5987-cron-guard-"));
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.test";
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const SECRET = "not-a-real-cron-secret-0000000000";

let prisma: typeof import("../../src/lib/db").prisma;
/** Every /api/cron/* route, by the path an operator points cron at. */
let routes: { path: string; GET: (req: Request) => Promise<Response> }[] = [];

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  const email = await import("../../src/app/api/cron/email/route");
  const webhooks = await import("../../src/app/api/cron/webhooks/route");
  const reminders = await import("../../src/app/api/cron/reminders/route");
  const liveness = await import("../../src/app/api/cron/liveness/route");
  routes = [
    { path: "/api/cron/email", GET: email.GET },
    { path: "/api/cron/webhooks", GET: webhooks.GET },
    { path: "/api/cron/reminders", GET: reminders.GET },
    // `NextRequest` is a `Request`; the guard reads `req.url` rather than
    // `nextUrl` precisely so it does not care which.
    { path: "/api/cron/liveness", GET: liveness.GET as unknown as (req: Request) => Promise<Response> },
  ];
  assert.equal(routes.length, 4, "#52 names four routes; add the fifth here too");
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

const get = (path: string, headers: Record<string, string> = {}, query = "") =>
  new Request(`https://msa.example.test${path}${query}`, { headers });

test("with NO CRON_SECRET, every route answers 503 — the endpoints are switched off", async () => {
  delete process.env.CRON_SECRET;
  for (const route of routes) {
    const res = await route.GET(get(route.path, { authorization: `Bearer ${SECRET}` }));
    assert.equal(res.status, 503, `${route.path} must answer 503`);
    assert.deepEqual(await res.json(), {
      error: "CRON_SECRET is not set; cron routes are disabled.",
    }, `${route.path} must give the same body`);
  }
});

test("with a WRONG token, every route answers 401", async () => {
  process.env.CRON_SECRET = SECRET;
  // Same length as the real one and one byte different: the length check in
  // front of `timingSafeEqual` must not be what rejects this.
  const nearMiss = `${SECRET.slice(0, -1)}1`;
  assert.equal(nearMiss.length, SECRET.length);
  assert.notEqual(nearMiss, SECRET);

  for (const route of routes) {
    for (const supplied of [nearMiss, "", "short", `${SECRET}extra`]) {
      const res = await route.GET(get(route.path, { authorization: `Bearer ${supplied}` }));
      assert.equal(res.status, 401, `${route.path} with "${supplied.slice(0, 8)}…"`);
      assert.deepEqual(await res.json(), { error: "Unauthorized." }, route.path);
    }
    // No header at all.
    const bare = await route.GET(get(route.path));
    assert.equal(bare.status, 401, `${route.path} with no Authorization`);
  }
});

test("with the RIGHT token, every route answers 200", async () => {
  process.env.CRON_SECRET = SECRET;
  for (const route of routes) {
    const res = await route.GET(get(route.path, { authorization: `Bearer ${SECRET}` }));
    assert.equal(res.status, 200, `${route.path} must authorise`);
    // A body, not an empty 200: a cron that logs its output has to be able
    // to tell what happened.
    assert.equal(typeof (await res.json()), "object");
  }
});

test("the Bearer prefix is optional and case-insensitive, on every route", async () => {
  process.env.CRON_SECRET = SECRET;
  for (const header of [`Bearer ${SECRET}`, `bearer ${SECRET}`, SECRET]) {
    for (const route of routes) {
      const res = await route.GET(get(route.path, { authorization: header }));
      assert.equal(res.status, 200, `${route.path} with "${header.slice(0, 7)}…"`);
    }
  }
});

// ── The one asymmetry, kept on purpose ─────────────────────────────────────

test("?secret= works on LIVENESS ONLY — the published crontab form, not a new door", async () => {
  process.env.CRON_SECRET = SECRET;
  const liveness = routes.find((r) => r.path === "/api/cron/liveness");
  assert.ok(liveness);

  const ok = await liveness.GET(get(liveness.path, {}, `?secret=${SECRET}`));
  assert.equal(ok.status, 200, "README § Liveness monitor documents this form");

  const wrong = await liveness.GET(get(liveness.path, {}, `?secret=${SECRET}x`));
  assert.equal(wrong.status, 401);

  // And it is NOT a general widening: the three routes that never accepted
  // a URL-borne secret still do not, including the one added this lane.
  for (const route of routes.filter((r) => r.path !== "/api/cron/liveness")) {
    const res = await route.GET(get(route.path, {}, `?secret=${SECRET}`));
    assert.equal(res.status, 401, `${route.path} must NOT accept ?secret=`);
  }
});

// ── The guard is REACHED, not reimplemented ────────────────────────────────

test("every cron route file calls the shared guard and hand-rolls nothing", async () => {
  const { readFileSync } = await import("node:fs");
  const repo = join(import.meta.dirname, "..", "..");
  for (const name of ["email", "webhooks", "reminders", "liveness"]) {
    const file = join(repo, "src", "app", "api", "cron", name, "route.ts");
    const source = readFileSync(file, "utf8");
    assert.match(source, /cronGuard\(/, `${name}/route.ts must call cronGuard()`);
    // The three tells of a fourth copy. `CRON_SECRET` may not even be NAMED
    // in a route any more: reading it there is how the copies drifted.
    assert.doesNotMatch(source, /timingSafeEqual/, `${name}/route.ts must not compare itself`);
    assert.doesNotMatch(source, /process\.env\.CRON_SECRET/, `${name}/route.ts must not read the secret`);
    assert.doesNotMatch(source, /status:\s*401/, `${name}/route.ts must not write its own 401`);
  }
});
