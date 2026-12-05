# Self-hosting Standard-MSA

This guide takes an MSP from a fresh host to a working, maintained
Standard-MSA instance without asking Standard Computer anything. It covers
install, email provider configuration, scheduled jobs, the API, upgrades,
backups, and the data-protection obligations you take on as the operator.

Standard-MSA is a single-node application with a local SQLite database.
There is no external service dependency: no hosted database, no third-party
tracker, no phone-home.

## Requirements

- A Linux host with Docker and the compose plugin (`docker compose version`).
- A public hostname with TLS if recipients will open MSA links from the
  internet (any reverse proxy works — Caddy, nginx, Traefik).
- An email provider account (SMTP2GO, SendGrid, or any SMTP server) if you
  want the app to send mail. The app runs without one; sends then surface
  their unique links for you to deliver yourself.

## Install

```sh
git clone https://github.com/Standard-Computer/Standard-MSA.git
cd Standard-MSA
cp .env.example .env    # fill in values — see below
docker compose up -d --build
```

That is the whole install. On boot the container runs
`prisma migrate deploy` (so the database file is created and migrated
before the server starts) and then serves the app on the port `PORT` names,
falling back to **3000** when it is unset — which is the case here, and is
what `docker-compose.yml` publishes. The `msa-data` volume holds the SQLite
file across restarts and upgrades.

On a platform that injects `PORT` the app listens on that value instead; the
3000 in this section is the compose default, not a fixed port. Railway injects
`8080`, and there the public domain's target port must be `8080` too — see
[`docs/RAILWAY-TEMPLATE.md`](RAILWAY-TEMPLATE.md) §2.1.

First visit: open `http://your-host:3000`. If you set `OPERATOR_PASSWORD` in
`.env`, sign in with it; if you left it blank, you get a one-time setup
screen that asks you to choose one (see below). Either way you land in the
onboarding wizard (MSP identity, venue, contract header). It is skippable
and re-runnable from Settings → Identity.

### The install settings your agreements brand themselves from

The bundled starter agreements contain **no branding of their own**. Their
bodies are written in `{{msp_*}}` tokens, which fill from what you enter in
the onboarding wizard, so the MSA this install publishes names your company
and your contact details and not the ones of whoever wrote the template.
Change a value in Settings → Identity and every future render changes with
it; already-published versions are untouched, because identity merges in at
render time rather than being copied into the stored text.

Three of those settings exist specifically for the agreement text:

| Setting | Token it fills | What to put in it |
|---|---|---|
| **Support email** | `{{msp_support_email}}` | The address the agreement tells clients to contact for support. **Not** the *Notification email* above it — that one is where this tool sends *you* alerts (embed down, acceptances), and an agreement pointing a client at your alerting inbox is wrong. |
| **Support hours** | `{{msp_support_hours}}` | Free text, and **include the timezone** — "Monday–Friday 9am–6pm Pacific, excluding public holidays", not "9–6". Nothing defaults to a zone, because a timezone picked for you would be a term in your contract that you never agreed to. |
| **Public legal page URL** | `{{msp_legal_url}}` | The absolute URL where your published agreements are read, e.g. `https://your-msp.com/legal`. Set it to **your own site** if you serve them there with the embed snippet, which is the usual case. |

All three are **optional**, as are the address, owner/CEO and phone. An
install that skipped onboarding keeps working, and so does one that upgraded
into this version with the fields empty.

**What happens when one is blank.** `{{msp_legal_url}}` falls back to this
deploy's own `/legal`, derived from the host the request actually arrived on
(or `APP_BASE_URL`). If neither is usable, it renders as a visible
`[unset: msp_legal_url]` blank — and that is deliberate. A dead citation in
an agreement somebody keeps is worse than no citation, so nothing here
invents a URL, guesses a hostname that is not yours, or falls back to the
site of the people who wrote the template. The other two have no derivation
at all: blank means the labelled blank, which is how the gap stays visible in
the draft preview instead of quietly printing the wrong contact.

One thing not to type into **Support hours**: a `{`. It renders into contract
prose, so a brace would push template syntax into a signed agreement; the
form rejects it, along with line breaks and control characters.

### Signing in: the operator password

One password opens every operator screen. There are two ways to set it and
**no default** — nothing ships with a password already in it.

1. **`OPERATOR_PASSWORD` in the environment.** The original way and still the
   recommended one for an install you own the shell of: the secret never
   touches the database, and rotating it is an edit plus a restart.
2. **The first-boot `/setup` screen.** Leave `OPERATOR_PASSWORD` unset and the
   first visit to any operator screen redirects to `/setup`, which takes a
   password of at least 12 characters, stores it hashed (PBKDF2-SHA256,
   600 000 iterations, per-row salt), signs you in, and then closes
   itself for good. This is what the one-click Railway deploy uses, where
   there is no shell in which to set a variable.

Things worth knowing about option 2:

- **Whoever opens the instance first sets the password.** On a URL that is
  already reachable from the internet, open it the moment the deploy is
  green. Until it is claimed nobody can sign in — but nor is the claim
  reserved for you.
- It can only happen **once per instance**. A second submission, a second
  person or a second replica is refused twice over: the claim re-checks that
  this instance is unclaimed before it writes anything, and the write itself
  is a single row on a fixed primary key, so even a claim that loses the
  check-then-write race loses it harmlessly rather than overwriting.
- `OPERATOR_PASSWORD` **always wins** if it is set, which is also the
  recovery route if the stored password is lost: set the variable, restart,
  sign in.
- A value that is present but **shorter than 12 characters** closes the
  operator screens and does *not* reopen `/setup`. That instance has an owner
  who misconfigured it; reopening first boot would hand it to a stranger.
  Fix the variable.
- The same applies to a database the app cannot read: it fails closed rather
  than looking unclaimed.

Changing the password — by either route — invalidates every open session.
The `/legal` site and recipients' own `/msa/<token>` links are unaffected by
any of this; they are public by design.

#### Login throttle — set `TRUSTED_PROXY_HOPS`

One shared password means the login form is a guessing target, so failed
sign-ins are counted: a client that fails 5 times inside 15 minutes then
waits 15 minutes. Counting needs to know *who* is guessing, and that is the
one thing a request cannot be trusted to say about itself.

`X-Forwarded-For` is a list each proxy **appends** to, so its leftmost entry
is whatever the caller sent — an attacker sending a different value every
time would earn a fresh allowance every time. The app therefore counts hops
from the **right**, past the entries your own proxies wrote, and you tell it
how many that is:

```
TRUSTED_PROXY_HOPS=1    # one reverse proxy: Caddy, nginx, Traefik, or
                        # Cloudflare on its own
TRUSTED_PROXY_HOPS=2    # two chained: Cloudflare in front of your own nginx
TRUSTED_PROXY_HOPS=0    # the default — reached directly, believe nothing
```

Count the proxies that terminate the connection, not DNS records or
load-balancer members within the same hop.

**The precondition the whole control rests on.** Once `TRUSTED_PROXY_HOPS` is
above `0`, **the app must not be reachable except through those proxies.** A
caller that connects to the app directly writes the entire header itself, so
it can send exactly `TRUSTED_PROXY_HOPS` entries and the app will believe the
one it picks — which hands back the rotate-the-header bypass this setting
exists to close. Raising the number is not a workaround: the caller simply
pads the header out to match. So bind the app to localhost or a private
network and let only your proxy reach it. The `docker-compose.yml` in this
repo publishes `3000:3000` on every host interface, which is fine at the
default `0` and **not** fine once you set `1` — switch the mapping to
`"127.0.0.1:3000:3000"` when you put a proxy in front. If port 3000 stays
publicly reachable, leave `TRUSTED_PROXY_HOPS=0`: blunt and shared beats
bypassable.

**Why the number is worth getting right — and which way to err.** The two
directions of a wrong value are *not* symmetric.

*Too low is safe but blunt.* The entry the app reads is still one your own
proxies wrote, so a caller cannot move it. The cost is that callers share a
bucket: an attempt that cannot be attributed to a trusted hop is counted
against one **shared global floor** (50 failures in 15 minutes) instead of
against the caller, and a shared counter is a lockout any visitor can trip —
with `TRUSTED_PROXY_HOPS=0` an attacker can burn the floor and keep you out
of your own instance for 15 minutes at a time. Setting the real number puts
guessers on their own buckets and leaves yours alone. The floor stays on as
a backstop against a spread of addresses, and it never gates a caller a
trusted proxy has named.

*Too high is a bypass* — this is the direction that costs you safety, not
just precision. Count one hop more than you actually have and the entry the
app reads is no longer one your proxies wrote but one the **caller** wrote,
and the caller only has to pad the header to reach it. That hands back the
rotate-the-header bypass this setting exists to close, and unlike the
precondition above it needs no direct access to the app at all — it works
straight through your honest proxy. Measured against a single proxy with
`TRUSTED_PROXY_HOPS=2`, 25 rotated header values earned 25 separate
allowances.

**So if you are unsure, count low.** In particular, `2` is right only if two
proxies really do terminate the connection in sequence. If you set `2` for
"Cloudflare in front of nginx" while your origin is still reachable under
its own name, or you later grey-cloud the record, that route is one hop and
your `2` is an open bypass on it.

Anything that is not plain decimal digits (`1abc`, `-1`, `1.5`, and also
`0x10`, `1e1`, `+1`) is treated as `0` rather than guessed at — the
alternative is a typo resolving *above* your real chain, which by the above
is the unsafe direction. The throttle lives in process memory, so restarting the
container resets it — and the 12-character password minimum, not the
throttle, is what actually makes guessing hopeless.

### Put your MSA (and HIPAA BAA) into it

A fresh install has **zero documents** — `/legal` is empty and there is
nothing to send until you author one. From the home page, open
**Documents**:

1. **Import a starter template** (Master Service Agreement, Coastal
   Networks MSA, HIPAA Business Associate Agreement, Website Terms of Use)
   or create a blank document and
   paste your own text. Templates arrive as *your* draft — the body is
   Markdown with `{{variable}}` placeholders that fill from your MSP identity
   and, on each send, the recipient's details. The starters are already
   written that way, so an imported MSA arrives naming **your** company —
   see [the install settings your agreements brand themselves
   from](#the-install-settings-your-agreements-brand-themselves-from) for
   the three that the agreement text reads.
2. **Edit the draft** and watch the live preview — it renders through the
   exact pipeline the public `/legal` page and the website embed use.
   Drafts are invisible publicly. **Download as PDF** next to the preview
   saves that same text as a file, marked as a draft on every page.
3. **Publish.** The version becomes public at `/legal/<slug>`, immutable,
   and sendable from Sends → New. Publishing never emails anybody; telling
   prior recipients about an update is a separate, explicit choice on
   Sends → Update notices.

**Which template for which situation.** The MSA and the BAA are bilateral
agreements: somebody signs them, so they end in an acceptance block and you
send them to a named client. The Website Terms are for the case where there
is **no known client** — a public page where continuing to use the site is
the acceptance. They carry no signature block for that reason, and they say
in section 5 that they do not govern the services your MSA governs.

**There are two MSAs on the shelf, and you publish one of them.** The
*Master Service Agreement* is the labelled default. The *Coastal Networks
MSA* — named in the picker after the firm that contributed it — is a longer,
more prescriptive alternative written for an MSP serving dental practices and
other HIPAA covered entities. Both are tokenised the same way, so either
arrives naming **your** company: the contributor's name stays on the gallery
label and never reaches the document you publish.

**Both of them publish under the same title**, *Master Service Agreement* —
that is the correct name for either, so neither is retitled to avoid the
clash. What tells them apart is the **URL**, which is fixed when you import
and is never the same for two documents:

| Starter | Gallery label | Published at |
| --- | --- | --- |
| The default | *Master Service Agreement* | `/legal/msa` |
| The contributed alternative | *Coastal Networks MSA* | `/legal/master-service-agreement` |

So pick by the **gallery label** when you import, and read the **slug** —
not the title — when you are looking at a list of documents afterwards.
Every operator screen that lists documents prints it next to the title for
exactly this reason: `/documents`, the `/legal` index, the recipient picker
on `/sends/new`, and the prompt you get when publishing the second one.

Importing both is fine — they are two drafts, and a draft is public nowhere.
**Publishing** the second one is where the install asks you to choose, because
only one MSA can be in force at a time: two current master agreements is two
answers to "what did my client agree to". The screen names the agreement
currently in force and asks you to confirm; confirming retires that one in
the same step.

Retiring is **not** deleting. A superseded agreement keeps every published
version, keeps the version IDs a client may have cited, and stays readable
and downloadable at its own URL marked *superseded* — so a client who
accepted it can still retrieve exactly what they signed. It simply stops
being listed at `/legal` as what is in force.

Retiring **does** stop signatures that were still in flight. Any signature
link you had already sent for that agreement and nobody had signed yet stops
working the moment you publish the replacement: those recipients see a
message naming the new agreement instead of a signing page, and they need a
fresh send. Signatures already taken are untouched — that recipient's link
keeps working and keeps showing the copy they signed. The screen tells you
this at the point of confirming, and `/sends` marks the affected rows
*Superseded* afterwards. The same rule applies over the
API (`retirePrevious`, see [docs/API.md](API.md)), so there is no door that
skips the question. BAAs and Website Terms are unaffected: publishing one
retires nothing, and two BAAs for two clients can be in force at once.

**The MSA starter has commercial terms in it, and they are somebody else's.**
It is a full Master Service Agreement contributed to this project — four
sections, fifty-odd clauses — rather than a sketch, which is the point: a
usable starting draft instead of an outline. The brand side of it needs
nothing from you beyond the install settings above. The *money* side does,
and so does the **prose**: read it, not just the table below. The document
assumes a US practice — a dental or medical one — and names specific
vendors inside its obligations. Four US carriers appear among the examples
in the clause disclaiming responsibility for third-party failures; UniFi is
the example firewall whose logs it will produce, with "or other designated
and approved firewall" as the stated alternative; the Software Updates
clause gives *you* complete discretion over when Windows updates are
applied and to which systems; Microsoft Office is named as practice-critical
software; and practice management, imaging and credit-charge systems and
`DDS` e-waste disposal appear in the support and fee clauses. The
vertical-specific ones are the last two — practice management, imaging and
credit-charge systems, and the `DDS` e-waste fee — and if your clients are in
another vertical those are yours to rewrite. The others are not vertical
questions and want matching to how *you* operate, in any vertical: UniFi and
Microsoft Office name the tooling you support, and the Software Updates clause
states your own update policy. The carriers are not a coverage list and need
no regional edit — that clause already generalises to "any other services
provided by a third party".

The commercial figures arrive as **draft defaults you edit**, and they are
the contributor's figures, not a recommendation:

| What | Default | Clause |
|---|---|---|
| Annual rate escalator, minimum / cap | 5% / 20% | A.11 |
| Vendor cost pass-through multiplier | 1.3x | A.11 |
| Early-termination charge | 90% of the remaining monthly recurring | A.13 |
| Non-solicitation liquidated damages | $150,000.00 | A.8 |
| Emergency investigation rate | $180 per hour | C.4 |
| Late payment interest / finance charge | 10% / 1.5% per month (18% APR) | C.10 |
| Service-quality credit | 20% of the affected monthly payment | C.14 |
| Facility temperature / humidity limits | 60-80 °F / 75% | C.3 |

Each is a `{{token}}` in the body with its value stored on your version, so
editing it once changes every place it appears — **with one exception you
have to handle yourself**: the late finance charge is two separate tokens,
the monthly rate and the APR, because the clause states the same term twice
("1.5% per month (18% APR)") and nothing here computes one from the other.
Change one and change the other, or you will publish a sentence that
contradicts itself. The notice periods, term
lengths and dispute windows are prose; edit those in the draft the same way.
And as below, with more force than usual for a document this long: have your
own counsel read the whole thing before you publish it. It is an example,
not legal advice, and nobody has reviewed it for your jurisdiction.

**Downloading a PDF.** Every version row on `/documents/<slug>` has a **PDF**
link, and each published document has one on `/legal` and on its own public
page. All of them render in the same `public` mode: your identity is filled
in and the client and signer are described generically ("the Client", "the
date of acceptance"), because a download has no recipient. That is also how
to read and keep exactly what your website will show when nobody is named.
A per-recipient PDF does not exist yet; the acceptance evidence record for a
send downloads as JSON.

> **The starter templates are examples, not legal advice.** They exist so
> the product works out of the box; have your own counsel review anything
> before you publish or send it.

The same authoring is available over the API (`POST /api/v1/documents`,
`POST /api/v1/documents/{slug}/versions` — see [API.md](API.md)).

### Environment

Every setting ships as a placeholder in `.env.example`; nothing real is in
the repo. The ones that matter:

| Variable | What it does |
| --- | --- |
| `APP_BASE_URL` | The public URL of this install. Baked into MSA links, the embed, and tracking URLs — set it before sending anything. On an `https://` value the operator session cookie is marked `Secure`, so set it on any install reachable over TLS. |
| `OPERATOR_PASSWORD` | Operator sign-in, 12+ characters. Optional: leave it unset and set the password on the first-boot `/setup` screen instead (above). |
| `TRUSTED_PROXY_HOPS` | How many trusted reverse proxies sit in front of this app (default 0). What makes the login throttle count per caller instead of against one shared floor — see "Login throttle" above. Set it to 1 behind a single Caddy/nginx/Cloudflare. |
| `DATABASE_URL` | Leave as the compose default (`file:/app/data/standard-msa.db`). Required — the container refuses to start without it. |
| `EMAIL_PROVIDER` / `EMAIL_FROM` + provider keys | Mail delivery; see below. |
| `CRON_SECRET` | Long random string guarding the scheduled-job endpoints. |
| `EMAIL_WEBHOOK_SECRET` | Long random string in your provider's webhook URL. |
| `VISIT_IP_HASH_SALT` | Optional salt for the "hash visitor IPs" option. |
| `MSP_TIME_ZONE` | Optional IANA zone (e.g. `America/Chicago`) for the local-time column on the evidence PDF. Unset, blank or unrecognised means UTC only — never a guess from the server's own region. Stored timestamps are always UTC. |
| `API_RATE_LIMIT_PER_MINUTE` | Per-API-key request budget (default 120). |

Secrets live in the environment only — never in the database, never in the
repo, never shown by the UI. The one exception is a password you choose in
the product itself at `/setup`, which the product therefore has to store; it
is stored the way a password is, hashed and salted, and never as plaintext.

### Running it on a platform (Railway, Fly, Render, a VPS)

The same image runs anywhere. Railway is the intended one-click path, and the
template is not published yet —
see [`RAILWAY-TEMPLATE.md`](RAILWAY-TEMPLATE.md), which also documents the
settings any other platform needs: a persistent volume at `/app/data`, a
`DATABASE_URL` pointing into it, `APP_BASE_URL` set to the public domain,
**one replica** (a SQLite file cannot be shared by two containers), and
`/api/health` as the healthcheck path — the only route that answers `200`
in every state, since `/` redirects on an unclaimed instance.

### Running it somewhere other than compose

The same image runs on any container platform, with two things to get right
because compose does them for you:

- **Set `DATABASE_URL`.** There is no default. The container exits with
  `entrypoint: DATABASE_URL is not set` rather than starting on a database
  it guessed at.
- **Attach a persistent volume at the directory the database lives in**
  (`/app/data` for the value above). Without one the entrypoint creates the
  directory, says so in the log, and the database — every document, send and
  acceptance record — is destroyed the next time the container is replaced.

### Email provider

Pick ONE provider and set its variables (`EMAIL_PROVIDER=smtp2go`,
`sendgrid`, or `smtp`), or configure provider and from-address at runtime in
Settings → Email; the environment wins when both are set. Settings → Email
shows key *presence*, capability honesty for the chosen provider, and a
send-test-email action — use it to verify before real sends.

For bounce/complaint tracking, point your provider's event webhook at
`https://YOUR-INSTALL/api/email/webhooks/<provider>?key=<EMAIL_WEBHOOK_SECRET>`.

### Scheduled jobs

**Most of this now runs itself — no external cron needed.** The app starts an
in-process timer at boot that runs four jobs every five minutes:

| Job | What it does |
|---|---|
| Email queue | retries outbound mail that failed, and sends what is queued |
| Webhook deliveries | signed POSTs to your `/api/v1/webhooks` subscriptions, with retries |
| MSA reminders | the day 3 / day 7 reminder sweep (Settings → reminders) |
| Snail mail | polls Stannp for posted letters still in transit and records status changes |

If you upgraded from a version before this and never wired a cron, **those
first two have not been running on your install** — and they will start the
moment you deploy this. Expect queued retries and any backlogged webhook
deliveries to go out shortly after start-up.

Check it is alive in **Settings → Email → Scheduled jobs**: it shows the last
run's time, which jobs ran, and whether any failed. The application log also
carries one `[scheduler]` line at boot saying whether the timer started.

The timer needs no configuration and no `CRON_SECRET`. It is safe because the
app runs as a **single instance** (`railway.json` pins `numReplicas: 1`, and
the bundled compose file runs one container). If you scale to more than one
replica, turn the timer off and use external cron instead — otherwise every
replica runs its own copy of every sweep.

**`/api/cron/liveness` is still external-only.** It needs the request's own
origin to build the probe target and to address its alert email, which a
background timer has no way to know, so the embed liveness monitor only runs
when something calls it:

```cron
*/10 * * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-INSTALL/api/cron/liveness  # /legal embed liveness monitor
```

#### Using your own scheduler instead

Set **`DISABLE_INTERNAL_SCHEDULER=1`** and restart. The timer does not start
(the boot log says so), and you drive all five endpoints yourself. Every one
takes `Authorization: Bearer $CRON_SECRET`:

```cron
*/5  * * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-INSTALL/api/cron/email       # outbound mail queue + retries
*/5  * * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-INSTALL/api/cron/webhooks    # signed webhook deliveries + retries
*/5  * * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-INSTALL/api/cron/reminders   # MSA reminder sweep
*/5  * * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-INSTALL/api/cron/snail-mail  # Stannp letter status sweep
*/10 * * * * curl -fsS -H "Authorization: Bearer $CRON_SECRET" https://YOUR-INSTALL/api/cron/liveness    # /legal embed liveness monitor
```

The endpoints work whether or not the timer is running, so you can also point
cron at them as a belt-and-braces measure — the reminder ledger makes a
reminder step fire at most once per send however many sweeps race, and the
email queue claims its rows.

Every `/api/cron/*` route answers **503** when `CRON_SECRET` is unset (the
endpoints are switched off) and **401** on a wrong token. `/api/cron/reminders`
returns the sweep's counts, so a cron that logs its output tells you what
happened.

Without a timer *and* without cron, mail and webhooks still queue durably and
reminders are still scheduled; nothing moves until something runs the sweep.

## The API

The integration surface for PSA/AI tools is `/api/v1`:

- Create your first API key in **Settings → API**. No key ships with the
  product; until you create one, the API refuses everything.
- The OpenAPI 3.1 spec for your install is served at
  `/api/v1/openapi.json`; usage notes are in [`docs/API.md`](API.md).
- Webhook subscriptions (`POST /api/v1/webhooks`) let a PSA react to
  opened/accepted events without polling; deliveries are HMAC-signed.

## Upgrades

```sh
cd Standard-MSA
git pull
docker compose up -d --build
```

Migrations are **add-only** by project policy and run automatically on boot,
so an upgrade never rewrites or destroys existing rows. Rolling back the
code is safe for the same reason; the database never needs a downgrade step.
Take a backup before upgrading anyway (below) — it costs one file copy.

## Backups

Everything that matters is one SQLite file in the `msa-data` volume:

```sh
docker compose stop app
docker compose cp app:/app/data/standard-msa.db ./backups/standard-msa-$(date +%F).db
docker compose start app
```

The stop/start makes the copy consistent and costs seconds; a copy taken
while running is usually fine for this write-light app but can catch a
transaction mid-flight. Test restores by pointing a scratch instance's
`DATABASE_URL` at a backup copy. Your backup contains everything the
privacy section below describes — protect it accordingly.

## Visitor data, retention, and your obligations

You are the data controller for what this install records. What it records:

- **/legal visitor log** — timestamp, path/document, IP (or a salted hash if
  you enable "hash visitor IPs" in /legal settings), user agent, referrer,
  coarse region from proxy geo headers, and read-time seconds. Retention is
  an operator knob (`visitRetentionDays`, default 365); expired rows are
  purged on schedule.
- **Send lifecycle** — per-recipient events (sent, delivered, opened,
  clicked, viewed, accepted/declined) with IP and user agent. These are
  acceptance **evidence** for the contracts you send and are kept
  indefinitely by design.
- **Email delivery log** — outbound messages and provider signals.
- **API request log** — per-key method/path/status/IP, visible in
  Settings → API.

What you take on:

- **Tell your visitors and clients.** The /legal visitor log and email
  open/click tracking are your processing activities; disclose them in your
  own privacy notice, and configure IP hashing and retention to match it.
- **Honour deletion requests** for visitor-log data (contract acceptance
  evidence generally has its own legal basis — that is between you and your
  counsel).
- **Protect the database file and backups**; they hold everything above.
- **Keys are yours**: API keys and webhook secrets are created on your
  install, shown once, and stored hashed (keys) or locally (webhook signing
  secrets). Standard Computer never has them and cannot recover them.

## Troubleshooting

- **App up, no mail**: Settings → Email shows why (missing key, unverified
  sender). A failed send keeps its unique link — copy it by hand.
- **"I created sends and cannot see them"**: `/sends` lists every send across
  every document, newest first — including ones created over the API and ones
  that have never been emailed. The **Delivery** column is the one to read:
  *Not sent* means no email has gone out at all (what a `"deliver": false`
  API create produces), *Queued* means it is waiting on the delivery sweep,
  and *Delivery failed* carries the provider's reason. The **Source** column
  says whether a send came from the `/sends/new` screen or the API; "—" means
  the row predates that column. The filter chips, document picker, search box
  and date range all live in the URL, so a filtered view is a link you can
  share, and the number on each chip is what you would get by adding it to
  what is already selected. If the list looks short, check whether a chip is
  still active — "Clear all filters" resets it.
- **Selecting rows, and acting on them**: every row has a checkbox on the
  left; the box in the header takes the whole page (and shows a dash when
  only some of it is ticked), and shift-clicking takes a range. Whenever the
  filter matches more sends than fit on one page, a box under the Actions row
  offers **all** the sends that match the current filter: it is there from the
  moment the page loads, with nothing ticked, and what appears once you tick a
  full page is the line of text above it pointing at it. Ticking that box
  **wins over any rows you ticked** — the bar says so, and so does the server
  — and the choice carries the filter rather than the ids, so the server
  re-counts it when the action runs and **refuses** if the number has moved
  since you confirmed it, rather than acting on a set you did not
  choose. Changing a filter, searching or turning the page clears the
  selection, and the screen says so. Rows that are already signed or
  superseded can still be selected and carry a *Skipped:* chip saying why a
  bulk send will pass over them. The Actions menu currently offers **Copy
  emails** (one address per line, deduplicated, ready to paste); Send now,
  reminders and letters arrive with their own issues and are listed disabled
  until then.
- **"What exactly did this recipient get?"**: the **Preview** link on each
  row opens their rendered copy read-only. It is behind the operator login,
  it has no accept or decline button, and it records nothing — no open, no
  read time — so checking a send never changes its evidence or moves it out
  of the filter you found it under. Opening the recipient's own link instead
  *would* record a read against them, which is why the list never links
  there.
- **Webhooks not arriving**: check `GET /api/v1/webhooks/{id}/deliveries`
  for per-attempt status codes, and confirm the cron sweep is wired.
  Deliveries refuse private/internal destination addresses by design.
- **Migration failure on boot**: the container exits with the Prisma error
  in `docker compose logs app`. Restore the pre-upgrade backup and report
  the error.
