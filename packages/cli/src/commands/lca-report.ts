/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Life cycle assessment pipeline for `ifc-lite lca`.
 *
 * Mirrors the viewer's physical-element selection (`IfcElement` excluding
 * `IfcFeatureElement` and `IfcVirtualElement`), runs `extractMaterialVolumes`,
 * `sharesFromVolumes`, `matchMaterials` against the bundled KBOB 2009/1:2022
 * v9.0 edition, and `calculate`.
 *
 * Automatic matches are lexical guesses nobody has reviewed, and some are
 * wrong. Each material says whether its code came from the matcher (`auto`,
 * with its score) or from `--assign` (`assigned`), so a reader can tell which
 * totals rest on unreviewed codes.
 */

import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { IFC_ENTITY_NAMES, iterateEffectiveEntities, sourceEntityClasses } from '@ifc-lite/data';
import {
  calculate,
  materialKey,
  matchMaterials,
  sharesFromVolumes,
  staticSource,
  type CalculateOptions,
  type DeclaredUnit,
  type Factors,
  type IndicatorKey,
  type LcaDataset,
  type LcaResult,
  type RowIssue,
} from '@ifc-lite/lca';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { extractMaterialVolumes, getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';

const BUNDLED_KBOB_SPECIFIER = '@ifc-lite/lca/datasets/kbob-2009-1-2022-v9.0.json';
const PHYSICAL_ROOT = 'IFCELEMENT';
const NON_PHYSICAL_ROOTS = new Set(['IFCFEATUREELEMENT', 'IFCVIRTUALELEMENT']);
const physicalTypeCache = new Map<string, boolean>();
const require = createRequire(import.meta.url);

const LCA_INDICATOR_UNITS = {
  gwp: 'kg CO2-eq',
  ubp21: 'UBP',
  pe: 'kWh oil-eq',
  peRenewable: 'kWh oil-eq',
  peNonRenewable: 'kWh oil-eq',
} as const satisfies Record<IndicatorKey, string>;

const LCA_ISSUE_LABELS: Readonly<Record<RowIssue, string>> = {
  unresolved: 'Material not resolved',
  incomplete: 'No material volumes',
  'no-quantity': 'No volume',
  unassigned: 'No KBOB match',
  'unknown-code': 'Unknown KBOB code',
  'unit-mismatch': 'Volume does not convert to the KBOB unit',
  'mass-range': 'KBOB gives a density range',
  'invalid-quantity': 'Invalid quantity',
  overflow: 'Too large to sum',
};

interface LcaIssueCount {
  reason: RowIssue;
  label: string;
  count: number;
}

/** Where a material's KBOB code came from: the lexical matcher, or `--assign`. */
export type LcaMatchSource = 'auto' | 'assigned';

interface LcaMaterialReport {
  materialName: string | null;
  code: string | null;
  kbobName: string | null;
  kbobNameFr: string | null;
  /** `null` when no code is assigned. */
  matchSource: LcaMatchSource | null;
  /** The matcher's score for `code`; `null` for an assigned or unmatched code. */
  matchScore: number | null;
  elementCount: number;
  elementIds: number[];
  quantity: { value: number; unit: DeclaredUnit } | null;
  impacts: Record<IndicatorKey, Factors> | null;
  issueCount: number;
  issues: LcaIssueCount[];
}

export interface LcaReport {
  file: string;
  schema: string;
  dataset: {
    source: string;
    version: string;
    attribution: string;
  };
  units: typeof LCA_INDICATOR_UNITS;
  summary: {
    physicalElements: number;
    totalShares: number;
    calculatedShares: number;
    uncalculatedShares: number;
    partial: boolean;
    /** Calculated materials whose code is an unreviewed automatic match. */
    autoMatchedMaterials: number;
  };
  totals: Record<IndicatorKey, Factors>;
  materials: LcaMaterialReport[];
  uncalculatedByReason: LcaIssueCount[];
}

export interface AssessStoreLcaOptions {
  file: string;
  massRange?: CalculateOptions['massRange'];
  /** Automatic matches scoring below this are left unassigned. Default 0.5. */
  minScore?: number;
  /** KBOB code per material name (`--assign`); replaces the automatic match. */
  assign?: ReadonlyMap<string, string>;
}

function isPhysicalObjectType(typeName: string): boolean {
  const cached = physicalTypeCache.get(typeName);
  if (cached !== undefined) return cached;

  const chain = getInheritanceChainAcrossSchemas(typeName.toUpperCase());
  let physical = false;
  for (const ancestor of chain) {
    const upper = ancestor.toUpperCase();
    if (NON_PHYSICAL_ROOTS.has(upper)) {
      physical = false;
      break;
    }
    if (upper === PHYSICAL_ROOT) physical = true;
  }
  physicalTypeCache.set(typeName, physical);
  return physical;
}

function collectPhysicalElements(store: IfcDataStore): Array<{ expressId: number; type: string }> {
  const types = new Set<string>();
  for (const type of sourceEntityClasses(store)) {
    if (isPhysicalObjectType(type)) types.add(type.toUpperCase());
  }
  // Never pass an empty list to iterateEffectiveEntities (empty means unfiltered).
  if (types.size === 0) return [];
  const elements: Array<{ expressId: number; type: string }> = [];
  for (const { expressId, type } of iterateEffectiveEntities(store, null, [...types])) {
    elements.push({ expressId, type });
  }
  return elements;
}

async function loadBundledKbobDataset(): Promise<LcaDataset> {
  const raw = JSON.parse(await readFile(require.resolve(BUNDLED_KBOB_SPECIFIER), 'utf-8')) as unknown;
  return staticSource(raw).load();
}

function cmpCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function toIssueList(counts: ReadonlyMap<RowIssue, number> | undefined): LcaIssueCount[] {
  if (!counts || counts.size === 0) return [];
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || cmpCodePoint(a[0], b[0]))
    .map(([reason, count]) => ({ reason, label: LCA_ISSUE_LABELS[reason], count }));
}

/**
 * The dataset codes `code` can name. A spreadsheet reads `02.002` as the
 * number 2.002 and shows it that way (and `01.020` as 1.02), so a code with no
 * exact match names each dataset code a spreadsheet would show as exactly that
 * text. Other spellings of the number (`02.0020`) are refused.
 */
function resolveCode(code: string, codes: ReadonlySet<string>): string[] {
  if (codes.has(code)) return [code];
  return [...codes].filter((c) => /^\d+\.\d+$/.test(c) && String(Number(c)) === code);
}

export async function assessStoreLca(store: IfcDataStore, options: AssessStoreLcaOptions): Promise<LcaReport> {
  const dataset = await loadBundledKbobDataset();
  const physical = collectPhysicalElements(store);
  // One empty view lets the parser cache shared material definitions and units across elements.
  const readView = new MutablePropertyView(null, 'cli');
  const volumes = physical.map(({ expressId }) => extractMaterialVolumes(store, expressId, readView));
  const typeById = new Map(physical.map(({ expressId, type }) => [expressId, IFC_ENTITY_NAMES[type] ?? type]));
  const shares = sharesFromVolumes(volumes, (id) => typeById.get(id));
  const { matches, assignments } = await matchMaterials(shares, dataset, { minScore: options.minScore });
  const byCode = new Map(dataset.materials.map((m) => [m.code, m]));
  const matchByMaterial = new Map(matches.map((m) => [m.materialName, m]));
  const assigned = new Set<string>();
  const codes = new Set(byCode.keys());
  for (const [name, given] of options.assign ?? []) {
    const key = materialKey(name);
    const resolved = resolveCode(given, codes);
    if (resolved.length !== 1) {
      throw new Error(
        resolved.length === 0
          ? `--assign "${name}=${given}": ${given} is not in the bundled KBOB ${dataset.version} dataset.`
          : `--assign "${name}=${given}": ${given} could be ${resolved.join(' or ')}; give the full code.`,
      );
    }
    const code = resolved[0];
    if (code !== given) {
      // A typo can also look like a spreadsheet-shortened code, so say which one was used.
      process.stderr.write(`Note: --assign "${name}=${given}" read as ${code} (${byCode.get(code)?.name.de ?? ''}).\n`);
    }
    if (!matchByMaterial.has(key)) {
      throw new Error(`--assign "${name}=${given}": no material named "${key}" in the model.`);
    }
    assignments.set(key, { code });
    assigned.add(key);
  }
  const result: LcaResult = calculate(shares, dataset, assignments, { massRange: options.massRange });

  const globalIssues = new Map<RowIssue, number>();
  const issuesByMaterial = new Map<string, Map<RowIssue, number>>();

  for (const row of result.rows) {
    if (!row.issue) continue;
    globalIssues.set(row.issue, (globalIssues.get(row.issue) ?? 0) + 1);
    const key = materialKey(row.materialName);
    let matCounts = issuesByMaterial.get(key);
    if (!matCounts) {
      matCounts = new Map();
      issuesByMaterial.set(key, matCounts);
    }
    matCounts.set(row.issue, (matCounts.get(row.issue) ?? 0) + 1);
  }

  const materials: LcaMaterialReport[] = result.byMaterial.map((entry) => {
    const key = entry.materialName ?? '';
    const kbob = entry.code ? byCode.get(entry.code) : undefined;
    const matchSource: LcaMatchSource | null = !entry.code ? null : assigned.has(key) ? 'assigned' : 'auto';
    const matchScore = matchSource === 'auto'
      ? (matchByMaterial.get(key)?.candidates.find((c) => c.code === entry.code)?.score ?? null)
      : null;
    return {
      materialName: entry.materialName,
      code: entry.code,
      kbobName: kbob?.name.de ?? null,
      kbobNameFr: kbob?.name.fr ?? null,
      matchSource,
      matchScore,
      elementCount: entry.elementIds.length,
      elementIds: entry.elementIds,
      quantity: entry.quantity,
      impacts: entry.quantity ? entry.impacts : null,
      issueCount: entry.issueCount,
      issues: toIssueList(issuesByMaterial.get(key)),
    };
  }).sort((a, b) => {
    // Calculated materials first by GWP, then uncalculated ones by element count.
    const primary = a.impacts && b.impacts
      ? b.impacts.gwp.total - a.impacts.gwp.total
      : Number(!a.impacts) - Number(!b.impacts) || b.elementCount - a.elementCount;
    return primary || cmpCodePoint(a.materialName ?? '', b.materialName ?? '');
  });

  return {
    file: options.file,
    schema: store.schemaVersion ?? 'unknown',
    dataset: {
      source: dataset.source,
      version: dataset.version,
      attribution: dataset.attribution,
    },
    units: LCA_INDICATOR_UNITS,
    summary: {
      physicalElements: physical.length,
      totalShares: result.rows.length,
      calculatedShares: result.rows.length - result.incompleteRows,
      uncalculatedShares: result.incompleteRows,
      partial: result.incompleteRows > 0,
      autoMatchedMaterials: materials.filter((m) => m.impacts && m.matchSource === 'auto').length,
    },
    totals: result.totals,
    materials,
    uncalculatedByReason: toIssueList(globalIssues),
  };
}
