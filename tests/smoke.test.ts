import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

// Scaffold smoke tests: the schema stays SQLite (self-host requirement) and
// .env.example never grows a real-looking value.
test("prisma datasource is sqlite with env-provided url", () => {
  const schema = readFileSync(
    path.join(process.cwd(), "prisma", "schema.prisma"),
    "utf8",
  );
  assert.match(schema, /provider\s*=\s*"sqlite"/);
  assert.match(schema, /url\s*=\s*env\("DATABASE_URL"\)/);
});

test(".env.example contains placeholders only", () => {
  const env = readFileSync(path.join(process.cwd(), ".env.example"), "utf8");
  for (const line of env.split("\n")) {
    const m = line.match(/^([A-Z0-9_]+)=(.*)$/);
    if (!m) continue;
    const [, name, raw] = m;
    const value = raw.replace(/^"|"$/g, "");
    // Non-secret structural defaults (paths, ports, flags, limits) may ship
    // with a value; anything resembling a credential must be empty.
    if (
      ["DATABASE_URL", "APP_BASE_URL", "SMTP_PORT", "SMTP_SECURE", "API_RATE_LIMIT_PER_MINUTE"].includes(name)
    )
      continue;
    assert.equal(value, "", `${name} must ship empty in .env.example`);
  }
});

// ── No source file is secretly binary (SHA-5828) ────────────────────────────
//
// A raw 0x00 byte reached tests/email/stored-credential-e2e.test.ts: the RFC
// 4616 separator written as a literal NUL instead of the escape `"\0"`. It
// compiled, it ran, and it passed — but `file` reported the file as `data`,
// and grep, git grep and ripgrep all treat a NUL-bearing file as binary and
// SKIP it with no error.
//
// That is why this guard is worth its lines rather than just the one-character
// fix: several fences in this repo ARE greps over the source tree
// (tests/legal/debrand.test.ts, tests/ui/readable-text.test.ts,
// tests/legal/salt-exposure.test.ts). A file that grep silently skips is a
// file those fences silently stop covering, so one stray escape could park a
// forbidden brand string or a leaked salt outside every scan while the suite
// stayed green. Asserting the bytes closes that off at the source.
const TEXT_ROOTS = ["src", "tests", "prisma", "scripts", "docs"] as const;
const TEXT_EXTENSIONS = [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".md", ".prisma", ".css", ".sql", ".sh", ".yml", ".yaml"];

// Paths are composed from this file's own TEXT_ROOTS constant, never from
// input — the same reason tests/legal/debrand.test.ts and
// tests/ui/readable-text.test.ts disable this rule for their source walks.
function collectTextFiles(dir: string, out: string[] = []): string[] {
  // eslint-disable-next-line security/detect-non-literal-fs-filename
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".next") continue;
    const full = path.join(dir, entry);
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    if (statSync(full).isDirectory()) collectTextFiles(full, out);
    else if (TEXT_EXTENSIONS.includes(path.extname(entry))) out.push(full);
  }
  return out;
}

test("no tracked source file contains a raw NUL byte", () => {
  const repo = process.cwd();
  const files = TEXT_ROOTS.flatMap((root) => collectTextFiles(path.join(repo, root)));
  // A floor, so a broken walk cannot pass this by scanning nothing.
  assert.ok(files.length > 100, `expected a real file list, walked ${files.length}`);

  const binary = files.filter((file) =>
    // eslint-disable-next-line security/detect-non-literal-fs-filename
    readFileSync(file).includes(0x00),
  );
  assert.deepEqual(
    binary.map((file) => path.relative(repo, file)),
    [],
    'a source file holds a literal NUL; write it as the escape "\\0" instead — ' +
      "grep, git grep and ripgrep skip a NUL-bearing file as binary, which " +
      "silently removes it from every grep-shaped fence in tests/",
  );
});
