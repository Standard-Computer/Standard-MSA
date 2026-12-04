// SHA-5999 / GH #52 §4: the Reminders panel, against a real database and
// through the real paths.
//
// EXECUTING. Every arm drives the real `/sends/reminders` page as a server
// component and the real server actions as form posts (redirect and all), then
// asserts the real row: `ReminderPolicy`, `ReminderStep`, and — the one that
// matters most — that `SendReminder` stays empty, because a settings screen
// that could spend a step would be a settings screen that silently cancels a
// reminder.
//
// Four claims:
//
//   1. THE MASTER SWITCH KEEPS EVERY SETTING. #52's acceptance: "Off: the
//      sweep sends nothing; flipping On resumes with all settings kept." So
//      the switch is flipped with a full schedule, a non-default stop mode
//      and auto-enable on, and all three are read back afterwards.
//   2. OFF BY DEFAULT. Also acceptance, and the reason: no install may start
//      mailing anybody because this feature shipped. Asserted on a database
//      with no policy row at all.
//   3. THE STEP EDITOR REFUSES INVALID SCHEDULES, in `validateStepList`'s own
//      words, having written nothing — and the three buttons (Save, + Add,
//      Remove) all go through it.
//   4. THE "LAST RAN" READOUT, for every `health` the scheduler can be in.
//      #52 §3 asks for it on this panel by name, and the failure it guards
//      against is a reminder feature that silently never fires.
//
// Needs `--conditions=react-server` (set in the `test` script).

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5999-reminders-panel-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
process.env.EMAIL_PROVIDER = "smtp";
process.env.EMAIL_FROM = "msa@mail.example.test";
process.env.SMTP_HOST = "127.0.0.1";
process.env.SMTP_PORT = "1";
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const req = createRequire(join(process.cwd(), "package.json"));

function aliasModule(specifier: string, exports: unknown): void {
  const resolved = req.resolve(specifier);
  const alias = new Module(resolved, undefined);
  alias.filename = resolved;
  alias.loaded = true;
  alias.exports = exports;
  req.cache[resolved] = alias;
}

const navigation = req(req.resolve("next/dist/client/components/navigation.react-server"));
aliasModule("next/navigation", navigation);
const unstableRethrow = navigation.unstable_rethrow as (error: unknown) => void;

let sessionCookie = "";
aliasModule("next/headers", {
  cookies: () =>
    Promise.resolve({
      get: (name: string) =>
        name === "msa_operator_session" && sessionCookie
          ? { name, value: sessionCookie }
          : undefined,
    }),
});

aliasModule("next/link", {
  __esModule: true,
  default: function Link(props: Record<string, unknown>) {
    return { type: "a", props };
  },
});

let prisma: typeof import("../../src/lib/db").prisma;
let policyMod: typeof import("../../src/lib/sends/reminders/policy");
let stepForm: typeof import("../../src/lib/sends/reminders/stepForm");
let selectionForm: typeof import("../../src/lib/sends/selectionForm");
let actions: typeof import("../../src/app/sends/reminders/actions");
let panel: typeof import("../../src/app/sends/reminders/page");

/** Walk a server component's returned tree. Function components are NOT invoked. */
function walkTree(node: unknown): {
  text: string;
  hrefs: string[];
  inputs: { name: string; type: string; value: string; checked: boolean }[];
  options: { value: string; disabled: boolean; title: string | null }[];
} {
  const texts: string[] = [];
  const hrefs: string[] = [];
  const inputs: { name: string; type: string; value: string; checked: boolean }[] = [];
  const options: { value: string; disabled: boolean; title: string | null }[] = [];
  const seen = new Set<unknown>();
  const walk = (n: unknown): void => {
    if (n === null || n === undefined || typeof n === "boolean") return;
    if (typeof n === "string" || typeof n === "number") {
      texts.push(String(n));
      return;
    }
    if (Array.isArray(n)) {
      n.forEach(walk);
      return;
    }
    if (typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    const el = n as { type?: unknown; props?: Record<string, unknown> };
    const props = el.props ?? {};
    if (typeof props.href === "string") hrefs.push(props.href);
    if (el.type === "input") {
      inputs.push({
        name: String(props.name ?? ""),
        type: String(props.type ?? ""),
        value: String(props.value ?? props.defaultValue ?? ""),
        checked: props.defaultChecked === true,
      });
    }
    if (el.type === "option") {
      options.push({
        value: String(props.value ?? ""),
        disabled: props.disabled === true,
        title: typeof props.title === "string" ? props.title : null,
      });
    }
    walk(props.children);
  };
  walk(node);
  return { text: texts.join(" ").replace(/\s+/g, " "), hrefs, inputs, options };
}

function redirectTarget(thrown: unknown): string {
  const digest = (thrown as { digest?: unknown } | null)?.digest;
  assert.equal(typeof digest, "string", `not a redirect: ${String(thrown)}`);
  const parts = String(digest).split(";");
  assert.equal(parts[0], "NEXT_REDIRECT");
  assert.throws(() => unstableRethrow(thrown), "Next must recognise its own redirect");
  return parts[2] ?? "";
}

type Action = (form: FormData) => Promise<void>;

/** Run a server action the way a form post does; return its redirect target. */
async function post(action: Action, fields: [string, string][]): Promise<string> {
  const form = new FormData();
  for (const [name, value] of fields) form.append(name, value);
  try {
    await action(form);
  } catch (thrown) {
    return redirectTarget(thrown);
  }
  assert.fail("the action returned without redirecting");
}

function message(target: string): string {
  return new URL(target, "https://msa.example.com").searchParams.get("msg") ?? "";
}

function okFlag(target: string): string {
  return new URL(target, "https://msa.example.com").searchParams.get("ok") ?? "";
}

async function screen() {
  return walkTree(await panel.default({ searchParams: Promise.resolve({}) }));
}

/** The live schedule, as days. */
async function liveDays(): Promise<number[]> {
  const steps = await policyMod.liveReminderSteps();
  return steps.map((step) => step.dayOffset);
}

/** Step rows, archived included — the editor must never hard-delete one. */
async function allStepCount(): Promise<number> {
  return prisma.reminderStep.count();
}

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  policyMod = await import("../../src/lib/sends/reminders/policy");
  stepForm = await import("../../src/lib/sends/reminders/stepForm");
  selectionForm = await import("../../src/lib/sends/selectionForm");
  actions = await import("../../src/app/sends/reminders/actions");
  panel = await import("../../src/app/sends/reminders/page");

  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  await prisma.sendReminder.deleteMany();
  await prisma.reminderStep.deleteMany();
  await prisma.reminderPolicy.deleteMany();
  await prisma.schedulerState.deleteMany();
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

/** Save a schedule through the real action, as `day`/`action` pairs. */
function stepFields(rows: readonly [number | string, string][]): [string, string][] {
  const fields: [string, string][] = [];
  for (const [day, action] of rows) {
    fields.push([stepForm.STEP_DAY_PARAM, String(day)]);
    fields.push([stepForm.STEP_ACTION_PARAM, action]);
  }
  return fields;
}

// ── Off by default ─────────────────────────────────────────────────────────

test("a database with no policy row reads OFF, and the panel says so", async () => {
  // #52's acceptance: "Off by default for existing installs (no surprise
  // emails after deploy)." The row does not exist at all here, which is the
  // state every install is in the moment this ships.
  assert.equal(await prisma.reminderPolicy.count(), 0);
  const view = await screen();
  assert.match(view.text, /Reminders are off/);
  assert.match(view.text, /Turn reminders on/);
  assert.match(view.text, /nothing is sent for any send/);
  assert.match(view.text, /off by default, including after an upgrade/);
});

test("the panel seeds Sean's day 3 / day 7 — and only the panel does", async () => {
  // This screen is "first use", so it is the one place the defaults may
  // appear. Rendering it creates them...
  await screen();
  assert.deepEqual(await liveDays(), [3, 7]);
  // ...and rendering it again does not add a second pair.
  await screen();
  assert.deepEqual(await liveDays(), [3, 7]);

  // The LIST loader deliberately does not seed: a page that created rows by
  // being looked at would put a schedule on an install whose operator has
  // never been here. Measured on a fresh policy state rather than asserted
  // from the code.
  await prisma.reminderStep.deleteMany();
  const list = await import("../../src/lib/sends/list");
  await list.loadSendList({
    search: "",
    createdFrom: null,
    createdTo: null,
    page: 1,
    filters: [],
    documentSlug: null,
  });
  assert.equal(await allStepCount(), 0, "the list render must not seed a schedule");
});

// ── The master switch ──────────────────────────────────────────────────────

test("the switch flips, and KEEPS every other setting — #52's acceptance", async () => {
  // Set up a non-default everything, so "kept" is a real claim rather than
  // "the defaults happen to still be the defaults".
  await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "save"],
    ...stepFields([[2, "email"], [5, "email"], [21, "email"]]),
  ]);
  await post(actions.saveReminderSettingsAction, [
    ["stopMode", "until_signed"],
    ["autoEnableNewSends", "1"],
  ]);

  const turnedOn = await post(actions.setReminderMasterAction, [
    ["enabled", "1"],
    [selectionForm.REMINDER_RETURN_PARAM, selectionForm.REMINDERS_PANEL_PATH],
  ]);
  assert.equal(okFlag(turnedOn), "1");
  assert.match(message(turnedOn), /Reminders are on/);
  let policy = await policyMod.reminderPolicy();
  assert.equal(policy.enabled, true);

  const turnedOff = await post(actions.setReminderMasterAction, [
    ["enabled", "0"],
    [selectionForm.REMINDER_RETURN_PARAM, selectionForm.REMINDERS_PANEL_PATH],
  ]);
  assert.match(message(turnedOff), /every setting is kept/);
  policy = await policyMod.reminderPolicy();
  assert.equal(policy.enabled, false);
  // THE claim. All three survive the flip, in both directions.
  assert.equal(policy.stopMode, "until_signed");
  assert.equal(policy.autoEnableNewSends, true);
  assert.deepEqual(await liveDays(), [2, 5, 21]);
  // And no step was spent by any of it — flipping the switch is not a sweep.
  assert.equal(await prisma.sendReminder.count(), 0);
});

test("the switch returns to wherever it was flipped from, and nowhere else", async () => {
  // Rendered in two places, so the return path travels in the form — and a
  // path out of a form field redirected to is an open redirect unless it is
  // matched against a closed list.
  const fromList = await post(actions.setReminderMasterAction, [
    ["enabled", "1"],
    [selectionForm.REMINDER_RETURN_PARAM, "/sends"],
  ]);
  assert.match(fromList, /^\/sends\?/);
  const fromPanel = await post(actions.setReminderMasterAction, [
    ["enabled", "0"],
    [selectionForm.REMINDER_RETURN_PARAM, selectionForm.REMINDERS_PANEL_PATH],
  ]);
  assert.match(fromPanel, /^\/sends\/reminders\?/);
  // Anything else lands on the panel. Each of these is a real attempt shape:
  // an absolute host, a protocol-relative host, a path traversal and a
  // prefix that merely starts with an allowed one.
  for (const attempt of [
    "https://evil.example.com/",
    "//evil.example.com",
    "/sends/../../evil",
    "/sends-evil",
    "",
  ]) {
    const target = await post(actions.setReminderMasterAction, [
      ["enabled", "1"],
      [selectionForm.REMINDER_RETURN_PARAM, attempt],
    ]);
    assert.match(target, /^\/sends\/reminders\?/, `“${attempt}” must not be a destination`);
  }
});

test("the switch needs an explicit direction — absence is OFF, never ON", async () => {
  await post(actions.setReminderMasterAction, [
    ["enabled", "1"],
    [selectionForm.REMINDER_RETURN_PARAM, "/sends"],
  ]);
  assert.equal((await policyMod.reminderPolicy()).enabled, true);
  // A post with no `enabled` field at all turns it OFF. That direction is the
  // only safe reading: "on" is the setting whose meaning is "start emailing
  // customers", so a request that does not say so must not be read as saying
  // it.
  await post(actions.setReminderMasterAction, [
    [selectionForm.REMINDER_RETURN_PARAM, "/sends"],
  ]);
  assert.equal((await policyMod.reminderPolicy()).enabled, false);
});

// ── Stop rule and auto-enable ──────────────────────────────────────────────

test("the stop rule saves, and an unrecognised one is refused rather than defaulted", async () => {
  const saved = await post(actions.saveReminderSettingsAction, [["stopMode", "until_signed"]]);
  assert.equal(okFlag(saved), "1");
  assert.equal((await policyMod.reminderPolicy()).stopMode, "until_signed");

  // Refused, not quietly written as `on_click`: this value decides whether
  // somebody who has already read the agreement keeps being emailed, and a
  // mangled post is not a choice an operator made.
  const refused = await post(actions.saveReminderSettingsAction, [["stopMode", "whenever"]]);
  assert.equal(okFlag(refused), "0");
  assert.match(message(refused), /Pick when reminders should stop/);
  assert.equal(
    (await policyMod.reminderPolicy()).stopMode,
    "until_signed",
    "the refused post must not have changed it",
  );

  // The radio renders the stored choice, from the shared wording.
  const view = await screen();
  const chosen = view.inputs.filter((i) => i.name === "stopMode" && i.checked);
  assert.deepEqual(chosen.map((i) => i.value), ["until_signed"]);
  // #52 asks for the "clicks includes loading the page" explanation, and it is
  // `STOP_MODE_HELP`'s verbatim.
  assert.match(view.text, /includes loading their copy of the agreement in a browser/);
  assert.match(view.text, /pre-loads images on its own does not count/);
});

test("auto-enable is a checkbox, so its absence really is unchecked", async () => {
  await post(actions.saveReminderSettingsAction, [
    ["stopMode", "on_click"],
    ["autoEnableNewSends", "1"],
  ]);
  assert.equal((await policyMod.reminderPolicy()).autoEnableNewSends, true);
  const view = await screen();
  assert.ok(
    view.inputs.some((i) => i.name === "autoEnableNewSends" && i.checked),
    "the panel must render the stored state",
  );
  // Unticking it is how it is turned off, and this form always renders it —
  // the one place a checkbox's absence is the right reading.
  await post(actions.saveReminderSettingsAction, [["stopMode", "on_click"]]);
  assert.equal((await policyMod.reminderPolicy()).autoEnableNewSends, false);
});

// ── The step editor ────────────────────────────────────────────────────────

test("Save replaces the schedule, and ARCHIVES what it drops", async () => {
  await screen(); // seeds 3 / 7
  const before = await allStepCount();
  assert.equal(before, 2);

  const saved = await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "save"],
    ...stepFields([[3, "email"], [10, "email"]]),
  ]);
  assert.equal(okFlag(saved), "1");
  assert.match(message(saved), /day 3, day 10/);
  assert.deepEqual(await liveDays(), [3, 10]);
  // Day 7 was removed and day 10 created, so three rows exist: nothing was
  // hard-deleted. `SendReminder` carries `stepId`, and those rows are how an
  // operator answers "why did this person get an email".
  assert.equal(await allStepCount(), 3);
  assert.match(message(saved), /archived, not deleted/);
  // The unchanged rung kept its ID, so any ledger row already pinned to it
  // still points at the rung it fired for.
  const live = await policyMod.liveReminderSteps();
  assert.equal(live[0].dayOffset, 3);
});

test("an invalid schedule is REFUSED in validateStepList's own words, writing nothing", async () => {
  await screen(); // seeds 3 / 7
  const cases: [string, [number | string, string][], RegExp][] = [
    ["non-increasing", [[7, "email"], [3, "email"]], /day 3 must come after day 7/],
    ["same day twice", [[3, "email"], [3, "email"]], /day 3 must come after day 3/],
    ["day zero", [[0, "email"]], /the earliest reminder is day 1/],
    ["negative", [[-4, "email"]], /the earliest reminder is day 1/],
    ["not a number", [["tjree", "email"]], /must be a whole number of days/],
    ["a fraction", [["3.5", "email"]], /must be a whole number of days/],
    ["an action that is not one", [[3, "carrier-pigeon"]], /is not a reminder action/],
    ["a disabled action", [[3, "letter"]], /cannot be used yet/],
  ];
  for (const [name, rows, expected] of cases) {
    const target = await post(actions.saveReminderStepsAction, [
      [stepForm.STEP_INTENT_PARAM, "save"],
      ...stepFields(rows),
    ]);
    assert.equal(okFlag(target), "0", name);
    assert.match(message(target), /Nothing was saved/, name);
    assert.match(message(target), expected, name);
    assert.deepEqual(await liveDays(), [3, 7], `${name}: the schedule must be untouched`);
  }
  // Every error at once, not one per save: the operator fixes the whole form
  // in one pass.
  const both = await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "save"],
    ...stepFields([[0, "email"], [2, "letter"]]),
  ]);
  assert.match(message(both), /the earliest reminder is day 1/);
  assert.match(message(both), /cannot be used yet/);
});

test("an empty schedule saves, and the panel warns that nothing will be sent", async () => {
  await screen();
  const emptied = await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "save"],
  ]);
  assert.equal(okFlag(emptied), "1");
  assert.deepEqual(await liveDays(), []);
  assert.match(message(emptied), /No reminders are scheduled/);
  // ...and it stays empty. `reminderPolicyWithSteps` guards its seed on "are
  // there ANY step rows", archived included, so an operator who deliberately
  // removed every rung does not find them back on the next visit.
  const view = await screen();
  assert.deepEqual(await liveDays(), []);
  assert.match(view.text, /No reminders are scheduled, so nothing will be sent/);
});

test("+ Add appends a rung that validates, and saves the edits already typed", async () => {
  await screen(); // 3 / 7
  const added = await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "add"],
    // The operator has also changed day 7 to day 9 without saving. "+ Add"
    // posts the whole row set, so that edit is kept rather than discarded —
    // which is the whole reason the editor holds no client state.
    ...stepFields([[3, "email"], [9, "email"]]),
  ]);
  assert.equal(okFlag(added), "1");
  assert.deepEqual(await liveDays(), [3, 9, 9 + stepForm.REMINDER_STEP_GAP_DAYS]);
});

test("+ Add past ten is refused with the number to remove", async () => {
  const ten: [number, string][] = Array.from({ length: 10 }, (_, i) => [(i + 1) * 3, "email"]);
  await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "save"],
    ...stepFields(ten),
  ]);
  assert.equal((await liveDays()).length, 10);
  const refused = await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "add"],
    ...stepFields(ten),
  ]);
  assert.equal(okFlag(refused), "0");
  assert.match(message(refused), /At most 10 reminders. Remove 1/);
  assert.equal((await liveDays()).length, 10, "the eleventh was not written");
});

test("Remove drops one row by index — its presence IS the intent", async () => {
  await screen(); // 3 / 7
  await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "save"],
    ...stepFields([[3, "email"], [7, "email"], [14, "email"]]),
  ]);
  const removed = await post(actions.saveReminderStepsAction, [
    // No `intent` field at all: a submit button carries one name/value pair,
    // and for Remove that pair is the row index.
    [stepForm.STEP_REMOVE_PARAM, "1"],
    ...stepFields([[3, "email"], [7, "email"], [14, "email"]]),
  ]);
  assert.equal(okFlag(removed), "1");
  assert.deepEqual(await liveDays(), [3, 14]);
  // Removing is the intent even if a stale `intent=add` rides along, so a
  // hand-made post cannot have the index ignored and a rung added instead.
  const again = await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "add"],
    [stepForm.STEP_REMOVE_PARAM, "0"],
    ...stepFields([[3, "email"], [14, "email"]]),
  ]);
  assert.equal(okFlag(again), "1");
  assert.deepEqual(await liveDays(), [14]);
});

test("the action list is rendered with snail mail SHOWN and disabled, with its reason", async () => {
  // #52 asks for exactly this: an operator who has not configured Stannp
  // should learn that posting a letter is a thing this tool will do, not be
  // left wondering whether it exists.
  const view = await screen();
  const letter = view.options.filter((o) => o.value === "letter");
  assert.ok(letter.length > 0, "the snail-mail option must be rendered, not hidden");
  for (const option of letter) {
    assert.equal(option.disabled, true);
    assert.ok(option.title !== null && option.title.length > 0, "the reason travels as its title");
    assert.match(option.title ?? "", /Snail Mail is configured/);
  }
  assert.ok(view.options.some((o) => o.value === "email" && !o.disabled));
});

test("the editor never writes a ledger row, whatever the button", async () => {
  // The one invariant that cannot be undone if it breaks: `SendReminder` rows
  // are permanent, so a settings screen that wrote one would silently cancel a
  // reminder for a real recipient.
  await screen();
  await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "save"],
    ...stepFields([[1, "email"], [2, "email"]]),
  ]);
  await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_INTENT_PARAM, "add"],
    ...stepFields([[1, "email"], [2, "email"]]),
  ]);
  await post(actions.saveReminderStepsAction, [
    [stepForm.STEP_REMOVE_PARAM, "0"],
    ...stepFields([[1, "email"], [2, "email"]]),
  ]);
  await post(actions.saveReminderSettingsAction, [["stopMode", "until_signed"]]);
  await post(actions.setReminderMasterAction, [
    ["enabled", "1"],
    [selectionForm.REMINDER_RETURN_PARAM, "/sends"],
  ]);
  assert.equal(await prisma.sendReminder.count(), 0);
});

// ── "Last ran" ─────────────────────────────────────────────────────────────

test("the scheduler readout renders for every health the install can be in", async () => {
  const scheduler = await import("../../src/lib/scheduler/scheduler");
  const interval = scheduler.SCHEDULER_INTERVAL_MS;
  const held = process.env[scheduler.SCHEDULER_DISABLE_ENV];

  // NEVER: the built-in timer is on and has not completed a first run. Every
  // install is in this state for its first five minutes.
  delete process.env[scheduler.SCHEDULER_DISABLE_ENV];
  let view = await screen();
  assert.match(view.text, /has not completed its first run yet/);
  assert.match(view.text, /The first run happens within 5 minutes/);

  // OFF: external cron, and nothing has been seen. The sharpest wording,
  // because it is both the correct state for a fresh external-cron install and
  // what a misconfigured one looks like.
  process.env[scheduler.SCHEDULER_DISABLE_ENV] = "1";
  view = await screen();
  assert.match(view.text, /built-in scheduler is switched off/);
  assert.match(view.text, /\/api\/cron\/reminders/);
  delete process.env[scheduler.SCHEDULER_DISABLE_ENV];

  // ALIVE: a tick inside the window.
  await prisma.schedulerState.create({
    data: {
      lastTickAt: new Date(Date.now() - 60_000),
      lastTickMs: 120,
      lastOutcome: "ok",
      lastDetail: "email attempted=0 sent=0 · reminders sent=2",
      lastSource: "internal",
      tickCount: 7,
    },
  });
  view = await screen();
  assert.match(view.text, /Last run .* via the built-in scheduler/);
  assert.match(view.text, /reminders sent=2/, "the per-job line is shown, as stored");

  // STALE: older than three intervals. The state #52 §3 exists to make
  // visible — a reminder feature that silently never fires.
  await prisma.schedulerState.updateMany({
    data: { lastTickAt: new Date(Date.now() - interval * 4) },
  });
  view = await screen();
  assert.match(view.text, /longer ago than expected/);
  assert.match(view.text, /\[scheduler\]/);

  if (held === undefined) delete process.env[scheduler.SCHEDULER_DISABLE_ENV];
  else process.env[scheduler.SCHEDULER_DISABLE_ENV] = held;
});

test("the panel links where an operator goes next, and nowhere surprising", async () => {
  const view = await screen();
  assert.ok(view.hrefs.includes("/sends"), "back to the list");
  assert.ok(view.hrefs.includes("/settings/email"), "the same readout's other home");
  // The eligible-set link is the one that makes "turn this on for sends"
  // reachable from here, and it is the SAME filter the Actions menu's "all
  // eligible" entry carries.
  assert.ok(
    view.hrefs.includes("/sends?sent=true&notSigned=true"),
    `no link to the eligible set: ${view.hrefs.join(" ")}`,
  );
});

// ── Auth ───────────────────────────────────────────────────────────────────

test("without an operator session nothing on this panel writes", async () => {
  const held = sessionCookie;
  sessionCookie = "";
  try {
    for (const target of [
      await post(actions.setReminderMasterAction, [["enabled", "1"]]),
      await post(actions.saveReminderSettingsAction, [["stopMode", "until_signed"]]),
      await post(actions.saveReminderStepsAction, [
        [stepForm.STEP_INTENT_PARAM, "save"],
        ...stepFields([[1, "email"]]),
      ]),
    ]) {
      assert.match(target, /^\/login/, "an unauthenticated post goes to the login screen");
    }
  } finally {
    sessionCookie = held;
  }
  assert.equal(await prisma.reminderPolicy.count(), 0, "no policy row was created");
  assert.equal(await allStepCount(), 0, "no step row was created");
});
