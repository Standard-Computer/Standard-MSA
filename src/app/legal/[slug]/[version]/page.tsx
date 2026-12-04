import Link from "next/link";
import { notFound } from "next/navigation";
import { prisma } from "@/lib/db";
import { publishedVersion } from "@/lib/legal/documents";
import { renderEmbedBody, embedCss } from "@/lib/legal/embedDocument";
import { legalSettings } from "@/lib/legal/settings";
import { pageOrigin } from "@/lib/http/pageOrigin";
import { mspValuesFrom } from "@/lib/legal/embedAssemble";
import { renderLegalBody, parseVersionDefaults } from "@/lib/legal/variables";
import { recordPageVisit } from "@/lib/visits/record";

// A specific PUBLISHED version of a document (SHA-2957). A customer who
// accepted v1 must still be able to read v1 after v2 ships — that is the
// entire reason history pages exist. Drafts stay invisible.
export const dynamic = "force-dynamic";

export default async function LegalVersionPage({
  params,
}: {
  params: Promise<{ slug: string; version: string }>;
}) {
  const { slug, version: versionRaw } = await params;
  const version = Number.parseInt(versionRaw, 10);
  if (!Number.isInteger(version) || version < 1) notFound();

  const found = await publishedVersion(slug, version);
  if (!found) notFound();
  const { doc, ver } = found;

  const [settings, identity, deployBase] = await Promise.all([
    legalSettings(),
    prisma.mspIdentity.findFirst({ orderBy: { id: "asc" } }),
    // The {{msp_legal_url}} fallback: this deploy's own /legal (SHA-5805).
    pageOrigin(),
  ]);
  const msp = mspValuesFrom(identity, deployBase);
  const html = renderEmbedBody(
    renderLegalBody(ver.bodyMarkdown, "public", msp, parseVersionDefaults(ver.variablesJson)),
  );

  await recordPageVisit(`/legal/${doc.slug}/${ver.version}`, doc.slug, ver.version);

  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      {/* Pinned light: a page on the app's white body, not the frame on a
          host site (SHA-5892 / GH #49). */}
      <style dangerouslySetInnerHTML={{ __html: embedCss(settings.accentColor, { palette: "light" }) }} />
      <p className="text-sm">
        <Link href={`/legal/${doc.slug}`} className="text-blue-700">
          {/* "Current version" is a lie once the agreement has been
              superseded (SHA-5853 / GH #42): the page it points at is the
              last version of a retired agreement, not what is in force. */}
          {doc.retiredAt === null ? "← Current version" : "← Latest version of this agreement"}
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-bold">{doc.title}</h1>
      {/* Superseded, said on the version page too. A client who accepted this
          exact version may well have bookmarked THIS url rather than the
          document's, so the banner cannot live only one level up. */}
      {doc.retiredAt !== null ? (
        <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          <p className="font-semibold">This agreement has been superseded.</p>
          <p className="mt-1">
            This version stays published and citable — it is what was in force when it was
            accepted. For the agreement currently in force, see{" "}
            <Link href="/legal" className="underline">
              all agreements
            </Link>
            .
          </p>
        </div>
      ) : null}
      <p className="mt-1 text-sm text-slate-500">
        v{ver.version}
        {ver.publishedAt ? ` · effective ${ver.publishedAt.toISOString().slice(0, 10)}` : ""}
        {/* This version's own ID — the one a client who accepted THIS text
            cites, which is the whole reason old versions stay readable
            (AC12). */}
        {ver.publicId ? ` · ID ${ver.publicId}` : ""} · historical version{" · "}
        {/* A reader who accepted this version can keep a copy of THIS
            version, not only of the current one (SHA-4501). */}
        <a href={`/legal/${doc.slug}/${ver.version}/pdf`} className="text-blue-700">
          Download PDF
        </a>
      </p>
      <div dangerouslySetInnerHTML={{ __html: html }} />
    </main>
  );
}
