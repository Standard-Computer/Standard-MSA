// POST /api/v1/sends/{id}/deliver (SHA-5959 / GH #51 §3).
//
// The call that closes the loop for `POST /sends` with `"deliver": false`:
// the integration created the send and its unique URL, chose not to let this
// app mail it, and now wants it mailed after all. Before this, there was no
// API call that delivered an existing send — only the operator screens could.
//
// ── Nothing here restates a rule ──────────────────────────────────────────
//
// GH #51: "Same eligibility rules as Part A, from Part A's module. Call
// recheckSendNow / sendNowSkipReason and dispatchSend. Do not fork the email
// path and do not restate the rules — an eligibility rule that exists twice
// is a rule that will disagree with itself."
//
// So this file is a thin shell over three existing functions, and the shell
// is all of it:
//   - `recheckSendNow(send)` — the same four rules bulk "Send now" re-asks
//     immediately before each dispatch (already signed or superseded; already
//     sent, by either the trail or a delivered outbound row; an attempt in
//     flight; no usable address). It needed no refactor to be callable here,
//     which is the point: it already took a `SendWithTrail` and answered with
//     a `BulkSkipReason`.
//   - `dispatchSend(send, mspName)` — the same single send path every other
//     door uses, so the `sent`/`delivered`/`opened`/`clicked` events and the
//     `send.sent` webhook come out of `projectDeliverySignals` exactly as
//     they do for a send mailed from the screen. Nothing here writes an event.
//   - `serializeSend` plus `delivery`, which is byte-for-byte the shape
//     `POST /sends` answers with.
//
// ── Why a skip is a 200 and not a 4xx ─────────────────────────────────────
//
// #51: "A skip is a defined response, not a 500: return the skip reason the
// same way the UI gets it."
//
// A skip is not a malformed request and it is not a conflict the caller can
// resolve by retrying differently — it is the correct, useful answer "this
// send did not need mailing, and here is which of the rules said so". The
// most common one by far is `alreadySent`, which is precisely what an
// at-least-once integration retrying its own queue SHOULD hit, and turning
// that into an error status would make the safe behaviour look like a
// failure. So: 200, with `delivery.attempted` false and `skipped` carrying
// the operator's own chip — the same `BulkSkipReason` object the confirm
// screen renders, published as `SendSkip`.
//
// An unknown send is still a `404`, and so is a malformed id — that is
// `intPathParam`'s stated convention ("an id that cannot exist is
// indistinguishable from one that does not"), shared with `GET /sends/{id}`,
// and asserted here rather than assumed because this endpoint mails.
//
// ── Idempotency ───────────────────────────────────────────────────────────
//
// `idempotent: true`, so the existing `Idempotency-Key` path replays the
// first response for a repeated key rather than mailing twice — the same
// mechanism the other creates use, which is what #51 asks for ("idempotent in
// the same way the other creates are").
//
// Note that the rules above make this endpoint safe to retry even WITHOUT a
// key: `sendEmail` inserts its outbound row before dialling anything, so a
// second call hits rule 3 (`inFlight`) or rule 2 (`alreadySent`) and skips.
// The header is the stronger guarantee — it replays the original body — but
// the weaker one holds unconditionally, which is the property that matters
// for a caller whose retry logic you cannot see.

import { ApiError } from "@/lib/api/errors";
import { apiHandler } from "@/lib/api/handler";
import { intPathParam } from "@/lib/api/params";
import { apiBaseUrl, serializeSend } from "@/lib/api/serializers";
import { prisma } from "@/lib/db";
import { dispatchSend } from "@/lib/sends/msaEmail";
import { recheckSendNow } from "@/lib/sends/sendNow";
import { sendById } from "@/lib/sends/sends";

export const dynamic = "force-dynamic";

export const POST = apiHandler(
  { scope: "sends:write", endpoint: "POST /sends/{id}/deliver", idempotent: true },
  async ({ req, params }) => {
    const id = intPathParam(params.id, "send");
    // The whole trail, because that is what the eligibility re-check and
    // `dispatchSend` both take — and reading it HERE rather than trusting
    // anything the caller sent is what makes the rules a claim on the current
    // state of the row.
    const send = await sendById(id);
    if (!send) throw new ApiError("not_found", "No such send.");

    const skip = await recheckSendNow(send);

    let delivery: { attempted: boolean; ok: boolean; error: string | null };
    if (skip !== null) {
      // `error` carries the reason as well as `skipped`, so a caller that
      // only ever reads `delivery` — the field it already knows from
      // `POST /sends` — still learns why nothing went out.
      delivery = { attempted: false, ok: false, error: skip.title };
    } else {
      const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
      const dispatched = await dispatchSend(send, identity?.name ?? null);
      delivery = dispatched.ok
        ? { attempted: true, ok: true, error: null }
        : { attempted: true, ok: false, error: dispatched.error };
    }

    // Re-read, so a successful dispatch's projected `sent` event is already
    // reflected in `status` and `sentAt` on the way out. `POST /sends` does
    // the same thing for the same reason.
    const fresh = await prisma.send.findUniqueOrThrow({
      where: { id: send.id },
      include: {
        recipient: true,
        acceptance: true,
        documentVersion: { include: { document: true } },
      },
    });
    return {
      status: 200,
      body: { ...serializeSend(fresh, apiBaseUrl(req)), delivery, skipped: skip },
    };
  },
);
