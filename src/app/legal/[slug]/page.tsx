import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { publishedDocument } from "@/lib/legal/documents";
import { renderEmbedBody, embedCss } from "@/lib/legal/embedDocument";
import { legalSettings } from "@/lib/legal/settings";
import { pageOrigin } from "@/lib/http/pageOrigin";
import { mspValuesFrom } from "@/lib/legal/embedAssemble";
import { renderLegalBody, parseVersionDefaults } from "@/lib/legal/variables";
import { recordPageVisit } from "@/lib/visits/record";

// The public page for one document's CURRENT published version (SHA-2957).
// Renders through the exact same public-mode pipeline as the embed frame, so
// the two surfaces cannot disagree about what is in force.
export const dynamic = "force-dynamic";

export default async function LegalDocumentPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const published = await publishedDocument(slug);
  if (!published) notFound();
  const { doc, current, history } = published;
  const retired = doc.retiredAt !== null;

  const [settings, identity, deployBase] = await Promise.all([
    legalSettings(),
    prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } }),
    // The {{msp_legal_url}} fallback: this deploy's own /legal (SHA-5805).
    pageOrigin(),
  ]);
  const msp = mspValuesFrom(identity, deployBase);
  const html = renderEmbedBody(
    renderLegalBody(current.bodyMarkdown, "public", msp, parseVersionDefaults(current.variablesJson)),
  );

  await recordPageVisit(`/legal/${doc.slug}`, doc.slug, current.version);

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      {/* The sm-l-* stylesheet the markdown renderer targets — the same CSS
          the frame ships, so one look everywhere. Pinned light because this
          is a page on the app's white body, not the frame on a host site
          (SHA-5892 / GH #49). */}
      <style dangerouslySetInnerHTML={{ __html: embedCss(settings.accentColor, { palette: "light" }) }} />
      <p className="text-sm">
        <Link href="/legal" className="text-blue-700">
          ← All agreements
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-bold">{doc.title}</h1>
      {/* SUPERSEDED (SHA-5853 / GH #42). This agreement has been replaced by a
          later one of the same kind, so /legal no longer lists it — but it
          was published, it may have been accepted, and its version IDs are
          citable, so the URL keeps answering. Said ABOVE the text rather
          than in the footer: a reader who lands here from an old link or an
          accepted copy has to learn it before they read the terms, not
          after. The replacement is not named: which agreement supersedes
          this one is a question for the MSP, not an inference from kind. */}
      {retired ? (
        <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">This agreement has been superseded.</p>
          <p className="mt-1">
            It is kept here because it was published and may have been accepted — the text below is
            what it said, and every version remains citable. For the agreement currently in force,
            see <Link href="/legal" className="underline">all agreements</Link>.
          </p>
        </div>
      ) : null}
      <p className="mt-1 text-sm text-slate-500">
        v{current.version}
        {current.publishedAt ? ` · effective ${current.publishedAt.toISOString().slice(0, 10)}` : ""}
        {/* The citable ID, so a visitor who arrived from the index can match
            the ID listed there to the document in front of them (AC12). */}
        {current.publicId ? ` · ID ${current.publicId}` : ""}
        {" · "}
        {/* A reader who wants to keep what they are reading (SHA-4501). The
            same public-mode text as this page, as a file. */}
        <a href={`/legal/${doc.slug}/pdf`} className="text-blue-700">
          Download PDF
        </a>
      </p>
      <div dangerouslySetInnerHTML={{ __html: html }} />
      {/* THE HISTORY PAGE (SHA-4708 §6). Not a new route: the intro promises
          "every earlier version stays on the agreement's history page", and
          this section — already here since SHA-2957 — is that page. It only
          needed the #history anchor the /legal index now links to.

          Rendered UNCONDITIONALLY, where it used to be hidden when there
          were no earlier versions. The index links every agreement to this
          anchor, so a first-version agreement must still land somewhere that
          explains itself rather than scrolling to nothing. The current
          version is listed too, labelled, so the list is the complete
          record of what has been in force. */}
      <section id="history" className="mt-8 border-t border-slate-200 pt-4 text-sm">
        <h2 className="font-semibold">Version history</h2>
        <ul className="mt-2 space-y-1">
          <li>
            v{current.version}
            {current.publishedAt
              ? ` · effective ${current.publishedAt.toISOString().slice(0, 10)}`
              : ""}
            {current.publicId ? ` · ID ${current.publicId}` : ""}
            {retired ? " · the last version before this agreement was superseded" : " · in force today"}
          </li>
          {history.map((v) => (
            <li key={v.id}>
              <Link href={`/legal/${doc.slug}/${v.version}`} className="text-blue-700">
                v{v.version}
              </Link>
              {v.publishedAt ? ` · effective ${v.publishedAt.toISOString().slice(0, 10)}` : ""}
              {v.publicId ? ` · ID ${v.publicId}` : ""}
            </li>
          ))}
        </ul>
      </section>
    </main>
  );
}
