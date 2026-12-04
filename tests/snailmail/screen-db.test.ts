// The /settings/snail-mail SCREEN, against a real database (SHA-5896, GH #53).
//
// Asserted by CALLING the page component, the same stance (and the same
// module aliases) as tests/sends/no-send-db.test.ts and
// tests/auth/setup-screen-db.test.ts — not by matching the page's source. The
// acceptance items here are about what an operator SEES:
//
//   * with no key: the Not-configured sentence, and Test connection disabled;
//   * with a key: presence as last-4 and a date, and the value NEVER in the
//     markup — which is the one assertion that has to be made against the
//     rendered tree, because "the input has no defaultValue" is a property of
//     the output, not of the source;
//   * test mode on by default, with a persistent badge, and a Live badge when
//     off;
//   * the template mapping round trip, through the real server actions.
//
// The page's markup is INLINE rather than extracted into components for this
// reason: the walker below does not invoke function components, so a screen
// whose content lived in a sub-component would render as an empty tree and
// every assertion here would pass by seeing nothing.

import { test, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import Module from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dbDir = mkdtempSync(join(tmpdir(), "sha5896-screen-"));
const OPERATOR_PASSWORD = "not-a-real-operator-password-0000";
process.env.DATABASE_URL = `file:${join(dbDir, "test.db")}`;
process.env.APP_BASE_URL = "https://msa.example.com";
process.env.OPERATOR_PASSWORD = OPERATOR_PASSWORD;
delete process.env.STANNP_API_KEY;
delete process.env.APP_ENCRYPTION_KEY;
execSync("npx prisma migrate deploy", { stdio: "pipe", env: process.env });

const req = createRequire(join(process.cwd(), "package.json"));

/** Replace a module in the require cache with `exports`. */
function aliasModule(specifier: string, exports: unknown): void {
  const resolved = req.resolve(specifier);
  const alias = new Module(resolved, undefined);
  alias.filename = resolved;
  alias.loaded = true;
  alias.exports = exports;
  req.cache[resolved] = alias;
}

// `next/navigation` resolves to its CLIENT build, which builds a React
// context at import time — and under `--conditions=react-server` `react` has
// no createContext. This is Next's own server alias, so the `redirect` the
// actions call is Next's real one.
const navigation = req(req.resolve("next/dist/client/components/navigation.react-server"));
aliasModule("next/navigation", navigation);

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

const FAKE_KEY = "stannp-test-key-0000-not-real-abcd";

let prisma: typeof import("../../src/lib/db").prisma;
let integration: typeof import("../../src/lib/secrets/integration");
let settings: typeof import("../../src/lib/snailmail/settings");
let cache: typeof import("../../src/lib/snailmail/templateCache");
let copy: typeof import("../../src/lib/snailmail/copy");
let page: typeof import("../../src/app/settings/snail-mail/page");
let actions: typeof import("../../src/app/settings/snail-mail/actions");

interface Element {
  readonly type: unknown;
  readonly props: Record<string, unknown>;
}

/** Every element in a rendered tree, plus its text. Function components are
 *  NOT invoked — see the header note. */
function walk(node: unknown): { elements: Element[]; text: string } {
  const elements: Element[] = [];
  const texts: string[] = [];
  const seen = new Set<unknown>();
  const visit = (n: unknown): void => {
    if (n === null || n === undefined || typeof n === "boolean") return;
    if (typeof n === "string" || typeof n === "number") {
      texts.push(String(n));
      return;
    }
    if (Array.isArray(n)) {
      n.forEach(visit);
      return;
    }
    if (typeof n !== "object") return;
    if (seen.has(n)) return;
    seen.add(n);
    const candidate = n as { type?: unknown; props?: unknown };
    if (typeof candidate.props !== "object" || candidate.props === null) return;
    const props = candidate.props as Record<string, unknown>;
    elements.push({ type: candidate.type, props });
    visit(props.children);
  };
  visit(node);
  return { elements, text: texts.join(" ").replace(/\s+/g, " ") };
}

const render = async (query: { ok?: string; msg?: string } = {}) =>
  walk(await page.default({ searchParams: Promise.resolve(query) }));

/** Every prop value in the tree, serialised — for "the key is nowhere" sweeps. */
function allProps(elements: Element[]): string {
  return JSON.stringify(
    elements.map((el) => el.props),
    (key, value) => (key === "children" ? undefined : value),
  );
}

const inputs = (elements: Element[]) => elements.filter((el) => el.type === "input");
const forms = (elements: Element[]) => elements.filter((el) => el.type === "form");
const buttons = (elements: Element[]) => elements.filter((el) => el.type === "button");

/**
 * The mode BADGE's own text.
 *
 * The badge is the one element whose entire content is the badge word, so it
 * is identified that way rather than by a class name. It has to be read as an
 * element and not out of the page text, because "Test mode" also labels the
 * test-mode checkbox — which stays on screen in live mode, since that is how
 * an operator switches back.
 */
function badges(elements: Element[]): string | undefined {
  const found = elements
    .map((el) => el.props.children)
    .filter(
      (children): children is string =>
        children === "Test mode" || children === "Live mode",
    );
  assert.equal(found.length, 1, `expected exactly one mode badge, found ${found.length}`);
  return found[0];
}

/** A form input's `defaultValue` — a PROP, so invisible to a text walk. */
function defaultValueOf(elements: Element[], name: string): unknown {
  const field = [...inputs(elements), ...elements.filter((el) => el.type === "select")].find(
    (el) => el.props.name === name,
  );
  assert.ok(field, `no field named ${name}`);
  return field.props.defaultValue;
}

/** The destination of a thrown Next redirect, or null. */
function redirectTarget(thrown: unknown): string | null {
  const digest = (thrown as { digest?: unknown } | null)?.digest;
  if (typeof digest !== "string") return null;
  const parts = digest.split(";");
  if (parts[0] !== "NEXT_REDIRECT") return null;
  assert.throws(
    () => navigation.unstable_rethrow(thrown),
    "Next must recognise this as its own redirect, not just look like one",
  );
  return parts[2] ?? null;
}

/** Drive a server action and return where it redirected. */
async function runAction(
  action: (formData: FormData) => Promise<void>,
  fields: Record<string, string> = {},
): Promise<string> {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  try {
    await action(form);
  } catch (thrown) {
    const target = redirectTarget(thrown);
    assert.ok(target !== null, `the action threw something that is not a redirect: ${thrown}`);
    return target;
  }
  throw new Error("the action returned without redirecting");
}

/** The `msg=` an action redirected with, decoded. */
function message(target: string): string {
  const query = target.slice(target.indexOf("?") + 1);
  return decodeURIComponent(new URLSearchParams(query).get("msg") ?? "");
}

const succeeded = (target: string): boolean =>
  new URLSearchParams(target.slice(target.indexOf("?") + 1)).get("ok") === "1";

before(async () => {
  prisma = (await import("../../src/lib/db")).prisma;
  integration = await import("../../src/lib/secrets/integration");
  settings = await import("../../src/lib/snailmail/settings");
  cache = await import("../../src/lib/snailmail/templateCache");
  copy = await import("../../src/lib/snailmail/copy");
  page = await import("../../src/app/settings/snail-mail/page");
  actions = await import("../../src/app/settings/snail-mail/actions");
  const { mintSession } = await import("../../src/lib/auth/session");
  sessionCookie = await mintSession(OPERATOR_PASSWORD);
});

beforeEach(async () => {
  await prisma.stannpTemplateMap.deleteMany();
  await prisma.stannpSettings.deleteMany();
  await prisma.integrationCredentialAudit.deleteMany();
  await prisma.integrationCredential.deleteMany();
  await prisma.appEncryptionKey.deleteMany();
  await prisma.legalDocumentVersion.deleteMany();
  await prisma.legalDocument.deleteMany();
  delete process.env.STANNP_API_KEY;
  delete process.env.APP_ENCRYPTION_KEY;
  cache.forgetTemplates();
});

after(async () => {
  await prisma.$disconnect();
  rmSync(dbDir, { recursive: true, force: true });
});

/** One published agreement, the way the Documents module makes them. */
async function publishDocument(slug: string, title: string, version: number): Promise<number> {
  const doc = await prisma.legalDocument.create({ data: { slug, title, kind: "msa" } });
  await prisma.legalDocumentVersion.create({
    data: {
      documentId: doc.id,
      version,
      bodyMarkdown: "# Agreement",
      publishedAt: new Date("2026-12-01T00:00:00Z"),
      publicId: `${slug}-v${version}-20261201`,
    },
  });
  return doc.id;
}

// ── The unconfigured screen (GH #53 acceptance item 1) ──────────────────────

test("an operator session is required before anything renders", async () => {
  // The guard, from the refusing side. requireOperator() redirects, so no
  // credential presence and no settings reach a response without a session.
  const saved = sessionCookie;
  sessionCookie = "";
  try {
    await render();
    assert.fail("the screen rendered without a session");
  } catch (thrown) {
    assert.equal(redirectTarget(thrown), "/login?next=%2Fsettings%2Fsnail-mail");
  } finally {
    sessionCookie = saved;
  }
});

test("with no key set the screen says Not configured and Test connection is disabled", async () => {
  const { elements, text } = await render();
  assert.ok(text.includes(copy.SNAIL_MAIL_UNCONFIGURED), `missing the sentence in: ${text}`);

  // The acceptance item: "test-connection is disabled".
  const testButton = buttons(elements).find(
    (b) => String(b.props.children).includes("Test connection"),
  );
  assert.ok(testButton, "the Test connection button renders");
  assert.equal(testButton.props.disabled, true, "and it is disabled with no key");
  assert.ok(text.includes(copy.TEST_CONNECTION_DISABLED_NOTE), "and says why");

  // Nothing is offered to remove, because nothing is stored.
  assert.equal(
    buttons(elements).filter((b) => String(b.props.children).includes("Remove")).length,
    0,
  );
  assert.ok(text.includes("not set"), "the presence line says not set");
});

test("test mode is ON by default, with a persistent badge, on a fresh install", async () => {
  // No StannpSettings row at all — the state a fresh deploy is in. Both the
  // column default and the missing-row default have to mean "nothing posts".
  assert.equal(await prisma.stannpSettings.count(), 0, "precondition: no row");
  assert.equal((await settings.stannpSettings()).testMode, true);

  const { text } = await render();
  assert.ok(text.includes(copy.TEST_MODE_BADGE), "the Test mode badge is shown");
  assert.ok(!text.includes(copy.LIVE_MODE_BADGE), "and the Live badge is not");
  assert.ok(text.includes(copy.TEST_MODE_EXPLANATION), "with the plain explanation");
});

// ── The key: presence in, value never out ──────────────────────────────────

test("the key input is write-only: no defaultValue, no value, on either state", async () => {
  // Asserted against the RENDERED props in both states, because "write-only"
  // is a property of the output. A later edit that added `defaultValue` to be
  // helpful would fail here.
  for (const state of ["empty", "stored"] as const) {
    if (state === "stored") {
      assert.ok((await integration.storeIntegrationCredential("stannp", FAKE_KEY)).ok);
    }
    const { elements } = await render();
    const keyInput = inputs(elements).find((el) => el.props.name === "apiKey");
    assert.ok(keyInput, `the key input renders (${state})`);
    assert.equal(keyInput.props.type, "password", `it is a password field (${state})`);
    assert.equal(keyInput.props.defaultValue, undefined, `no defaultValue (${state})`);
    assert.equal(keyInput.props.value, undefined, `no value prop (${state})`);
    assert.equal(keyInput.props.autoComplete, "new-password");
  }
});

test("a stored key renders as last-4 and a date, and the VALUE is nowhere in the tree", async () => {
  assert.ok((await integration.storeIntegrationCredential("stannp", FAKE_KEY)).ok);
  const { elements, text } = await render();

  // GH #53 acceptance: "the value is never shown again".
  assert.ok(!text.includes(FAKE_KEY), "the key is not in any rendered text");
  assert.ok(!allProps(elements).includes(FAKE_KEY), "nor in any prop — placeholder, value, title");
  // What IS shown: the last four and the day it was saved.
  assert.ok(text.includes("••••abcd"), `missing the last-4 hint in: ${text}`);
  assert.match(text, /saved \d{4}-\d{2}-\d{2}/, "and the date it was saved");
  // Not configured is gone, and Remove is now offered.
  assert.ok(!text.includes(copy.SNAIL_MAIL_UNCONFIGURED));
  assert.ok(
    buttons(elements).some((b) => String(b.props.children).includes("Remove stored key")),
  );
  assert.ok(text.includes(copy.KEY_KEEP_NOTE), "and blank-submit is explained");
});

test("an UNREADABLE stored key does not render as working", async () => {
  // SHA-5828's lesson, applied here: a row nothing can decrypt must not show
  // a cheerful `set · ••••abcd`, because the operator has to act and Remove
  // is on this screen. It also must not report as configured.
  const { generateKeyMaterial } = await import("../../src/lib/crypto/secretBox");
  assert.ok((await integration.storeIntegrationCredential("stannp", FAKE_KEY)).ok);
  process.env.APP_ENCRYPTION_KEY = generateKeyMaterial();
  process.env.STANNP_API_KEY = "stannp-test-key-0000-not-real-env1";

  const { elements, text } = await render();
  assert.ok(text.includes("UNREADABLE"), `missing the fault-first sentence in: ${text}`);
  assert.ok(text.includes(copy.SNAIL_MAIL_UNCONFIGURED), "and it is NOT configured");
  // Test connection stays disabled: it would fail closed anyway, and offering
  // it invites the operator to debug Stannp over a local key problem.
  const testButton = buttons(elements).find(
    (b) => String(b.props.children).includes("Test connection"),
  );
  assert.equal(testButton?.props.disabled, true);
  // Recovery is reachable.
  assert.ok(
    buttons(elements).some((b) => String(b.props.children).includes("Remove stored key")),
    "Remove must still be offered, or the row cannot be cleared",
  );
});

test("the forms post to the REAL actions, not to some other handler", async () => {
  assert.ok((await integration.storeIntegrationCredential("stannp", FAKE_KEY)).ok);
  const { elements } = await render();
  const targets = forms(elements).map((f) => f.props.action);
  assert.ok(targets.includes(actions.saveSnailMailSettings), "the settings form");
  assert.ok(targets.includes(actions.removeSnailMailKey), "Remove");
  assert.ok(targets.includes(actions.testSnailMailConnection), "Test connection");
});

// ── Saving: blank keeps, Remove clears, and live mode needs the confirm ─────

test("a BLANK key field keeps the stored key rather than clearing it", async () => {
  assert.ok((await integration.storeIntegrationCredential("stannp", FAKE_KEY)).ok);
  // The realistic submission: the operator edited a tag and saved. The key
  // field renders empty on every load, so treating empty as a delete would
  // wipe the credential on every unrelated edit.
  const target = await runAction(actions.saveSnailMailSettings, {
    apiKey: "",
    testMode: "on",
    defaultTags: "msa",
  });
  assert.ok(succeeded(target), message(target));
  const resolved = await integration.resolveIntegrationKey("stannp");
  assert.ok(resolved.ok && resolved.key === FAKE_KEY, "the key survived an unrelated save");
  assert.equal((await settings.stannpSettings()).defaultTags, "msa");
  // …and only ONE audit row exists: the original set. The blank save wrote
  // nothing, so it audited nothing.
  assert.deepEqual(
    (await prisma.integrationCredentialAudit.findMany()).map((r) => r.action),
    ["set"],
  );
});

test("pasting a key stores it, and the pasted value never reaches the redirect", async () => {
  const target = await runAction(actions.saveSnailMailSettings, {
    apiKey: `  ${FAKE_KEY}  `,
    testMode: "on",
  });
  assert.ok(succeeded(target), message(target));
  // Trimmed, like the email credentials: a trailing newline out of a password
  // manager is invisible and the symptom is a 401 with nothing to explain it.
  const resolved = await integration.resolveIntegrationKey("stannp");
  assert.ok(resolved.ok && resolved.key === FAKE_KEY);
  // THE assertion: the whole redirect URL — which lands in the URL bar, in
  // history and in any proxy log — carries no key.
  assert.ok(!target.includes(FAKE_KEY), `the key reached the redirect: ${target}`);
  assert.ok(!target.includes(encodeURIComponent(FAKE_KEY)));
  assert.ok(message(target).includes("API key stored"));
});

test("Remove clears the stored key and writes a clear audit row", async () => {
  assert.ok((await integration.storeIntegrationCredential("stannp", FAKE_KEY)).ok);
  const target = await runAction(actions.removeSnailMailKey);
  assert.ok(succeeded(target), message(target));
  assert.equal(await prisma.integrationCredential.count(), 0);
  assert.deepEqual(
    (await prisma.integrationCredentialAudit.findMany()).map((r) => r.action),
    ["set", "clear"],
  );
  // And the screen goes back to Not configured.
  assert.ok((await render()).text.includes(copy.SNAIL_MAIL_UNCONFIGURED));
});

test("unticking test mode WITHOUT the confirmation leaves the instance in test mode", async () => {
  // The acceptance item, driven through the action rather than the pure rule,
  // because the action is a POST endpoint that can be called without the page
  // ever rendering the checkbox.
  const target = await runAction(actions.saveSnailMailSettings, {
    /* testMode absent = unticked */
    enabled: "on",
  });
  assert.equal(succeeded(target), false, "the attempt is refused, not silently ignored");
  assert.ok(message(target).includes("Test mode stays on"), message(target));
  assert.equal((await settings.stannpSettings()).testMode, true, "and it really stayed on");
  // The rest of the save still applied.
  assert.equal((await settings.stannpSettings()).enabled, true);
  assert.ok((await render()).text.includes(copy.TEST_MODE_BADGE));
});

test("unticking test mode WITH the confirmation goes live and shows the Live badge", async () => {
  const target = await runAction(actions.saveSnailMailSettings, {
    [copy.LIVE_MODE_CONFIRM_FIELD]: "on",
  });
  assert.ok(succeeded(target), message(target));
  assert.ok(message(target).includes("LIVE MODE"), message(target));
  assert.equal((await settings.stannpSettings()).testMode, false);

  // PERSISTENT: the badge is on the page on a fresh render, not just in the
  // message from the save that caused it.
  const { elements, text } = await render();
  assert.ok(text.includes(copy.LIVE_MODE_BADGE), `missing the Live badge in: ${text}`);
  assert.ok(text.includes(copy.LIVE_MODE_BADGE_NOTE), "and what it means");
  // Asserted on the BADGE element rather than on the page text: "Test mode"
  // also appears as the label of the test-mode checkbox, which must stay on
  // screen in live mode — that is how an operator switches back. So a text
  // sweep for it can never be clean, and asserting on one would mean deleting
  // the checkbox label to get green.
  assert.equal(badges(elements), copy.LIVE_MODE_BADGE, "the badge itself says Live mode");
  // …and on the render after that, too.
  assert.equal(badges((await render()).elements), copy.LIVE_MODE_BADGE);
});

test("the live-mode confirmation renders on the screen with its sentence", async () => {
  const { elements, text } = await render();
  const confirm = inputs(elements).find(
    (el) => el.props.name === copy.LIVE_MODE_CONFIRM_FIELD,
  );
  assert.ok(confirm, "the confirmation checkbox renders");
  assert.equal(confirm.props.type, "checkbox");
  // Never pre-ticked: a pre-ticked confirmation is not a confirmation.
  assert.equal(confirm.props.defaultChecked, undefined);
  assert.ok(text.includes(copy.LIVE_MODE_CONFIRMATION), "and names the cost");
});

// ── Template mapping (GH #53 acceptance item 4) ─────────────────────────────

test("every published agreement gets a mapping form, and the mapping round-trips", async () => {
  const msaId = await publishDocument("msa", "Master Services Agreement", 3);
  await publishDocument("hipaa-baa", "HIPAA BAA", 1);

  let view = await render();
  assert.ok(view.text.includes("Master Services Agreement"));
  assert.ok(view.text.includes("HIPAA BAA"));
  assert.ok(view.text.includes("published version 3"), "and its current published version");
  assert.equal(
    forms(view.elements).filter((f) => f.props.action === actions.saveSnailMailTemplate).length,
    2,
    "one mapping form per agreement",
  );

  const target = await runAction(actions.saveSnailMailTemplate, {
    documentId: String(msaId),
    stannpTemplateId: "123456",
    label: "MSA cover letter",
    confirmedVersion: "3",
  });
  assert.ok(succeeded(target), message(target));
  const mapping = (await settings.stannpTemplateMappings()).get(msaId);
  assert.deepEqual(mapping, {
    documentId: msaId,
    stannpTemplateId: 123456,
    label: "MSA cover letter",
    confirmedVersion: 3,
  });

  // Read back from the form's DEFAULT VALUES, not from the page text: these
  // are props rather than children, so a text walk sees an "empty" form and
  // the assertion would pass however broken the read-back was. Same trap the
  // `<textarea value={…}>` note in tests/sends/no-send-db.test.ts documents.
  view = await render();
  assert.equal(defaultValueOf(view.elements, "stannpTemplateId"), "123456");
  assert.equal(defaultValueOf(view.elements, "label"), "MSA cover letter");
  assert.equal(defaultValueOf(view.elements, "confirmedVersion"), "3");
});

test("an attested version behind the published one is flagged on the screen", async () => {
  // The whole reason confirmedVersion exists: the Stannp template holds a
  // version of the agreement, and nothing here can read it. If the operator
  // publishes v4 and the letter still says v3, the letter is wrong.
  const msaId = await publishDocument("msa", "Master Services Agreement", 4);
  await settings.setStannpTemplateMapping({
    documentId: msaId,
    stannpTemplateId: 123456,
    label: "MSA cover letter",
    confirmedVersion: 3,
  });
  const { text } = await render();
  assert.ok(
    text.includes("Attested as version 3") && text.includes("4 is published"),
    `the drift is not flagged in: ${text}`,
  );

  // Re-attesting clears the warning.
  await settings.setStannpTemplateMapping({
    documentId: msaId,
    stannpTemplateId: 123456,
    label: "MSA cover letter",
    confirmedVersion: 4,
  });
  assert.ok(!(await render()).text.includes("Attested as version"));
});

test("an empty template selection REMOVES the mapping", async () => {
  const msaId = await publishDocument("msa", "Master Services Agreement", 1);
  await settings.setStannpTemplateMapping({
    documentId: msaId,
    stannpTemplateId: 1,
    label: "x",
    confirmedVersion: 1,
  });
  const target = await runAction(actions.saveSnailMailTemplate, {
    documentId: String(msaId),
    stannpTemplateId: "",
    label: "x",
  });
  assert.ok(succeeded(target), message(target));
  assert.equal((await settings.stannpTemplateMappings()).size, 0, "the way back exists");
});

test("a non-numeric template id is refused rather than stored", async () => {
  const msaId = await publishDocument("msa", "Master Services Agreement", 1);
  for (const bad of ["abc", "-1", "0", "1.5"]) {
    const target = await runAction(actions.saveSnailMailTemplate, {
      documentId: String(msaId),
      stannpTemplateId: bad,
      label: "x",
    });
    assert.equal(succeeded(target), false, `"${bad}" was accepted`);
  }
  assert.equal((await settings.stannpTemplateMappings()).size, 0);
});

test("the dropdown comes from the cached list, and falls back to a typed id", async () => {
  // GH #53 § 2: the dropdown is fed by the template list, and a "typed
  // template id allowed when the list cannot load".
  await publishDocument("msa", "Master Services Agreement", 1);

  // No cache: a text input, and the screen SAYS the list is not loaded rather
  // than rendering an empty dropdown that looks like an empty account.
  let view = await render();
  assert.equal(
    view.elements.filter((el) => el.type === "select" && el.props.name === "stannpTemplateId")
      .length,
    0,
    "no dropdown without a list",
  );
  assert.ok(
    inputs(view.elements).some((el) => el.props.name === "stannpTemplateId"),
    "the typed-id field is offered instead",
  );
  assert.ok(view.text.includes("has not been loaded"), `missing the honest note: ${view.text}`);

  // With a cache — what a successful Test connection leaves behind.
  cache.cacheTemplates([
    { id: "123456", name: "MSA cover letter" },
    { id: "778899", name: "HIPAA BAA letter" },
  ]);
  view = await render();
  const select = view.elements.find(
    (el) => el.type === "select" && el.props.name === "stannpTemplateId",
  );
  assert.ok(select, "the dropdown renders from the cached list");
  const options = view.elements.filter((el) => el.type === "option");
  assert.deepEqual(
    options.map((el) => el.props.value),
    ["", "123456", "778899"],
    "an unmapped choice plus one option per template",
  );
  assert.ok(view.text.includes("2 templates loaded"), "and the count is shown");
});

test("with no published agreement the screen says so instead of rendering nothing", async () => {
  const { elements, text } = await render();
  assert.ok(text.includes("No published agreement yet"), text);
  assert.equal(
    forms(elements).filter((f) => f.props.action === actions.saveSnailMailTemplate).length,
    0,
  );
});

// ── Merge variables (GH #53 § 2) ────────────────────────────────────────────

test("every merge variable is listed with a copy button", async () => {
  const { SNAIL_MAIL_MERGE_FIELDS, stannpMergeToken } = await import(
    "../../src/lib/snailmail/mergeFields"
  );
  const { CopyButton } = await import("../../src/components/legal/CopyButton");
  const { elements, text } = await render();

  for (const field of SNAIL_MAIL_MERGE_FIELDS) {
    assert.ok(
      text.includes(stannpMergeToken(field)),
      `${field.name} is not shown to the template designer`,
    );
  }
  // "with a copy button for each" — asserted as the real component, and one
  // per field, each carrying its own token.
  const copyButtons = elements.filter((el) => el.type === CopyButton);
  assert.equal(copyButtons.length, SNAIL_MAIL_MERGE_FIELDS.length);
  assert.deepEqual(
    copyButtons.map((el) => el.props.text).sort(),
    SNAIL_MAIL_MERGE_FIELDS.map(stannpMergeToken).sort(),
  );
});

// ── The feedback banner ─────────────────────────────────────────────────────

test("a ?msg= is rendered as given and is the only thing the URL can inject", async () => {
  const { text } = await render({ ok: "0", msg: "Stannp rejected this API key (HTTP 401)." });
  assert.ok(text.includes("Stannp rejected this API key"), text);
  // The banner renders TEXT, not markup: the message is a string child, so a
  // crafted ?msg= cannot introduce an element.
  const { elements } = await render({ ok: "0", msg: "<script>alert(1)</script>" });
  assert.equal(
    elements.filter((el) => el.type === "script").length,
    0,
    "a ?msg= cannot inject an element",
  );
});

test("the region is stated as fixed, and no operator field can change it", async () => {
  // GH #53 "Out of scope": no operator-supplied base URL. Asserted from the
  // screen side — there is no input, and no select, that could set one.
  const { STANNP_BASE_URL } = await import("../../src/lib/snailmail/stannp");
  const { elements } = await render();
  // Asserted as a WHOLE element's content rather than as a substring of the
  // page text: the screen renders it in its own <code>, so an exact match is
  // available and is the stronger claim.
  const codes = elements
    .filter((el) => el.type === "code")
    .map((el) => el.props.children);
  assert.ok(
    codes.includes(STANNP_BASE_URL),
    `the fixed host is not shown as its own value; found ${JSON.stringify(codes)}`,
  );
  const named = [
    ...inputs(elements).map((el) => el.props.name),
    ...elements.filter((el) => el.type === "select").map((el) => el.props.name),
  ].filter((n): n is string => typeof n === "string");
  for (const name of named) {
    assert.ok(
      !/url|host|region|base|endpoint/i.test(name),
      `"${name}" looks like an operator-supplied endpoint`,
    );
  }
});
