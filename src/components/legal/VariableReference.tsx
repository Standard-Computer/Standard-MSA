import Link from "next/link";

import { CopyButton } from "./CopyButton";
import {
  TOKEN_GROUP_LABELS,
  TOKEN_GROUP_ORDER,
  TOKEN_RESOLUTION_ORDER,
  tokenResolutionState,
  tokensInGroup,
  tokensUsedIn,
  type TokenEntry,
  type TokenResolutionState,
} from "@/lib/legal/tokenCatalog";

// The {{variable}} reference panel (SHA-5946 / GH #48 Part A).
//
// Sean asked for "all variables used surfaced in the 'New Document' creation
// page so that users can know what the variables are and how to use them".
// One component, used on /documents/new (before there is a body) and on
// /documents/[slug]/draft (where the body is actually written), so the two
// screens can never explain the vocabulary differently.
//
// A SERVER component. Both pages are already `force-dynamic`, the catalog is
// pure data, and nothing here needs state — the only client code it pulls in
// is CopyButton, which carries its own client directive and nests fine.
//
// Colours: this panel is small print on the app's white body, so it follows
// the GH #19 / SHA-4498 ramp (tailwind.config's READABLE_SLATE_TEXT remaps
// text-slate-500 to #334155 and 600+ to near-black). No grey-on-white.

/** `{{name}}`, which is what an operator pastes into a body. */
function tokenText(name: string): string {
  return `{{${name}}}`;
}

function StatusChip({ entry }: { entry: TokenEntry }) {
  if (entry.status === "available") return null;
  return (
    <span className="ml-2 whitespace-nowrap rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-800">
      not captured yet
    </span>
  );
}

/** The wording for each layer `tokenResolutionState` reports. */
const USED_STATE_LABEL: Record<TokenResolutionState, string> = {
  identity: "fills from your identity",
  default: "default set in this draft",
  generic: "generic wording publicly, the recipient on a send",
  unset: "renders a visible blank",
};

const USED_STATE_CLASS: Record<TokenResolutionState, string> = {
  identity: "border-green-300 bg-green-50 text-green-800",
  default: "border-blue-300 bg-blue-50 text-blue-800",
  generic: "border-slate-300 bg-slate-50 text-slate-900",
  unset: "border-amber-300 bg-amber-50 text-amber-800",
};

function TokenRow({ entry }: { entry: TokenEntry }) {
  return (
    <div className="border-t border-slate-200 py-3 first:border-t-0 first:pt-0">
      <div className="flex flex-wrap items-center gap-2">
        <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-slate-900">
          {tokenText(entry.name)}
        </code>
        <CopyButton text={tokenText(entry.name)} />
        <StatusChip entry={entry} />
      </div>
      <p className="mt-1.5 text-sm text-slate-900">{entry.meaning}</p>
      <dl className="mt-1 space-y-0.5 text-xs text-slate-600">
        <div className="flex gap-1">
          <dt className="font-medium">Value from:</dt>
          <dd>
            {entry.settingsHref ? (
              <Link href={entry.settingsHref} className="text-blue-700 underline">
                {entry.source}
              </Link>
            ) : (
              entry.source
            )}
          </dd>
        </div>
        <div className="flex gap-1">
          <dt className="font-medium">On /legal:</dt>
          <dd>{entry.publicRendering}</dd>
        </div>
        <div className="flex gap-1">
          <dt className="font-medium">On a send:</dt>
          <dd>{entry.sendRendering}</dd>
        </div>
        <div className="flex gap-1">
          <dt className="font-medium">Example:</dt>
          <dd className="font-mono">{entry.example}</dd>
        </div>
      </dl>
    </div>
  );
}

/**
 * The "how to use variables" block — GH #48 §A3's list, in the order an
 * operator meets the ideas.
 */
function HowToUse() {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
      <h3 className="text-sm font-semibold text-slate-900">How variables work</h3>
      <ul className="mt-2 space-y-1.5 text-sm text-slate-900">
        <li>
          Write <code className="font-mono text-xs">{"{{token}}"}</code> anywhere in the body. Names
          are case-insensitive, so <code className="font-mono text-xs">{"{{Client_Name}}"}</code>{" "}
          and <code className="font-mono text-xs">{"{{client_name}}"}</code> are the same token.
        </li>
        <li>
          A token that is unknown or has no value renders as a visible{" "}
          <code className="font-mono text-xs">[unset: token]</code> blank. It is never silently
          dropped — deleting words from an agreement is not something this tool does on its own.
        </li>
        <li>
          Your MSP details fill from{" "}
          <Link href="/settings/identity" className="text-blue-700 underline">
            Settings → Identity
          </Link>
          .
        </li>
        <li>
          Client and signer details read as neutral wording on the public /legal page
          (&ldquo;the Client&rdquo;) and as the real recipient on a send.
        </li>
        <li>
          Anything else — numbers, amounts, notice periods — goes in the draft&rsquo;s{" "}
          <span className="font-medium">Variable defaults</span> box as a JSON object:{" "}
          <code className="font-mono text-xs">{'{ "cure_period_days": "30" }'}</code>
        </li>
      </ul>
      <p className="mt-3 text-xs text-slate-600">
        Resolution order, first match wins: {TOKEN_RESOLUTION_ORDER.join(" → ")}.
      </p>
    </div>
  );
}

/**
 * "Variables used in this body" — the draft editor's half (GH #48 §A5).
 *
 * The state is read from the SAME render the preview and the "Unresolved
 * variables" warning come from, so this list cannot disagree with them: a
 * token the renderer left as `[unset: …]` is unset here too.
 */
function UsedInBody({
  body,
  unresolved,
  mspFilled,
  defaults,
}: {
  body: string;
  unresolved: readonly string[];
  mspFilled: readonly string[];
  defaults: Readonly<Record<string, string>>;
}) {
  const used = tokensUsedIn(body);
  if (used.length === 0) {
    return (
      <p className="text-sm text-slate-900">
        This body uses no variables yet. Paste a{" "}
        <code className="font-mono text-xs">{"{{token}}"}</code> from the list below to merge your
        details in.
      </p>
    );
  }
  // The layer each token resolves from, computed by the catalog in
  // renderLegalBody's own order — which is what makes this list agree with
  // the preview beside it rather than guessing alongside it.
  const stateOf = (name: string): TokenResolutionState =>
    tokenResolutionState(name, { unresolved, mspFilled, defaults });
  return (
    <div>
      <p className="text-sm text-slate-900">
        {used.length} variable{used.length === 1 ? "" : "s"} used in this body:
      </p>
      <ul className="mt-2 flex flex-wrap gap-1.5">
        {used.map((name) => {
          const state = stateOf(name);
          return (
            <li
              key={name}
              className={`rounded border px-1.5 py-0.5 text-xs ${USED_STATE_CLASS[state]}`}
            >
              <code className="font-mono">{tokenText(name)}</code>
              <span className="ml-1">— {USED_STATE_LABEL[state]}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function VariableReference({
  /** The draft body, when this renders beside an editor. Enables §A5's list. */
  body,
  /** The tokens the renderer left as `[unset: …]`, from the same render. */
  unresolved = [],
  /** MSP tokens this install's identity fills (mspTokensFilledBy). */
  mspFilled = [],
  /** This version's variable defaults, as the renderer parsed them. */
  defaults = {},
  /** Collapsed by default on the draft editor, where the body is the subject. */
  collapsed = false,
}: {
  body?: string;
  unresolved?: readonly string[];
  mspFilled?: readonly string[];
  defaults?: Readonly<Record<string, string>>;
  collapsed?: boolean;
}) {
  const groups = TOKEN_GROUP_ORDER.map((group) => ({
    group,
    label: TOKEN_GROUP_LABELS[group],
    entries: tokensInGroup(group),
  })).filter((g) => g.entries.length > 0);

  const list = (
    <div className="mt-4 space-y-5">
      {groups.map(({ group, label, entries }) => (
        <section key={group}>
          <h3 className="text-sm font-semibold text-slate-900">
            {label}{" "}
            <span className="font-normal text-slate-600">
              ({entries.length} variable{entries.length === 1 ? "" : "s"})
            </span>
          </h3>
          <div className="mt-2 rounded-lg border border-slate-200 px-4 py-3">
            {entries.map((entry) => (
              <TokenRow key={entry.name} entry={entry} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );

  return (
    <section aria-labelledby="variable-reference-heading">
      <h2 id="variable-reference-heading" className="text-lg font-semibold text-slate-900">
        Variables you can use
      </h2>
      <p className="mt-1 text-sm text-slate-600">
        Every token this install understands, what it means, and where its value comes from.
      </p>

      {body === undefined ? null : (
        <div className="mt-4 rounded-lg border border-slate-200 p-4">
          <UsedInBody
            body={body}
            unresolved={unresolved}
            mspFilled={mspFilled}
            defaults={defaults}
          />
        </div>
      )}

      <div className="mt-4">
        <HowToUse />
      </div>

      {/* <details> rather than a client toggle: it works with no JS, keeps
          the draft editor's body box the subject of that screen, and needs
          no state. On /documents/new the panel IS the point, so it is open. */}
      {collapsed ? (
        <details className="mt-4">
          <summary className="cursor-pointer text-sm font-medium text-blue-700">
            Show all {TOKEN_GROUP_ORDER.reduce((n, g) => n + tokensInGroup(g).length, 0)} variables
          </summary>
          {list}
        </details>
      ) : (
        list
      )}
    </section>
  );
}
