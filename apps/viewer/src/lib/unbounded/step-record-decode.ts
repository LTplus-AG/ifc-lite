/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Pure-JS on-demand STEP record decoder for `?perf.unbounded=1`.
 *
 * Operates directly on small bounded byte slices read from the OS `File` at
 * arbitrary 64-bit offsets (>4.5 GB / >50 GB) — zero 32-bit `CompactEntityIndex`
 * assumptions. Verifies the `#expressId=` prefix on every read (Opus #11) and
 * decodes entity attributes, `IfcPropertySet`, `IfcElementQuantity`,
 * `IfcPropertySetDefinitionSet`, `IfcTypeObject.HasPropertySets`, and project
 * length/angle units.
 */

export interface DecodedStepRecord {
  expressId: number;
  upperType: string;
  body: string;
  localOffset: number;
}

export interface DecodedProperty {
  name: string;
  value: string | number | boolean | null;
  dataType?: string;
}

export interface DecodedPropertySet {
  name: string;
  properties: DecodedProperty[];
}

export interface DecodedQuantity {
  name: string;
  value: number;
  type: number;
}

export interface DecodedQuantitySet {
  name: string;
  quantities: DecodedQuantity[];
}

const DECODER = new TextDecoder('latin1');

/** Decode STEP escaped string (`''` -> `'`, `\X2\....\X0\`). */
export function unescapeStepString(raw: string): string {
  let s = raw.trim();
  if (s.length >= 2 && s.startsWith("'") && s.endsWith("'")) s = s.slice(1, -1);
  if (!s.includes("'") && !s.includes('\\')) return s;
  s = s.replace(/''/g, "'");
  if (s.includes('\\X2\\')) {
    s = s.replace(/\\X2\\([0-9A-Fa-f]+)\\X0\\/g, (_, hex: string) => {
      let out = '';
      for (let i = 0; i + 4 <= hex.length; i += 4) out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
      return out;
    });
  }
  return s;
}

/** Find and verify `#expressId = TYPE(...);` inside a raw block byte slice. */
export function findStepRecordInBlock(blockBytes: Uint8Array, targetId: number): DecodedStepRecord | null {
  const text = DECODER.decode(blockBytes);
  const needle = `#${targetId >>> 0}`;
  let idx = text.indexOf(needle);
  while (idx !== -1) {
    // Reject `#1234` when looking for `#123`, and reject inline references inside `(...)`.
    const after = text.charCodeAt(idx + needle.length);
    const before = idx > 0 ? text.charCodeAt(idx - 1) : 10;
    const validBefore = before === 10 || before === 13 || before === 32 || before === 9 || before === 59;
    if (validBefore && (after === 61 /* = */ || after === 32 || after === 9 || after === 47)) {
      let p = idx + needle.length;
      while (p < text.length && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) p++;
      if (text.charCodeAt(p) === 61 /* = */) {
        p++;
        while (p < text.length && (text.charCodeAt(p) === 32 || text.charCodeAt(p) === 9)) p++;
        const typeStart = p;
        while (p < text.length && /[A-Za-z0-9_]/.test(text[p]!)) p++;
        const upperType = text.slice(typeStart, p).toUpperCase();
        const openParen = text.indexOf('(', p);
        if (openParen !== -1) {
          const endSemi = findRecordTerminator(text, openParen);
          if (endSemi !== -1) {
            return { expressId: targetId >>> 0, upperType, body: text.slice(openParen, endSemi), localOffset: idx };
          }
        }
      }
    }
    idx = text.indexOf(needle, idx + 1);
  }
  return null;
}

function findRecordTerminator(text: string, start: number): number {
  let inQuote = false, inComment = false;
  for (let i = start; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    if (inComment) {
      if (ch === 42 && text.charCodeAt(i + 1) === 47) { inComment = false; i++; }
      continue;
    }
    if (inQuote) {
      if (ch === 39) {
        if (text.charCodeAt(i + 1) === 39) { i++; continue; }
        inQuote = false;
      }
      continue;
    }
    if (ch === 47 && text.charCodeAt(i + 1) === 42) { inComment = true; i++; continue; }
    if (ch === 39) { inQuote = true; continue; }
    if (ch === 59 /* ; */) return i;
  }
  return -1;
}

/** Split top-level STEP arguments of `(a0, a1, ...)`. */
export function splitStepArgs(body: string): string[] {
  const open = body.indexOf('(');
  if (open === -1) return [];
  const args: string[] = [];
  let depth = 0, inQuote = false, inComment = false, segStart = open + 1;
  for (let i = open + 1; i < body.length; i++) {
    const ch = body.charCodeAt(i);
    if (inComment) {
      if (ch === 42 && body.charCodeAt(i + 1) === 47) { inComment = false; i++; }
      continue;
    }
    if (inQuote) {
      if (ch === 39) { if (body.charCodeAt(i + 1) === 39) { i++; continue; } inQuote = false; }
      continue;
    }
    if (ch === 47 && body.charCodeAt(i + 1) === 42) { inComment = true; i++; continue; }
    if (ch === 39) { inQuote = true; continue; }
    if (ch === 40) depth++;
    else if (ch === 41) {
      if (depth === 0) { args.push(body.slice(segStart, i).trim()); return args; }
      depth--;
    } else if (ch === 44 && depth === 0) {
      args.push(body.slice(segStart, i).trim());
      segStart = i + 1;
    }
  }
  return args;
}

export function parseRefList(token: string | undefined): number[] {
  if (!token || token === '$' || token === '*') return [];
  const out: number[] = [];
  const re = /#(\d+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(token)) !== null) {
    const v = Number(m[1]);
    if (Number.isInteger(v) && v > 0 && v <= 0xffffffff) out.push(v >>> 0);
  }
  return out;
}

export function parseStepTypedValue(raw: string | undefined): { value: string | number | boolean | null; dataType?: string } {
  if (!raw) return { value: null };
  const s = raw.trim();
  if (s === '$' || s === '*') return { value: null };
  const typed = /^([A-Za-z0-9_]+)\((.*)\)$/.exec(s);
  const dataType = typed?.[1];
  const inner = (typed ? typed[2]! : s).trim();
  if (inner === '$' || inner === '*') return { value: null, dataType };
  if (inner.startsWith("'") && inner.endsWith("'")) return { value: unescapeStepString(inner), dataType };
  if (inner === '.T.' || inner === '.TRUE.') return { value: true, dataType };
  if (inner === '.F.' || inner === '.FALSE.') return { value: false, dataType };
  if (inner === '.U.' || inner === '.UNKNOWN.') return { value: null, dataType };
  if (inner.startsWith('.') && inner.endsWith('.')) return { value: inner.slice(1, -1), dataType };
  const num = Number(inner);
  if (Number.isFinite(num) && inner.length > 0) return { value: num, dataType };
  return { value: inner, dataType };
}

export function decodePropertyRecord(rec: DecodedStepRecord): DecodedProperty | null {
  const args = splitStepArgs(rec.body);
  const name = args[0] && args[0] !== '$' ? unescapeStepString(args[0]) : '';
  if (!name) return null;
  if (rec.upperType === 'IFCPROPERTYSINGLEVALUE') {
    const parsed = parseStepTypedValue(args[2]);
    return { name, value: parsed.value, ...(parsed.dataType ? { dataType: parsed.dataType } : {}) };
  }
  if (rec.upperType === 'IFCPROPERTYENUMERATEDVALUE') {
    const vals = (args[2] ?? '').replace(/^\(|\)$/g, '').split(',').map((t) => parseStepTypedValue(t).value).filter((v) => v !== null);
    return { name, value: vals.length === 1 ? vals[0]! : vals.join(', ') };
  }
  if (rec.upperType === 'IFCPROPERTYBOUNDEDVALUE') {
    const hi = parseStepTypedValue(args[2]).value;
    const lo = parseStepTypedValue(args[3]).value;
    return { name, value: `${lo ?? ''}..${hi ?? ''}` };
  }
  if (rec.upperType === 'IFCPROPERTYLISTVALUE') {
    const vals = (args[2] ?? '').replace(/^\(|\)$/g, '').split(',').map((t) => parseStepTypedValue(t).value).filter((v) => v !== null);
    return { name, value: vals.join(', ') };
  }
  return { name, value: parseStepTypedValue(args[2]).value };
}

export function decodeQuantityRecord(rec: DecodedStepRecord): DecodedQuantity | null {
  const args = splitStepArgs(rec.body);
  const name = args[0] && args[0] !== '$' ? unescapeStepString(args[0]) : '';
  const num = Number(args[3]);
  if (!name || !Number.isFinite(num)) return null;
  const typeMap: Record<string, number> = {
    IFCQUANTITYLENGTH: 0, IFCQUANTITYAREA: 1, IFCQUANTITYVOLUME: 2,
    IFCQUANTITYCOUNT: 3, IFCQUANTITYWEIGHT: 4, IFCQUANTITYTIME: 5,
  };
  return { name, value: num, type: typeMap[rec.upperType] ?? 0 };
}

/** Canonical PascalCase IFC class name helper (falls back cleanly for rare subtypes). */
const COMMON_IFC_NAMES: Record<string, string> = {
  IFCWALL: 'IfcWall', IFCWALLSTANDARDCASE: 'IfcWallStandardCase', IFCSLAB: 'IfcSlab',
  IFCBEAM: 'IfcBeam', IFCCOLUMN: 'IfcColumn', IFCDOOR: 'IfcDoor', IFCWINDOW: 'IfcWindow',
  IFCFURNITURE: 'IfcFurniture', IFCFURNISHINGELEMENT: 'IfcFurnishingElement',
  IFCBUILDINGELEMENTPROXY: 'IfcBuildingElementProxy', IFCMEMBER: 'IfcMember', IFCPLATE: 'IfcPlate',
  IFCROOF: 'IfcRoof', IFCSTAIR: 'IfcStair', IFCSTAIRFLIGHT: 'IfcStairFlight',
  IFCRAILING: 'IfcRailing', IFCCOVERING: 'IfcCovering', IFCCURTAINWALL: 'IfcCurtainWall',
  IFCFOOTING: 'IfcFooting', IFCPILE: 'IfcPile', IFCRAMP: 'IfcRamp', IFCSPACE: 'IfcSpace',
  IFCBUILDINGSTOREY: 'IfcBuildingStorey', IFCBUILDING: 'IfcBuilding', IFCSITE: 'IfcSite',
  IFCPROJECT: 'IfcProject', IFCOPENINGELEMENT: 'IfcOpeningElement',
  IFCPROPERTYSET: 'IfcPropertySet', IFCELEMENTQUANTITY: 'IfcElementQuantity',
};

export function toIfcPascalType(upper: string): string {
  return COMMON_IFC_NAMES[upper] ?? (upper.startsWith('IFC') ? `Ifc${upper.slice(3, 4)}${upper.slice(4).toLowerCase()}` : upper);
}

/** Fast unit-scale detection from head+tail STEP slices (handles Revit head & IfcOpenShell tail). */
export function detectUnitsFromHeadTail(headBytes: Uint8Array, tailBytes: Uint8Array): {
  lengthScale: number;
  planeAngleToRadians: number;
  schema: string;
} {
  const headText = DECODER.decode(headBytes);
  const schemaMatch = /FILE_SCHEMA\s*\(\s*\(\s*'([^']+)'/i.exec(headText);
  const schema = schemaMatch?.[1] ?? 'IFC4';

  const checkUnits = (text: string): { lengthScale: number | null; angleScale: number | null } => {
    let lengthScale: number | null = null;
    let angleScale: number | null = null;
    const assignedIds = new Set<number>();
    const assignMatch = /IFCUNITASSIGNMENT\s*\(\s*\(([^)]+)\)\s*\)/i.exec(text);
    if (assignMatch?.[1]) {
      for (const id of parseRefList(`(${assignMatch[1]})`)) assignedIds.add(id);
    }
    const isAssigned = (id: number) => assignedIds.size === 0 || assignedIds.has(id);
    const siRe = /#(\d+)\s*=\s*IFCSIUNIT\s*\(\s*\*\s*,\s*\.([A-Z]+)\.\s*,\s*(?:\.([A-Z]+)\.|\$)\s*,\s*\.([A-Z]+)\.\s*\)/gi;
    let m: RegExpExecArray | null;
    while ((m = siRe.exec(text)) !== null) {
      const uid = Number.parseInt(m[1]!, 10);
      if (!isAssigned(uid)) continue;
      const kind = m[2]!.toUpperCase(), prefix = m[3]?.toUpperCase() ?? '', unit = m[4]!.toUpperCase();
      if (kind === 'LENGTHUNIT' && unit === 'METRE' && lengthScale === null) {
        const pMap: Record<string, number> = {
          '': 1, MILLI: 0.001, CENTI: 0.01, DECI: 0.1, MICRO: 1e-6, KILO: 1000,
        };
        if (prefix in pMap) lengthScale = pMap[prefix]!;
      } else if (kind === 'PLANEANGLEUNIT' && unit === 'RADIAN' && angleScale === null) {
        angleScale = 1.0;
      }
    }
    const convRe = /#(\d+)\s*=\s*IFCCONVERSIONBASEDUNIT\s*\([^;]*'(FOOT|INCH|DEGREE)'/gi;
    while ((m = convRe.exec(text)) !== null) {
      const uid = Number.parseInt(m[1]!, 10);
      if (!isAssigned(uid)) continue;
      const name = m[2]!.toUpperCase();
      if (name === 'FOOT') lengthScale = 0.3048;
      else if (name === 'INCH') lengthScale = 0.0254;
      else if (name === 'DEGREE') angleScale = Math.PI / 180;
    }
    return { lengthScale, angleScale };
  };

  const h = checkUnits(headText);
  const t = (h.lengthScale === null || h.angleScale === null) && tailBytes.byteLength > 0
    ? checkUnits(DECODER.decode(tailBytes))
    : { lengthScale: null, angleScale: null };

  return {
    lengthScale: h.lengthScale ?? t.lengthScale ?? 1.0,
    planeAngleToRadians: h.angleScale ?? t.angleScale ?? (Math.PI / 180),
    schema,
  };
}
