// Settings → Snail mail (SHA-5896, GH #53 § 2).
//
// The Stannp API key's PRESENCE (never its value), the non-secret settings,
// a connection test, the per-agreement letter-template mapping, and the merge
// variables a Stannp template may reference.
//
// The key input is WRITE-ONLY, and that is a property of this file: it is
// `type="password"` with NO defaultValue and no value prop, so a stored key
// has no route into the HTML even if a later edit forgets why. Everything
// rendered about it comes from describeCredentialPresence(), which takes a
// last-4 and a date and has no access to the value. Nothing on this screen
// reads the key at all — it is read server-side only at the moment of a
// Stannp call, inside the action.
//
// The markup is written INLINE rather than extracted into components, for the
// same reason tests/sends/no-send-db.test.ts states for the "No send yet"
// markup: the screen tests walk the element tree a server component returns
// and do not invoke function components, so extracting a section would make
// those assertions pass by seeing nothing.

import { Fragment } from "react";

import { requireOperator } from "@/lib/auth/page";
import { CopyButton } from "@/components/legal/CopyButton";
import { describeCredentialPresence } from "@/lib/email/redact";
import { publishedDocuments } from "@/lib/legal/documents";
import {
  INTEGRATION_ENV_VAR,
  integrationEnvSet,
  listStoredIntegrationCredentials,
  unreadableIntegrationCredentials,
} from "@/lib/secrets/integration";
import {
  KEY_KEEP_NOTE,
  LIVE_MODE_BADGE,
  LIVE_MODE_BADGE_NOTE,
  LIVE_MODE_CONFIRM_FIELD,
  LIVE_MODE_CONFIRMATION,
  MERGE_FIELDS_INTRO,
  SNAIL_MAIL_UNCONFIGURED,
  TEST_CONNECTION_DISABLED_NOTE,
  TEST_MODE_BADGE,
  TEST_MODE_EXPLANATION,
} from "@/lib/snailmail/copy";
import { SNAIL_MAIL_MERGE_FIELDS, stannpMergeToken } from "@/lib/snailmail/mergeFields";
import { stannpSettings, stannpTemplateMappings } from "@/lib/snailmail/settings";
import { STANNP_BASE_URL } from "@/lib/snailmail/stannp";
import { cachedTemplates } from "@/lib/snailmail/templateCache";
import {
  removeSnailMailKey,
  saveSnailMailSettings,
  saveSnailMailTemplate,
  testSnailMailConnection,
} from "./actions";

export const dynamic = "force-dynamic";

export default async function SnailMailSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; msg?: string }>;
}) {
  const { ok, msg } = await searchParams;
  await requireOperator("/settings/snail-mail");

  const settings = await stannpSettings();
  const stored = (await listStoredIntegrationCredentials()).find((row) => row.slug === "stannp");
  const unreadable = (await unreadableIntegrationCredentials()).has("stannp");
  const envSet = integrationEnvSet("stannp");
  // "Configured" is about whether a CALL can be made, so this has to agree
  // with resolveIntegrationKey() exactly — and that FAILS CLOSED on an
  // unreadable stored row, before it ever consults the env fallback.
  //
  // So `unreadable` short-circuits everything, including `envSet`. Writing
  // this as `(stored && !unreadable) || envSet` is wrong in the one state
  // that matters: a stored row this instance cannot decrypt, on an instance
  // that also has STANNP_API_KEY set, would report CONFIGURED on screen while
  // every Stannp call failed closed — the screen disagreeing with the
  // resolver about whether the integration works, which is SHA-5828's defect
  // wearing different clothes. tests/snailmail/screen-db.test.ts pins it.
  const configured = unreadable ? false : stored !== undefined || envSet;

  const presence = describeCredentialPresence({
    ...(stored === undefined ? {} : { stored: { last4: stored.last4, savedAt: stored.savedAt } }),
    envSet,
    unreadable,
  });

  const documents = await publishedDocuments();
  const mappings = await stannpTemplateMappings();
  const templates = cachedTemplates();

  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <h1 className="text-3xl font-semibold">Snail mail</h1>
      <p className="mt-2 text-slate-600">
        Post physical letters through Stannp. Build the letter in Stannp — your cover
        letter plus the agreement — and this app sends the merge data for it. Your API
        key is encrypted before it is stored on this instance, and it is never shown
        here again: only whether one is set, its last four characters, and when it was
        saved.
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

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Status</h2>
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm">
          {/* The badge is PERSISTENT (GH #53 § 2): it renders on every load
              for as long as the instance is live, not once after the switch. */}
          <span
            className={`rounded px-2 py-0.5 text-xs font-medium ${
              settings.testMode
                ? "bg-slate-100 text-slate-700"
                : "border border-red-300 bg-red-50 text-red-800"
            }`}
          >
            {settings.testMode ? TEST_MODE_BADGE : LIVE_MODE_BADGE}
          </span>
          <span className="text-slate-600">
            {settings.testMode ? TEST_MODE_EXPLANATION : LIVE_MODE_BADGE_NOTE}
          </span>
        </div>
        {configured ? (
          <p className="mt-3 text-sm text-slate-700">
            Stannp API key: <strong>{presence}</strong>
          </p>
        ) : (
          <div className="mt-3 text-sm">
            {/* Verbatim from GH #53 § 2, via the constant so it is asserted
                rather than retyped. */}
            <p className="font-medium text-amber-700">{SNAIL_MAIL_UNCONFIGURED}</p>
            <p className="mt-1 text-slate-700">Stannp API key: {presence}</p>
          </div>
        )}
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm text-slate-600">
          <dt className="text-slate-700">Region</dt>
          <dd>
            US only, fixed: <code>{STANNP_BASE_URL}</code>. A Stannp key authenticates
            against one region, so a key for another region reads as a wrong key.
          </dd>
          <dt className="text-slate-700">Fallback</dt>
          <dd>
            <code>{INTEGRATION_ENV_VAR.stannp}</code> {envSet ? "is set" : "is not set"}. A
            stored key always wins over it.
          </dd>
        </dl>
      </section>

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">API key and mode</h2>
        <form action={saveSnailMailSettings} className="mt-3 space-y-3 text-sm">
          <label className="block">
            Stannp API key
            {/*
              Write-only: no defaultValue, no value. autoComplete="new-password"
              keeps a browser or password manager from refilling the field with
              a credential for a different site and saving it over the stored
              one on the next Save.
            */}
            <input
              name="apiKey"
              type="password"
              autoComplete="new-password"
              placeholder={stored ? KEY_KEEP_NOTE : "paste it here"}
              className="mt-1 block w-full rounded border border-slate-300 p-2"
            />
            {stored ? (
              <span className="mt-1 block text-xs text-slate-500">{KEY_KEEP_NOTE}</span>
            ) : null}
          </label>
          <label className="block">
            <input
              name="enabled"
              type="checkbox"
              defaultChecked={settings.enabled}
              className="mr-2"
            />
            Offer Snail Mail on MSA sends
          </label>
          <label className="block">
            <input
              name="testMode"
              type="checkbox"
              defaultChecked={settings.testMode}
              className="mr-2"
            />
            Test mode
            <span className="mt-1 block text-slate-600">{TEST_MODE_EXPLANATION}</span>
          </label>
          {/*
            The confirm GH #53 § 2 asks for, as a server-VALIDATED checkbox
            rather than a browser dialog. Two reasons: a window.confirm() would
            make this a client component and would be unavailable to the
            action, which is where the decision actually has to be enforced
            (the action is a POST endpoint and can be called without the
            page); and resolveTestMode() is then a pure rule with a test, so
            "unchecking test mode without this ticked leaves test mode on" is
            asserted rather than hoped for.
          */}
          <label className="block rounded border border-amber-300 bg-amber-50 p-3">
            <input
              name={LIVE_MODE_CONFIRM_FIELD}
              type="checkbox"
              className="mr-2"
            />
            <span className="font-medium text-slate-900">{LIVE_MODE_CONFIRMATION}</span>
            <span className="mt-1 block text-slate-700">
              Required to turn test mode off. Leave test mode on and this is ignored.
            </span>
          </label>
          <div className="flex gap-4">
            <label className="block flex-1">
              Default addons
              <input
                name="defaultAddons"
                defaultValue={settings.defaultAddons ?? ""}
                placeholder="FIRST_CLASS"
                className="mt-1 block w-full rounded border border-slate-300 p-2"
              />
            </label>
            <label className="block flex-1">
              Default tags
              <input
                name="defaultTags"
                defaultValue={settings.defaultTags ?? ""}
                placeholder="msa"
                className="mt-1 block w-full rounded border border-slate-300 p-2"
              />
            </label>
          </div>
          <button type="submit" className="rounded bg-slate-900 px-4 py-2 text-white">
            Save settings
          </button>
        </form>

        {/*
          Remove and Test connection are their own forms, outside the one
          above: a submit inside that form would re-save the settings, and
          Remove must not carry the settings fields.
        */}
        <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-200 pt-3 text-sm">
          <form action={testSnailMailConnection}>
            <button
              type="submit"
              disabled={!configured}
              className="rounded border border-slate-300 px-3 py-1.5 text-slate-700 disabled:bg-slate-400 disabled:text-white"
            >
              Test connection
            </button>
          </form>
          {stored ? (
            <form action={removeSnailMailKey}>
              <button
                type="submit"
                className="rounded border border-slate-300 px-3 py-1.5 text-slate-700"
              >
                Remove stored key
              </button>
            </form>
          ) : null}
          <span className="text-slate-600">
            {configured
              ? "Lists your Stannp letter templates. A success proves the key and the region."
              : TEST_CONNECTION_DISABLED_NOTE}
          </span>
        </div>
      </section>

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Letter templates</h2>
        <p className="mt-1 text-sm text-slate-600">
          One Stannp template per agreement. The version field is your attestation of
          which published version the letter in Stannp currently contains — nothing here
          can read a Stannp template, so it is recorded rather than guessed.
        </p>
        {templates === null ? (
          <p className="mt-2 text-sm text-amber-700">
            The template list has not been loaded in this process. Run Test connection to
            fill the dropdown, or type a Stannp template id below.
          </p>
        ) : (
          <p className="mt-2 text-sm text-slate-600">
            {templates.length === 1
              ? "1 template loaded from Stannp."
              : `${templates.length} templates loaded from Stannp.`}
          </p>
        )}
        {documents.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">
            No published agreement yet. Publish one in Documents and it appears here.
          </p>
        ) : (
          <div className="mt-3 space-y-4">
            {documents.map(({ doc, current }) => {
              const mapping = mappings.get(doc.id);
              return (
                <form
                  key={doc.id}
                  action={saveSnailMailTemplate}
                  className="rounded border border-slate-200 p-3 text-sm"
                >
                  <input type="hidden" name="documentId" value={String(doc.id)} />
                  <p className="font-medium text-slate-900">
                    {doc.title}{" "}
                    <span className="font-normal text-slate-600">
                      (published version {current.version})
                    </span>
                  </p>
                  <div className="mt-2 flex flex-wrap gap-3">
                    <label className="block flex-1">
                      Stannp template
                      {templates === null ? (
                        <input
                          name="stannpTemplateId"
                          defaultValue={
                            mapping ? String(mapping.stannpTemplateId) : ""
                          }
                          placeholder="template id, e.g. 123456"
                          className="mt-1 block w-full rounded border border-slate-300 p-2"
                        />
                      ) : (
                        <select
                          name="stannpTemplateId"
                          defaultValue={mapping ? String(mapping.stannpTemplateId) : ""}
                          className="mt-1 block w-full rounded border border-slate-300 p-2"
                        >
                          <option value="">— not mapped —</option>
                          {templates.map((t) => (
                            <option key={t.id} value={t.id}>
                              {t.name} (#{t.id})
                            </option>
                          ))}
                        </select>
                      )}
                    </label>
                    <label className="block flex-1">
                      This letter contains version
                      <input
                        name="confirmedVersion"
                        defaultValue={String(mapping?.confirmedVersion ?? current.version)}
                        className="mt-1 block w-full rounded border border-slate-300 p-2"
                      />
                    </label>
                  </div>
                  <label className="mt-2 block">
                    Label
                    <input
                      name="label"
                      defaultValue={mapping?.label ?? `${doc.title} letter`}
                      className="mt-1 block w-full rounded border border-slate-300 p-2"
                    />
                  </label>
                  {mapping && mapping.confirmedVersion !== null &&
                  mapping.confirmedVersion !== current.version ? (
                    <p className="mt-2 text-amber-700">
                      Attested as version {mapping.confirmedVersion}, but version{" "}
                      {current.version} is published. Update the Stannp template, then
                      re-attest.
                    </p>
                  ) : null}
                  <button
                    type="submit"
                    className="mt-3 rounded bg-slate-900 px-4 py-2 text-white"
                  >
                    Save mapping
                  </button>
                </form>
              );
            })}
          </div>
        )}
      </section>

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Merge variables the letter can use</h2>
        <p className="mt-1 text-sm text-slate-600">{MERGE_FIELDS_INTRO}</p>
        <dl className="mt-3 grid grid-cols-[auto_1fr_auto] items-center gap-x-4 gap-y-2 text-sm">
          {SNAIL_MAIL_MERGE_FIELDS.map((field) => (
            <Fragment key={field.name}>
              <dt>
                <code className="text-slate-900">{stannpMergeToken(field)}</code>
                <span className="ml-2 text-xs text-slate-500">
                  {field.kind === "address" ? "address" : "merge"}
                </span>
              </dt>
              <dd className="text-slate-700">
                {field.description}
                {field.alwaysPresent ? null : (
                  <span className="ml-1 text-slate-600">May be empty.</span>
                )}
              </dd>
              <dd>
                <CopyButton text={stannpMergeToken(field)} label="Copy" />
              </dd>
            </Fragment>
          ))}
        </dl>
      </section>
    </main>
  );
}
