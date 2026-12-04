"use server";

// The POST behind "Stop these reminders" (SHA-5898 / GH #52 Part B).
//
// A thin wrapper: every rule lives in `stopRemindersForSend`
// (src/lib/sends/reminders/stop.ts), which is where the scope-is-one-send
// and idempotency decisions are documented and tested. This file exists to
// read the request identity the way the sibling accept/decline actions do
// and to redirect.
//
// A Server Action IS a POST, which is what makes it the right door here:
// the GET on ../stop-reminders/page.tsx only renders a confirmation, so a
// mail scanner fetching the URL out of the message changes nothing.

import { headers } from "next/headers";
import { redirect } from "next/navigation";

import { stopRemindersForSend } from "@/lib/sends/reminders/stop";
import { isSendTokenShape } from "@/lib/sends/tokens";
import { clientIpFrom } from "@/lib/visits/visits";

export async function stopRemindersAction(formData: FormData): Promise<void> {
  const token = String(formData.get("token") ?? "");
  if (!isSendTokenShape(token)) redirect("/msa/invalid");

  // Read from the request headers, not posted by the client — the same rule
  // the accept and decline actions follow, for the same reason: a value the
  // poster could choose is worthless on the trail.
  const h = await headers();
  const result = await stopRemindersForSend(token, {
    ip: clientIpFrom((name) => h.get(name)),
    userAgent: h.get("user-agent"),
  });

  if (!result.ok) redirect("/msa/invalid");
  redirect(`/msa/${token}/stop-reminders?stopped=1`);
}
