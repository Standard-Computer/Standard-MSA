import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import stockColors from "tailwindcss/colors";
import ts from "typescript";

import { AA_NORMAL, AAA_NORMAL, contrast, luminance, ratio } from "./_contrast";
import tailwindConfig, { READABLE_SLATE_TEXT } from "../../tailwind.config";
import { embedCss, embedDocumentHtml } from "../../src/lib/legal/embedDocument";
import {
  asEmbedTheme,
  embedIframeSnippet,
  embedScriptSnippet,
} from "../../src/lib/legal/embed";

// GH #19 / SHA-4498 — "Light mode by default. Make the text readable, no gray
// fonts." (Sean, 2026-11-27).
//
// These tests exist so the gray cannot come back by accident. Two of them are
// repo-wide SCANS rather than assertions about the files this lane edited:
// the failure mode worth defending against is not the current markup, it is
// the next page somebody writes with `text-slate-500` in it, which is what
// every Tailwind example reaches for.

const ROOT = process.cwd();

/** The operator surface. The root layout is `bg-white`, and for the embed's
 *  `--legal-bg:transparent` light palette white is the worst case a host
 *  page can present to dark text. */
const WHITE = "#ffffff";

// The paths walked here are this repo's own `src` tree, not input — the
// suppressions follow the openapi.test.ts precedent for test code reading
// its own source.
function walk(dir: string): string[] {
  const out: string[] = [];
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    if (statSync(full).isDirectory()) {
      out.push(...walk(full));
    } else if (/\.tsx?$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const SRC_FILES = walk(path.join(ROOT, "src"));

/** Read a file from this repo's own tree. */
function read(file: string): string {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  return readFileSync(file, "utf8");
}

// ──────────────────────────────────────────────────────────────────────
// The measuring stick itself
// ──────────────────────────────────────────────────────────────────────

test("the contrast helper reproduces known WCAG ratios", () => {
  // Black on white is the spec's maximum; a colour against itself is 1:1.
  assert.equal(ratio("#000000", WHITE), 21);
  assert.equal(ratio(WHITE, WHITE), 1);
  assert.equal(ratio("#0f172a", "#0f172a"), 1);
  // Order must not matter.
  assert.equal(ratio("#0f172a", WHITE), ratio(WHITE, "#0f172a"));
  // Shorthand parses to the same colour as its expanded form.
  assert.equal(ratio("#fff", "#000"), ratio("#ffffff", "#000000"));
  // The two stock slate shades this lane exists to remove, measured. If
  // either of these numbers moves, the helper is wrong, not Tailwind.
  assert.equal(ratio("#94a3b8", WHITE), 2.56); // stock slate-400
  assert.equal(ratio("#64748b", WHITE), 4.76); // stock slate-500
  assert.throws(() => ratio("slate-500", WHITE), /not a hex colour/);
});

// ──────────────────────────────────────────────────────────────────────
// AC 2 + AC 3 — the operator text ramp
// ──────────────────────────────────────────────────────────────────────

test("every slate shade used for text clears AA on white, and the body tier is near-black", () => {
  // Shades 50-200 are the LIGHT text on this app's dark buttons
  // (`bg-slate-900 text-slate-100`); they are not measured against white.
  const onDarkSurfaces = new Set(["50", "100", "200"]);

  for (const [shade, hex] of Object.entries(READABLE_SLATE_TEXT)) {
    if (onDarkSurfaces.has(shade)) {
      assert.ok(
        contrast(hex, "#0f172a") >= AA_NORMAL,
        `text-slate-${shade} (${hex}) is meant for dark surfaces but measures ` +
          `${ratio(hex, "#0f172a")}:1 on #0f172a`,
      );
      continue;
    }
    assert.ok(
      contrast(hex, WHITE) >= AAA_NORMAL,
      `text-slate-${shade} (${hex}) measures ${ratio(hex, WHITE)}:1 on white — ` +
        `AC 3 wants a very dark gray, not a shade that scrapes past AA`,
    );
  }

  // AC 2: body copy, form labels and table cells are near-black. These are
  // the shades the pages actually use for prose.
  for (const shade of ["600", "700", "800", "900"] as const) {
    assert.equal(
      READABLE_SLATE_TEXT[shade],
      "#0f172a",
      `text-slate-${shade} carries body copy and must be #0f172a (AC 2)`,
    );
  }

  // AC 3: the softer tiers are allowed to exist, but only in the AAA band,
  // and they must stay ordered or the emphasis in the markup inverts.
  const faint = contrast(READABLE_SLATE_TEXT["300"], WHITE);
  const secondary = contrast(READABLE_SLATE_TEXT["500"], WHITE);
  const body = contrast(READABLE_SLATE_TEXT["900"], WHITE);
  assert.ok(faint >= AAA_NORMAL, `faint tier ${ratio(READABLE_SLATE_TEXT["300"], WHITE)}:1`);
  assert.ok(faint < secondary, "the 300/400 tier must stay lighter than 500");
  assert.ok(secondary < body, "the 500 tier must stay lighter than the body tier");

  // The scale must be COMPLETE. A partial object replaces Tailwind's `slate`
  // under `textColor` outright, and a missing shade fails silently — the
  // utility stops emitting a colour instead of erroring.
  for (const shade of [
    "50", "100", "200", "300", "400", "500", "600", "700", "800", "900", "950",
  ]) {
    assert.ok(shade in READABLE_SLATE_TEXT, `textColor.slate dropped shade ${shade}`);
  }
});

test("the ramp is wired under textColor, never under colors", () => {
  // Scope matters as much as the values. Under `theme.extend.colors` the same
  // object would also repaint `disabled:bg-slate-400` on three submit buttons
  // (near-black reads as ENABLED) and `focus:border-slate-500`. Both still
  // want stock slate, so this must stay a text-only override.
  const extend = tailwindConfig.theme?.extend as
    | { textColor?: { slate?: Record<string, string> }; colors?: unknown }
    | undefined;

  assert.equal(
    extend?.textColor?.slate,
    READABLE_SLATE_TEXT,
    "the readable ramp must be wired into theme.extend.textColor.slate",
  );
  assert.equal(
    extend?.colors,
    undefined,
    "theme.extend.colors must stay empty — a slate override there would " +
      "repaint disabled:bg-slate-400 and focus:border-slate-500 too",
  );

  // The non-text utilities that depend on stock slate. If one of these
  // disappears the scoping argument above needs revisiting, not deleting.
  const markup = SRC_FILES.map((f) => read(f)).join("\n");
  assert.match(markup, /disabled:bg-slate-400/, "the disabled-button case this scoping protects");
  assert.match(markup, /focus:border-slate-500/, "the focus-ring case this scoping protects");
});

test("no source file uses a slate text shade the ramp does not define", () => {
  const seen = new Map<string, string[]>();
  for (const file of SRC_FILES) {
    const body = read(file);
    for (const m of body.matchAll(/\btext-slate-(\d+)\b/g)) {
      const shade = m[1];
      if (!seen.has(shade)) seen.set(shade, []);
      const where = seen.get(shade)!;
      const rel = path.relative(ROOT, file);
      if (!where.includes(rel)) where.push(rel);
    }
  }
  assert.ok(seen.size > 0, "scan found no text-slate-* classes at all — glob broken?");

  for (const [shade, files] of seen) {
    const hex = READABLE_SLATE_TEXT[shade];
    assert.ok(
      hex,
      `text-slate-${shade} is used in ${files.join(", ")} but the readable ramp ` +
        `in tailwind.config.ts does not define it — the utility would emit no colour`,
    );
    // 100 and below are the light-on-dark cases; everything else sits on the
    // white operator surface.
    if (Number(shade) <= 200) continue;
    assert.ok(
      contrast(hex, WHITE) >= AA_NORMAL,
      `text-slate-${shade} -> ${hex} is ${ratio(hex, WHITE)}:1 on white, used in ` +
        `${files.join(", ")}`,
    );
  }
});

// ──────────────────────────────────────────────────────────────────────
// AC 1 + AC 6 — light stays the default, no operator dark theme
// ──────────────────────────────────────────────────────────────────────

test("the operator app is pinned light: no dark variants, no prefers-color-scheme flip", () => {
  const layout = read(path.join(ROOT, "src/app/layout.tsx"));
  assert.match(layout, /bg-white/, "root layout must keep the white surface");
  assert.match(layout, /text-slate-900/, "root layout must keep near-black default text");
  assert.doesNotMatch(layout, /dark:/, "no dark: variant on the app shell");

  // AC 6: no operator dark theme in this issue. A `dark:` variant anywhere
  // in src is how one starts.
  const offenders: string[] = [];
  for (const file of SRC_FILES) {
    if (/\bdark:(bg|text|border|ring|divide|placeholder)-/.test(read(file))) {
      offenders.push(path.relative(ROOT, file));
    }
  }
  assert.deepEqual(
    offenders,
    [],
    `AC 6 forbids an operator dark theme in this lane; dark: variants found in ${offenders.join(", ")}`,
  );

  // Native controls are not painted by Tailwind classes. Without this the
  // browser renders <input>/<select> from its DARK palette on a dark-mode
  // OS, inside our white card.
  const globals = read(path.join(ROOT, "src/app/globals.css"));
  assert.match(globals, /color-scheme:\s*light/, "globals.css must pin color-scheme: light");
});

test("the embed still defaults to light and keeps its theme knobs", () => {
  // The default on every entry point, including garbage input.
  assert.equal(asEmbedTheme(undefined), "light");
  assert.equal(asEmbedTheme(null), "light");
  assert.equal(asEmbedTheme(""), "light");
  assert.equal(asEmbedTheme("DARK"), "light");
  // AC 1/AC 4: the knobs must survive this lane.
  assert.equal(asEmbedTheme("dark"), "dark");
  assert.equal(asEmbedTheme("auto"), "auto");

  const script = embedScriptSnippet({ baseUrl: "https://msa.example.com" });
  assert.doesNotMatch(script, /data-theme/, "light is the default and emits no attribute");
  assert.match(
    embedScriptSnippet({ baseUrl: "https://msa.example.com", theme: "dark" }),
    /data-theme="dark"/,
  );
  const frame = embedIframeSnippet({ baseUrl: "https://msa.example.com" });
  assert.doesNotMatch(frame, /\?theme=/, "light is the default and adds no query");
  assert.match(
    embedIframeSnippet({ baseUrl: "https://msa.example.com", theme: "auto" }),
    /frame\?theme=auto/,
  );

  const doc = (theme: "light" | "dark" | "auto") =>
    embedDocumentHtml({
      docs: [],
      introParagraphs: [],
      footerLines: [],
      accentColor: "#1d4ed8",
      theme,
      indexHref: "https://x/legal",
      recordVisits: false,
    });
  assert.match(doc("light"), /<html lang="en-US" data-sm-embed-theme="light">/);
  assert.match(doc("auto"), /<html lang="en-US">/);
  assert.match(doc("dark"), /<html lang="en-US" data-sm-embed-theme="dark">/);
});

// ──────────────────────────────────────────────────────────────────────
// AC 4 — the embed palette and the agreement body
// ──────────────────────────────────────────────────────────────────────

/** The operator's accent, as settings.ts validates it: a hex. */
const ACCENT = "#1d4ed8";

const CSS = embedCss(ACCENT);

/** The declarations inside one `{...}` block, by selector prefix. */
function block(css: string, selector: string): string {
  const at = css.indexOf(selector + "{");
  assert.notEqual(at, -1, `selector ${selector} missing from the embed stylesheet`);
  const open = at + selector.length + 1;
  const close = css.indexOf("}", open);
  assert.notEqual(close, -1, `unterminated block for ${selector}`);
  return css.slice(open, close);
}

function vars(declarations: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of declarations.matchAll(/(--[a-z-]+)\s*:\s*([^;]+)/g)) {
    out.set(m[1], m[2].trim());
  }
  return out;
}

test("the embed's light palette is AAA on a white host and pairs with its own surface", () => {
  const light = vars(block(CSS, ":root"));
  const dark = vars(block(CSS, '@media (prefers-color-scheme: dark){:root'));

  // Each palette carries its OWN surface. The file's comment explains why:
  // a `--legal-bg` on :root alone lets a pinned-light embed on a dark OS
  // paint #0f172a text on the dark palette's #0f172a surface.
  assert.equal(light.get("--legal-bg"), "transparent");
  assert.equal(dark.get("--legal-bg"), "#0f172a");

  // Same key set in both, or the pair drifts apart over a couple of tweaks.
  const lightKeys = [...light.keys()].filter((k) => k !== "--legal-accent").sort();
  assert.deepEqual(lightKeys, [...dark.keys()].sort(), "the two palettes must declare the same tokens");

  // AC 3/AC 4: every light token that paints text clears AA against white,
  // and the two muted tiers are held to AAA — they are what AC 3 rejected at
  // 4.76:1 (`--legal-faint` was #64748b).
  for (const token of ["--legal-fg", "--legal-link"]) {
    const hex = light.get(token)!;
    assert.ok(
      contrast(hex, WHITE) >= AA_NORMAL,
      `${token} ${hex} is ${ratio(hex, WHITE)}:1 on a white host`,
    );
  }
  for (const token of ["--legal-muted", "--legal-faint"]) {
    const hex = light.get(token)!;
    assert.ok(
      contrast(hex, WHITE) >= AAA_NORMAL,
      `${token} ${hex} is only ${ratio(hex, WHITE)}:1 on a white host — AC 3 wants ` +
        `a very dark gray for small meta, not a shade that scrapes past AA`,
    );
  }
  // Ordering: fg darkest, then muted, then faint. If this inverts the
  // stylesheet's emphasis reads backwards.
  assert.ok(contrast(light.get("--legal-fg")!, WHITE) > contrast(light.get("--legal-muted")!, WHITE));
  assert.ok(contrast(light.get("--legal-muted")!, WHITE) > contrast(light.get("--legal-faint")!, WHITE));

  // The pinned selectors must carry the FULL palettes, not a subset.
  const pinnedLight = vars(block(CSS, 'html[data-sm-embed-theme="light"]'));
  const pinnedDark = vars(block(CSS, 'html[data-sm-embed-theme="dark"]'));
  assert.deepEqual([...pinnedLight.entries()].sort(), lightKeys.map((k) => [k, light.get(k)!]).sort());
  assert.deepEqual([...pinnedDark.entries()].sort(), [...dark.entries()].sort());
});

test("the embed's dark palette stays readable on its own dark surface", () => {
  const dark = vars(block(CSS, '@media (prefers-color-scheme: dark){:root'));
  const surface = dark.get("--legal-bg")!;
  for (const token of ["--legal-fg", "--legal-muted", "--legal-faint", "--legal-link"]) {
    const hex = dark.get(token)!;
    assert.ok(
      contrast(hex, surface) >= AA_NORMAL,
      `${token} ${hex} is ${ratio(hex, surface)}:1 on ${surface}`,
    );
  }
});

test("agreement body copy uses --legal-fg, never a muted tier", () => {
  // AC 4 by name. These four selectors carry the clauses a customer agrees
  // to; `.sm-l-intro` is the operator's prose above them.
  for (const selector of [".sm-l-p", ".sm-l-ol", ".sm-l-ul", ".sm-l-quote", ".sm-l-intro"]) {
    const declarations = block(CSS, selector);
    assert.match(
      declarations,
      /color:var\(--legal-fg\)/,
      `${selector} must paint body copy with --legal-fg`,
    );
    assert.doesNotMatch(
      declarations,
      /--legal-muted|--legal-faint/,
      `${selector} is body copy and must not use a muted tier (AC 4)`,
    );
  }
  // Table cells inherit from .sm-l-body, which is --legal-fg. Pin that, since
  // AC 2 names table cells explicitly.
  assert.match(block(CSS, ".sm-l-body"), /color:var\(--legal-fg\)/);
  assert.doesNotMatch(block(CSS, ".sm-l-th,.sm-l-td"), /--legal-muted|--legal-faint/);
});

// ──────────────────────────────────────────────────────────────────────
// SHA-5892 / GH #49 — the pages that inject this stylesheet onto the app's
// OPAQUE WHITE body
//
// What the tests above cannot see. They measure the light palette against
// white and the dark palette against #0f172a: each against its OWN surface.
// The defect Sean reported was the CROSS pair. Four pages render this
// stylesheet inside the root layout, whose `<body>` is
// `bg-white text-slate-900`, and the sheet's `html,body{background:...}` is
// an element selector (0,0,2) that cannot beat Tailwind's `.bg-white` class
// (0,1,0) — so on a dark-mode OS the surface stayed white while the
// agreement text resolved to the dark palette's #e2e8f0: 1.23:1, on the page
// a client is asked to sign, before and after signing.
//
// So the tests below resolve the stylesheet THE WAY A BROWSER WOULD for a
// visitor whose `prefers-color-scheme` is dark, and they take the palette
// from each page's own source rather than from this file's hopes.
//
// The GH #19 precedent is that the defence has to catch the next page
// somebody writes, so the scan below resolves the local BINDING instead of
// matching the callee's spelling. Measured, by the fixture test that follows
// it, these shapes are scanned:
//
//   * a bare `embedCss(...)` call, whatever it was imported from — which is
//     also what keeps the frame's own call inside the declaring module, where
//     there is no import declaration to resolve;
//   * any local name a named import of `lib/legal/embedDocument` binds to
//     `embedCss`, so `import { embedCss as legalCss }` -> `legalCss(...)`
//     lands;
//   * `<ns>.embedCss(...)` for an `import * as ns` of that same module.
//
// Which module an import came from is decided by RESOLVING the specifier, so
// `@/lib/legal/embedDocument` and a relative path to the same file are the
// same import under either binding form.
//
// What it does not follow is a callee whose name is neither of those — an
// aliased re-export through a shim, or the function stashed in a variable
// before being called. Those ship unscanned, and the last two fixture rows
// pin that boundary so it cannot widen without somebody editing them. The
// bare-name rule separately over-matches an unrelated `embedCss` from some
// other module: that is the safe direction, a false red somebody has to look
// at rather than a silent pass.
// ──────────────────────────────────────────────────────────────────────

/** This repo's own copy of the module under scan, repo-relative and
 *  extensionless — what an import specifier has to resolve to in order to be
 *  the `embedCss` these tests are about. */
const EMBED_MODULE = "src/lib/legal/embedDocument";

/** An import specifier as a repo-relative path, resolved the way the
 *  tsconfig paths do: `@/x` is `src/x`, and a relative specifier hangs off
 *  the importing file. A bare package name is nothing in this repo.
 *
 *  `fromRel` is `/`-separated, the same contract `WHITE_BODY_PAGES` below
 *  already relies on. Specifiers carry no file extension to strip: none in
 *  src or tests does, and `allowImportingTsExtensions` is off, so a `.ts`
 *  specifier would not compile in the first place. */
function resolveSpecifier(fromRel: string, specifier: string): string | null {
  if (specifier.startsWith("@/")) return path.posix.join("src", specifier.slice(2));
  if (specifier.startsWith(".")) {
    return path.posix.join(path.posix.dirname(fromRel), specifier);
  }
  return null;
}

/** Is this callee one of the bindings that reach `embedCss`?
 *
 *  `locals` are the identifiers bound to it by a named import (plus the bare
 *  name itself); `namespaces` are the `import * as ns` names of its module. */
function isEmbedCssCallee(
  callee: ts.Expression,
  locals: Set<string>,
  namespaces: Set<string>,
): boolean {
  if (ts.isIdentifier(callee)) return locals.has(callee.text);
  if (ts.isPropertyAccessExpression(callee)) {
    return (
      callee.name.text === "embedCss" &&
      ts.isIdentifier(callee.expression) &&
      namespaces.has(callee.expression.text)
    );
  }
  return false;
}

/** Every CALL to `embedCss` in the given sources, with its arguments.
 *
 *  Parsed, not grepped. What has to be graded is the ARGUMENT LIST —
 *  `embedCss(accent)` and `embedCss(accent, { palette: "light" })` are the
 *  same identifier and opposite behaviours — and a regex over source text
 *  cannot tell a call from the same words inside a doc comment or a string.
 *  Both of those exist in this repo: the function's own JSDoc names its call
 *  shapes. The declaration is not a call and so is absent by construction.
 *
 *  Takes its sources as an argument rather than reading `SRC_FILES` itself,
 *  so the matching boundary described above is gradeable from fixtures. */
function embedCssCallSites(sources: { rel: string; text: string }[]): {
  rel: string;
  args: string;
}[] {
  const out: { rel: string; args: string }[] = [];
  for (const { rel, text } of sources) {
    if (!text.includes("embedCss")) continue;
    const source = ts.createSourceFile(rel, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);

    // Seeded with the bare name: the frame's call at embedDocument.ts sits
    // inside the declaring module and has no import to resolve.
    const locals = new Set<string>(["embedCss"]);
    const namespaces = new Set<string>();
    for (const stmt of source.statements) {
      if (!ts.isImportDeclaration(stmt) || !ts.isStringLiteral(stmt.moduleSpecifier)) continue;
      if (resolveSpecifier(rel, stmt.moduleSpecifier.text) !== EMBED_MODULE) continue;
      const bindings = stmt.importClause?.namedBindings;
      if (!bindings) continue;
      if (ts.isNamespaceImport(bindings)) {
        namespaces.add(bindings.name.text);
        continue;
      }
      for (const element of bindings.elements) {
        // `propertyName` is the imported name when the binding is aliased;
        // `name` is always the local one.
        if ((element.propertyName ?? element.name).text === "embedCss") {
          locals.add(element.name.text);
        }
      }
    }

    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && isEmbedCssCallee(node.expression, locals, namespaces)) {
        out.push({ rel, args: node.arguments.map((a) => a.getText(source)).join(", ") });
      }
      ts.forEachChild(node, visit);
    };
    ts.forEachChild(source, visit);
  }
  return out;
}

const CALL_SITES = embedCssCallSites(
  SRC_FILES.map((file) => ({ rel: path.relative(ROOT, file), text: read(file) })),
);

/** The import shapes a new white-body page could reach `embedCss` through,
 *  as source text the scanner is fed directly.
 *
 *  These exist because the predicate above is the whole defence: a page the
 *  scan cannot see ships `#e2e8f0` on `#ffffff` at 1.23:1 with this suite
 *  fully green. Regressing `isEmbedCssCallee` to the bare-identifier match it
 *  replaced (`node.expression.getText(source) === "embedCss"`) leaves the
 *  first and fifth rows passing and turns the alias and namespace rows red. */
const SCANNER_FIXTURES: {
  what: string;
  rel: string;
  text: string;
  expect: string[];
}[] = [
  {
    what: "a plain named import — the shape today's four pages use",
    rel: "src/app/fixture/page.tsx",
    text: `import { embedCss } from "@/lib/legal/embedDocument";\nconst css = embedCss(accent);\n`,
    expect: ["accent"],
  },
  {
    what: "the same import under an alias",
    rel: "src/app/fixture/page.tsx",
    text:
      `import { embedCss as legalCss } from "@/lib/legal/embedDocument";\n` +
      `const css = legalCss(accent);\n`,
    expect: ["accent"],
  },
  {
    what: "a namespace import, called through the namespace",
    rel: "src/app/fixture/page.tsx",
    text:
      `import * as legal from "@/lib/legal/embedDocument";\n` +
      `const css = legal.embedCss(accent);\n`,
    expect: ["accent"],
  },
  {
    what: "an alias reached through a relative specifier, with its arguments",
    rel: "src/app/legal/[slug]/page.tsx",
    text:
      `import { embedCss as sheet } from "../../../lib/legal/embedDocument";\n` +
      `const css = sheet(accent, { palette: "light" });\n`,
    expect: ['accent, { palette: "light" }'],
  },
  {
    what: "the declaring module's own call, which has no import to resolve",
    rel: "src/lib/legal/embedDocument.ts",
    text: `export function embedCss(a: string) {\n  return a;\n}\nconst css = embedCss(accent);\n`,
    expect: ["accent"],
  },
  // The two false positives the parse already rejects. A regression here is a
  // red check on a tree that is actually fine, which is its own kind of bad.
  {
    what: "the call shape named only in a doc comment and a string literal",
    rel: "src/app/fixture/page.tsx",
    text:
      `import { embedCss } from "@/lib/legal/embedDocument";\n` +
      `/** Call embedCss(accent) for the auto palette. */\n` +
      `const note = "embedCss(accent)";\n`,
    expect: [],
  },
  {
    what: "`embedCss` on a namespace import of an unrelated module",
    rel: "src/app/fixture/page.tsx",
    text: `import * as other from "@/lib/legal/embed";\nconst css = other.embedCss(accent);\n`,
    expect: [],
  },
  {
    // Only `embedCss` off the namespace, not every member of it: the draft
    // page already imports `renderEmbedBody` from this module alongside it,
    // and a second row here would grade the wrong argument list.
    what: "the right namespace, but the sibling member stays out",
    rel: "src/app/fixture/page.tsx",
    text:
      `import * as legal from "@/lib/legal/embedDocument";\n` +
      `const body = legal.renderEmbedBody(doc);\n` +
      `const css = legal.embedCss(accent, { palette: "light" });\n`,
    expect: ['accent, { palette: "light" }'],
  },
  // The boundary, pinned rather than claimed. These two shapes are NOT
  // scanned, and that is a real hole — a page built either way ships the auto
  // palette past this suite. Neither exists in the repo and neither is a
  // shape our pages reach for, so the cost of following them (a module graph
  // instead of one file's imports) buys nothing today. If that changes, these
  // rows go red and whoever widens the scan updates them deliberately.
  {
    what: "an aliased RE-EXPORT through a shim — a known gap, not a desire",
    rel: "src/app/fixture/page.tsx",
    text: `import { embedCss as sheet } from "@/lib/legal/shim";\nconst css = sheet(accent);\n`,
    expect: [],
  },
  {
    what: "the function stashed in a variable first — a known gap, not a desire",
    rel: "src/app/fixture/page.tsx",
    text:
      `import { embedCss } from "@/lib/legal/embedDocument";\n` +
      `const sheet = embedCss;\n` +
      `const css = sheet(accent);\n`,
    expect: [],
  },
];

test("the embedCss scan resolves the local binding, not the callee's spelling", () => {
  for (const fixture of SCANNER_FIXTURES) {
    assert.deepEqual(
      embedCssCallSites([{ rel: fixture.rel, text: fixture.text }]),
      fixture.expect.map((args) => ({ rel: fixture.rel, args })),
      `${fixture.what}: expected ${fixture.expect.length} call site(s) in\n${fixture.text}`,
    );
  }

  // All three import forms in one file, so the sets are not just read one at
  // a time — and the arguments stay attached to the right call.
  const mixed = {
    rel: "src/app/fixture/page.tsx",
    text:
      `import { embedCss, renderEmbedBody } from "@/lib/legal/embedDocument";\n` +
      `import * as legal from "@/lib/legal/embedDocument";\n` +
      `import { embedCss as legalCss } from "@/lib/legal/embedDocument";\n` +
      `const a = embedCss(accent);\n` +
      `const b = legalCss(accent, { palette: "light" });\n` +
      `const c = legal.embedCss(accent, {});\n`,
  };
  assert.deepEqual(
    embedCssCallSites([mixed]).map((s) => s.args),
    ["accent", 'accent, { palette: "light" }', "accent, {}"],
  );
});

/** The one call that must KEEP both palettes: the standalone frame document,
 *  which lands in an iframe on the MSP's own site and takes `auto` / `light`
 *  / `dark` from there. Its theme is the host page's business. */
const FRAME_CSS_CALL = "src/lib/legal/embedDocument.ts";

/** The pages that render the stylesheet inside the app's white layout. */
const WHITE_BODY_PAGES = [
  ["src/app/msa/[token]/page.tsx", "the recipient's signing page"],
  ["src/app/legal/[slug]/page.tsx", "the public current-version page"],
  ["src/app/legal/[slug]/[version]/page.tsx", "the public version page"],
  ["src/app/documents/[slug]/draft/page.tsx", "the operator's draft preview"],
  ["src/app/sends/[id]/preview/page.tsx", "the operator's send preview"],
] as const;

const PINNED_LIGHT = /palette\s*:\s*"light"/;

test("no page outside the embed frame injects the auto-palette stylesheet", () => {
  assert.ok(
    CALL_SITES.length >= WHITE_BODY_PAGES.length + 1,
    `the scanner found ${CALL_SITES.length} embedCss call sites — it is reading nothing`,
  );

  for (const [file, what] of WHITE_BODY_PAGES) {
    assert.ok(
      CALL_SITES.some((s) => s.rel === file),
      `${what} (${file}) no longer calls embedCss — move this row rather than drop it`,
    );
  }

  for (const site of CALL_SITES) {
    if (site.rel === FRAME_CSS_CALL) continue;
    assert.match(
      site.args,
      PINNED_LIGHT,
      `${site.rel} injects embedCss(${site.args.trim()}) — a page on the app's white ` +
        `body must pass { palette: "light" }, or a dark-mode visitor reads #e2e8f0 ` +
        `on white at ${ratio("#e2e8f0", WHITE)}:1`,
    );
  }

  const frame = CALL_SITES.filter((s) => s.rel === FRAME_CSS_CALL);
  assert.equal(frame.length, 1, "the frame document must build its stylesheet exactly once");
  assert.doesNotMatch(
    frame[0].args,
    PINNED_LIGHT,
    "the embed frame keeps BOTH palettes — it is a standalone document on somebody " +
      "else's page and its theme comes from the host, not from us",
  );
});

/** The custom properties a browser actually resolves for one visitor.
 *  These pages set no `data-sm-embed-theme`, so the pinned selectors never
 *  match and the `prefers-color-scheme` block — same specificity, later in
 *  the sheet — is what wins when the visitor's OS is dark. */
function resolvedVars(css: string, opts: { prefersDark: boolean }): Map<string, string> {
  const resolved = vars(block(css, ":root"));
  const media = '@media (prefers-color-scheme: dark){:root';
  if (opts.prefersDark && css.includes(`${media}{`)) {
    for (const [name, value] of vars(block(css, media))) resolved.set(name, value);
  }
  return resolved;
}

/** The stylesheet a page actually ships, built from the arguments in its own
 *  source — so a page that asks for the auto palette is measured as the auto
 *  palette, which is what makes this fail on the unfixed tree. */
function pageCss(rel: string): string {
  const site = CALL_SITES.find((s) => s.rel === rel);
  assert.ok(site, `${rel} does not call embedCss`);
  return PINNED_LIGHT.test(site.args) ? embedCss(ACCENT, { palette: "light" }) : embedCss(ACCENT);
}

test("a dark-mode visitor still reads dark agreement text on every white-body page", () => {
  for (const [file, what] of WHITE_BODY_PAGES) {
    const css = pageCss(file);
    const asDarkVisitor = resolvedVars(css, { prefersDark: true });
    const asLightVisitor = resolvedVars(css, { prefersDark: false });

    // The agreement body. AAA rather than AA: the light palette's own band
    // is 17.85:1 and this is contract text somebody is signing.
    const fg = asDarkVisitor.get("--legal-fg")!;
    assert.ok(
      contrast(fg, WHITE) >= AAA_NORMAL,
      `${what}: a dark-mode visitor gets agreement body text ${fg} on the layout's ` +
        `white body — ${ratio(fg, WHITE)}:1, and WCAG AA's floor is ${AA_NORMAL}:1`,
    );
    assert.equal(
      fg,
      asLightVisitor.get("--legal-fg"),
      `${what}: the agreement's colour must not depend on the visitor's OS setting`,
    );

    // The meta, footer and links that the stylesheet paints on the same page.
    for (const token of ["--legal-muted", "--legal-faint", "--legal-link"]) {
      const hex = asDarkVisitor.get(token)!;
      assert.ok(
        contrast(hex, WHITE) >= AA_NORMAL,
        `${what}: ${token} resolves to ${hex} for a dark-mode visitor — ` +
          `${ratio(hex, WHITE)}:1 on the white body`,
      );
    }

    // And the sheet must not declare a surface it cannot win: `html,body`
    // loses to `.bg-white`, so a `--legal-bg` here only ever desynchronises
    // the pair that got measured.
    assert.doesNotMatch(
      block(css, "html,body"),
      /background/,
      `${what}: this stylesheet must not try to paint a surface Tailwind's ` +
        `bg-white class owns`,
    );
  }
});

// The frame's stylesheet, byte for byte, as it shipped before the
// pinned-light option existed: captured from `embedCss("#1d4ed8")` at
// 582a1d0 (SHA-5875, the commit GH #49 was filed against). A golden file
// rather than an expectation derived from the function under test, because
// the only thing that can prove the new argument is ADDITIVE is the bytes.
// Regenerate it deliberately, in the same commit as any change to the
// shared half of the stylesheet:
//
//   node --conditions=react-server --import tsx -e 'import {embedCss} from \
//     "./src/lib/legal/embedDocument.ts"; process.stdout.write(embedCss("#1d4ed8")+"\n")' \
//     > tests/ui/_embed-css-default.css
const DEFAULT_CSS = read(path.join(ROOT, "tests/ui/_embed-css-default.css")).replace(/\n$/, "");

test("embedCss with no options is byte-identical to the stylesheet the frame shipped", () => {
  assert.equal(embedCss(ACCENT), DEFAULT_CSS);
  assert.equal(embedCss(ACCENT, {}), DEFAULT_CSS);
  assert.equal(embedCss(ACCENT, { palette: "auto" }), DEFAULT_CSS);

  // …and the frame's document still carries exactly those bytes, so the
  // embed tests above are measuring the embed that ships.
  const doc = embedDocumentHtml({
    docs: [],
    introParagraphs: [],
    footerLines: [],
    accentColor: ACCENT,
    theme: "auto",
    indexHref: "https://x/legal",
    recordVisits: false,
  });
  assert.ok(
    doc.includes(`<style>${DEFAULT_CSS}</style>`),
    "the frame document must embed the default stylesheet verbatim",
  );
});

test('palette:"light" drops exactly the three rules that can go dark', () => {
  // EMBED_DARK_VARS, spelled out here rather than imported: #49 forbids
  // changing the dark palette, which is correct against its own #0f172a
  // surface and load-bearing for the frame's pinned-dark theme.
  const DARK_VARS =
    "--legal-fg:#e2e8f0;--legal-muted:#cbd5e1;--legal-faint:#94a3b8;" +
    "--legal-rule:#334155;--legal-link:#93c5fd;--legal-bg:#0f172a;";

  const auto = embedCss(ACCENT).split("\n");
  const pinned = embedCss(ACCENT, { palette: "light" }).split("\n");

  assert.deepEqual(
    auto.filter((line) => !pinned.includes(line)),
    [
      `@media (prefers-color-scheme: dark){:root{${DARK_VARS}}}`,
      `html[data-sm-embed-theme="dark"]{${DARK_VARS}}`,
      "html,body{margin:0;padding:0;background:var(--legal-bg);}",
    ],
    "pinned light must drop the dark palette and the surface declaration — and " +
      "nothing else, or the recipient's copy and the embed drift apart",
  );
  assert.deepEqual(
    pinned.filter((line) => !auto.includes(line)),
    ["html,body{margin:0;padding:0;}"],
    "pinned light must ADD nothing but the margin reset it kept",
  );
  assert.ok(embedCss(ACCENT).includes(DARK_VARS), "the dark palette itself is unchanged");
});

// ──────────────────────────────────────────────────────────────────────
// GH #49 — the chrome around the agreement on /msa/[token]
//
// Not the palette this time: the Tailwind utilities the signing page and its
// accept panel draw with. Resolved through the same split tailwind.config.ts
// makes — `textColor.slate` is remapped, EVERY other utility resolves to
// stock Tailwind, backgrounds included — so a row below is the colour a
// browser paints, not the colour the class name suggests.
// ──────────────────────────────────────────────────────────────────────

const SIGNING_PAGE = "src/app/msa/[token]/page.tsx";
const ACCEPT_PANEL = "src/components/sends/AcceptPanel.tsx";

/** Tailwind's own default scales, read from the installed package rather
 *  than transcribed into this file. */
const STOCK = stockColors as unknown as Record<string, Record<string, string>>;

/** A `text-*` class -> the hex a browser paints, via `theme.textColor`. */
function textHex(cls: string): string {
  if (cls === "text-white") return WHITE;
  const slate = /^text-slate-(\d+)$/.exec(cls);
  if (slate) {
    const hex = READABLE_SLATE_TEXT[slate[1]];
    assert.ok(hex, `the readable ramp does not define ${cls}`);
    return hex;
  }
  const other = /^text-([a-z]+)-(\d+)$/.exec(cls);
  assert.ok(other, `${cls} is not a text utility this table can resolve`);
  const hex = STOCK[other[1]]?.[other[2]];
  assert.ok(hex, `tailwind defines no colour for ${cls}`);
  return hex;
}

/** A `bg-*` class -> the hex a browser paints. `theme.extend.colors` is
 *  deliberately empty, so this is stock slate even where text is not. */
function bgHex(cls: string): string {
  if (cls === "bg-white") return WHITE;
  const m = /^bg-([a-z]+)-(\d+)$/.exec(cls);
  assert.ok(m, `${cls} is not a background utility this table can resolve`);
  const hex = STOCK[m[1]]?.[m[2]];
  assert.ok(hex, `tailwind defines no colour for ${cls}`);
  return hex;
}

/** The root layout's default text colour, which everything unpainted
 *  inherits. The layout is pinned to `bg-white text-slate-900` by the
 *  "operator app is pinned light" test above. */
const INHERITED = "text-slate-900";

/** Every text-on-background pair a recipient meets on /msa/[token].
 *
 *  Every `markup` string is asserted present in `file`, so a class change
 *  cannot leave a row here measuring a colour the page has stopped using —
 *  the failure mode of every hand-written colour table. */
const SIGNING_PAIRS: {
  what: string;
  file: string;
  markup: string[];
  text: string;
  bg: string;
}[] = [
  // The page itself.
  {
    what: "agreement title",
    file: SIGNING_PAGE,
    markup: ['<h1 className="text-2xl font-bold">'],
    text: INHERITED,
    bg: "bg-white",
  },
  {
    what: 'the meta line ("v1 · prepared for …")',
    file: SIGNING_PAGE,
    markup: ['className="mt-1 text-sm text-slate-500"'],
    text: "text-slate-500",
    bg: "bg-white",
  },
  {
    what: "the footer note about forwarding the link",
    file: SIGNING_PAGE,
    markup: ['className="mt-10 border-t border-slate-200 pt-4 text-xs text-slate-500"'],
    text: "text-slate-500",
    bg: "bg-white",
  },
  {
    what: "the accepted banner",
    file: SIGNING_PAGE,
    markup: ['border border-green-300 bg-green-50 p-4 text-sm'],
    text: "text-green-900",
    bg: "bg-green-50",
  },
  {
    what: "the declined / superseded banner",
    file: SIGNING_PAGE,
    markup: ['border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900'],
    text: "text-amber-900",
    bg: "bg-amber-50",
  },
  {
    what: "the accept/decline flash, success",
    file: SIGNING_PAGE,
    markup: ['"border-green-300 bg-green-50"'],
    text: INHERITED,
    bg: "bg-green-50",
  },
  {
    what: "the accept/decline flash, failure",
    file: SIGNING_PAGE,
    markup: ['"border-red-300 bg-red-50"'],
    text: INHERITED,
    bg: "bg-red-50",
  },
  // The accept panel, which sits on the same white page.
  {
    what: "the panel heading",
    file: ACCEPT_PANEL,
    markup: ['<h2 className="text-lg font-semibold">'],
    text: INHERITED,
    bg: "bg-white",
  },
  {
    what: "the electronic-signature notice",
    file: ACCEPT_PANEL,
    markup: ['className="mt-1 text-sm text-slate-600"'],
    text: "text-slate-600",
    bg: "bg-white",
  },
  {
    what: "the Accept button, enabled",
    file: ACCEPT_PANEL,
    markup: ['className="rounded bg-slate-900 px-5 py-2.5 text-white'],
    text: "text-white",
    bg: "bg-slate-900",
  },
  {
    what: "the Accept button, disabled",
    file: ACCEPT_PANEL,
    markup: ['disabled:bg-slate-200 disabled:text-slate-900'],
    text: "text-slate-900",
    bg: "bg-slate-200",
  },
  {
    what: "the cue saying why Accept is disabled",
    file: ACCEPT_PANEL,
    markup: ['<p className="text-slate-600">'],
    text: "text-slate-600",
    bg: "bg-white",
  },
  {
    what: "the name field's placeholder",
    file: ACCEPT_PANEL,
    markup: ["placeholder:text-slate-400", 'placeholder="Type your full legal name"'],
    text: "text-slate-400",
    bg: "bg-white",
  },
  {
    what: "the decline reason's placeholder",
    file: ACCEPT_PANEL,
    markup: ["placeholder:text-slate-400", 'placeholder="Not proceeding at this time"'],
    text: "text-slate-400",
    bg: "bg-white",
  },
  {
    what: "the Confirm decline button",
    file: ACCEPT_PANEL,
    markup: ['className="rounded border border-amber-400 px-3 py-1.5 text-amber-800"'],
    text: "text-amber-800",
    bg: "bg-white",
  },
  {
    what: "the decline opener",
    file: ACCEPT_PANEL,
    markup: ['className="text-slate-600 underline"'],
    text: "text-slate-600",
    bg: "bg-white",
  },
];

test("every text pair a recipient sees on the signing page clears AA", () => {
  for (const pair of SIGNING_PAIRS) {
    const source = read(path.join(ROOT, pair.file));
    for (const markup of pair.markup) {
      assert.ok(
        source.includes(markup),
        `${pair.file} no longer contains ${JSON.stringify(markup)} — ` +
          `"${pair.what}" moved, so this row is measuring a colour the page does not use`,
      );
    }
    const fg = textHex(pair.text);
    const bg = bgHex(pair.bg);
    assert.ok(
      contrast(fg, bg) >= AA_NORMAL,
      `${pair.what}: ${pair.text} (${fg}) on ${pair.bg} (${bg}) is ${ratio(fg, bg)}:1`,
    );
  }
});

test("the disabled Accept button is readable and still reads as disabled", () => {
  const panel = read(path.join(ROOT, ACCEPT_PANEL));

  // The pairing Sean saw: white on stock slate-400. `textColor.slate` is
  // remapped and `bg-slate-*` is not, so it really was #ffffff on #94a3b8.
  assert.doesNotMatch(
    panel,
    /disabled:bg-slate-400/,
    `the recipient's Accept button must not go back to white on ` +
      `${bgHex("bg-slate-400")} (${ratio(WHITE, bgHex("bg-slate-400"))}:1)`,
  );
  assert.match(panel, /disabled:bg-slate-200 disabled:text-slate-900/);

  const disabledFill = bgHex("bg-slate-200");
  const enabledFill = bgHex("bg-slate-900");
  assert.ok(
    contrast(textHex(INHERITED), disabledFill) >= AA_NORMAL,
    `disabled label is ${ratio(textHex(INHERITED), disabledFill)}:1`,
  );
  assert.ok(
    contrast(textHex("text-white"), enabledFill) >= AA_NORMAL,
    `enabled label is ${ratio(textHex("text-white"), enabledFill)}:1`,
  );

  // Readable is half of it: a disabled control that reads as ENABLED is the
  // other defect. The two fills are far apart and the disabled one is the
  // lighter, which is what "greyed out" means on a white page.
  assert.ok(
    contrast(disabledFill, enabledFill) >= AA_NORMAL,
    `the two button states are only ${ratio(disabledFill, enabledFill)}:1 apart`,
  );
  assert.ok(
    luminance(disabledFill) > luminance(enabledFill),
    "the disabled fill must be the lighter of the two",
  );

  // And it says WHY, in the page. A tooltip is not an answer on a phone.
  assert.match(panel, /Type your full name above and tick the box to enable this\./);
});

test("every placeholder on the signing page names a ramp shade", () => {
  const panel = read(path.join(ROOT, ACCEPT_PANEL));
  // A placeholder with no colour of its own is painted by the browser, and
  // what a browser paints is not ours to measure — so the rule is one
  // `placeholder:text-*` per `placeholder=`, counted rather than spot-checked.
  const fields = [...panel.matchAll(/\splaceholder="/g)].length;
  const painted = [...panel.matchAll(/\bplaceholder:text-slate-400\b/g)].length;
  assert.ok(fields > 0, "the accept panel has no placeholders at all — scan broken?");
  assert.equal(
    painted,
    fields,
    `${fields} placeholder(s) in the accept panel but ${painted} painted from the ramp`,
  );
  // The shade itself, measured. Light enough to still read as a hint next to
  // the near-black value the field will hold, dark enough to clear AA.
  assert.ok(contrast(textHex("text-slate-400"), WHITE) >= AA_NORMAL);
  assert.ok(
    luminance(textHex("text-slate-400")) > luminance(textHex(INHERITED)),
    "a placeholder must stay lighter than the text a recipient types into the field",
  );
});
