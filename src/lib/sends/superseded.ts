// Is a send's signature link still live? (SHA-5875 / GH #45) PURE.
//
// Sean's ruling: when an MSA is superseded, the signature links already sent
// for it stop working, and a stale link shows a replacement message rather
// than a signing page. Existing signed acceptances stay intact.
//
// DERIVED, never stored. There is no `voided` column, no migration and no
// write at retire time, and the reason is in the code rather than in taste:
// `publishWithExclusivity` unconditionally clears the published document's
// own `retiredAt` (src/lib/legal/authoring.ts), so an operator who supersedes
// an agreement and later publishes a new version of IT has put it back in
// force. Derived from `retiredAt`, the links come back with it. A stored flag
// would need a second, symmetric un-void write, and a missed one would leave
// the links dead forever with nothing in the data to say why.
//
// Two consequences worth naming:
//   - `SEND_INCLUDE` already loads `documentVersion.document`, so every
//     predicate here is a pure function of an ALREADY-LOADED send and costs
//     no query at all.
//   - This feature adds no write to Send, SendEvent or AcceptanceRecord,
//     which is what makes "pre-existing acceptances are untouched" structural
//     rather than something a test has to hope for.
//
// `Send.status` is deliberately NOT involved. That column is a monotonic
// cache of the append-only event trail and the only legal move on it is
// forward; a void is neither an event a recipient caused nor irreversible, so
// it is not a status — the funnel, `advanceStatus` and `rollUpStatus` are
// untouched.
//
// PURE, like src/lib/api/serializers.ts, which imports it: no prisma, no
// persistence layer, and every input type names only the fields its own
// function reads. NAMING the agreement now in force is a lookup, so it lives
// one layer out, in `supersededLinkRefusal` (src/lib/sends/evidence.ts),
// over `activeConflict()` — the one shared helper both create doors already
// use, so no door can disagree with another about what is in force. What
// lives here is what would otherwise get copied six times: the single
// `retiredAt !== null` test, and the single wording.

/**
 * The agreement behind this send has been replaced.
 *
 * The question every WRITE path asks — accept, decline, re-send — because a
 * superseded agreement must gain neither a new signature nor a new
 * invitation to sign one, whatever already happened on this send.
 */
export function isSupersededSend(send: {
  documentVersion: { document: { retiredAt: Date | null } };
}): boolean {
  return send.documentVersion.document.retiredAt !== null;
}

/**
 * This send's signature link is dead: superseded, and never accepted.
 *
 * The question the READ surfaces ask, and a narrower one — defined in terms
 * of the predicate above, so there is still exactly one `retiredAt !== null`
 * in the codebase. A recipient who already signed the superseded version
 * keeps a working link to their own copy and must not be told it is invalid:
 * that copy is the thing they would cite in a dispute.
 */
export function isVoidedLink(send: {
  documentVersion: { document: { retiredAt: Date | null } };
  acceptance: object | null;
}): boolean {
  return isSupersededSend(send) && send.acceptance === null;
}

/**
 * Why the link no longer works, naming the agreement now in force.
 *
 * ONE wording behind all four refusals — the viewer notice, accept, decline
 * and re-send — because they are one fact, and a recipient who reads the page
 * and then posts the form anyway must not be told two different things.
 *
 * Distinct from the CREATE doors' "superseded and cannot be sent for
 * signature" (`POST /api/v1/sends`, `createAndSendAction`), which answer a
 * different question about a send that does not exist yet.
 *
 * `inForce` is `activeConflict()`'s answer. It is null only when nothing of
 * the kind is published, which no code path produces today — retiring happens
 * inside the transaction that publishes the replacement — so that branch is a
 * truthful fallback rather than a state to steer a recipient through.
 */
export function supersededLinkMessage(
  send: { documentVersion: { document: { title: string; kind: string } } },
  inForce: { slug: string; title: string; kind: string } | null,
): string {
  const doc = send.documentVersion.document;
  return (
    `“${doc.title}” has been replaced and this signature link is no longer valid. ` +
    (inForce
      ? `“${inForce.title}” (/legal/${inForce.slug}) is the ${inForce.kind.toUpperCase()} ` +
        `currently in force.`
      : `No ${doc.kind.toUpperCase()} is currently in force; ask your contact for the ` +
        `current agreement.`)
  );
}
