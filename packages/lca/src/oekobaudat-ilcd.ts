/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Parser for soda4LCA ILCD+EPD extended process JSON (`?format=json&view=extended`).
 *
 * Applies the strict method priority order:
 *   1. EN 15804+A2 (EF 3.1)
 *   2. EN 15804+A2 (EF 3.0)
 *   3. EN 15804+A1
 * and reports the selected standard on each parsed material.
 */

import {
  parseDataset,
  UNAVAILABLE_FACTORS,
  type AssessmentStandard,
  type DeclaredUnit,
  type En15804ModuleValues,
  type LcaDataset,
  type LcaMaterial,
  type ModuleKey,
} from './dataset.js';
import {
  computeModuleGwp,
  OEKOBAUDAT_CAPABILITIES,
  OEKOBAUDAT_TERMS_URL,
  resolveUnitBasis,
  selectScenarioRow,
  sumSplitA1A3,
} from './oekobaudat-gwp.js';
import type { OekobaudatParseOptions } from './oekobaudat-parse.js';

/** Official soda4LCA / ILCD+EPD LCIA method UUIDs by method family. */
const EF31 = {
  total: 'a7ea142a-9749-11ed-a8fc-0242ac120002',
  fossil: 'a7ea19c0-9749-11ed-a8fc-0242ac120002',
  biogenic: 'a7ea186c-9749-11ed-a8fc-0242ac120002',
  luluc: 'a7ea1ae2-9749-11ed-a8fc-0242ac120002',
} as const;

const EF30 = {
  total: '6a37f984-a4b3-458a-a20a-64418c145fa2',
  fossil: '5f635281-343e-44fb-83df-1971b155e6b6',
  biogenic: '2356e1ab-0185-4db5-86e5-16de51c7485c',
  luluc: '4331bbdb-978a-490d-8707-eeb047f01a55',
} as const;

const A1_GWP_UUID = '77e416eb-a363-4258-a04e-171d843a6460';

type Json = Record<string, unknown>;
type GwpKind = 'total' | 'fossil' | 'biogenic' | 'luluc' | 'a1';
type MethodFamily = 'ef31' | 'ef30' | 'a1';

const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

function langText(entries: unknown, lang: string): string {
  const list = arr(entries).filter(isObj);
  const exact = list.find((e) => e.lang === lang && typeof e.value === 'string' && e.value.trim());
  if (exact) return String(exact.value).trim();
  const any = list.find((e) => typeof e.value === 'string' && e.value.trim());
  return any ? String(any.value).trim() : '';
}

function classifyMethod(uuid: string, desc: string): { family: MethodFamily; kind: GwpKind } | null {
  const u = uuid.toLowerCase();
  if (u === EF31.total) return { family: 'ef31', kind: 'total' };
  if (u === EF31.fossil) return { family: 'ef31', kind: 'fossil' };
  if (u === EF31.biogenic) return { family: 'ef31', kind: 'biogenic' };
  if (u === EF31.luluc) return { family: 'ef31', kind: 'luluc' };
  if (u === EF30.total) return { family: 'ef30', kind: 'total' };
  if (u === EF30.fossil) return { family: 'ef30', kind: 'fossil' };
  if (u === EF30.biogenic) return { family: 'ef30', kind: 'biogenic' };
  if (u === EF30.luluc) return { family: 'ef30', kind: 'luluc' };
  if (u === A1_GWP_UUID || /global warming potential\s*\(gwp\)$/i.test(desc.trim())) return { family: 'a1', kind: 'a1' };
  return null;
}

function parseUnitString(raw: string): DeclaredUnit | null {
  const s = raw.trim().toLowerCase();
  if (s === 'kg' || s.startsWith('kg ')) return 'kg';
  if (s === 'm3' || s === 'm³' || s.includes('m3') || s.includes('m³')) return 'm3';
  if (s === 'm2' || s === 'm²' || s === 'qm' || s.includes('m2') || s.includes('m²')) return 'm2';
  if (s === 'm') return 'm';
  if (s === 'pcs' || s === 'pcs.' || s === 'piece' || s === 'item(s)') return 'pcs';
  return null;
}

function extractRefExchange(doc: Json): { unit: DeclaredUnit; refSize: number; props: { bulkDensity?: number; areaMass?: number; linearMass?: number; thicknessM?: number } } | null {
  const info = isObj(doc.processInformation) ? doc.processInformation : undefined;
  const qref = info && isObj(info.quantitativeReference) ? info.quantitativeReference : undefined;
  const refIds = new Set(arr(qref?.referenceToReferenceFlow).map(Number));
  const exchanges = isObj(doc.exchanges) ? arr(doc.exchanges.exchange).filter(isObj) : [];
  const ref = exchanges.find((e) => refIds.has(Number(e.dataSetInternalID))) ?? exchanges[0];
  if (!ref) return null;
  const refSize = Number(ref.meanAmount);
  if (!Number.isFinite(refSize) || refSize <= 0) return null;
  const anies = isObj(ref.other) ? arr(ref.other.anies).filter(isObj) : [];
  let unit: DeclaredUnit | null = null;
  const props: { bulkDensity?: number; areaMass?: number; linearMass?: number; thicknessM?: number } = {};
  for (const a of anies) {
    const name = String(a.name ?? '').toLowerCase();
    const val = Number(a.value);
    if (name === 'materialproperty' || name === 'referenceunit') {
      const u = parseUnitString(String(a.value ?? a.unit ?? ''));
      if (u) unit = u;
    }
    if (Number.isFinite(val) && val > 0) {
      if (name.includes('bulk density') || name === 'rohdichte' || name === 'density') props.bulkDensity = val;
      else if (name.includes('grammage') || name.includes('area') || name === 'flaechengewicht') props.areaMass = val;
      else if (name.includes('linear') || name === 'laengengewicht') props.linearMass = val;
      else if (name.includes('thickness') || name === 'schichtdicke') props.thicknessM = val;
    }
  }
  if (!unit && isObj(ref.referenceToFlowDataSet)) {
    const desc = langText(ref.referenceToFlowDataSet.shortDescription, 'en');
    unit = parseUnitString(desc);
  }
  if (!unit) return null;
  return { unit, refSize, props };
}

type ModBucket = Map<string, Map<string, { scenario: string; gwpA1?: number; gwpTotal?: number; gwpFossil?: number; gwpBiogenic?: number; gwpLuluc?: number }>>;

function collectByFamily(doc: Json): Record<MethodFamily, ModBucket> {
  const buckets: Record<MethodFamily, ModBucket> = { ef31: new Map(), ef30: new Map(), a1: new Map() };
  const results = isObj(doc.LCIAResults) ? arr(doc.LCIAResults.LCIAResult).filter(isObj) : [];
  for (const r of results) {
    const ref = isObj(r.referenceToLCIAMethodDataSet) ? r.referenceToLCIAMethodDataSet : undefined;
    if (!ref) continue;
    const classified = classifyMethod(String(ref.refObjectId ?? ''), langText(ref.shortDescription, 'en'));
    if (!classified) continue;
    const anies = isObj(r.other) ? arr(r.other.anies).filter(isObj) : [];
    const bucket = buckets[classified.family];
    for (const a of anies) {
      const mod = typeof a.module === 'string' ? a.module.trim() : '';
      if (!mod) continue;
      const val = Number(a.value);
      if (!Number.isFinite(val)) continue;
      const scenario = typeof a.scenario === 'string' ? a.scenario.trim() : '';
      let byScen = bucket.get(mod);
      if (!byScen) bucket.set(mod, (byScen = new Map()));
      let row = byScen.get(scenario);
      if (!row) byScen.set(scenario, (row = { scenario }));
      if (classified.kind === 'total') row.gwpTotal = val;
      else if (classified.kind === 'fossil') row.gwpFossil = val;
      else if (classified.kind === 'biogenic') row.gwpBiogenic = val;
      else if (classified.kind === 'luluc') row.gwpLuluc = val;
      else row.gwpA1 = val;
    }
  }
  return buckets;
}

const FAMILY_ORDER: readonly { family: MethodFamily; standard: AssessmentStandard; preferA2: boolean }[] = [
  { family: 'ef31', standard: 'EN 15804+A2 (EF 3.1)', preferA2: true },
  { family: 'ef30', standard: 'EN 15804+A2 (EF 3.0)', preferA2: true },
  { family: 'a1', standard: 'EN 15804+A1', preferA2: false },
];

/** Convert one soda4LCA ILCD+EPD extended JSON process into an {@link LcaMaterial}, or null when unsupported/incomplete. */
export function parseOekobaudatIlcdProcess(doc: unknown): LcaMaterial | null {
  if (!isObj(doc) || !isObj(doc.processInformation)) return null;
  const info = doc.processInformation;
  const dsi = isObj(info.dataSetInformation) ? info.dataSetInformation : undefined;
  const uuid = typeof dsi?.UUID === 'string' ? dsi.UUID.trim().toLowerCase() : '';
  if (!uuid) return null;
  const refEx = extractRefExchange(doc);
  if (!refEx) return null;

  const buckets = collectByFamily(doc);
  let selected: { standard: AssessmentStandard; a1a3: En15804ModuleValues; c3?: En15804ModuleValues; c4?: En15804ModuleValues; d?: En15804ModuleValues } | null = null;

  for (const { family, standard, preferA2 } of FAMILY_ORDER) {
    const bucket = buckets[family];
    if (bucket.size === 0) continue;
    const readMod = (name: string): En15804ModuleValues | undefined => {
      const rows = bucket.get(name);
      const picked = selectScenarioRow(rows ? [...rows.values()] : undefined);
      return picked ? computeModuleGwp(picked, refEx.refSize, preferA2) : undefined;
    };
    const direct = readMod('A1-A3');
    const a1a3 = direct ?? sumSplitA1A3(readMod('A1'), readMod('A2'), readMod('A3'));
    if (a1a3) {
      selected = { standard, a1a3, c3: readMod('C3'), c4: readMod('C4'), d: readMod('D') };
      break;
    }
  }
  if (!selected) return null;

  const baseName = isObj(dsi?.name) ? dsi.name.baseName : undefined;
  const nameDe = langText(baseName, 'de') || langText(baseName, 'en') || uuid;
  const nameEn = langText(baseName, 'en') || nameDe;
  const classes = isObj(dsi?.classificationInformation) ? arr(dsi.classificationInformation.classification).filter(isObj) : [];
  const obdClass = classes.find((c) => c.name === 'OEKOBAU.DAT') ?? classes[0];
  const classNames = obdClass ? arr(obdClass.class).filter(isObj).map((c) => String(c.value ?? '').trim()).filter(Boolean) : [];
  const topGroup = classNames[0] ?? 'ÖKOBAUDAT';
  const totalGwp = selected.a1a3.gwp + (selected.c3?.gwp ?? 0) + (selected.c4?.gwp ?? 0);
  if (!Number.isFinite(totalGwp)) return null;
  const bioDeclared = selected.a1a3.gwpBiogenic !== undefined;
  const basis = resolveUnitBasis(refEx.unit, refEx.props);
  const modules: Partial<Record<ModuleKey, En15804ModuleValues>> = {
    'A1-A3': selected.a1a3,
    ...(selected.c3 && { C3: selected.c3 }),
    ...(selected.c4 && { C4: selected.c4 }),
    ...(selected.d && { D: selected.d }),
  };

  return {
    code: uuid,
    uuid,
    group: { de: topGroup, fr: topGroup, en: topGroup },
    name: { de: nameDe, fr: nameEn, en: nameEn },
    unit: refEx.unit,
    ...basis,
    impacts: {
      gwp: { total: totalGwp, production: Number.NaN, disposal: Number.NaN },
      ubp21: UNAVAILABLE_FACTORS,
      pe: UNAVAILABLE_FACTORS,
      peRenewable: UNAVAILABLE_FACTORS,
      peNonRenewable: UNAVAILABLE_FACTORS,
    },
    biogenicCarbon: bioDeclared ? selected.a1a3.gwpBiogenic! : Number.NaN,
    biogenicCarbonDeclared: bioDeclared,
    modules,
    standard: selected.standard,
    ...(classNames.length > 0 && { classification: classNames.join(' / ') }),
  };
}

/** Parse a collection of soda4LCA ILCD+EPD extended JSON process documents into a frozen {@link LcaDataset}. */
export function parseOekobaudatIlcd(processes: readonly unknown[], options: OekobaudatParseOptions): LcaDataset {
  const materials: LcaMaterial[] = [];
  for (const proc of processes) {
    const m = parseOekobaudatIlcdProcess(proc);
    if (m) materials.push(m);
  }
  const attribution = options.attribution
    ?? `Source: ÖKOBAUDAT ${options.version}, BMWSB / BBSR (${OEKOBAUDAT_TERMS_URL}). Dataset owners remain responsible for values.`;
  return parseDataset({
    schema: 'lcadata/dataset@1',
    source: 'oekobaudat',
    version: options.version,
    attribution,
    capabilities: OEKOBAUDAT_CAPABILITIES,
    ...(options.release && { release: options.release }),
    materials,
  });
}
