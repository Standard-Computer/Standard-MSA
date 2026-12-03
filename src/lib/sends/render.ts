// Rendering one send's document (SHA-2959).
//
// Goes through the SAME pipeline as the public /legal surface — the shared
// `renderLegalBody` and the shared `sm-l-*` markdown renderer — with the
// mode switched to `filled` and the frozen per-send merge variables layered
// in. One pipeline is the point: if the recipient's copy and the public copy
// could be produced by different code, they could disagree about what the
// agreement says.

import { createHash } from "node:crypto";
import { prisma } from "@/lib/db";
import { configuredOrigin } from "@/lib/http/requestOrigin";
import { mspValuesFrom } from "@/lib/legal/embedAssemble";
import { renderEmbedBody } from "@/lib/legal/embedDocument";
import { parseVersionDefaults, renderLegalBody } from "@/lib/legal/variables";
import { acceptanceMergeVars, parseMergeVars } from "./merge";
import type { SendWithTrail } from "./sends";

export type RenderedSend = {
  title: string;
  slug: string;
  version: number;
  /** The merged Markdown — what the recipient agreed to, in source form. */
  markdown: string;
  /** The merged body as HTML for the reading surface. */
  html: string;
  /** sha256 of `markdown`, so evidence can prove the exact words later. */
  bodyHash: string;
};

export function hashBody(markdown: string): string {
  return createHash("sha256").update(markdown, "utf8").digest("hex");
}

export type RenderSendOptions = {
  /**
   * The acceptance instant to merge into the date tokens, overriding the
   * send row's own `acceptedAt`.
   *
   * Exists for exactly one caller: `acceptSend`, which renders the document
   * it is about to freeze in the same breath as writing the acceptance. On
   * that in-memory row `acceptedAt` is still null, so without this the
   * frozen copy would keep the unaccepted wording and disagree with every
   * later re-read of the same agreement.
   */
  acceptedAt?: Date | null;
  /**
   * The headers of the request this render was reached on, when there is
   * one. Handed to `sendDeployBase`, which reads none of them.
   *
   * It is here so that "the request cannot move this document" is a thing a
   * test can EXECUTE rather than a thing the absence of a call implies —
   * see `sendDeployBase` for why the absence proves less than it looks.
   */
  requestHeaders?: Headers;
};

/**
 * The base `{{msp_legal_url}}` falls back to in a SEND document — the
 * deploy's declared `APP_BASE_URL`, validated, and never the request's host.
 *
 * It takes the request's headers and reads none of them, and that is the
 * contract rather than an oversight. The markdown this feeds is hashed by
 * `hashBody` below and frozen into `evidenceJson` by `acceptSend`, so any
 * input the reader controls turns one send into one document per hostname
 * it is read on — three bodies and three hashes, measured in the SHA-5805
 * review. The public `/legal` pages and the embed keep the header-derived
 * helper in src/lib/http: there it is the right answer, because a reader
 * following a link wants the host they are on, and nothing hashes them.
 *
 * The parameter exists because dropping the header read is invisible to a
 * test that cannot supply headers in the first place: `headers()` throws
 * outside a request scope, so the version of this code that DID consult the
 * request resolved null in every test and agreed with every other test.
 * That is the blind spot src/lib/http/requestOrigin.ts documents about
 * itself for SHA-4501, and it is why the two guards in
 * tests/sends/render-origin-db.test.ts are a behavioural one THROUGH this
 * parameter and a source pin on this file — neither alone sees both ways
 * this can regress.
 */
export function sendDeployBase(_requestHeaders?: Headers): string | null {
  return configuredOrigin(process.env.APP_BASE_URL);
}

/**
 * Render a send's document as the recipient sees it.
 *
 * MSP values are read LIVE (the MSP's own address changing is a correction
 * to their own details), while recipient values come from the send's frozen
 * `mergedVarsJson` — never a live re-read of the recipient row, which a
 * later send to the same person may have enriched.
 *
 * Date tokens resolve only once accepted; before that they fall through to
 * the generic "the date of acceptance" wording rather than showing a blank,
 * because an unaccepted agreement genuinely has no effective date yet.
 *
 * `{{msp_legal_url}}`'s fallback is the one MSP value that is not a column,
 * and it is read from the DEPLOY rather than the request — `sendDeployBase`
 * says why.
 */
export async function renderSendDocument(
  send: SendWithTrail,
  options: RenderSendOptions = {},
): Promise<RenderedSend> {
  const identity = await prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } });
  // Deploy-level, never request-level: see `sendDeployBase`. This is the one
  // msp value that is not simply a column, and it is the one that could have
  // made the hash below depend on the hostname the reader typed.
  const msp = mspValuesFrom(identity, sendDeployBase(options.requestHeaders));
  const version = send.documentVersion;

  const acceptedAt = options.acceptedAt ?? send.acceptedAt;
  const recipientValues = {
    ...parseMergeVars(send.mergedVarsJson),
    ...acceptanceMergeVars(acceptedAt),
  };
  const markdown = renderLegalBody(
    version.bodyMarkdown,
    "filled",
    msp,
    parseVersionDefaults(version.variablesJson),
    recipientValues,
  );

  return {
    title: version.document.title,
    slug: version.document.slug,
    version: version.version,
    markdown,
    html: renderEmbedBody(markdown),
    bodyHash: hashBody(markdown),
  };
}
