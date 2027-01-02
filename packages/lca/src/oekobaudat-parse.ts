/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Client-side CSV parser for official ÖKOBAUDAT release files (`exportCSV`,
 * ISO-8859-1, semicolon-delimited) into the `lcadata/dataset@1` contract.
 */

import {
  DatasetError,
  parseDataset,
  UNAVAILABLE_FACTORS,
  type DatasetReleaseMetadata,
  type En15804ModuleValues,
  type LcaDataset,
  type LcaMaterial,
  type ModuleKey,
} from './dataset.js';
import {
  computeModuleGwp,
  detectOekobaudatStandard,
  mapOekobaudatUnit,
  OEKOBAUDAT_CAPABILITIES,
  OEKOBAUDAT_TERMS_URL,
  resolveUnitBasis,
  selectScenarioRow,
  sumSplitA1A3,
  type RawModuleRow,
} from './oekobaudat-gwp.js';

export { OEKOBAUDAT_CAPABILITIES, OEKOBAUDAT_SCOPE_NOTE, OEKOBAUDAT_TERMS_URL } from './oekobaudat-gwp.js';

export interface OekobaudatParseOptions {
  /** Immutable ÖKOBAUDAT release label, e.g. `OBD_2024_III` or `OBD_2021_II_A1_only`. */
  version: string;
  /** Override attribution string; defaults to official BMWSB/BBSR ÖKOBAUDAT attribution with release version. */
  attribution?: string;
  /** Provenance metadata for the unmodified official release file. */
  release?: DatasetReleaseMetadata;
}

export interface OekobaudatParseStats {
  totalProcesses: number;
  included: number;
  skippedUnsupportedUnit: number;
  skippedMissingA1A3: number;
  skippedInvalidReference: number;
}

const TARGET_MODULES = new Set(['A1-A3', 'A1', 'A2', 'A3', 'C3', 'C4', 'D']);

function parseDecimal(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.includes(',') && !trimmed.includes('.') ? trimmed.replace(',', '.') : trimmed;
  const n = Number(normalized);
  return Number.isFinite(n) ? n : undefined;
}

function positive(raw: string | undefined): number | undefined {
  const n = parseDecimal(raw);
  return n !== undefined && n > 0 ? n : undefined;
}

function unquote(cell: string): string {
  const s = cell.trim();
  if (s.length >= 2 && s.startsWith('"') && s.endsWith('"')) return s.slice(1, -1).replace(/""/g, '"').trim();
  return s;
}

function splitCsvLine(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line.charCodeAt(i);
    if (ch === 34) inQuotes = !inQuotes;
    else if (ch === 59 && !inQuotes) {
      out.push(unquote(line.slice(start, i)));
      start = i + 1;
    }
  }
  out.push(unquote(line.slice(start)));
  return out;
}

function parseCategory(raw: string): { top: string; full: string } {
  const parts = raw.split('/').map((p) => p.trim().replace(/^'+|'+$/g, '').trim()).filter(Boolean);
  return { top: parts[0] ?? 'ÖKOBAUDAT', full: parts.join(' / ') || 'ÖKOBAUDAT' };
}

interface ProcessAccumulator {
  uuid: string;
  version: string;
  nameDe: string;
  nameEn: string;
  catDe: string;
  catEn: string;
  conformity: string;
  datasetType: string;
  owner: string;
  publisher: string;
  validUntil: string;
  refSize?: number;
  unitRaw: string;
  bulkDensity?: number;
  looseDensity?: number;
  areaMass?: number;
  linearMass?: number;
  thicknessM?: number;
  modules: Map<string, RawModuleRow[]>;
}

interface ColumnIndex {
  uuid: number;
  version: number;
  nameDe: number;
  nameEn: number;
  catDe: number;
  catEn: number;
  conformity: number;
  type: number;
  validUntil: number;
  owner: number;
  publisher: number;
  refSize: number;
  unit: number;
  looseDensity: number;
  areaMass: number;
  bulkDensity: number;
  thickness: number;
  linearMass: number;
  module: number;
  scenario: number;
  gwpA1: number;
  gwpTotal: number;
  gwpBiogenic: number;
  gwpFossil: number;
  gwpLuluc: number;
}

function resolveColumns(header: string[]): ColumnIndex {
  const index = new Map(header.map((name, i) => [name.trim(), i]));
  const req = (name: string): number => {
    const i = index.get(name);
    if (i === undefined) throw new DatasetError(`ÖKOBAUDAT CSV is missing required column '${name}'`);
    return i;
  };
  const opt = (name: string): number => index.get(name) ?? -1;
  return {
    uuid: req('UUID'),
    version: opt('Version'),
    nameDe: opt('Name (de)'),
    nameEn: opt('Name (en)'),
    catDe: opt('Kategorie (original)'),
    catEn: opt('Kategorie (en)'),
    conformity: opt('Konformitaet'),
    type: opt('Typ'),
    validUntil: opt('Gueltig bis'),
    owner: opt('Declaration owner'),
    publisher: opt('Registrierungsstelle'),
    refSize: req('Bezugsgroesse'),
    unit: req('Bezugseinheit'),
    looseDensity: opt('Schuettdichte (kg/m3)'),
    areaMass: opt('Flaechengewicht (kg/m2)'),
    bulkDensity: opt('Rohdichte (kg/m3)'),
    thickness: opt('Schichtdicke (m)'),
    linearMass: opt('Laengengewicht (kg/m)'),
    module: req('Modul'),
    scenario: opt('Szenario'),
    gwpA1: opt('GWP'),
    gwpTotal: opt('GWPtotal (A2)'),
    gwpBiogenic: opt('GWPbiogenic (A2)'),
    gwpFossil: opt('GWPfossil (A2)'),
    gwpLuluc: opt('GWPluluc (A2)'),
  };
}

const cell = (cols: string[], i: number): string => (i >= 0 && i < cols.length ? cols[i] : '');

/** Parse an official ÖKOBAUDAT CSV export (UTF-8 string or raw ISO-8859-1 bytes) with stats. */
export function parseOekobaudatCsvWithStats(
  input: string | Uint8Array,
  options: OekobaudatParseOptions,
): { dataset: LcaDataset; stats: OekobaudatParseStats } {
  const text = typeof input === 'string' ? input : new TextDecoder('iso-8859-1').decode(input);
  const firstNl = text.indexOf('\n');
  if (firstNl < 0) throw new DatasetError('ÖKOBAUDAT CSV is empty');
  const header = splitCsvLine(text.slice(0, firstNl).replace(/\r$/, '').replace(/^\uFEFF/, ''));
  const col = resolveColumns(header);
  const processes = new Map<string, ProcessAccumulator>();

  let pos = firstNl + 1;
  while (pos < text.length) {
    let end = text.indexOf('\n', pos);
    if (end === -1) end = text.length;
    const rawLine = text.slice(pos, end).replace(/\r$/, '');
    pos = end + 1;
    if (!rawLine) continue;
    const cols = splitCsvLine(rawLine);
    const uuid = cell(cols, col.uuid).toLowerCase();
    if (!uuid) continue;
    let proc = processes.get(uuid);
    if (!proc) {
      proc = {
        uuid,
        version: cell(cols, col.version),
        nameDe: cell(cols, col.nameDe),
        nameEn: cell(cols, col.nameEn),
        catDe: cell(cols, col.catDe),
        catEn: cell(cols, col.catEn),
        conformity: cell(cols, col.conformity),
        datasetType: cell(cols, col.type),
        owner: cell(cols, col.owner),
        publisher: cell(cols, col.publisher),
        validUntil: cell(cols, col.validUntil),
        refSize: positive(cell(cols, col.refSize)),
        unitRaw: cell(cols, col.unit),
        bulkDensity: positive(cell(cols, col.bulkDensity)),
        looseDensity: positive(cell(cols, col.looseDensity)),
        areaMass: positive(cell(cols, col.areaMass)),
        linearMass: positive(cell(cols, col.linearMass)),
        thicknessM: positive(cell(cols, col.thickness)),
        modules: new Map(),
      };
      processes.set(uuid, proc);
    }
    const mod = cell(cols, col.module);
    if (!TARGET_MODULES.has(mod)) continue;
    let list = proc.modules.get(mod);
    if (!list) proc.modules.set(mod, (list = []));
    list.push({
      scenario: cell(cols, col.scenario),
      gwpA1: parseDecimal(cell(cols, col.gwpA1)),
      gwpTotal: parseDecimal(cell(cols, col.gwpTotal)),
      gwpFossil: parseDecimal(cell(cols, col.gwpFossil)),
      gwpBiogenic: parseDecimal(cell(cols, col.gwpBiogenic)),
      gwpLuluc: parseDecimal(cell(cols, col.gwpLuluc)),
    });
  }

  const stats: OekobaudatParseStats = {
    totalProcesses: processes.size,
    included: 0,
    skippedUnsupportedUnit: 0,
    skippedMissingA1A3: 0,
    skippedInvalidReference: 0,
  };
  const materials: LcaMaterial[] = [];

  for (const proc of processes.values()) {
    const unit = mapOekobaudatUnit(proc.unitRaw);
    if (!unit) {
      stats.skippedUnsupportedUnit += 1;
      continue;
    }
    if (!proc.refSize) {
      stats.skippedInvalidReference += 1;
      continue;
    }
    const hasA2 = [...proc.modules.values()].some((rows) => rows.some((r) => r.gwpFossil !== undefined || r.gwpTotal !== undefined));
    const hasA1 = [...proc.modules.values()].some((rows) => rows.some((r) => r.gwpA1 !== undefined));
    const resolveMod = (name: string) => {
      const picked = selectScenarioRow(proc.modules.get(name));
      return picked ? computeModuleGwp(picked, proc.refSize!, hasA2) : undefined;
    };
    const a1a3 = resolveMod('A1-A3') ?? sumSplitA1A3(resolveMod('A1'), resolveMod('A2'), resolveMod('A3'));
    if (!a1a3) {
      stats.skippedMissingA1A3 += 1;
      continue;
    }
    const c3 = resolveMod('C3');
    const c4 = resolveMod('C4');
    const d = resolveMod('D');
    const modules: Partial<Record<ModuleKey, En15804ModuleValues>> = {
      'A1-A3': a1a3,
      ...(c3 && { C3: c3 }),
      ...(c4 && { C4: c4 }),
      ...(d && { D: d }),
    };
    const totalGwp = a1a3.gwp + (c3?.gwp ?? 0) + (c4?.gwp ?? 0);
    if (!Number.isFinite(totalGwp)) {
      stats.skippedInvalidReference += 1;
      continue;
    }
    const nameDe = proc.nameDe || proc.nameEn || proc.uuid;
    const nameEn = proc.nameEn || proc.nameDe || proc.uuid;
    const catDe = parseCategory(proc.catDe);
    const catEn = parseCategory(proc.catEn || proc.catDe);
    const basis = resolveUnitBasis(unit, proc);
    const bioDeclared = a1a3.gwpBiogenic !== undefined;
    const standard = detectOekobaudatStandard(proc.conformity, hasA2 && a1a3.method !== 'a1', hasA1);

    materials.push({
      code: proc.uuid,
      uuid: proc.uuid,
      group: { de: catDe.top, fr: catEn.top, en: catEn.top },
      name: { de: nameDe, fr: nameEn, en: nameEn },
      unit,
      ...basis,
      impacts: {
        gwp: { total: totalGwp, production: Number.NaN, disposal: Number.NaN },
        ubp21: UNAVAILABLE_FACTORS,
        pe: UNAVAILABLE_FACTORS,
        peRenewable: UNAVAILABLE_FACTORS,
        peNonRenewable: UNAVAILABLE_FACTORS,
      },
      biogenicCarbon: bioDeclared ? a1a3.gwpBiogenic! : Number.NaN,
      biogenicCarbonDeclared: bioDeclared,
      modules,
      standard,
      ...(proc.datasetType && { datasetType: proc.datasetType }),
      classification: catDe.full,
      ...(proc.owner && { owner: proc.owner }),
      ...(proc.publisher && { publisher: proc.publisher }),
      ...(proc.version && { datasetVersion: proc.version }),
      ...(proc.validUntil && { validUntil: proc.validUntil }),
    });
    stats.included += 1;
  }

  const attribution = options.attribution
    ?? `Source: ÖKOBAUDAT ${options.version}, BMWSB / BBSR (${OEKOBAUDAT_TERMS_URL}). Dataset owners remain responsible for values.`;
  const dataset = parseDataset({
    schema: 'lcadata/dataset@1',
    source: 'oekobaudat',
    version: options.version,
    attribution,
    capabilities: OEKOBAUDAT_CAPABILITIES,
    ...(options.release && { release: options.release }),
    materials,
  });
  return { dataset, stats };
}

/** Parse an official ÖKOBAUDAT release CSV into a frozen EN 15804 {@link LcaDataset}. */
export function parseOekobaudatCsv(input: string | Uint8Array, options: OekobaudatParseOptions): LcaDataset {
  return parseOekobaudatCsvWithStats(input, options).dataset;
}
