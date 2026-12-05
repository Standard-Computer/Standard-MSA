# Standard-MSA API

The integration surface for PSA and AI tools: create contacts, send MSAs,
follow each send's lifecycle, author and publish document versions, read
`/legal` visit stats, and subscribe webhooks.

The machine-readable truth is the OpenAPI 3.1 spec your install serves at
`GET /api/v1/openapi.json` — generated from the same zod schemas the
handlers validate with, so it cannot drift from behaviour. This page is the
human companion: conventions, the core flow, and the webhook contract.

## Auth

Create a key in **Settings → API** (no key ships with the product) and send
it on every request:

```
Authorization: Bearer smsa_…
```

Keys are stored as SHA-256 hashes and shown once. Each key carries scopes
(`contacts:read`, `contacts:write`, `sends:read`, `sends:write`,
`documents:read`, `documents:write`, `documents:publish`, `stats:read`,
`webhooks:manage`); a
key created with no scopes ticked has all of them. Revocation is immediate.
Every authenticated request is logged per key (method, path, status, IP) —
visible in Settings → API.

## Conventions

- **Errors** are one shape with a stable machine code — branch on
  `error.code`, never on the message:

  ```json
  { "error": { "code": "validation_failed", "message": "…", "details": [{ "path": "email", "message": "…" }] } }
  ```

  Codes: `unauthorized` 401, `forbidden` 403, `not_found` 404,
  `validation_failed` 422, `conflict`/`idempotency_key_reused`/
  `email_not_configured` 409, `rate_limited` 429, `internal_error` 500.

- **Idempotency**: POST creates accept an `Idempotency-Key` header
  (≤200 chars, any unique string; a longer key is a `validation_failed`
  422, never silently ignored). Retrying with the same key within 24 h
  returns the first response verbatim with `Idempotency-Replayed: true`;
  the same key with a different body is a 409. Always send one from
  automation.

- **Rate limiting**: token bucket per key, default 120 requests/minute
  (operator-tunable via `API_RATE_LIMIT_PER_MINUTE`). Every response
  carries `X-RateLimit-Limit` / `X-RateLimit-Remaining`; a 429 carries
  `Retry-After` seconds.

- **Tolerant creates**: unknown body keys are ignored, and the minimum
  viable payload is genuinely minimal — `POST /sends` with
  `{"email":"client@example.com"}` is a complete request.

## The core flow

```sh
BASE=https://YOUR-INSTALL/api/v1
AUTH="Authorization: Bearer $SMSA_KEY"

# 1. Create the send — contact is created/enriched from the email.
curl -s -X POST -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"email":"client@example.com","name":"Dana Reyes","company":"Reyes Dental"}' \
  "$BASE/sends"
# -> 201 { "id": 12, "status": "created", "origin": "api",
#          "documentUrl": "https://YOUR-INSTALL/msa/<unique-token>",
#          "delivery": { "attempted": true, "ok": true, "error": null }, … }

# 2. Poll status (or skip polling — subscribe a webhook below).
curl -s -H "$AUTH" "$BASE/sends/12"

# 3. Read the full lifecycle log — acceptance evidence included.
curl -s -H "$AUTH" "$BASE/sends/12/events"
```

`GET /sends/{id}/events` is a lifecycle log, not a document store. A declined
event freezes the agreement exactly as the recipient saw it, and this endpoint
reports that copy as `meta.bodyMarkdownChars` and `meta.bodyHash` — the size
and the SHA-256 — never the text, which would otherwise put a merged contract
behind a `sends:read` key. The text itself downloads from the operator-gated
evidence PDF and JSON on `/sends`.

Notes on `POST /sends`:

- `documentUrl` is the unique per-recipient link — surface it in your tool;
  it is the thing the recipient reads and accepts.
- Email delivery failure does **not** fail the call: the send and its URL
  exist; `delivery.error` says why mail didn't go (e.g. provider not
  configured) so your tool can deliver the link itself. Pass
  `"deliver": false` to skip the app's email on purpose.
- `documentSlug` picks the document; omit it and the install's `msa`-**kind**
  document in force (or its only published document) is used. The default is
  matched on kind, not on the slug `msa`, because a contributed MSA starter
  imports under its own slug.
- A **superseded** document cannot be sent: `documentSlug` naming one is a
  `conflict` 409 that names the agreement in force, and nothing is created.
- A **structured postal address** is accepted alongside the free-text
  `address`, on both `POST /sends` and `POST /contacts`:
  `addressLine1`, `addressLine2`, `city`, `state`, `postalCode`, `country`.
  All six are optional and add-only — a request that omits them behaves
  exactly as it did before they existed, and they are returned on the
  contact object so you can read back what was stored.

  The free-text `address` is still the primary field: it is what
  `{{client_address}}` prints, and the structured parts never overwrite or
  reformat it. They fill `{{client_city}}`, `{{client_state}}` and
  `{{client_zip}}`, and compose `{{client_address}}` only when no free text
  was captured. `country` is an ISO 3166-1 alpha-2 code stored upper-cased
  and **never defaulted or inferred** — an omitted country stays unset
  rather than becoming one the install guessed.
  It stays readable at its own URL — see *One MSA in force at a time* below.
- **`superseded`** on every send object answers the same question for a send
  that already exists: `true` once the agreement behind it has been replaced.
  It is **derived** from the document's `retiredAt`, not a status value and
  not a stored column, so it is **reversible** — publishing a new version of
  the retired agreement puts it back in force and its links come back with
  it. While it is `true`, `documentUrl` serves a replacement message instead
  of a signing page and accept, decline and re-send refuse. An acceptance
  recorded **before** the supersede is untouched: `acceptance` still reads,
  and that recipient's link still shows the copy they signed.
- **`origin`** on every send object says which door created it:
  `"operator"` for the `/sends/new` screen, `"api"` for `POST /sends`.
  `null` means **not recorded** — a send created before this field existed
  — and is deliberately *not* read as `"operator"`: nothing backfilled
  those rows, because a send is acceptance evidence and a guessed
  provenance on one would be a fact nobody observed. Set at creation and
  never changed. The operator list shows it as a **Source** column and
  renders `null` as "—".
- A draft version is never sent — publishing is explicit
  (`POST /documents/{slug}/versions/{version}/publish`, optionally with
  `{"sendUpdateNotices": true}` to notify holders of older versions —
  notices are opt-in per request, never automatic).

### Delivering a send later (SHA-5959 / GH #51 §3)

`POST /sends/{id}/deliver` (`sends:write`) mails an existing send's unique
link. It is the other half of `"deliver": false`: create the send, hand the
URL to your own templates or hold it, and ask this app to mail it when you
are ready.

```sh
# 1. Create without mailing.
curl -s -X POST -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"email":"client@example.com","deliver":false}' "$BASE/sends"
# -> 201 { "id": 12, …, "delivery": { "attempted": false, "ok": false, "error": null } }

# 2. Mail it.
curl -s -X POST -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" \
  "$BASE/sends/12/deliver"
# -> 200 { "id": 12, "status": "sent", …,
#          "delivery": { "attempted": true, "ok": true, "error": null },
#          "skipped": null }
```

- The body is the **same object `POST /sends` returns**, plus `skipped`. No
  request body is needed.
- **A send that did not need mailing is a `200`, not an error.** `skipped`
  then names which rule refused it and `delivery` reads
  `attempted: false` with the same reason in `error`:

  | `skipped.code` | Means |
  |---|---|
  | `signed` | Already accepted. Asking again would invite a second signature on something executed. |
  | `superseded` | The agreement behind it has been replaced, so its signature link no longer works. |
  | `alreadySent` | An email for it has already gone out — either a `sent` event on the trail, or a delivered outbound row whose projection never reached it. |
  | `inFlight` | An attempt is already queued or in flight. Wait; it has not gone out yet. |
  | `noAddress` | The recipient's address is not a usable address. |

  Branch on `code`, not on the sentences. The authoritative list is
  `GET /api/v1/openapi.json`.
- **Safe to retry, with or without `Idempotency-Key`.** The header is the
  stronger guarantee — the same key replays the first response. Without it,
  a second call re-reads the rules above and skips (`inFlight` or
  `alreadySent`), because `sendEmail` records its outbound row before it
  dials anything. So an at-least-once caller cannot double-mail a customer,
  and hitting `alreadySent` on a retry is the system working, not a failure.
- **A send whose only delivery attempt FAILED is eligible**, and is the row
  this endpoint most exists for. `deliveryFailed=true` on `GET /sends` finds
  them.
- These are the same rules, from the same module, that the operator's bulk
  **Send now** applies — re-read at the moment of dispatch, not at the moment
  you asked. Delivery itself goes through the same path a send mailed from
  the screen does, so the `sent` / `delivered` / `opened` / `clicked` events
  and their webhooks are identical.
- `404` for an unknown send (and for an id that could not be one).

### Filtering `GET /sends` (SHA-5893 / GH #50)

The operator list's filter chips are available as query parameters, and
they are **the same predicates** — the screen, its per-chip counts and
this endpoint all read one module (`src/lib/sends/filters.ts`), and a test
asserts per filter that the SQL and the pure predicate select the
identical set of ids. A chip an operator clicks and a parameter your tool
sends cannot answer different questions.

Each takes `true` or `false`. They **combine with AND**, and stack with
`status`, `contactId`, `documentSlug`, `limit` and `offset`.

| Parameter | Selects |
|---|---|
| `notSent=true` (or `sent=false`) | No `sent` event — no email has gone out. Where a `"deliver": false` create lands. |
| `sent=true` (or `notSent=false`) | Has a `sent` event. |
| `deliveryFailed=true` | The email bounced, or ran out of delivery attempts. |
| `notOpened=true` (or `opened=false`) | Sent, and no open, click or page load. |
| `notClicked=true` (or `clicked=false`) | Sent, and nobody reached the agreement. **A page load counts as a click**: the open pixel is unreliable, the recipient's page actually loading is not. |
| `notSigned=true` (or `signed=false`) | No `AcceptanceRecord`. **Includes superseded sends** — an outstanding-signature list that drops them is wrong about who still owes you a signature. |
| `signed=true` (or `notSigned=false`) | Has an `AcceptanceRecord`. |
| `declined=true` | Declined, and not since signed. |
| `superseded=true` | The agreement behind it was replaced, and it was never signed. |

Two things worth knowing:

- These are derived from the **event trail and the records**, never from
  `status`. That column is a monotonic cache which folds `clicked` and
  `viewed` onto `opened`, so it cannot answer "not clicked" at all.
- A polarity with no filter behind it — `deliveryFailed=false`,
  `declined=false`, `opened=true` — is a `validation_failed` **422**, not
  a silently ignored parameter. A filter you asked for and did not get
  would have you acting on the wrong set of agreements. The authoritative
  list of what exists is `GET /api/v1/openapi.json`.

```sh
# Everyone who has not signed, superseded sends included.
curl -s -H "$AUTH" "$BASE/sends?notSigned=true&limit=200"

# Sent, and nobody has reached the agreement, on one document.
curl -s -H "$AUTH" "$BASE/sends?sent=true&clicked=false&documentSlug=msa"
```

## Authoring documents (SHA-3086)

Documents and their versions can be authored over the API as well as on the
`/documents` operator screen — same rules either way:

```sh
# 1. Create the document (an empty shell; slug is fixed at creation).
curl -s -X POST -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"slug":"msa","title":"Master Service Agreement","kind":"msa"}' \
  "$BASE/documents"
# -> 201 { "slug": "msa", "title": "…", "kind": "msa", "currentVersion": null,
#          "retiredAt": null }

# 2. Open its next DRAFT version with the contract body.
curl -s -X POST -H "$AUTH" -H "Idempotency-Key: $(uuidgen)" \
  -H "Content-Type: application/json" \
  -d '{"bodyMarkdown":"## Agreement\n\nBetween {{msp_name}} and {{client_legal_name}}…",
       "variables":{"payment_terms_days":"30"},"changelog":"First draft"}' \
  "$BASE/documents/msa/versions"
# -> 201 { "document": …, "version": { "version": 1, "published": false, … } }

# 3. Publish it (see below). Only then does it exist publicly.
curl -s -X POST -H "$AUTH" "$BASE/documents/msa/versions/1/publish"
```

Rules the endpoints enforce (scope `documents:write`):

- Bodies are Markdown with `{{variable}}` placeholders — MSP identity
  tokens (`{{msp_name}}`, `{{venue}}`, …), recipient tokens
  (`{{client_legal_name}}`, `{{signer_name}}`, …) filled per send, and
  your own tokens defaulted via `variables`.
- A document has at most **one open draft**; a second
  `POST …/versions` while one is open is a `conflict` 409. Drafts are
  invisible on `/legal`, in the embed and to sends until published.
- Published versions are immutable; changes mean a new version. Version
  numbers only count up.
- A duplicate slug is a `conflict` 409.

### One MSA in force at a time (GH #42)

An install may have several MSA *starters* available, but only one published
`msa`-kind document in force — two current master agreements is two answers
to "what did I agree to". Publishing a second one therefore needs the
decision stated explicitly:

```sh
# Another MSA is already published -> nothing happens.
curl -s -X POST -H "$AUTH" "$BASE/documents/master-service-agreement/versions/1/publish"
# -> 409 { "error": { "code": "conflict",
#            "message": "“Master Service Agreement” (/legal/msa) is the MSA currently in force…",
#            "details": [ { "path": "retirePrevious", "message": "Set retirePrevious: true…" } ] } }

# Say so, and the previous one is retired in the SAME transaction.
curl -s -X POST -H "$AUTH" -H "Content-Type: application/json" \
  -d '{"retirePrevious":true}' \
  "$BASE/documents/master-service-agreement/versions/1/publish"
# -> 200 { …, "retired": { "slug": "msa", "title": "Master Service Agreement" } }
```

- Without `retirePrevious`, the 409 writes **nothing** — the draft stays a
  draft and the agreement in force stays in force. `error.details[0].path`
  is `retirePrevious`, so a tool can branch on it and retry.
- `retired` on a 200 names what was superseded, or is `null` when nothing
  was. Passing `retirePrevious` when there is no conflict retires nothing.
- Retiring is **not** unpublishing. The superseded document keeps its
  `publishedAt` and its citable `publicId`, keeps its whole version history,
  and stays readable at `/legal/{slug}` and `/legal/{slug}/{version}`
  labelled superseded — a client who accepted it can still cite and download
  it. What changes is that it no longer appears in the in-force list
  (`/legal`, the embed and the send picker), and that it can no longer be
  offered for a new signature: `POST /sends` naming it is a `conflict` 409.
- `GET /documents` is the operator's **full inventory**, not an in-force
  list — it lists drafts too — so a superseded document still appears there.
  What tells the two apart is **`retiredAt`** on every document object: an
  ISO timestamp when the document has been superseded, `null` when it is in
  force. It is the field to read after a publish 409 to confirm the outcome,
  and the one to filter on when you want only what an install stands behind:

  ```sh
  curl -s -H "$AUTH" "$BASE/documents" \
    | jq '[.documents[] | select(.kind == "msa" and .retiredAt == null)]'
  # -> exactly one object: the master agreement in force.
  ```
- The rule is **per kind**, and today only `msa` has it. Publishing a
  `hipaa-baa` or `website-terms` retires nothing, two BAAs can be in force at
  once, and a new version of the *same* MSA is an ordinary publish.
- Republishing an already-published version stays an idempotent no-op and
  retires nothing, whatever `retirePrevious` says.
- The same rule governs the `/documents` operator screen, which asks for a
  confirmation naming the agreement in force. Both doors that can publish —
  that screen and this endpoint — go through the one check, so neither skips
  it; the difference is only how the decision is expressed, a confirmation on
  one and `retirePrevious` on the other.
- Both doors that can **send** refuse a superseded agreement as well — this
  endpoint with the 409 above, and the `/sends/new` operator form with a
  refusal naming the same agreement in force. Both read it through the one
  helper, so they cannot disagree about what is current.
- A send **already created** against an agreement that is later superseded
  stops being acceptable. Its `documentUrl` keeps resolving, but serves a
  replacement message naming the agreement now in force instead of a signing
  page, and accept, decline and re-send all refuse. An `AcceptanceRecord`
  taken **before** the supersede is untouched: that recipient's link keeps
  working and keeps showing the copy they signed, which is the thing they
  would cite in a dispute. The send object reports this as `superseded` —
  see the notes on `POST /sends` above.

## Webhooks

Subscribe once and react to lifecycle events instead of polling:

```sh
curl -s -X POST -H "$AUTH" -H "Content-Type: application/json" \
  -d '{"url":"https://your-psa.example.com/hooks/msa","events":["send.opened","send.accepted"]}' \
  "$BASE/webhooks"
# -> 201 { "id": 3, "secret": "whsec_…", … }   # secret shown ONCE
```

Event types mirror the send trail — `send.created`, `send.sent`,
`send.delivered`, `send.opened`, `send.clicked`, `send.viewed`,
`send.accepted`, `send.declined`, `send.bounced`, `send.reminder_sent`,
`send.reminder_stopped`, `send.letter_created`, `send.letter_status` — plus
`document.published`. Omit `events` to receive everything. The live list is
always the `event types:` sentence in `GET /openapi.json`, which is generated
from the code.

Four of those report **no status change**, and a subscriber that treated any
of them as its nearest neighbour would record something false:

- `send.reminder_sent` is a reminder *we* sent. Not a second `send.sent`.
- `send.reminder_stopped` is the recipient asking for no more reminders about
  one send. Not a `send.declined` — the agreement is open, their link works.
- `send.letter_created` is a printed letter posted about the same agreement.
  Not a `send.sent`.
- `send.letter_status` carries the print vendor's own progress for an
  envelope. Not a `send.delivered`, which here means this install's *email*
  reached a mail server.

Letters posted in **test mode** write no event and fire no webhook at all.

The two letter events also carry a NARROWER payload than every other send
event: `{ "event": "send.letter_created", "occurredAt": "…", "send": { "id": 7 },
"letter": { "stannpLetterId": "…", "status": "…", "templateId": 4242 } }` —
ids and status only. A recipient's postal address never rides a webhook.

Each delivery is a POST with the JSON payload
`{ "event": "send.accepted", "occurredAt": "…", "send": { … } }` and
headers:

```
X-StandardMSA-Event:     send.accepted
X-StandardMSA-Delivery:  41
X-StandardMSA-Signature: t=1763500000,v1=<hex>
```

Verify: compute HMAC-SHA256 over `"<t>.<raw body>"` with your `whsec_`
secret and compare to `v1` (constant-time); reject stale `t` to taste.
Answer 2xx fast. Failures retry at 1 m, 5 m, 15 m, 1 h, 4 h, 12 h, 24 h,
then the delivery is marked exhausted —
`GET /webhooks/{id}/deliveries` shows every attempt's outcome. Deliveries
are dispatched by the `/api/cron/webhooks` sweep (see
[SELF-HOSTING.md](SELF-HOSTING.md) § Scheduled jobs).

Destination URLs must be public: anything resolving to loopback, RFC1918,
link-local or similar is refused at creation and again at every delivery.

## Changelog discipline

Error codes, event types, and response field names are a compatibility
surface: additions are fair game, renames/removals get a changelog entry
here and a version note in the OpenAPI `info.version`.
