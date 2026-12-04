// Settings → Email (SHA-2958, credentials SHA-5815). Shows provider choice,
// non-secret settings, credential PRESENCE and which source is active (never
// a value), capability honesty for the chosen provider, the send-test-email
// action, and the recent delivery log.
//
// The credential inputs are WRITE-ONLY, and that is a property of this file:
// they are `type="password"` with NO defaultValue and no value prop, so a
// stored secret has no route into the HTML even if a later edit forgets why.
// Everything rendered about a stored credential comes from
// describeCredentialPresence(), which takes a last-4 and a date and has no
// access to the value.

import { Fragment } from "react";
import { prisma } from "@/lib/db";
import { getEmailConfig } from "@/lib/email/config";
import { listStoredCredentials, unreadableCredentials } from "@/lib/email/credentials";
import { describeCredentialPresence, describeSecret } from "@/lib/email/redact";
import { getProvider, listProviders } from "@/lib/email/registry";
import {
  CREDENTIAL_KEEP_NOTE,
  credentialFieldName,
  credentialFieldLabel,
  CREDENTIAL_SOURCE_NOTE,
  CREDENTIALS_ALL_PROVIDERS_NOTE,
  CREDENTIALS_INTRO,
  CREDENTIALS_LEGEND,
  envPinNote,
  envPinnedSettings,
  GETTING_STARTED_STEPS,
  GETTING_STARTED_TITLE,
  secretPresenceRows,
  setupGuideFor,
  SMTP_FIELDS_IGNORED_NOTE,
  SMTP_FIELDSET_INTRO,
  SMTP_FIELDSET_LEGEND,
} from "@/lib/email/setupGuide";
import { describeScheduler } from "@/lib/scheduler/readout";
import {
  SCHEDULER_DISABLE_ENV,
  SCHEDULER_INTERVAL_MS,
  schedulerDisabled,
} from "@/lib/scheduler/scheduler";
import { schedulerState } from "@/lib/scheduler/state";
import { clearEmailCredentialAction, saveEmailSettings, sendTestEmailAction } from "./actions";
import { requireOperator } from "@/lib/auth/page";

export const dynamic = "force-dynamic";

export default async function EmailSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ ok?: string; msg?: string }>;
}) {
  const { ok, msg } = await searchParams;
  await requireOperator("/settings/email");
  const state = await getEmailConfig();
  const activeRow = await prisma.emailProviderConfig.findFirst({
    where: { active: true },
    orderBy: { id: "desc" },
  });
  const recent = await prisma.emailOutbound.findMany({
    orderBy: { createdAt: "desc" },
    take: 10,
  });
  const provider = state.configured ? getProvider(state.config.provider) : undefined;

  // "Last ran" (SHA-5898 / GH #52 § 3). `describeScheduler` is pure and
  // shared with Part C's panel, so the two screens cannot reach different
  // verdicts about whether the scheduler is alive.
  const scheduler = describeScheduler({
    state: await schedulerState(),
    internalDisabled: schedulerDisabled(process.env),
    intervalMs: SCHEDULER_INTERVAL_MS,
    now: new Date(),
  });

  let rowSettings: Record<string, unknown> = {};
  if (activeRow) {
    try {
      rowSettings = JSON.parse(activeRow.settingsJson) as Record<string, unknown>;
    } catch {
      rowSettings = {};
    }
  }

  // The provider the resolver would pick right now (env wins over the saved
  // row), so the key-presence list can say which key THIS choice needs.
  const effectiveSlug = state.configured
    ? state.config.provider
    : process.env.EMAIL_PROVIDER?.trim() || activeRow?.provider;

  // Which providers have a credential stored, with last-4 and the date set.
  const stored = new Map(
    (await listStoredCredentials()).map((row) => [
      row.provider as string,
      { last4: row.last4, savedAt: row.savedAt },
    ]),
  );

  // …and which of those rows this instance's key cannot decrypt. A stored row
  // that nothing can read must not render as `set`: it is the one state where
  // the operator has to act, and Clear (below) is the action. Presence only —
  // this returns reasons keyed by slug and never a value.
  const unreadable = await unreadableCredentials();

  // Presence looked up here, not in setupGuide: that module never touches a
  // secret value, and nothing below carries one either — describeSecret() is
  // set/not-set, and describeCredentialPresence() takes a last-4 and a date.
  //
  // Env vars read by LITERAL name, one per line, rather than indexed by
  // row.envVar: a computed process.env lookup is the shape that turns a copy
  // change into an unintended variable read, and eslint-plugin-security
  // flags it for the same reason.
  const envSet = new Map<string, boolean>([
    ["SMTP2GO_API_KEY", !!process.env.SMTP2GO_API_KEY],
    ["SENDGRID_API_KEY", !!process.env.SENDGRID_API_KEY],
    ["SMTP_PASSWORD", !!process.env.SMTP_PASSWORD],
    ["EMAIL_WEBHOOK_SECRET", !!process.env.EMAIL_WEBHOOK_SECRET],
  ]);

  /**
   * The presence sentence for one row.
   *
   * A credential row reports which SOURCE is active (GH #37 item 4); the
   * webhook secret stays env-only, so it reports plain set / not set.
   */
  const presenceFor = (row: { envVar: string; credentialSlug?: string }): string => {
    const envPresent = envSet.get(row.envVar) === true;
    if (row.credentialSlug === undefined) return describeSecret(envPresent ? "set" : "");
    return describeCredentialPresence({
      stored: stored.get(row.credentialSlug),
      envSet: envPresent,
      unreadable: unreadable.has(row.credentialSlug),
    });
  };

  // Fields the environment pins (env wins over the saved row) — named so an
  // operator stops saving values that silently do nothing. Names only.
  const pinnedBy = new Map(envPinnedSettings(process.env).map((pin) => [pin.field, pin.envVar]));
  const pinNote = (field: "provider" | "fromAddress" | "smtpHost" | "smtpPort" | "smtpUsername" | "smtpSecure") => {
    const envVar = pinnedBy.get(field);
    return envVar ? (
      <p className="mt-1 text-xs text-amber-700">{envPinNote(envVar)}</p>
    ) : null;
  };

  const smtpGuide = setupGuideFor("smtp");

  // One credential field per provider that can carry one, derived from
  // secretPresenceRows() so this list cannot fall out of step with the
  // presence list above — or with the registry, which that function is
  // already tested 1:1 against.
  const credentialRows = secretPresenceRows(effectiveSlug)
    .filter((row): row is typeof row & { credentialSlug: string } => !!row.credentialSlug)
    .map((row) => ({
      slug: row.credentialSlug,
      credentialLabel: row.label,
      label: credentialFieldLabel(row.credentialSlug, stored.has(row.credentialSlug)),
      hasStored: stored.has(row.credentialSlug),
      requiredForCurrent: row.requiredForCurrent,
    }));

  return (
    <main className="mx-auto max-w-3xl px-6 py-16">
      <h1 className="text-3xl font-semibold">Email delivery</h1>
      <p className="mt-2 text-slate-600">
        Paste your provider&apos;s credential below. It is encrypted before it is stored on
        this instance, and it is never shown here again — only whether one is set, its
        last four characters, and when it was saved.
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
        {state.configured ? (
          <div className="mt-2 text-sm text-slate-700">
            <p>
              Configured: <strong>{provider?.label}</strong>, sending as{" "}
              <strong>{state.config.fromAddress}</strong>.
            </p>
            {provider && !provider.capabilities.bounces ? (
              <p className="mt-1 text-amber-700">
                This provider has no webhooks: bounces and complaints will not be recorded.
                Opens and clicks still track through this instance.
              </p>
            ) : null}
          </div>
        ) : (
          <div className="mt-2 text-sm">
            <p className="text-amber-700">Not configured: {state.reason}</p>
            <div className="mt-3 rounded border border-slate-200 bg-slate-50 p-3 text-slate-700">
              <p className="font-medium">{GETTING_STARTED_TITLE}</p>
              <ol className="mt-1 list-decimal space-y-0.5 pl-5">
                {GETTING_STARTED_STEPS.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </div>
          </div>
        )}
        <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm text-slate-600">
          {secretPresenceRows(effectiveSlug).map((row) => (
            <Fragment key={row.envVar}>
              <dt className="text-slate-700">{row.label}</dt>
              <dd>
                {/* Amber for a row that needs the operator to act, matching
                    the unconfigured reason above; plain otherwise. */}
                <span
                  className={
                    row.credentialSlug && unreadable.has(row.credentialSlug)
                      ? "font-medium text-amber-700"
                      : undefined
                  }
                >
                  {presenceFor(row)}
                </span>
                <span
                  className={
                    row.requiredForCurrent
                      ? "ml-2 font-medium text-slate-900"
                      : "ml-2 text-slate-400"
                  }
                >
                  {row.note}
                </span>
                <span className="ml-2 text-slate-400">
                  fallback: <code>{row.envVar}</code>
                </span>
              </dd>
            </Fragment>
          ))}
        </dl>
        <p className="mt-2 text-xs text-slate-500">{CREDENTIAL_SOURCE_NOTE}</p>
      </section>

      {/* SHA-5898 / GH #52 § 3: "Last ran" must be visible. Part C owns the
          Reminders panel, so the readout lives on a page that exists today —
          and this is the right one, because the retry queue it reports is
          this page's own. Part C renders `describeScheduler()` over the same
          `schedulerState()` row rather than deriving liveness again. */}
      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Scheduled jobs</h2>
        <p className="mt-2 text-sm text-slate-700">
          The email retry queue, webhook deliveries and MSA reminders run on a timer inside
          this app — no external cron needed on a one-click install.
        </p>
        <p
          className={`mt-2 text-sm font-medium ${
            scheduler.health === "stale"
              ? "text-amber-700"
              : scheduler.health === "alive"
                ? "text-slate-900"
                : "text-slate-700"
          }`}
        >
          {scheduler.headline}
        </p>
        {scheduler.advice ? (
          <p className="mt-1 text-sm text-slate-600">{scheduler.advice}</p>
        ) : null}
        {scheduler.detail ? (
          <p className="mt-2 font-mono text-xs break-all text-slate-500">{scheduler.detail}</p>
        ) : null}
        <p className="mt-2 text-xs text-slate-500">
          Runs every {SCHEDULER_INTERVAL_MS / 60000} minutes. Set{" "}
          <code>{SCHEDULER_DISABLE_ENV}=1</code> to turn the built-in timer off and drive{" "}
          <code>/api/cron/email</code>, <code>/api/cron/webhooks</code> and{" "}
          <code>/api/cron/reminders</code> from your own scheduler instead.
        </p>
      </section>

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Provider settings</h2>
        <form action={saveEmailSettings} className="mt-3 space-y-3 text-sm">
          <label className="block">
            Provider
            <select
              name="provider"
              defaultValue={activeRow?.provider ?? "smtp2go"}
              className="mt-1 block w-full rounded border border-slate-300 p-2"
            >
              {listProviders().map((p) => (
                <option key={p.slug} value={p.slug}>
                  {p.label}
                </option>
              ))}
            </select>
            {pinNote("provider")}
          </label>
          <label className="block">
            From address
            <input
              name="fromAddress"
              type="email"
              defaultValue={activeRow?.fromAddress ?? ""}
              placeholder="msa@your-msp.example"
              className="mt-1 block w-full rounded border border-slate-300 p-2"
            />
            {pinNote("fromAddress")}
          </label>
          <fieldset className="rounded border border-slate-200 p-3">
            <legend className="px-1 font-medium text-slate-700">{SMTP_FIELDSET_LEGEND}</legend>
            <p className="text-slate-600">{SMTP_FIELDSET_INTRO}</p>
            <p className="mt-1 text-slate-500">{SMTP_FIELDS_IGNORED_NOTE}</p>
            {smtpGuide ? (
              <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-slate-600">
                {smtpGuide.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            ) : null}
            <label className="mt-3 block">
              Host
              <input
                name="smtpHost"
                defaultValue={typeof rowSettings.smtpHost === "string" ? rowSettings.smtpHost : ""}
                className="mt-1 block w-full rounded border border-slate-300 p-2"
              />
              {pinNote("smtpHost")}
            </label>
            <div className="mt-2 flex gap-4">
              <label className="block flex-1">
                Port
                <input
                  name="smtpPort"
                  defaultValue={typeof rowSettings.smtpPort === "number" ? String(rowSettings.smtpPort) : "587"}
                  className="mt-1 block w-full rounded border border-slate-300 p-2"
                />
                {pinNote("smtpPort")}
              </label>
              <label className="block flex-1">
                Username
                <input
                  name="smtpUsername"
                  defaultValue={typeof rowSettings.smtpUsername === "string" ? rowSettings.smtpUsername : ""}
                  className="mt-1 block w-full rounded border border-slate-300 p-2"
                />
                {pinNote("smtpUsername")}
              </label>
            </div>
            <label className="mt-2 block">
              <input
                name="smtpSecure"
                type="checkbox"
                defaultChecked={rowSettings.smtpSecure === true}
                className="mr-2"
              />
              Implicit TLS (port 465)
            </label>
            {pinNote("smtpSecure")}
            {smtpGuide?.blockingNote ? (
              <p className="mt-3 rounded border border-slate-200 bg-slate-50 p-2 text-slate-700">
                {smtpGuide.blockingNote}
              </p>
            ) : null}
          </fieldset>
          <fieldset className="rounded border border-slate-200 p-3">
            <legend className="px-1 font-medium text-slate-700">{CREDENTIALS_LEGEND}</legend>
            <p className="text-slate-600">{CREDENTIALS_INTRO}</p>
            <p className="mt-1 text-slate-500">{CREDENTIALS_ALL_PROVIDERS_NOTE}</p>
            {credentialRows.map(({ slug, label, hasStored, requiredForCurrent }) => (
              <label key={slug} className="mt-3 block">
                <span className={requiredForCurrent ? "font-medium text-slate-900" : undefined}>
                  {label}
                </span>
                {/*
                  Write-only: no defaultValue, no value. autoComplete="off" and
                  "new-password" keep a browser or password manager from
                  refilling the field with a credential for a different site
                  and saving it over the stored one on the next Save.
                */}
                <input
                  name={credentialFieldName(slug)}
                  type="password"
                  autoComplete="new-password"
                  placeholder={hasStored ? CREDENTIAL_KEEP_NOTE : "paste it here"}
                  className="mt-1 block w-full rounded border border-slate-300 p-2"
                />
                {hasStored ? (
                  <span className="mt-1 block text-xs text-slate-500">{CREDENTIAL_KEEP_NOTE}</span>
                ) : null}
              </label>
            ))}
          </fieldset>
          <button type="submit" className="rounded bg-slate-900 px-4 py-2 text-white">
            Save settings
          </button>
        </form>
        {/*
          Clear is its own form, outside the one above: it must not carry the
          settings fields, and a submit inside that form would re-save them.
        */}
        {credentialRows.filter((row) => row.hasStored).length > 0 ? (
          <div className="mt-4 border-t border-slate-200 pt-3 text-sm">
            <p className="text-slate-600">
              Clearing a stored credential falls back to its environment variable if one is
              set, and to unconfigured if not.
            </p>
            <div className="mt-2 flex flex-wrap gap-2">
              {credentialRows
                .filter((row) => row.hasStored)
                .map((row) => (
                  <form key={row.slug} action={clearEmailCredentialAction}>
                    <input type="hidden" name="provider" value={row.slug} />
                    <button
                      type="submit"
                      className="rounded border border-slate-300 px-3 py-1.5 text-slate-700"
                    >
                      Clear stored {row.credentialLabel}
                    </button>
                  </form>
                ))}
            </div>
          </div>
        ) : null}
      </section>

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Send test email</h2>
        <p className="mt-1 text-sm text-slate-600">
          Proves the configured provider works before anything relies on it.
        </p>
        <form action={sendTestEmailAction} className="mt-3 flex gap-3 text-sm">
          <input
            name="to"
            type="email"
            placeholder="you@your-msp.example"
            className="flex-1 rounded border border-slate-300 p-2"
          />
          <button type="submit" className="rounded bg-slate-900 px-4 py-2 text-white">
            Send test
          </button>
        </form>
      </section>

      <section className="mt-6 rounded-lg border border-slate-200 p-4">
        <h2 className="font-medium">Recent outbound</h2>
        {recent.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">Nothing sent yet.</p>
        ) : (
          <table className="mt-2 w-full text-left text-sm">
            <thead>
              <tr className="text-slate-500">
                <th className="py-1 pr-3">To</th>
                <th className="py-1 pr-3">Subject</th>
                <th className="py-1 pr-3">Status</th>
                <th className="py-1 pr-3">Attempts</th>
                <th className="py-1">Last error</th>
              </tr>
            </thead>
            <tbody>
              {recent.map((row) => (
                <tr key={row.id} className="border-t border-slate-100 align-top">
                  <td className="py-1 pr-3">{row.toAddress}</td>
                  <td className="py-1 pr-3">{row.subject}</td>
                  <td className="py-1 pr-3">{row.status}</td>
                  <td className="py-1 pr-3">{row.attempts}</td>
                  <td className="py-1 text-slate-600">{row.lastError ?? "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </main>
  );
}
