// Open-tracking pixel (SHA-2958). Always returns the gif — a wrong id must
// not reveal whether an outbound id exists.

import { prisma } from "@/lib/db";
import { TRANSPARENT_GIF } from "@/lib/email/tracking";
import { projectSignalsForOutbound } from "@/lib/sends/projection";

export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const outbound = await prisma.emailOutbound.findUnique({ where: { id } });
  if (outbound) {
    await prisma.$transaction([
      prisma.emailDeliveryEvent.create({
        data: {
          outboundId: id,
          type: "opened",
          source: "pixel",
          metaJson: JSON.stringify({ userAgent: req.headers.get("user-agent") ?? undefined }),
        },
      }),
      ...(outbound.openedAt
        ? []
        : [prisma.emailOutbound.update({ where: { id }, data: { openedAt: new Date() } })]),
    ]);
    // The open onto the send's trail now (SHA-5893 / GH #50), so the list's
    // "Not opened" filter answers from the trail rather than from "whichever
    // sends somebody happened to render". AFTER the transaction and never
    // inside it: the delivery event is the durable fact, the projection is
    // derived from it, and `projectSignalsForOutbound` cannot throw — this
    // route must return the gif whatever else happens.
    await projectSignalsForOutbound(outbound);
  }
  return new Response(new Uint8Array(TRANSPARENT_GIF), {
    headers: {
      "Content-Type": "image/gif",
      "Cache-Control": "no-store, max-age=0",
    },
  });
}
