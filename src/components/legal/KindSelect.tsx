"use client";

// The Kind control on /documents/new (SHA-5946 / GH #48 Part B).
//
// Sean: "'Kind' of Agreement should allow you to add custom one when you
// click 'other'".
//
// THE NO-JS PATH IS THE ONE THAT MATTERS HERE, and it is why this is written
// the way it is. The custom-kind input is rendered VISIBLE in the server
// HTML, labelled so it reads correctly while visible; the client enhancement
// only HIDES it after hydration, and only while a known kind is selected. So:
//
//   - With JavaScript: pick "Other…" and the box appears, as Sean asked.
//   - Without JavaScript: the box is simply always on screen. Filling it in
//     while the select says "Master Service Agreement" is harmless, because
//     `createDocument` reads the custom value ONLY when the kind is the
//     "other" sentinel (../../lib/legal/authoringRules.ts). Unhidden and
//     ignored is the correct degradation; a box that is hidden and REQUIRED
//     would make a plain MSA unsubmittable.
//
// The box therefore never carries `required` — without JS that would block
// every non-Other submit. The server-side rules are the real validation, and
// they refuse "Other with nothing typed" with a sentence rather than
// defaulting to an MSA.

import { useState, useSyncExternalStore } from "react";

import {
  DEFAULT_DOCUMENT_KIND,
  DOCUMENT_KIND_RULE,
  OTHER_KIND_OPTION,
} from "@/lib/legal/authoringRules";

export type KindOption = {
  /** The posted value: a stored kind, or the "other" sentinel. */
  value: string;
  label: string;
};

/** Nothing to subscribe to: the store never changes, only its snapshot differs. */
const NEVER_CHANGES = () => () => {};

/**
 * `false` on the server and through hydration, `true` once React is driving
 * the page — the single moment it becomes safe to hide something the
 * operator may still need.
 *
 * `useSyncExternalStore` rather than `useState` + an effect: it is the hook
 * built to give the server and the client different snapshots of the same
 * value, so the hydrated HTML matches the server's without a cascading
 * re-render (and without tripping react-hooks/set-state-in-effect).
 */
function useHydrated(): boolean {
  return useSyncExternalStore(
    NEVER_CHANGES,
    () => true,
    () => false,
  );
}

export function KindSelect({
  options,
  defaultValue = DEFAULT_DOCUMENT_KIND,
}: {
  /** Known kinds, then any custom kinds in use, then Other… — built by the page. */
  options: readonly KindOption[];
  defaultValue?: string;
}) {
  const [kind, setKind] = useState(defaultValue);
  const hydrated = useHydrated();

  const showCustom = !hydrated || kind === OTHER_KIND_OPTION;

  return (
    <>
      <div>
        <label htmlFor="kind" className="block text-sm font-medium">
          Kind
        </label>
        <select
          id="kind"
          name="kind"
          value={kind}
          onChange={(event) => setKind(event.target.value)}
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>

      {/* Always rendered; `hidden` is added only after hydration. Keeping the
          node mounted (rather than returning null) is what makes the no-JS
          HTML and the hydrated HTML the same tree. */}
      <div hidden={!showCustom}>
        <label htmlFor="customKind" className="block text-sm font-medium">
          Custom kind{" "}
          <span className="font-normal text-slate-600">— used when Other is selected</span>
        </label>
        <input
          id="customKind"
          name="customKind"
          type="text"
          // Deliberately NOT `required`: see the header comment.
          maxLength={200}
          placeholder="Statement of Work"
          className="mt-1 w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
        <p className="mt-1 text-xs text-slate-500">{DOCUMENT_KIND_RULE}</p>
      </div>
    </>
  );
}
