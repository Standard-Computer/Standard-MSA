# Railway one-click template

The deploy-in-one-click configuration for Standard-MSA: what the template
contains, why, and the exact Railway-side settings to apply. Lane SHA-4455.

Goal: someone clicks **Deploy on Railway**, waits, opens the URL they are
given, sets a password, and has a working MSA tool. No shell, no environment
variables to invent, no default credentials.

## 1. There is no database service, and that is not an omission

**Confirmed from the schema, not assumed.** `prisma/schema.prisma`:

```prisma
datasource db {
  provider = "sqlite"
  url      = env("DATABASE_URL")
}
```

The datasource is **SQLite**. A Railway Postgres service in this template
would be billed, empty and unused — Prisma would never connect to it, and
pointing `DATABASE_URL` at it would make every migration fail, because the
migrations in `prisma/migrations/` are SQLite DDL.

So the template's persistence is **a volume, not a database service**:

| | Value |
|---|---|
| Mount path | `/app/data` |
| Size | 1 GB |
| `DATABASE_URL` | `file:/app/data/standard-msa.db` |

This is the same layout `docker-compose.yml` uses for self-hosting, which is
deliberate: one supported persistence story, exercised by both paths.

**The volume is not optional.** Without it the SQLite file is written inside
the container and dies with the replica — every redeploy silently starts from
an empty database. For a tool whose entire value is court-ready acceptance
evidence, an instance that quietly forgets is worse than one that fails, so
`docker-entrypoint.sh` logs a named warning when `/app/data` is not a mount.

**One replica only.** A SQLite file on one volume cannot be shared by two
containers. `railway.json` pins `numReplicas: 1`; raising it corrupts the
database rather than scaling the app. Scaling this product means Postgres,
which is a schema change and a different lane.

If Postgres is wanted later the schema is already written to be portable (no
SQLite-only constructs) — but it is a real migration, not a template setting.

## 2. Railway-side settings

Everything below is applied in Sean's Railway account; none of it can live in
the repo. `railway.json` carries what Railway reads from the repo (builder,
healthcheck, replica count, restart policy) and nothing else.

### Service: Standard-MSA

| Setting | Value | Why |
|---|---|---|
| Source | `Standard-Computer/Standard-MSA`, branch `main` | — |
| Builder | Dockerfile (from `railway.json`) | The repo's own image; Nixpacks would miss the Prisma CLI staging |
| Volume | 1 GB mounted at `/app/data` | §1 |
| Public domain | **Generate a domain**, **target port `8080`** | Without it the service is Unexposed and there is no front end to reach — this is why nothing was visible on the first attempt. The target port is **not** `3000`; see §2.1 |
| Healthcheck | `/api/health` (from `railway.json`) | The one path that answers `200` in every state; `/` and `/login` redirect on an unclaimed instance |
| Replicas | 1 (from `railway.json`) | §1, and §2.2 — the in-process scheduler depends on it |

### 2.2 One replica is what makes the built-in scheduler safe

The app runs its own five-minute timer for the email retry queue, the webhook
deliveries and the MSA reminder sweep (SHA-5898 / GH #52 § 3). **That is the
only reason those jobs run at all on a one-click install** — the template has
no cron service, the image just runs `node server.js`, and before this an
operator who never wired an external cron silently got no mail retries and no
webhook deliveries.

`railway.json` pins `"numReplicas": 1`, which is what keeps one timer in the
world. **Do not scale this service above one replica.** Each replica would run
its own timer against the same SQLite file: the reminder ledger's unique index
would still refuse a second email per reminder step, but the sweeps would
contend for SQLite's single writer and the liveness monitor would double its
probes. If an install genuinely needs more than one replica it needs Postgres
and external cron — set `DISABLE_INTERNAL_SCHEDULER=1` and drive
`/api/cron/*` yourself (see `docs/SELF-HOSTING.md` § Scheduled jobs).

No variable is needed for the default case: the timer is on unless
`DISABLE_INTERNAL_SCHEDULER=1` is set, and it needs no `CRON_SECRET`.
Settings → Email → **Scheduled jobs** shows the last run.

### 2.1 The public domain's target port is `8080`, not `3000`

When Railway generates a domain it asks which container port to route to. The
answer is **`8080`** — the value Railway injects as `PORT` — and getting this
wrong is the one settings mistake that produces a dead URL on a deploy that
reports SUCCESS.

**The app binds `PORT`; it does not listen on a fixed port.** Next.js
standalone output reads `process.env.PORT` in `server.js` and falls back to
`3000` only when nothing is set. Railway always sets it, so on Railway the app
is listening on the injected value — **`8080` on the live deploy** (`main`
`990ffd40`, deployment `3609031f`). That deploy predates this lane, so its `/`
answered a `307` to `/login` rather than a `307` to `/setup` as in §5 step 3 —
the *target* differed, because that build had no first-boot gate; the status
code is `307` either way. What matters here is that it answered *at all*,
which is the proof the routing was pointed at the right port. `3000` is what
the fallback produces, and the fallback is the `docker compose` path, not this
one.

**`EXPOSE 3000` in the `Dockerfile` is not the answer either.** `EXPOSE` binds
nothing and configures nothing — it is image metadata, there to match what
`docker-compose.yml` publishes. Railway does not read it to pick a target port,
and its `3000` is the most likely thing to mislead someone filling in this
field. The comment above that line says so.

So, for a template consumer, in order of how easy each is to get wrong:

| Do | Don't |
|---|---|
| Set the generated domain's target port to **`8080`** | Don't set it to `3000` because the Dockerfile says `EXPOSE 3000` |
| Leave `PORT` **unset** as a variable so Railway's injected value stands | Don't add `PORT=3000` by hand — that makes the app listen on `3000` and the `8080` target port then breaks instead |

Both columns have to agree: the port the app listens on is whatever `PORT`
holds, and the domain's target port must be that same number. The supported
combination for this template is *Railway injects `PORT`* + *target port
`8080`*.

**The symptom when they disagree** is why this section is worth its length: the
build succeeds, the deploy goes SUCCESS, the log shows Next.js `✓ Ready`, and
the public URL still answers `502` — because the edge is routing to a port
nothing is listening on. There is nothing in the deploy log to read. If a
fresh deploy's `/` answers `502` instead of a redirect, check this field before
anything else.

### Variables

| Variable | Value | Required |
|---|---|---|
| `DATABASE_URL` | `file:/app/data/standard-msa.db` | **Yes** — the entrypoint refuses to start without it, by design |
| `APP_BASE_URL` | `https://${{RAILWAY_PUBLIC_DOMAIN}}` | **Yes** — see below |
| `PORT` | *(leave unset)* | Railway injects it (`8080`) and `server.js` honours it. Leave it unset, and match the public domain's target port to it — §2.1 |

`APP_BASE_URL` matters more than it looks. It is the base for the links in
sent agreements and the `/legal` embed, and it is what decides whether the
operator session cookie carries `Secure` (`secureCookies()` keys off the
configured base URL rather than `NODE_ENV`, so a self-hoster on plain http is
not locked out of their own tool). On a public https Railway domain with
`APP_BASE_URL` unset, the session cookie would ship without `Secure`. Use
Railway's reference variable so it tracks the generated domain.

Everything else in `.env.example` is optional and belongs in the app's own
Settings screens or in variables the operator adds later: email provider keys,
`CRON_SECRET`, `EMAIL_WEBHOOK_SECRET`, `VISIT_IP_HASH_SALT`,
`API_RATE_LIMIT_PER_MINUTE`, `DISABLE_INTERNAL_SCHEDULER`,
`TRUSTED_PROXY_HOPS`.

`TRUSTED_PROXY_HOPS` deserves a deploying operator's attention even though it
is optional (SHA-3068). Railway's edge terminates TLS and appends to
`X-Forwarded-For`, so a plain Railway deploy with nothing else in front is
**one** trusted hop, and `TRUSTED_PROXY_HOPS=1` is what lets the login
throttle count failures per caller. Left at the default `0` the throttle
still works but is blunt: unattributable failures share one global floor,
which an attacker can trip to lock the operator out for 15 minutes at a time
(docs/SELF-HOSTING.md § "Login throttle"). It is deliberately **not** in the
template, because the right number depends on what the operator puts in
front — Cloudflare proxying a Railway domain makes it 2 — and baking in `1`
would be wrong for them in the direction that matters. Confirm the number
against your own chain before relying on it, and if you are unsure, **count
low**: too low is blunt but safe, while **too high is a bypass** — the app
then reads an entry the *caller* wrote instead of one Railway's edge wrote,
and the caller pads the header to reach it. That matters here specifically
because the generated `*.up.railway.app` hostname normally keeps answering
after a Cloudflare-proxied custom domain is attached, so that route is still
**one** hop: a `2` set for the Cloudflare path is an open bypass on the
Railway one (docs/SELF-HOSTING.md § "Login throttle").

`1` is safe to set on Railway for a reason worth naming: the Railway edge is
the **only** ingress — the service is not otherwise addressable, so there is
no path that reaches the app without traversing that hop. That is exactly the
precondition any non-zero value depends on, and it is the part a self-hoster
has to arrange by hand (docs/SELF-HOSTING.md § "Login throttle"). If you put
something of your own in front of Railway, the number goes up by one and the
precondition still holds; if you ever expose the service by another route,
it does not.

`DISABLE_INTERNAL_SCHEDULER` is deliberately **not** in the template: unset is
the correct value for a one-click deploy, and setting it would switch off the
only thing running the queue sweeps (§2.2).

**`OPERATOR_PASSWORD` is deliberately NOT in the template.** See §3.

### Publishing

1. Railway → the configured project → **Settings → Publish as template**.
2. Confirm the template carries: the service, the 1 GB `/app/data` volume, the
   two variables above, and a generated domain **whose target port is `8080`**
   (§2.1) with no `PORT` variable set.
3. The kickback is attached to the publishing account (Sean's), and the
   referral code goes in the button URL below.
4. Deploy the published template once into a fresh project and run the
   acceptance check in §5 against *that* deploy. A template is only proven by
   a deploy that came from it — the project it was published from had its
   settings applied by hand.

## 3. First boot: no default credentials

A template cannot ship an operator password. A fixed one in the template is a
published credential for every instance ever deployed from it, and that is not
a trade worth making for a tool that holds signed agreements.

So an instance with no `OPERATOR_PASSWORD` is **unclaimed**, and the first
person to open it sets the password:

- `/` and every operator screen redirect to **`/setup`**.
- `/setup` takes a password of at least 12 characters, stores it as a
  PBKDF2-SHA256 derivation (600k iterations, per-row salt), signs the operator
  in, and lands them on the MSP onboarding wizard.
- It then closes permanently. The claim is a single INSERT on a fixed primary
  key, so a second submission — or a second person, or a second replica — is
  refused by the database rather than by a check that could race.
- Downloads and API-shaped surfaces answer `503`, never a redirect to a form.
  An unclaimed instance serves no evidence, no send and no token.

**Whoever reaches `/setup` first owns the instance.** This is how first-boot
setup works in every tool that has one, and it is why the deployer should open
the URL as soon as the deploy is green, before sharing it. The screen says so.

**`OPERATOR_PASSWORD` still wins wherever it is set**, so the self-hosted
story is unchanged and an operator who loses the stored password recovers by
setting the variable and restarting. A *present but too short* value fails
closed and does **not** reopen `/setup`: that instance has an owner who
misconfigured it, and reopening first boot there would hand it to a stranger.

## 4. The Deploy button, for seankubin.com

Markdown:

```markdown
[![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/template/TEMPLATE_CODE?referralCode=REFERRAL_CODE)
```

HTML:

```html
<a href="https://railway.com/template/TEMPLATE_CODE?referralCode=REFERRAL_CODE">
  <img src="https://railway.com/button.svg" alt="Deploy on Railway" />
</a>
```

`TEMPLATE_CODE` comes from the published template's URL; `REFERRAL_CODE` is
the publishing account's referral code. Both are Railway-side values — they
are not in this repo, and the README link is a placeholder until they exist.

## 5. Acceptance check for a template deploy

Run against a **fresh** deploy of the published template:

1. **Build and boot.** Deploy log reaches
   `All migrations have been successfully applied` (or
   `No pending migrations to apply`) and then Next.js `✓ Ready`. No
   `DATABASE_URL is not set`, no `NOTE this path is not a mounted volume`.
2. **Health.** `curl -i https://<domain>/api/health` → `200`, `{"ok":true}`.
3. **Front end.** `GET https://<domain>/` → `307` to `/setup`; `/setup` serves
   the form. (Before this lane, `/` served nothing: the service had no domain.)
   A `502` here is the target-port mistake in §2.1, not a build failure — the
   app is up and the edge is routing to the wrong port.

   The code is `307`, not `303`: this redirect comes from Next's `redirect()`
   on a GET, which preserves the method. Do not read a `307` as a stale or
   pre-lane deploy — it is what a correct fresh deploy answers. (`303` appears
   only after a form POST, in steps 4 and 6.)
4. **Setup.** Submit a 12+ character password → redirected to `/onboarding`,
   signed in.
5. **Setup closes.** Reopen `/setup` → redirected to `/login`.
6. **Persistence.** Complete onboarding, then redeploy. The MSP identity is
   still there and `/login` accepts the same password — proving the volume is
   mounted and the credential outlived the container.
7. **Public surfaces.** `/legal` loads without a session.
8. **The scheduler is alive.** The deploy log carries one
   `[scheduler] on: email queue, webhook deliveries and reminder sweep every 5 minutes`
   line. Within five minutes of boot, Settings → Email → **Scheduled jobs**
   stops saying "has not completed its first run yet" and shows a UTC
   timestamp plus a per-job line. This is the step that proves §2.2 — a
   template deploy where it never changes has a dead scheduler, and reminders
   would silently never fire.

Record the deployment id and the first lines of the deploy log on the lane
card. Steps 3–6 are the ones that fail if the volume or the domain is missing,
which is exactly what went wrong before this template existed.
