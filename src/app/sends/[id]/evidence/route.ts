// Evidence record download, machine-readable (SHA-2959).
//
// The acceptance criterion is that an acceptance produces a RETRIEVABLE
// evidence record, so it is served as a file an operator can hand to a
// lawyer or an auditor — the stored blob verbatim, not a re-rendering of it.
//
// SHA-5823 / GH #39 kept this route and this schema exactly as they were and
// added two things beside them: the human-readable PDF at ./pdf/, and a
// DECLINE export here under its own schema tag. A declined send used to 404
// — the only evidence of a refusal was a row on an operator screen.

import { guardOperatorRequest } from "@/lib/auth/guard";
import { sendEvidenceExport } from "@/lib/sends/evidence";

export const dynamic = "force-dynamic";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  // Operator-only, and refused BEFORE the id is read: the blob carries the
  // recipient's email, address, phone, IP, user agent and the send token
  // itself, off a sequential integer (SHA-3047).
  const refusal = await guardOperatorRequest(req);
  if (refusal) return refusal;

  const { id } = await ctx.params;
  const sendId = Number(id);
  if (!Number.isInteger(sendId) || sendId <= 0) {
    return new Response("Not found", { status: 404 });
  }
  const exported = await sendEvidenceExport(sendId);
  if (exported === null) {
    // Still one sentence for every no-evidence case — no such send, and a
    // send that has neither accepted nor declined — so the body cannot be
    // used to tell a real id from a fabricated one.
    return new Response("No evidence for this send.", { status: 404 });
  }
  return new Response(JSON.stringify(exported.body, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      // Built from fixed text and a validated integer, so it carries no
      // quote, newline or non-ASCII byte that could split the header.
      "Content-Disposition": `attachment; filename="${exported.filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
