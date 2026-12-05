import "server-only";

import type { StannpSettings } from "@prisma/client";
import { prisma } from "@/lib/db";
import {
  integrationEnvSet,
  listStoredIntegrationCredentials,
  unreadableIntegrationCredentials,
} from "@/lib/secrets/integration";

// The StannpSettings singleton (SHA-5896, GH #53 § 1). Reads never 500 an
// empty install: a missing row resolves to defaults, and the first write
// creates it — the same convention as src/lib/legal/settings.ts, deliberately
// reused rather than a second one invented beside it.
//
// NOTHING SECRET lives here. The API key is in IntegrationCredential
// (src/lib/secrets/integration.ts); this row is the non-secret half, and the
// division is what lets the screen render settings without a decrypt.

export type ResolvedStannpSettings = {
  enabled: boolean;
  /**
   * Test mode. DEFAULTS TO TRUE, and that default is load-bearing twice: the
   * column default (so a row written without it is safe) and here (so a
   * MISSING row is safe too). A fresh install, a half-finished migration and
   * a deleted row all have to mean "nothing goes in the post".
   */
  testMode: boolean;
  /** Stannp addons, e.g. FIRST_CLASS. Passed through verbatim; null = none. */
  defaultAddons: string | null;
  /** Operator's own Stannp tags. Passed through verbatim; null = none. */
  defaultTags: string | null;
};

const DEFAULTS: ResolvedStannpSettings = {
  enabled: false,
  testMode: true,
  defaultAddons: null,
  defaultTags: null,
};

function resolve(row: StannpSettings | null): ResolvedStannpSettings {
  if (!row) return DEFAULTS;
  return {
    enabled: row.enabled,
    testMode: row.testMode,
    // Blank is stored as null rather than "": an empty addons string sent to
    // Stannp is not the same request as no addons parameter at all.
    defaultAddons: row.defaultAddons?.trim() ? row.defaultAddons.trim() : null,
    defaultTags: row.defaultTags?.trim() ? row.defaultTags.trim() : null,
  };
}

export async function stannpSettings(): Promise<ResolvedStannpSettings> {
  const row = await prisma.stannpSettings.findFirst({ orderBy: { id: "asc" } });
  return resolve(row);
}

/**
 * Can a Stannp call be made at all? THE one copy of the rule the settings
 * screen used to compute inline (SHA-5896), now shared with the /sends
 * Actions menu and the confirm screen (SHA-6073 / GH #54 Part C).
 *
 * It has to agree with resolveIntegrationKey() exactly — and that FAILS
 * CLOSED on an unreadable stored row, before it ever consults the env
 * fallback. So `unreadable` short-circuits everything, including `envSet`:
 * a stored row this instance cannot decrypt, on an instance that also has
 * STANNP_API_KEY set, must report unconfigured, because every call would
 * fail closed. tests/snailmail/screen-db.test.ts pins the screen half.
 */
export async function snailMailConfigured(): Promise<boolean> {
  if ((await unreadableIntegrationCredentials()).has("stannp")) return false;
  const stored = (await listStoredIntegrationCredentials()).some((row) => row.slug === "stannp");
  return stored || integrationEnvSet("stannp");
}

export type StannpSettingsPatch = Partial<{
  enabled: boolean;
  testMode: boolean;
  defaultAddons: string | null;
  defaultTags: string | null;
}>;

export async function updateStannpSettings(patch: StannpSettingsPatch): Promise<void> {
  const row = await prisma.stannpSettings.findFirst({ orderBy: { id: "asc" } });
  if (row) {
    await prisma.stannpSettings.update({ where: { id: row.id }, data: patch });
  } else {
    await prisma.stannpSettings.create({ data: patch });
  }
}

/** One agreement's Stannp template mapping, as the screen and #54 read it. */
export interface StannpTemplateMapping {
  readonly documentId: number;
  readonly stannpTemplateId: number;
  readonly label: string;
  /**
   * Which published version the operator attests the Stannp letter contains.
   * Null means "not attested" — #54 surfaces that rather than assuming the
   * template is current, because nothing here can read a Stannp template.
   */
  readonly confirmedVersion: number | null;
}

/** Every mapping on this install, by document id. */
export async function stannpTemplateMappings(): Promise<Map<number, StannpTemplateMapping>> {
  const rows = await prisma.stannpTemplateMap.findMany({ orderBy: { documentId: "asc" } });
  return new Map(
    rows.map((row) => [
      row.documentId,
      {
        documentId: row.documentId,
        stannpTemplateId: row.stannpTemplateId,
        label: row.label,
        confirmedVersion: row.confirmedVersion,
      },
    ]),
  );
}

/**
 * Map one agreement to a Stannp template, or clear the mapping.
 *
 * `stannpTemplateId === null` removes the row: an operator who mis-mapped a
 * document needs a way back that is not "map it to a template you do not
 * want", and #54 reads an absent row as "no Snail Mail for this agreement".
 */
export async function setStannpTemplateMapping(input: {
  documentId: number;
  stannpTemplateId: number | null;
  label: string;
  confirmedVersion: number | null;
}): Promise<void> {
  if (input.stannpTemplateId === null) {
    await prisma.stannpTemplateMap.deleteMany({ where: { documentId: input.documentId } });
    return;
  }
  const data = {
    stannpTemplateId: input.stannpTemplateId,
    label: input.label,
    confirmedVersion: input.confirmedVersion,
  };
  await prisma.stannpTemplateMap.upsert({
    where: { documentId: input.documentId },
    create: { documentId: input.documentId, ...data },
    update: data,
  });
}
