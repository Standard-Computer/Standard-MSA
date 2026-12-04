// Which door created a send (SHA-5893 / GH #50). PURE.
//
// Sean's report was that MSA sends he created over the API "were not visable
// in the application". The list did show them — as Status "Created" with a
// row of dashes, which is indistinguishable from a row where nothing
// happened — so there was no way to tell an API-created send from an
// operator one at all. This is the vocabulary that makes the Source column
// possible.
//
// `Send.origin` is nullable with NO backfill, so "unrecorded" is a real
// third state and every reader has to handle it. It renders as "—" rather
// than as a guess: a Send row is acceptance evidence, and inferring a
// provenance for rows that predate the column would put a manufactured fact
// on evidence.
//
// Deliberately NOT part of the status/event vocabulary in lifecycle.ts.
// `Send.status` is a monotonic cache of the append-only event trail, and
// origin is neither a rung on that ladder nor something a recipient causes;
// it is a fact about creation, frozen at creation, and never advanced.

/** Every value `Send.origin` may hold. NULL is the fourth, unrecorded case. */
export const SEND_ORIGINS = ["operator", "api"] as const;

export type SendOrigin = (typeof SEND_ORIGINS)[number];

export function isSendOrigin(raw: unknown): raw is SendOrigin {
  return typeof raw === "string" && (SEND_ORIGINS as readonly string[]).includes(raw);
}

/** How each origin is written on an operator screen. */
export const SEND_ORIGIN_LABEL: Record<SendOrigin, string> = {
  operator: "Operator",
  api: "API",
};

/**
 * The Source cell's text for a stored origin.
 *
 * NULL — a send created before this column existed — is "—", the same
 * em dash every other "nothing recorded" cell on this table uses. An
 * unrecognised stored value is capitalised and shown as itself rather than
 * hidden, matching `sendStatusLabel`: a value an operator can see is a bug
 * they can report.
 */
export function sendOriginLabel(origin: string | null): string {
  if (origin === null || origin === "") return "—";
  if (isSendOrigin(origin)) return SEND_ORIGIN_LABEL[origin];
  return origin.charAt(0).toUpperCase() + origin.slice(1);
}
