// The human-readable evidence download (SHA-5823, GH #39).
//
// Sean asked for "an evidence that is PDF / human readable with the logs,
// including IP information, name etc at the bottom where signature would go".
// The sibling route one directory up keeps serving the machine-readable JSON
// — both are offered, neither replaces the other.
//
// Available for a DECLINED send as well as an accepted one, which is the half
// that did not exist before: a decline had no download at all.
//
// Operator-only and refused as `status` rather than a redirect, like the JSON
// beside it and the /documents PDF: it is a file, so a caller with no session
// gets a 401 instead of a 303 to an HTML form it cannot use. Classified that
// way in src/lib/auth/surfaces.ts, ahead of the JSON entry.

import { guardOperatorRequest } from "@/lib/auth/guard";
import { pdfResponse } from "@/lib/legal/pdfDocument";
import { sendEvidencePdf } from "@/lib/sends/evidencePdf";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  // Refused BEFORE the id is read: the file carries the recipient's email,
  // IP, user agent and the send token itself, off a sequential integer
  // (SHA-3047).
  const refusal = await guardOperatorRequest(req);
  if (refusal) return refusal;

  const { id } = await ctx.params;
  const sendId = Number(id);
  if (!Number.isInteger(sendId) || sendId <= 0) {
    return new Response("Not found", { status: 404 });
  }

  const download = await sendEvidencePdf(sendId);
  if (download === null) {
    // One answer for "no such send" and "nothing accepted or declined yet",
    // so the response cannot be used to enumerate which ids exist.
    return new Response("No evidence for this send.", { status: 404 });
  }
  return pdfResponse(download);
}
