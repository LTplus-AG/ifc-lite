/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Generic reader for openEPD JSON files (public Apache-2.0 openEPD format).
 *
 * Accepts one or more JSON files (single openEPD object, array of objects, or
 * `{ epds: [...] }`), validates declared units, EN 15804 / ISO 21930 modules
 * (`A1-A3`, `C3`, `C4`, `D`), and GWP indicators, and produces structured
 * diagnostics for missing units, modules, indicators, expired validity dates,
 * or malformed files without guessing or fabricating zero impacts.
 */

import {
  DatasetError,
  parseDataset,
  UNAVAILABLE_FACTORS,
  type En15804ModuleValues,
  type LcaDataset,
  type LcaDataSource,
  type LcaMaterial,
  type ModuleKey,
  type SourceCapabilities,
} from './dataset.js';
import { sumSplitA1A3 } from './oekobaudat-gwp.js';
import {
  detectStandard,
  extractEntries,
  extractModuleGwp,
  isObj,
  isOpenEpdLike,
  normalizeDeclaredUnit,
  normalizeValidityDate,
  parseGwpMeasurement,
  parseMassBasis,
  text,
  type JsonRecord,
} from './openepd-parse.js';

export const OPENEPD_CAPABILITIES: SourceCapabilities = Object.freeze({
  system: 'en15804',
  indicators: Object.freeze(['gwp'] as const),
  modules: Object.freeze(['A1-A3', 'C3', 'C4', 'D'] as const),
  biogenicCarbonUnit: 'kg CO2-eq',
});

export interface OpenEpdFileInput {
  readonly fileName: string;
  readonly content: string;
}

export type OpenEpdDiagnosticCode =
  | 'invalid-json'
  | 'not-openepd'
  | 'missing-unit'
  | 'unsupported-unit'
  | 'missing-indicator'
  | 'missing-modules'
  | 'expired'
  | 'duplicate-id';

export interface OpenEpdImportDiagnostic {
  readonly fileName: string;
  readonly entryName?: string;
  readonly severity: 'error' | 'warning';
  readonly code: OpenEpdDiagnosticCode;
  readonly message: string;
}

export interface OpenEpdImportResult {
  /** Frozen `LcaDataset` when at least one valid EPD was imported; null when none succeeded. */
  readonly dataset: LcaDataset | null;
  readonly diagnostics: readonly OpenEpdImportDiagnostic[];
  readonly loadedFiles: number;
  readonly loadedEntries: number;
  readonly skippedEntries: number;
}

/** Whether a `YYYY-MM-DD` or `YYYY` validity date is strictly before `now`. */
export function isValidityExpired(validUntil: string | undefined, now: Date = new Date()): boolean {
  if (!validUntil) return false;
  if (/^\d{4}$/.test(validUntil)) return Number(validUntil) < now.getUTCFullYear();
  const parsed = Date.parse(validUntil);
  return Number.isFinite(parsed) && parsed < Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

function parseEntry(
  doc: JsonRecord,
  fileName: string,
  idx: number,
  now: Date,
  seenCodes: Set<string>,
  diagnostics: OpenEpdImportDiagnostic[],
): LcaMaterial | null {
  const entryName = text(doc.name) ?? text(doc.product_name) ?? `${fileName}#${idx + 1}`;
  if (!isOpenEpdLike(doc)) {
    diagnostics.push({
      fileName,
      entryName,
      severity: 'error',
      code: 'not-openepd',
      message: 'Record is missing openEPD fields (doctype, declared_unit, impacts).',
    });
    return null;
  }

  const unitRes = normalizeDeclaredUnit(doc.declared_unit);
  if ('error' in unitRes) {
    diagnostics.push({
      fileName,
      entryName,
      severity: 'error',
      code: unitRes.error === 'missing' ? 'missing-unit' : 'unsupported-unit',
      message: unitRes.error === 'missing'
        ? 'Missing or invalid declared_unit (expected positive qty and unit).'
        : `Unsupported declared_unit '${unitRes.rawUnit ?? ''}' (supported: kg, t, m3, m2, m, pcs).`,
    });
    return null;
  }

  const impacts = isObj(doc.impacts) ? doc.impacts : null;
  const hasGwpBlock = impacts !== null && Boolean(
    impacts.gwp || impacts['gwp-fossil'] || impacts.gwp_fossil || impacts['gwp-total'] || impacts.gwp_total,
  );
  if (!impacts || !hasGwpBlock) {
    diagnostics.push({
      fileName,
      entryName,
      severity: 'error',
      code: 'missing-indicator',
      message: 'Missing GWP impact indicator (impacts.gwp / impacts.gwp-fossil / impacts.gwp-total).',
    });
    return null;
  }

  const directA1A3 = extractModuleGwp(impacts, ['A1A2A3', 'A1-A3'], unitRes.scale);
  const a1a3 = directA1A3 ?? sumSplitA1A3(
    extractModuleGwp(impacts, ['A1'], unitRes.scale),
    extractModuleGwp(impacts, ['A2'], unitRes.scale),
    extractModuleGwp(impacts, ['A3'], unitRes.scale),
  );
  if (!a1a3) {
    diagnostics.push({
      fileName,
      entryName,
      severity: 'error',
      code: 'missing-modules',
      message: 'Missing production module A1–A3 (requires A1A2A3 or all three of A1, A2, and A3).',
    });
    return null;
  }

  const c3 = extractModuleGwp(impacts, ['C3'], unitRes.scale);
  const c4 = extractModuleGwp(impacts, ['C4'], unitRes.scale);
  const d = extractModuleGwp(impacts, ['D'], unitRes.scale);
  const totalGwp = a1a3.gwp + (c3?.gwp ?? 0) + (c4?.gwp ?? 0);
  if (!Number.isFinite(totalGwp)) {
    diagnostics.push({
      fileName,
      entryName,
      severity: 'error',
      code: 'missing-indicator',
      message: 'GWP module values are not finite numbers.',
    });
    return null;
  }

  const rawId = text(doc.id) ?? `${fileName}:${idx + 1}`;
  const code = rawId.toLowerCase();
  if (seenCodes.has(code)) {
    diagnostics.push({
      fileName,
      entryName,
      severity: 'warning',
      code: 'duplicate-id',
      message: `Duplicate EPD id '${rawId}' skipped.`,
    });
    return null;
  }
  seenCodes.add(code);

  const publisher = (isObj(doc.program_operator) ? text(doc.program_operator.name) : undefined)
    ?? (isObj(doc.publisher) ? text(doc.publisher.name) : text(doc.publisher));
  const owner = isObj(doc.manufacturer) ? text(doc.manufacturer.name) : undefined;
  const validUntil = normalizeValidityDate(doc.date_validity_ends ?? doc.valid_until);
  if (isValidityExpired(validUntil, now)) {
    diagnostics.push({
      fileName,
      entryName,
      severity: 'warning',
      code: 'expired',
      message: `EPD validity ended on ${validUntil}.`,
    });
  }

  const bioFromField = parseGwpMeasurement(doc.biogenic_embodied_carbon_z);
  const bioValue = a1a3.gwpBiogenic ?? (bioFromField !== undefined ? bioFromField / unitRes.scale : undefined);
  const bioDeclared = bioValue !== undefined;
  const category = (isObj(doc.category) ? text(doc.category.display_name) ?? text(doc.category.name) : text(doc.category)) ?? 'openEPD';
  const standard = detectStandard(doc, a1a3);
  const modules: Partial<Record<ModuleKey, En15804ModuleValues>> = {
    'A1-A3': a1a3,
    ...(c3 && { C3: c3 }),
    ...(c4 && { C4: c4 }),
    ...(d && { D: d }),
  };

  return {
    code,
    uuid: code,
    group: { de: category, fr: category, en: category },
    name: { de: entryName, fr: entryName, en: entryName },
    unit: unitRes.unit,
    ...parseMassBasis(doc, unitRes.unit, unitRes.scale),
    impacts: {
      gwp: { total: totalGwp, production: Number.NaN, disposal: Number.NaN },
      ubp21: UNAVAILABLE_FACTORS,
      pe: UNAVAILABLE_FACTORS,
      peRenewable: UNAVAILABLE_FACTORS,
      peNonRenewable: UNAVAILABLE_FACTORS,
    },
    biogenicCarbon: bioDeclared ? bioValue! : Number.NaN,
    biogenicCarbonDeclared: bioDeclared,
    modules,
    standard,
    datasetType: 'specific dataset',
    classification: category,
    ...(owner && { owner }),
    ...(publisher && { publisher }),
    ...(validUntil && { validUntil }),
  };
}

/** Parse one or more openEPD JSON files into an EN 15804 {@link LcaDataset} plus per-file diagnostics. */
export function parseOpenEpdFiles(
  files: readonly OpenEpdFileInput[],
  options: { now?: Date } = {},
): OpenEpdImportResult {
  const now = options.now ?? new Date();
  const diagnostics: OpenEpdImportDiagnostic[] = [];
  const materials: LcaMaterial[] = [];
  const seenCodes = new Set<string>();
  let loadedFiles = 0;
  let skippedEntries = 0;

  for (const file of files) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(file.content);
    } catch {
      diagnostics.push({ fileName: file.fileName, severity: 'error', code: 'invalid-json', message: 'File is not valid JSON.' });
      skippedEntries += 1;
      continue;
    }
    const entries = extractEntries(parsed);
    if (!entries || entries.length === 0) {
      diagnostics.push({ fileName: file.fileName, severity: 'error', code: 'not-openepd', message: 'JSON document contains no openEPD records.' });
      skippedEntries += 1;
      continue;
    }

    let fileLoadedAny = false;
    entries.forEach((doc, idx) => {
      const material = parseEntry(doc, file.fileName, idx, now, seenCodes, diagnostics);
      if (material) {
        materials.push(material);
        fileLoadedAny = true;
      } else {
        skippedEntries += 1;
      }
    });
    if (fileLoadedAny) loadedFiles += 1;
  }

  if (materials.length === 0) {
    return { dataset: null, diagnostics, loadedFiles: 0, loadedEntries: 0, skippedEntries };
  }

  const publishers = [...new Set(materials.map((m) => m.publisher).filter(Boolean))];
  const attribution = publishers.length > 0
    ? `User-imported openEPD files (${materials.length} EPD${materials.length === 1 ? '' : 's'}). Publishers: ${publishers.join(', ')}.`
    : `User-imported openEPD files (${materials.length} EPD${materials.length === 1 ? '' : 's'}).`;

  const dataset = parseDataset({
    schema: 'lcadata/dataset@1',
    source: 'openepd',
    version: `imported-${materials.length}-epds`,
    attribution,
    capabilities: OPENEPD_CAPABILITIES,
    materials,
  });

  return { dataset, diagnostics, loadedFiles, loadedEntries: materials.length, skippedEntries };
}

/** Wrap imported openEPD JSON files as an {@link LcaDataSource}. Rejects with {@link DatasetError} if no valid EPD was found. */
export function openEpdFilesSource(
  files: readonly OpenEpdFileInput[],
  options: { now?: Date } = {},
): LcaDataSource {
  let cached: Promise<LcaDataset> | undefined;
  return {
    load: () => (cached ??= new Promise((resolve, reject) => {
      const res = parseOpenEpdFiles(files, options);
      if (!res.dataset) {
        const first = res.diagnostics.find((d) => d.severity === 'error');
        reject(new DatasetError(first ? `${first.fileName}: ${first.message}` : 'No valid openEPD records found.'));
        return;
      }
      resolve(res.dataset);
    })),
  };
}
