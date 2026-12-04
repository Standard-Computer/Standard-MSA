// /api/v1/sends (SHA-2960): list, and THE core call — create an MSA send.
//
// The tolerant-payload bar: `{"email": "x@y.com"}` alone must succeed. The
// document defaults to the instance's obvious choice (the `msa`-KIND document
// in force, or the only published document), and a mail-delivery failure is
// reported in the response, never thrown — the unique URL already exists and
// works.
//
// SHA-5853 / GH #42 adds the other half of "an install sends one MSA": only a
// document IN FORCE may be sent. A superseded agreement keeps its URL so a
// client who accepted it can still read it, but offering it for a NEW
// signature would create a fresh acceptance of an agreement the install has
// already replaced — a worse version of the two-current-MSAs problem the
// publish rule exists to prevent. Both document paths below are closed: the
// default read excludes retired documents because publishedDocuments() does,
// and the named-slug read refuses one explicitly.

import { ApiError } from "@/lib/api/errors";
import { apiHandler } from "@/lib/api/handler";
import { pageFrom } from "@/lib/api/params";
import { SendCreateSchema } from "@/lib/api/schemas";
import { apiBaseUrl, serializeSend } from "@/lib/api/serializers";
import { prisma } from "@/lib/db";
import { activeConflict } from "@/lib/legal/authoring";
import { publishedDocument, publishedDocuments } from "@/lib/legal/documents";
import { validateRecipientInput } from "@/lib/sends/fields";
import {
  EMPTY_SEND_LIST_QUERY,
  needsDeliveryFailedIds,
  parseSendFilterParams,
  sendListWhere,
  type SendFilterContext,
} from "@/lib/sends/filters";
import { resolveDeliveryFailedIds } from "@/lib/sends/list";
import { dispatchSend } from "@/lib/sends/msaEmail";
import { createSend } from "@/lib/sends/sends";

export const dynamic = "force-dynamic";

export const GET = apiHandler({ scope: "sends:read", endpoint: "GET /sends" }, async ({ req }) => {
  const url = new URL(req.url);
  const page = pageFrom(url.searchParams);
  const status = url.searchParams.get("status");
  const contactId = Number(url.searchParams.get("contactId") ?? "");
  const documentSlug = url.searchParams.get("documentSlug");

  // The operator list's chips, verbatim (SHA-5893 / GH #50). Not a parallel
  // implementation: the fragments come out of the SAME filters.ts the screen
  // and its counts use, so `notSigned=true` here and the "Not signed" chip
  // there cannot drift into answering different questions.
  const { filters, unsupported } = parseSendFilterParams(url.searchParams);
  if (unsupported.length > 0) {
    // Refused rather than ignored, which is where this deliberately diverges
    // from the screen. A stale bookmark must not hand an operator an error
    // page; an integration that asked for a filter and silently got an
    // unfiltered page would act on the wrong set of agreements.
    throw new ApiError(
      "validation_failed",
      `Unsupported filter: ${unsupported.join(", ")}. This endpoint answers the filters listed ` +
        `in its OpenAPI spec, in the polarities shown there.`,
      {
        details: unsupported.map((param) => ({
          path: param.split("=")[0],
          message: `${param} is not a supported filter.`,
        })),
      },
    );
  }
  // Resolving the delivery-failure set costs a query, so it happens only when
  // a filter needs it — "Delivery failed" is the only one that does, because
  // there is no FK from Send to EmailOutbound to join on.
  const context: SendFilterContext = {
    deliveryFailedIds: needsDeliveryFailedIds(filters)
      ? await resolveDeliveryFailedIds()
      : new Set<number>(),
  };

  const rows = await prisma.send.findMany({
    where: {
      ...sendListWhere(
        { ...EMPTY_SEND_LIST_QUERY, filters, documentSlug: documentSlug || null },
        context,
      ),
      ...(status ? { status } : {}),
      ...(Number.isInteger(contactId) && contactId > 0 ? { recipientId: contactId } : {}),
    },
    include: {
      recipient: true,
      acceptance: true,
      documentVersion: { include: { document: true } },
    },
    orderBy: { id: "desc" },
    ...page,
  });
  const base = apiBaseUrl(req);
  return { status: 200, body: { sends: rows.map((s) => serializeSend(s, base)) } };
});

/**
 * The published version to send when the caller names no slug: the MSA in
 * force if one is published, else the instance's only published document.
 *
 * Matched on KIND, never on the slug (SHA-5853 / GH #42). The default starter
 * happens to live at slug `msa`, but a contributed starter imports under its
 * own de-branded slug — Coastal's is `master-service-agreement` — so a slug
 * test made the answer depend on WHICH MSA starter the operator picked, and
 * an install on any other one fell through to the "several are published" 422
 * as soon as it published anything else. `templates.ts`'s principle 1 says
 * the same thing: never a hard-coded slug.
 *
 * `publishedDocuments()` excludes retired documents and is ordered by id, so
 * at most one `msa`-kind document can match and the pick is deterministic
 * even if an older install somehow holds two.
 */
async function defaultDocumentVersionId(): Promise<number> {
  const published = await publishedDocuments();
  const msa = published.find((p) => p.doc.kind === "msa");
  if (msa) return msa.current.id;
  if (published.length === 1) return published[0].current.id;
  throw new ApiError(
    "validation_failed",
    published.length === 0
      ? "No document has a published version yet; publish one before creating sends."
      : "Several documents are published; specify which with documentSlug.",
    { details: [{ path: "documentSlug", message: "Required on this instance." }] },
  );
}

export const POST = apiHandler(
  { scope: "sends:write", endpoint: "POST /sends", idempotent: true },
  async ({ req, json }) => {
    const body = SendCreateSchema.parse(json ?? {});

    // Who to: an existing contact, inline details, or both (inline enriches).
    let email = body.email ?? "";
    if (body.contactId !== undefined) {
      const contact = await prisma.recipient.findUnique({ where: { id: body.contactId } });
      if (!contact) throw new ApiError("not_found", "No such contact.");
      email = email || contact.email;
    }
    const validation = validateRecipientInput({
      email,
      fullName: body.name,
      companyName: body.company,
      legalName: body.legalName,
      address: body.address,
      phone: body.phone,
      // SHA-5899 / GH #54, add-only: omitting all six is the request this
      // endpoint has always accepted, and `validateRecipientInput` still
      // fails on nothing but the email.
      addressLine1: body.addressLine1,
      addressLine2: body.addressLine2,
      city: body.city,
      state: body.state,
      postalCode: body.postalCode,
      country: body.country,
    });
    if (!validation.ok) {
      throw new ApiError("validation_failed", validation.error, {
        details: [{ path: validation.field, message: validation.error }],
      });
    }

    // Which document: named slug (its current published version) or default.
    let documentVersionId: number;
    if (body.documentSlug !== undefined) {
      const doc = await publishedDocument(body.documentSlug);
      if (!doc) throw new ApiError("not_found", "No published document has that slug.");
      // A SUPERSEDED agreement is readable, not sendable. `publishedDocument`
      // deliberately returns it so its published URL keeps answering, which
      // is exactly why the refusal has to be here rather than in that read.
      //
      // 409 and not 404, matching the publish route: the slug is real and its
      // URL still works, so "no such document" would be a lie an integration
      // could not act on. `conflict` plus the agreement now in force tells a
      // caller holding a stale slug what to send instead.
      if (doc.doc.retiredAt !== null) {
        const inForce = await activeConflict(doc.doc);
        throw new ApiError(
          "conflict",
          `“${doc.doc.title}” (/legal/${doc.doc.slug}) has been superseded and cannot be sent ` +
            `for signature. ` +
            (inForce
              ? `“${inForce.title}” (/legal/${inForce.slug}) is the ${inForce.kind.toUpperCase()} ` +
                `currently in force.`
              : `No ${doc.doc.kind.toUpperCase()} is currently in force; publish one first.`),
          {
            details: [
              {
                path: "documentSlug",
                message: inForce
                  ? `Use "${inForce.slug}", or omit documentSlug. Nothing was created.`
                  : "Nothing was created.",
              },
            ],
          },
        );
      }
      documentVersionId = doc.current.id;
    } else {
      documentVersionId = await defaultDocumentVersionId();
    }

    // "api" (SHA-5893 / GH #50): the Source column on /sends is what answers
    // Sean's "I added some MSA Sends on the API and they were not visable" —
    // they were listed, with nothing on the row to say they were his.
    const { send } = await createSend(documentVersionId, validation.input, "api");

    // Delivery is best-effort DATA in the response. deliver:false callers
    // (a PSA that mails through its own templates) skip it entirely.
    let delivery: { attempted: boolean; ok: boolean; error: string | null };
    if (body.deliver === false) {
      delivery = { attempted: false, ok: false, error: null };
    } else {
      const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
      const dispatched = await dispatchSend(send, identity?.name ?? null);
      delivery = dispatched.ok
        ? { attempted: true, ok: true, error: null }
        : { attempted: true, ok: false, error: dispatched.error };
    }

    const fresh = await prisma.send.findUniqueOrThrow({
      where: { id: send.id },
      include: {
        recipient: true,
        acceptance: true,
        documentVersion: { include: { document: true } },
      },
    });
    return { status: 201, body: { ...serializeSend(fresh, apiBaseUrl(req)), delivery } };
  },
);
