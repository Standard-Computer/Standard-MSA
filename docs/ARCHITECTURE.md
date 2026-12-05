# Standard-MSA architecture

Single-tenant, self-hosted legal document platform for one MSP. Next.js (App
Router) + TypeScript + Prisma, SQLite by default. Ported from ShadowPSA's
legal/compliance modules — see `docs/PORT-ASSESSMENT.md` for what comes from
where and why.

## v1 scope (board ruling, 2026-11-18)

**v1 ships the MSA and the HIPAA BAA together**, matching what the upstream
module already does in production. This is a scope statement, not a design
change: the engine is type-agnostic (principle 1), so the BAA is a second
`LegalDocument` row, not a second code path. Concretely:

- Both document types are seeded/importable in v1; the document import and
  public `/legal` surface (SHA-2957) list and serve **all** published
  documents, never a hard-coded MSA.
- Sends, acceptance evidence and update notices (SHA-2959) operate on *a
  document version*, whichever document it belongs to — one engine, both
  types, and any custom type an MSP adds.
- The public API (SHA-2960) takes a document slug/ID on send creation;
  nothing in the contract is MSA-specific.
- Anything genuinely BAA-specific (e.g. BAA-only merge variables) must land
  as data — rows and variable definitions — not as `kind === "baa"` branches.

## Principles

1. **Type-agnostic documents.** MSA and HIPAA BAA both ship in v1 (see scope
   above); a third type must need zero code changes. Document types are rows
   (`LegalDocument`), never enums or `slug === "msa"` branches.
2. **Single tenant.** One install serves one MSP. Settings are singletons;
   there is no org/tenant column anywhere.
3. **No secrets in the repo, and no secret in the database in plaintext.**
   `.env.example` ships placeholders only and CI runs a secret scan — that
   half has not moved. What moved (SHA-5815, Sean's ruling on GH #37) is the
   env-ONLY half: a provider credential the operator chooses in the product
   is stored by the product, encrypted. See § Stored credentials below for
   exactly what that does and does not protect. Nothing is stored in a
   plaintext column, and `src/lib/email/redact.ts` keeps both env and stored
   values out of logs, error columns, HTML and redirects.
4. **Evidence is append-only and frozen at the moment it matters.** Sends
   snapshot the document version, consent text and expiry at send time;
   acceptance rows denormalise version + hash + rendered body; event trails
   are append-only. A **decline** is evidence on the same terms (SHA-5823):
   the `declined` event freezes the body as PRESENTED plus its hash into its
   own `metaJson`, so a later template edit cannot restate what was refused,
   and both endings download as a human-readable PDF and as JSON from
   `/sends/[id]/evidence[/pdf]`. The send-scoped PDF builder is deliberately
   separate from `documentVersionPdf`, which takes no send and so cannot leak
   a recipient onto a public `/legal` download. A frozen body lives in a
   column two surfaces render outward, so BOTH elide it through one shared
   list (`elideBulkyMeta`): the operator's Detail cell, and the REST event
   log, which would otherwise return a merged contract under `sends:read` —
   a scope that cannot read the document anywhere else. Above
   `FROZEN_BODY_MAX_CHARS` the event keeps only the hash, so the freeze can
   never be what makes the write recording a refusal fail.
   Because the trail is evidence, an operator READING it must not appear in
   it. `/sends/[id]/preview` (SHA-5908 / GH #50 §4) renders the recipient's
   own copy from the same frozen variables and performs no write at all: no
   `<AcceptPanel>`, so no read-timer ping and no `viewed` event, and no
   `projectDeliverySignals()` either — idempotent as that is, it APPENDS
   projected events, and `viewed`/`opened` are what the list's "Not clicked"
   and "Not opened" filters read. That is why checking what was sent is a
   screen of its own rather than a link to `/msa/[token]`.
5. **Email failures are data, not exceptions.** The transport returns
   `{ok} | {ok:false, error}`; callers store a skip/failure reason and the
   sweep classifies recipient-attributable (terminal) vs infra (retry).

## Data model

All models live in `prisma/schema.prisma` (already scaffolded; changes are
add-only). The shape, by area:

- **MSP identity/brand** — `MspIdentity`: trading name, legal name, address,
  owner/CEO, notification email, website, venue (governing-law line), logo.
  Written by the onboarding wizard, read by the contract-header renderer,
  footers and email templates. Single row.
- **Documents & versions** — `LegalDocument` (slug, title, kind) ↔
  `LegalDocumentVersion` (per-document integer version, markdown body with
  `{variable}` placeholders, variable defaults, changelog, `publishedAt`).
  "Current" = highest published version in force; drafts are invisible to the
  public surface. One draft per document (partial unique index), published
  versions immutable (trigger).
- **Variables** — the 19-key merge vocabulary (MSP-, recipient- and
  acceptance-sourced) with three render modes: `blanks` (labelled blanks),
  `public` (MSP values filled, recipient values generic — the only mode the
  public site uses, so client data can never leak there), `filled` (per-send).
  The PDF download (SHA-4501) is `public` mode on every surface it is offered
  from, including the operator's own: `src/lib/legal/pdfDocument.ts` takes no
  mode argument, so no call site can ask it for a filled one.
- **Recipients/contacts** — `Recipient`: email, full name, company, legal
  name, address, phone. Deliberately flat — no sites, CRM stages or quote
  links. API and ad-hoc sends create these on the fly from as little as an
  email address.
- **Sends** — `Send`: one outbound document to one recipient; unguessable
  token, FK to the exact `LegalDocumentVersion`, merged variables frozen at
  send time, status (`created|sent|delivered|opened|accepted|declined|
  bounced`), and `origin` (`operator|api`, NULL for rows that predate
  SHA-5893 and never backfilled — a guessed provenance on an evidence row is
  a fact nobody observed). `SendEvent`: append-only lifecycle trail (sent,
  opened, clicked, viewed, accepted…) with IP/UA/meta — this is the
  acceptance evidence.
  `AcceptanceRecord`: 1:1 with an accepted send — timestamp, name, IP, UA,
  signature payload, frozen evidence snapshot.
- **Visit log** — `LegalVisit`: every public `/legal` page and embed-frame
  view; timestamp, path, document/version, IP, UA, referer, region (derived
  from edge headers / local GeoIP when available; never a paid lookup).
  `SiteCheck`: liveness probes of the MSP-site embed with alert state.
- **Update notices** — `UpdateNotice`: which new version, audience
  (all/accepted/selected), per-recipient fan-out and send state.
- **Email provider config** — `EmailProviderConfig`: provider choice
  (smtp2go|sendgrid|smtp), from-address, non-secret settings JSON.
- **Email credentials** — `EmailCredential`: one stored credential per
  provider slug (SMTP password, SMTP2GO key, SendGrid key), AES-256-GCM
  ciphertext with a per-write IV and the auth tag, plus a last-4 and a date
  for the UI. No plaintext column. `AppEncryptionKey`: this instance's
  encryption key, generated on the first credential WRITE when
  `APP_ENCRYPTION_KEY` is unset. `EmailCredentialAudit`: set / replace /
  clear, with actor, provider and timestamp — and **no value column of any
  kind**.
- **API** — `ApiKey`: name + SHA-256 hash; plaintext shown once at creation.

### Datastore

SQLite is the shipped default (`datasource db { provider = "sqlite" }`,
`DATABASE_URL="file:..."`). Rationale in `docs/PORT-ASSESSMENT.md` § Stack
decision. Rules that keep Postgres reachable later:

- No SQLite-only tricks in the schema; keep types/indexes provider-portable.
- JSON payloads are `String` columns with `Json` suffix naming; parse at the
  boundary (works identically on both providers).
- Enforcement that ShadowPSA does with Postgres triggers (append-only
  acceptance/events, immutable published versions) lands as SQLite triggers
  in the C5 migration plus app-level checks as the backstop.

### Stored credentials (SHA-5815, GH #37)

An operator pastes their SMTP password, SMTP2GO key or SendGrid key into
Settings → Email and this instance stores it. Sean's ruling: a one-click
Railway deploy has no env step, so an env-only credential made that screen
impossible to finish. The env vars remain, as optional fallbacks.

How it works:

- **AES-256-GCM**, fresh 12-byte IV per write, auth tag stored beside the
  ciphertext (`src/lib/crypto/secretBox.ts`). Wrong key ⇒ throws; it never
  returns plaintext, and the caller fails closed rather than sending mail
  under a credential it could not read.
- **Fail-closed is scoped to the ACTIVE provider.** `readStoredSecrets()`
  returns what it could decrypt alongside a per-slug map of what it could not,
  and `getEmailConfig()` resolves the active provider first, then refuses only
  if *that* provider's own credential is in the map. A stale row for a provider
  the instance is not using changes nothing: it is never transmitted, so
  failing the chosen provider's send would protect nothing while stopping all
  mail. The all-or-nothing read that did exactly that was SHA-5828.
- **The key** (`src/lib/crypto/appKey.ts`): `APP_ENCRYPTION_KEY` if set and
  parsable; else a persisted `AppEncryptionKey` row; else 32 random bytes
  generated on the first credential write and persisted. Set but unparsable
  fails closed rather than falling through, so a typo cannot silently cause
  writes under a different key.
- **Precedence inverts for credentials, and only for credentials.** Stored
  wins, env is the fallback. Every non-secret setting keeps env-wins. The UI
  reports which source is active per credential.
- **Write-only in the UI.** `type="password"`, no `defaultValue`, no value in
  HTML, JSON, a form default or a `?msg=` redirect. Presence is set / last-4 /
  date — not a length, which is a real hint for a password.
- **Audit** (`EmailCredentialAudit`): set / replace / clear with actor,
  provider and timestamp, written in the same transaction as the change, and
  with no value column of any kind.

**What this does and does not protect — stated honestly, because the generated
key lives in the same database as the ciphertext.** It does **not** protect
against someone who has the database: they have both halves. What it does
protect against is a credential sitting in a plaintext column and travelling
somewhere a database does not — a backup, a log line, an error column, a
`prisma studio` screenshot, a support copy of the DB, a crash report. That is
the realistic exposure for a self-hosted tool, and it is the one this closes.
An operator who wants real at-rest separation sets `APP_ENCRYPTION_KEY`: the
ciphertext is then in the database and the key is not.

One consequence to know before you do it, because this paragraph used to say
"nothing else about the flow changes" and that was not true: any credential
already stored was sealed under the *generated* key, so setting the env key
leaves those rows unreadable. Settings → Email marks each such row
`stored but UNREADABLE`; clear it there and re-paste it, and it is resealed
under the env key. Only the provider you are actually sending with can block a
send that way (see the fail-closed scoping above) — the others are cosmetic
until you switch to them.

## Module boundaries (= delivery lanes)

Each lane owns disjoint files. Shared foundation (scaffold, schema, this doc)
is already landed; lanes extend without editing each other's files.

| Lane | Issue | Owns (new files only) |
|---|---|---|
| Onboarding / identity | SHA-2956 | `src/lib/identity/**`, `src/app/onboarding/**`, `src/app/settings/identity/**`, `src/components/identity/**`, `tests/identity/**` |
| Public /legal + embed + visits + liveness | SHA-2957 | `src/lib/legal/**` (documents, versions, variables, embed, footer, intro, diff, import, pdf), `src/lib/visits/**`, `src/lib/liveness/**`, `src/app/legal/**`, `src/app/api/legal/**`, `src/app/api/cron/liveness/**`, `src/app/embed/**` (snippet generator), `src/app/visits/**` (visit log UI + CSV), `src/components/legal/**`, `tests/legal/**` |
| Email delivery | SHA-2958 | `src/lib/email/**` (contract, gates, failure classification, smtp2go/sendgrid/smtp transports), `src/app/settings/email/**`, `tests/email/**` |
| Sends & acceptance | SHA-2959 | `src/lib/sends/**` (engine, evidence, signature, consent, verify, pdf), `src/lib/notices/**`, `src/app/a/[token]/**` (public signing), `src/app/sends/**` (operator UI), `src/app/api/cron/sweep/**`, `src/components/sends/**`, `tests/sends/**` |
| Public API + packaging | SHA-2960 | `src/app/api/v1/**`, `src/lib/api/**`, `docs/API.md`, `tests/api/**` |
| Operator shell + navigation | SHA-4496 | `src/lib/nav/**`, `src/components/nav/**`, `tests/nav/**`, and the shared `src/app/layout.tsx` + `src/app/page.tsx` (see the navigation note below) |

Cross-lane contracts (who calls whom):

- 2957's `src/lib/legal` is the foundation library; 2959 imports it (render,
  current-version, variables). 2957 lands first among the two.
- 2958's `sendEmail()` contract is the only way any lane sends mail.
- 2956's `MspIdentity` reader is the only source of brand/venue values.
- 2960 is a thin wrapper over 2959's engine; it adds no business logic.

Shared-file rules: `prisma/schema.prisma` is pre-seeded with the full v0
model — lanes only touch it for genuinely new columns, add-only, one lane at
a time. `package.json` dep additions are fine (JSON merges cleanly); note
them in the PR description.

**Navigation — superseded 2026-11-27 (SHA-4496, GH #17).** This paragraph
used to end: *"`src/app/layout.tsx` and the home page belong to SHA-2956;
other lanes add routes, not nav edits."* That was a v0 scaffolding rule to
stop five lanes editing one file at once, and it worked — at the cost of
`/embed` and `/settings/email` shipping complete and then sitting unreachable
from the console, because no lane was allowed to link them and no rule said
anybody had to. Sean filed GH #17 on it. There is now a shared operator
shell, so **the nav is not a file any more**:

- Add a module to **`src/lib/nav/operatorNav.ts`** (`NAV_LINKS` for the left
  rail, `MODULE_CARDS` for the home dashboard). That is the whole edit; no
  lane touches the layout or the home page to get linked.
- `src/app/layout.tsx`, `src/app/page.tsx` and
  `src/components/nav/OperatorShell.tsx` render *from* that table. They stay
  shared files — one lane at a time, as before.
- `tests/nav/links.test.ts` walks `src/app` and **fails when an operator
  screen is neither in the nav nor a sub-screen of something that is.** A
  screen that is only ever reached from inside another one goes in
  `NAV_EXEMPT_SCREENS` with the reason. So "add a route, not nav edits" is
  now exactly backwards: adding an operator screen means claiming a nav
  destination for it, the same bargain `surfaces.ts` already strikes for auth.

## Request surfaces

- **Public, no auth:** `/legal`, `/legal/[slug]` (+version/history/compare),
  `/legal/[slug]/pdf` and `/legal/[slug]/[version]/pdf` (the PDF downloads,
  SHA-4501 — published versions only, since both resolve through
  `src/lib/legal/documents.ts`), `/legal/embed.js`, `/legal/embed/frame`,
  `/msa/[token]` signing pages, `/login`, and `/setup` (first boot, SHA-4455
  — see below). Public pages render variables in `public` mode only.
  The operator's own download, `/documents/[slug]/versions/[version]/pdf`, is
  the one PDF route that is **gated** — it is also the only one that serves a
  draft — and it refuses as a `status` rather than a redirect, because a
  download cannot use a login form.
- **Liveness:** `GET /api/health` returns a fixed `{"ok":true}` to anyone.
  It is the only path that answers `200` in every state of the app, which is
  what a platform healthcheck needs; it deliberately reports no version, no
  migration state and no data (SHA-4455).
- **Operator UI:** everything else — single-operator model at v0 (the MSP),
  gated server-side on a session cookie derived from the operator password
  (`src/lib/auth/**`, SHA-3047). Every operator page, route handler and
  server action calls the guard as its first statement.
  Nothing in the gate is a client-side redirect: a redirect that has already
  shipped the HTML has already shipped the send token.

  The operator chrome reads the same registry (SHA-4496):
  `shouldRenderOperatorNav()` in `src/lib/nav/operatorNav.ts` asks
  `classifyPath()` whether a path is an operator *screen*, so the left nav
  appears exactly where the gate applies and nowhere else. The public legal
  site, `/msa/[token]`, `/login` and `/setup` render as they always did. The
  nav itself enforces nothing and renders no data — it is a fixed list of
  links, identical for every request, and the page's own `requireOperator()`
  still runs first.

  This supersedes the earlier note here that the auth story was "kept
  minimal; hardening is explicitly on the roadmap, not blocking lanes". It
  contradicted `PORT-ASSESSMENT.md` § Auth ("before the operator screens
  ship"), and PORT-ASSESSMENT was right — the screens had already shipped:
  `/sends/[id]` rendered the accept token and `/sends/[id]/evidence`
  returned recipient email, address, phone, IP and user agent, both off a
  sequential integer id on an unauthenticated path. Sean ordered the fix on
  2026-11-18 (SHA-3047), which settles the question: **this split is
  load-bearing, not aspirational.** `src/lib/auth/surfaces.ts` is the
  machine-readable copy of the list, and `tests/auth/coverage.test.ts` fails
  the build when a route under `src/app` is unclassified or an operator
  route forgets the guard. Adding a route means classifying it there.

  **Where the password comes from (SHA-4455).** `OPERATOR_PASSWORD` is still
  the first source and still wins wherever it is set. It is no longer the
  only one: a one-click deploy has no shell in which to set a variable, and
  the alternative — shipping a default password in a public template — is a
  published credential for every instance ever deployed from it. So an
  instance with no `OPERATOR_PASSWORD` is *unclaimed*: operator screens
  redirect to `/setup`, the first visitor sets a password, and it is stored
  as a PBKDF2-SHA256 derivation in `OperatorCredential`
  (`src/lib/auth/credential.ts`). Three properties keep this from widening
  the gate: the claim is a single INSERT on a fixed primary key, so it can
  happen exactly once and cannot be raced; the plaintext is never stored and
  never signs a session; and an instance that is *misconfigured* rather than
  unclaimed — `OPERATOR_PASSWORD` set but too short, or a database that
  cannot be read — fails closed instead of reopening `/setup`.
  `src/lib/auth/gate.ts` is that decision table, and `tests/auth/gate.test.ts`
  is one test per row.

  This was the first instance of the general rule: a secret the operator
  *chooses in the product* has to be stored by the product. A password is
  stored the way a password should be — hashed, salted, per row. A provider
  credential has to be used, not merely checked, so it is stored encrypted
  instead (§ Stored credentials). `CRON_SECRET` and the webhook signing
  secrets have not moved and remain env-only.
- **Cron:** five routes — `GET /api/cron/email`, `/api/cron/webhooks`,
  `/api/cron/reminders` (SHA-5898), `/api/cron/snail-mail` (SHA-6061: the
  Stannp letter status sweep) and `/api/cron/liveness` — each guarded by
  the one shared `cronGuard()` in `src/lib/cron/guard.ts`: 503 when
  `CRON_SECRET` is unset, constant-time bearer comparison, 401 otherwise.
  `/api/cron/liveness` additionally accepts `?secret=` for the crontab form
  it has published since SHA-2957.

  **Scheduling is in-process by default** (SHA-5898 / GH #52 § 3).
  `src/instrumentation.ts` starts a five-minute timer in the Node runtime
  only, running the same functions three of those routes call — the email
  queue, the webhook sweep and the reminder sweep. Liveness is excluded on
  purpose: it needs the request's own origin. `DISABLE_INTERNAL_SCHEDULER=1`
  turns the timer off for installs that prefer their own cron, and the routes
  keep working either way. Each tick is serialized (SQLite has one writer)
  and records its outcome on the `SchedulerState` singleton, which Settings →
  Email renders as "Scheduled jobs".
- **API:** `/api/v1/*` with `Authorization: Bearer <api key>`; create
  recipient+send, read status/events, list documents.

## Embed

Three parts, ported intact from ShadowPSA: a copy-paste `<script>` snippet
that loads `/legal/embed.js`; the ES5 loader that injects an iframe of
`/legal/embed/frame` (height handshake via postMessage, 3-second failsafe,
origin checks); the frame route serving self-contained HTML with
`frame-ancestors` from the configured origin allow-list. Frame views write
`LegalVisit` rows — that plus the liveness checker is how the MSP knows the
embed is alive and being read.

## Self-host story

`docker compose up` → one container, standalone Next server, SQLite on a
named volume, migrations applied on start (`docker-entrypoint.sh`). The
standalone bundle traces only what the *server* imports, so the Prisma CLI
that applies those migrations ships beside it in its own self-contained tree
at `/app/prisma-cli/node_modules`, staged by
`scripts/collect-prisma-cli.ts`. Copying a CLI out of a dev install means
copying its whole dependency closure — npm hoists transitive dependencies to
the top level, so picking packages by hand omits them and the container
crash-loops on MODULE_NOT_FOUND before the server ever starts (SHA-4378).
`tests/docker/prisma-cli-closure.test.ts` is the guard. First
visit redirects to onboarding until `MspIdentity` exists. Upgrades:
`docker compose pull && up -d` — migrations are additive. Backup = copy the
volume's SQLite file. No external services required; email is optional until
a provider is configured (the app degrades to link-sharing mode with every
send gate storing "emails not configured" as the skip reason).

PDF generation (SHA-4501) stays inside that story: `pdf-lib` is pure
JavaScript, pinned exact, MIT, with no native build and no install script,
and only the base-14 fonts are used — so no headless browser, no font file
and no rendering service joins the container. The cost is that those fonts
can only draw WinAnsi, which is why `src/lib/legal/pdfText.ts` filters every
string before it is measured: without it an operator pasting a name outside
Latin-1 would 500 the download of their own agreement.

Worked by: Viper CTO (SF2 / SHA).
