import Link from "next/link";

import { prisma } from "@/lib/db";
import { KindSelect, type KindOption } from "@/components/legal/KindSelect";
import { VariableReference } from "@/components/legal/VariableReference";
import {
  DOCUMENT_KIND_LABELS,
  DOCUMENT_SLUG_RULE,
  documentKindLabel,
  OTHER_KIND_OPTION,
} from "@/lib/legal/authoringRules";
import { STARTER_TEMPLATES, TEMPLATE_DISCLAIMER } from "@/lib/legal/templates";
import { tokensUsedIn } from "@/lib/legal/tokenCatalog";
import { requireOperator } from "@/lib/auth/page";
import { CopyButton } from "@/components/legal/CopyButton";
import { createDocumentAction } from "../actions";

// /documents/new (SHA-3086): a blank document. Starter templates import
// from /documents instead — this screen is for an MSP pasting its own text.
//
// SHA-5946 / GH #48 adds the two things Sean asked for here: the full
// {{variable}} reference (so an operator can see what tokens exist before
// writing a body) and a Kind control that takes a custom kind.
export const dynamic = "force-dynamic";

/**
 * The Kind options, in GH #48 §B2's order: the known kinds, then any custom
 * kinds this install already uses, then Other….
 *
 * The in-use list is read from the data rather than kept anywhere, so a kind
 * an operator invented once is offerable the next time without a registry.
 * `other` is excluded explicitly: documents created before this lane carry
 * it, and it must not become an offer we make again (§B5).
 */
async function kindOptions(): Promise<KindOption[]> {
  const inUse = await prisma.legalDocument.findMany({
    distinct: ["kind"],
    select: { kind: true },
    orderBy: { kind: "asc" },
  });
  const known = Object.keys(DOCUMENT_KIND_LABELS);
  const custom = inUse
    .map((row) => row.kind)
    .filter((kind) => !known.includes(kind) && kind !== OTHER_KIND_OPTION);
  return [
    ...known.map((kind) => ({ value: kind, label: documentKindLabel(kind) })),
    ...custom.map((kind) => ({ value: kind, label: documentKindLabel(kind) })),
    { value: OTHER_KIND_OPTION, label: "Other…" },
  ];
}

export default async function NewDocumentPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; msg?: string }>;
}) {
  const { ok, msg } = await searchParams;
  await requireOperator("/documents/new");
  const options = await kindOptions();

  return (
    <main className="mx-auto max-w-5xl px-6 py-12">
      <p className="text-sm">
        <Link href="/documents" className="text-blue-700">
          ← All documents
        </Link>
      </p>
      <h1 className="mt-2 text-2xl font-semibold">New document</h1>
      <p className="mt-2 text-sm text-slate-600">
        The slug becomes the public URL (/legal/&lt;slug&gt;) and cannot change later. After
        creating, you will open its first draft and paste or write the text.
      </p>

      {msg ? (
        <div
          className={`mt-4 rounded-lg border p-3 text-sm ${
            ok === "1" ? "border-green-300 bg-green-50" : "border-red-300 bg-red-50"
          }`}
        >
          {msg}
        </div>
      ) : null}

      <div className="mt-6 grid gap-10 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <form action={createDocumentAction} className="space-y-4">
          <div>
            <label htmlFor="title" className="block text-sm font-medium">
              Title
            </label>
            <input
              id="title"
              name="title"
              required
              maxLength={200}
              placeholder="Master Service Agreement"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label htmlFor="slug" className="block text-sm font-medium">
              Slug
            </label>
            <input
              id="slug"
              name="slug"
              required
              maxLength={80}
              pattern="[a-z0-9][a-z0-9-]*[a-z0-9]|[a-z0-9]"
              placeholder="msa"
              className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-sm"
            />
            <p className="mt-1 text-xs text-slate-500">{DOCUMENT_SLUG_RULE}</p>
          </div>
          <KindSelect options={options} />
          <button
            type="submit"
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-700"
          >
            Create document
          </button>
        </form>

        <div className="space-y-8">
          <VariableReference />
          <StarterTokenUsage />
        </div>
      </div>
    </main>
  );
}

/**
 * Which tokens each bundled starter uses (GH #48 §A4), so an operator
 * choosing between them can see what they will have to fill in.
 *
 * SCANNED from each body with the renderer's own token shape, never listed:
 * a hand-written list here would be a third copy of the vocabulary, and the
 * starters' bodies change.
 */
function StarterTokenUsage() {
  return (
    <section aria-labelledby="starter-tokens-heading">
      <h2 id="starter-tokens-heading" className="text-lg font-semibold text-slate-900">
        What each starter template uses
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        The variables in each bundled starter&rsquo;s text. Import one from{" "}
        <Link href="/documents" className="text-blue-700 underline">
          All documents
        </Link>{" "}
        — it arrives as your own draft to edit. {TEMPLATE_DISCLAIMER}
      </p>
      <div className="mt-3 space-y-3">
        {STARTER_TEMPLATES.map((template) => {
          const used = tokensUsedIn(template.bodyMarkdown);
          const defaults = Object.keys(template.variables);
          return (
            <section key={template.slug} className="rounded-lg border border-slate-200 p-4">
              <h3 className="text-sm font-semibold text-slate-900">{template.galleryLabel}</h3>
              <p className="mt-1 text-xs text-slate-600">
                {used.length} variable{used.length === 1 ? "" : "s"}, of which {defaults.length}{" "}
                ship{defaults.length === 1 ? "s" : ""} an editable default.
              </p>
              <ul className="mt-2 flex flex-wrap gap-1.5">
                {used.map((name) => (
                  <li key={name}>
                    <code
                      className={`rounded px-1.5 py-0.5 font-mono text-xs ${
                        defaults.includes(name)
                          ? "bg-blue-50 text-blue-800"
                          : "bg-slate-100 text-slate-900"
                      }`}
                    >
                      {`{{${name}}}`}
                    </code>
                  </li>
                ))}
              </ul>
              <p className="mt-2 text-xs text-slate-600">
                <span className="rounded bg-blue-50 px-1 py-0.5 font-medium text-blue-800">
                  Blue
                </span>{" "}
                tokens arrive with a default you can edit in the draft.
              </p>
            </section>
          );
        })}
      </div>
      <p className="mt-3 text-xs text-slate-600">
        Copy a whole starter&rsquo;s variable list as JSON for the Variable defaults box:
      </p>
      <div className="mt-2 flex flex-wrap gap-2">
        {STARTER_TEMPLATES.map((template) => (
          <CopyButton
            key={template.slug}
            text={JSON.stringify(template.variables, null, 2)}
            label={`Copy ${template.galleryLabel} defaults`}
          />
        ))}
      </div>
    </section>
  );
}
