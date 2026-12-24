/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Lexical IFC unit detection (`detectUnitsFromHeadTail`) and explicit
 * property/quantity unit resolution (`resolveExplicitUnit`) for unbounded
 * STEP hydration.
 */

import {
  parseRefList,
  scanStepRecordsBytes,
  scanStepRecordsBytesWithState,
  type StepScanStateResult,
  splitStepArgs,
  stripStepComments,
  unescapeStepString,
  type DecodedStepRecord,
} from './step-record-decode.js';

/** Complete IFC `IfcSIPrefix` scale factors (plus `''` for unprefixed `$`). */
export const IFC_SI_PREFIX_SCALE: Readonly<Record<string, number>> = {
  '': 1,
  EXA: 1e18, PETA: 1e15, TERA: 1e12, GIGA: 1e9, MEGA: 1e6, KILO: 1e3, HECTO: 1e2, DECA: 1e1,
  DECI: 1e-1, CENTI: 1e-2, MILLI: 1e-3, MICRO: 1e-6, NANO: 1e-9, PICO: 1e-12, FEMTO: 1e-15, ATTO: 1e-18,
};

/** Complete IFC `IfcSIPrefix` display symbols (plus `''` for unprefixed `$`). */
export const IFC_SI_PREFIX_SYMBOL: Readonly<Record<string, string>> = {
  '': '',
  EXA: 'E', PETA: 'P', TERA: 'T', GIGA: 'G', MEGA: 'M', KILO: 'k', HECTO: 'h', DECA: 'da',
  DECI: 'd', CENTI: 'c', MILLI: 'm', MICRO: 'µ', NANO: 'n', PICO: 'p', FEMTO: 'f', ATTO: 'a',
};

const SI_UNIT_META: Readonly<Record<string, { symbol: string; power: number; baseScale: number }>> = {
  METRE: { symbol: 'm', power: 1, baseScale: 1 },
  SQUARE_METRE: { symbol: 'm²', power: 2, baseScale: 1 },
  CUBIC_METRE: { symbol: 'm³', power: 3, baseScale: 1 },
  GRAM: { symbol: 'g', power: 1, baseScale: 1e-3 },
  SECOND: { symbol: 's', power: 1, baseScale: 1 },
  AMPERE: { symbol: 'A', power: 1, baseScale: 1 },
  KELVIN: { symbol: 'K', power: 1, baseScale: 1 },
  MOLE: { symbol: 'mol', power: 1, baseScale: 1 },
  CANDELA: { symbol: 'cd', power: 1, baseScale: 1 },
  RADIAN: { symbol: 'rad', power: 1, baseScale: 1 },
  STERADIAN: { symbol: 'sr', power: 1, baseScale: 1 },
  HERTZ: { symbol: 'Hz', power: 1, baseScale: 1 },
  NEWTON: { symbol: 'N', power: 1, baseScale: 1 },
  PASCAL: { symbol: 'Pa', power: 1, baseScale: 1 },
  JOULE: { symbol: 'J', power: 1, baseScale: 1 },
  WATT: { symbol: 'W', power: 1, baseScale: 1 },
  COULOMB: { symbol: 'C', power: 1, baseScale: 1 },
  VOLT: { symbol: 'V', power: 1, baseScale: 1 },
  FARAD: { symbol: 'F', power: 1, baseScale: 1 },
  OHM: { symbol: 'Ω', power: 1, baseScale: 1 },
  SIEMENS: { symbol: 'S', power: 1, baseScale: 1 },
  WEBER: { symbol: 'Wb', power: 1, baseScale: 1 },
  TESLA: { symbol: 'T', power: 1, baseScale: 1 },
  HENRY: { symbol: 'H', power: 1, baseScale: 1 },
  DEGREE_CELSIUS: { symbol: '°C', power: 1, baseScale: 1 },
  LUMEN: { symbol: 'lm', power: 1, baseScale: 1 },
  LUX: { symbol: 'lx', power: 1, baseScale: 1 },
  BECQUEREL: { symbol: 'Bq', power: 1, baseScale: 1 },
  GRAY: { symbol: 'Gy', power: 1, baseScale: 1 },
  SIEVERT: { symbol: 'Sv', power: 1, baseScale: 1 },
};

const CONVERSION_UNIT_SYMBOLS: Readonly<Record<string, string>> = {
  DEGREE: '°', GRAD: 'gon', GON: 'gon', MINUTE: '′', SECOND: '″',
  FOOT: 'ft', FEET: 'ft', 'US SURVEY FOOT': 'ft', INCH: 'in', YARD: 'yd', MILE: 'mi',
  'SQUARE FOOT': 'ft²', 'CUBIC FOOT': 'ft³', 'SQUARE INCH': 'in²', 'CUBIC INCH': 'in³',
  LITRE: 'L', LITER: 'L', ACRE: 'acre',
  POUND: 'lb', 'POUND-MASS': 'lb', LBM: 'lb', 'POUND-FORCE': 'lbf', OUNCE: 'oz',
  'TON-METRIC': 't', TONNE: 't', FAHRENHEIT: '°F', 'DEGREE FAHRENHEIT': '°F',
};

const UNIT_RECORD_TYPES = new Set([
  'IFCPROJECT',
  'IFCUNITASSIGNMENT',
  'IFCSIUNIT',
  'IFCCONVERSIONBASEDUNIT',
  'IFCCONVERSIONBASEDUNITWITHOFFSET',
  'IFCMEASUREWITHUNIT',
]);

export interface ResolvedExplicitUnit {
  symbol: string;
  siScale?: number;
  siOffset?: number;
}

function stripEnumDots(token: string | undefined): string {
  if (!token) return '';
  const s = stripStepComments(token);
  return s.startsWith('.') && s.endsWith('.') ? s.slice(1, -1).trim().toUpperCase() : s.toUpperCase();
}

function parseMeasureNumeric(raw: string | undefined): number | null {
  if (!raw) return null;
  const s = stripStepComments(raw);
  const typed = /^[A-Za-z0-9_]+\s*\(([\s\S]*)\)$/.exec(s);
  const inner = (typed ? typed[1]! : s).trim();
  const n = Number(inner);
  return inner.length > 0 && Number.isFinite(n) ? n : null;
}

/** Parse a single explicit unit `#id` token (returns `null` for `$`, `*`, or absent). */
export function parseExplicitUnitRef(raw: string | undefined): { hasToken: boolean; refId: number | null } {
  if (!raw) return { hasToken: false, refId: null };
  const s = stripStepComments(raw);
  if (!s || s === '$' || s === '*') return { hasToken: false, refId: null };
  const m = /^#(\d+)$/.exec(s);
  if (!m) return { hasToken: true, refId: null };
  const v = Number(m[1]);
  return Number.isInteger(v) && v > 0 && v <= 0xffffffff
    ? { hasToken: true, refId: v >>> 0 }
    : { hasToken: true, refId: null };
}

/** Resolve an explicit `IfcUnit` record (`IfcSIUnit`, `IfcConversionBasedUnit[WithOffset]`, `IfcMonetaryUnit`). */
export function resolveExplicitUnit(
  unitId: number,
  unitRecs: ReadonlyMap<number, DecodedStepRecord> | undefined,
  depth = 0,
): ResolvedExplicitUnit | null {
  if (!unitRecs || depth > 4) return null;
  const rec = unitRecs.get(unitId >>> 0);
  if (!rec) return null;
  const args = splitStepArgs(rec.body);
  if (rec.upperType === 'IFCSIUNIT') {
    const rawPrefix = args[2]?.trim() ?? '';
    const prefix = !rawPrefix || rawPrefix === '$' || rawPrefix === '*' ? '' : stripEnumDots(rawPrefix);
    const unitName = stripEnumDots(args[3]);
    const meta = SI_UNIT_META[unitName];
    if (!meta || !(prefix in IFC_SI_PREFIX_SCALE)) return null;
    const pScale = IFC_SI_PREFIX_SCALE[prefix]!;
    const pSym = IFC_SI_PREFIX_SYMBOL[prefix] ?? '';
    return {
      symbol: `${pSym}${meta.symbol}`,
      siScale: meta.baseScale * Math.pow(pScale, meta.power),
    };
  }
  if (rec.upperType === 'IFCCONVERSIONBASEDUNIT' || rec.upperType === 'IFCCONVERSIONBASEDUNITWITHOFFSET') {
    const rawName = args[2] ? unescapeStepString(args[2]).trim() : '';
    const measureId = parseExplicitUnitRef(args[3]).refId;
    const measureRec = measureId ? unitRecs.get(measureId) : undefined;
    if (!measureRec || measureRec.upperType !== 'IFCMEASUREWITHUNIT') return null;
    const mArgs = splitStepArgs(measureRec.body);
    const factor = parseMeasureNumeric(mArgs[0]);
    const baseId = parseExplicitUnitRef(mArgs[1]).refId;
    const base = baseId ? resolveExplicitUnit(baseId, unitRecs, depth + 1) : null;
    if (factor === null || factor <= 0 || !base || base.siScale === undefined) return null;
    const symbol = CONVERSION_UNIT_SYMBOLS[rawName.toUpperCase()] ?? (rawName || base.symbol);
    const siScale = factor * base.siScale;
    if (rec.upperType === 'IFCCONVERSIONBASEDUNITWITHOFFSET') {
      const rawOffset = parseMeasureNumeric(args[4]);
      if (rawOffset === null) return null;
      // IFC ConversionOffset is the origin shift in unit space: si = (value - offset) * siScale = value * siScale + (-offset * siScale).
      return { symbol, siScale, siOffset: -rawOffset * siScale };
    }
    return { symbol, siScale };
  }
  if (rec.upperType === 'IFCMONETARYUNIT') {
    const currency = args[0] ? unescapeStepString(args[0]).trim() : '';
    return currency ? { symbol: currency } : null;
  }
  return null;
}

/** Collect all `#unitId` references from fetched property/quantity child records. */
export function collectExplicitUnitRefs(childRecs: ReadonlyMap<number, DecodedStepRecord>, limit = 64): number[] {
  const ids = new Set<number>();
  for (const rec of childRecs.values()) {
    if (ids.size >= limit) break;
    const args = splitStepArgs(rec.body);
    let rawUnit: string | undefined;
    if (rec.upperType === 'IFCPROPERTYSINGLEVALUE' || rec.upperType === 'IFCPROPERTYLISTVALUE') rawUnit = args[3];
    else if (rec.upperType === 'IFCPROPERTYBOUNDEDVALUE') rawUnit = args[4];
    else if (rec.upperType.startsWith('IFCQUANTITY')) rawUnit = args[2];
    const refId = parseExplicitUnitRef(rawUnit).refId;
    if (refId !== null) ids.add(refId);
  }
  return Array.from(ids);
}

/** Collect referenced `IFCMEASUREWITHUNIT` or base `IfcUnit` IDs one hop from a batch of unit records. */
export function collectNextUnitHopRefs(unitRecs: ReadonlyMap<number, DecodedStepRecord>, limit = 64): number[] {
  const ids = new Set<number>();
  for (const rec of unitRecs.values()) {
    if (ids.size >= limit) break;
    const refId = nextUnitHopRef(rec);
    if (refId !== null && !unitRecs.has(refId)) ids.add(refId);
  }
  return Array.from(ids);
}

function nextUnitHopRef(rec: DecodedStepRecord): number | null {
  if (rec.upperType === 'IFCCONVERSIONBASEDUNIT' || rec.upperType === 'IFCCONVERSIONBASEDUNITWITHOFFSET') {
    return parseExplicitUnitRef(splitStepArgs(rec.body)[3]).refId;
  }
  if (rec.upperType === 'IFCMEASUREWITHUNIT') return parseExplicitUnitRef(splitStepArgs(rec.body)[1]).refId;
  return null;
}

export function projectUnitReferences(rec: DecodedStepRecord): number[] {
  if (rec.upperType === 'IFCUNITASSIGNMENT') return parseRefList(splitStepArgs(rec.body)[0]);
  const ref = rec.upperType === 'IFCPROJECT' ? parseExplicitUnitRef(splitStepArgs(rec.body)[8]).refId : nextUnitHopRef(rec);
  return ref === null ? [] : [ref];
}

/** Whether a scan to the end of the file started on the wrong side of a quote. */
function isMisread(st: StepScanStateResult): boolean {
  return st.endedInQuote || st.endedInComment || st.unquotedPageOperand;
}

function scanTailUnitRecords(
  tailBytes: Uint8Array, out: Map<number, DecodedStepRecord>, precedingBytes: Uint8Array,
): void {
  const firstPass = new Map<number, DecodedStepRecord>();
  const st = scanStepRecordsBytesWithState(tailBytes, {
    initialPagePrefix: precedingBytes,
    targetTypes: UNIT_RECORD_TYPES,
    onRecord: (rec) => { firstPass.set(rec.expressId, rec); },
  });
  // A PAGE operand mistaken for an opening quote can balance the closing
  // quote at EOF, leaving records from inside the literal in the first pass.
  // So can a `/*` in the text of a literal, which hides the quotes behind it.
  const misread = isMisread(st);
  if (!misread && st.strayQuotes === 0) {
    for (const [k, v] of firstPass) out.set(k, v);
    return;
  }
  const retry = new Map<number, DecodedStepRecord>();
  const st2 = scanStepRecordsBytesWithState(tailBytes, {
    targetTypes: UNIT_RECORD_TYPES,
    initialInQuote: true,
    initialPagePrefix: precedingBytes,
    initialAtRecordBoundary: false,
    onRecord: (rec) => { retry.set(rec.expressId, rec); },
  });
  // A damaged tail can have stray quotes in both passes. The misread one has
  // more, or as many and takes records for text.
  const fewer = st.strayQuotes - st2.strayQuotes || retry.size - firstPass.size;
  const useRetry = !isMisread(st2) && (misread || fewer > 0);
  for (const [k, v] of (useRetry ? retry : firstPass)) out.set(k, v);
}

/** Fast lexical unit-scale detection from head+tail STEP slices (handles Revit head & IfcOpenShell tail). */
export function detectUnitsFromHeadTail(
  headBytes: Uint8Array, tailBytes: Uint8Array, precedingBytes: Uint8Array = new Uint8Array(),
) {
  const { unitRecs, schema } = collectUnitRecords(headBytes, tailBytes, precedingBytes);
  return { ...resolveProjectUnitScales(unitRecs), schema };
}

export function collectUnitRecords(headBytes: Uint8Array, tailBytes: Uint8Array, precedingBytes: Uint8Array) {
  const unitRecs = new Map<number, DecodedStepRecord>();
  const schema = scanStepRecordsBytes(headBytes, {
    targetTypes: UNIT_RECORD_TYPES,
    captureHeaderSchema: true,
    onRecord: (rec) => { unitRecs.set(rec.expressId, rec); },
  }) ?? 'IFC4';
  if (tailBytes.byteLength > 0) scanTailUnitRecords(tailBytes, unitRecs, precedingBytes);
  return { unitRecs, schema };
}

export function resolveProjectUnitScales(unitRecs: ReadonlyMap<number, DecodedStepRecord>) {
  // Prefer the IFCUNITASSIGNMENT explicitly referenced by IfcProject.UnitsInContext (arg[8]).
  let projectAssignId: number | null = null;
  for (const rec of unitRecs.values()) {
    if (rec.upperType === 'IFCPROJECT') {
      projectAssignId = parseExplicitUnitRef(splitStepArgs(rec.body)[8]).refId;
      if (projectAssignId !== null) break;
    }
  }

  const assignedIds = new Set<number>();
  let projectAssignMissing = false;
  if (projectAssignId !== null) {
    const assignRec = unitRecs.get(projectAssignId);
    if (assignRec?.upperType === 'IFCUNITASSIGNMENT') {
      for (const id of parseRefList(splitStepArgs(assignRec.body)[0])) assignedIds.add(id);
    } else {
      projectAssignMissing = true;
    }
  } else {
    for (const rec of unitRecs.values()) {
      if (rec.upperType === 'IFCUNITASSIGNMENT') {
        for (const id of parseRefList(splitStepArgs(rec.body)[0])) assignedIds.add(id);
      }
    }
  }
  const isAssigned = (id: number) => !projectAssignMissing && (assignedIds.size === 0 || assignedIds.has(id));

  let lengthScale: number | null = null;
  let angleScale: number | null = null;

  for (const rec of unitRecs.values()) {
    if (!isAssigned(rec.expressId)) continue;
    if (rec.upperType === 'IFCSIUNIT') {
      const args = splitStepArgs(rec.body);
      const kind = stripEnumDots(args[1]);
      const unitName = stripEnumDots(args[3]);
      const resolved = resolveExplicitUnit(rec.expressId, unitRecs);
      if (!resolved || resolved.siScale === undefined) continue;
      if (kind === 'LENGTHUNIT' && unitName === 'METRE' && lengthScale === null) lengthScale = resolved.siScale;
      else if (kind === 'PLANEANGLEUNIT' && unitName === 'RADIAN' && angleScale === null) angleScale = resolved.siScale;
    } else if (rec.upperType === 'IFCCONVERSIONBASEDUNIT' || rec.upperType === 'IFCCONVERSIONBASEDUNITWITHOFFSET') {
      const args = splitStepArgs(rec.body);
      const kind = stripEnumDots(args[1]);
      const name = args[2] ? unescapeStepString(args[2]).trim().toUpperCase() : '';
      let scale = resolveExplicitUnit(rec.expressId, unitRecs)?.siScale ?? null;
      if (scale === null) {
        if (name === 'FOOT') scale = 0.3048;
        else if (name === 'US SURVEY FOOT') scale = 1200 / 3937;
        else if (name === 'INCH') scale = 0.0254;
        else if (name === 'YARD') scale = 0.9144;
        else if (name === 'DEGREE') scale = Math.PI / 180;
      }
      if (scale !== null) {
        if (kind === 'LENGTHUNIT' && lengthScale === null) lengthScale = scale;
        else if (kind === 'PLANEANGLEUNIT' && angleScale === null) angleScale = scale;
      }
    }
  }

  return {
    lengthScale: lengthScale ?? 1.0,
    planeAngleToRadians: angleScale ?? (Math.PI / 180),
  };
}
