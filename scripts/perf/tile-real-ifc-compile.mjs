/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Compiled single-pass DATA-section template builder for `tile-real-ifc.mjs`.
 * Parses the source STEP DATA records ONCE into a Latin-1 byte slab + flat
 * typed-array token stream (`Uint8Array` ops + `Uint32Array` args) so emitting
 * 10 GB - 100 GB+ tiled fixtures runs at raw disk write speed.
 */

import { parseGuidWords } from './tile-real-ifc-schema.mjs';
import { expandProjectAggregate, forEachDataRecord, parseEntityHeader } from './tile-real-ifc-step.mjs';

export const OP_LITERAL = 0;
export const OP_REF_SHIFT = 1;
export const OP_REF_PROJECT = 2;
export const OP_GUID = 3;
export const OP_ROOT_PLACE_DOLLAR = 4;
export const OP_TILE0_ONLY = 5;
export const OP_TILE0_EXPANDED_AGG = 6;
export const OP_SAMPLE_MARK = 7;
export const OP_SAMPLE_END = 8;

const GUID_SCRATCH = new Uint32Array(4);
const ROOT_PLACE_RE = /^(\s*#\d+\s*=\s*IFCLOCALPLACEMENT\s*\(\s*)\$(?=\s*,)/i;

class GrowableTokens {
  constructor(initialCap = 65536) {
    this.cap = initialCap;
    this.len = 0;
    this.ops = new Uint8Array(initialCap);
    this.a = new Uint32Array(initialCap);
    this.b = new Uint32Array(initialCap);
  }

  push(op, a, b) {
    if (this.len >= this.cap) {
      const next = this.cap * 2;
      const ops = new Uint8Array(next);
      const na = new Uint32Array(next);
      const nb = new Uint32Array(next);
      ops.set(this.ops);
      na.set(this.a);
      nb.set(this.b);
      this.ops = ops;
      this.a = na;
      this.b = nb;
      this.cap = next;
    }
    const i = this.len++;
    this.ops[i] = op;
    this.a[i] = a;
    this.b[i] = b;
    return i;
  }

  trim() {
    return { len: this.len, ops: this.ops.subarray(0, this.len), a: this.a.subarray(0, this.len), b: this.b.subarray(0, this.len) };
  }
}

class RawSlabBuilder {
  constructor(slabSize = 8 * 1024 * 1024) {
    this.slabSize = slabSize;
    this.slabs = [];
    this.active = Buffer.allocUnsafe(slabSize);
    this.pos = 0;
    this.total = 0;
  }

  appendLatin1(str) {
    const len = str.length;
    const base = this.total;
    if (len === 0) return base;
    if (this.pos + len > this.active.length) {
      if (this.pos > 0) this.slabs.push(this.active.subarray(0, this.pos));
      this.active = Buffer.allocUnsafe(Math.max(this.slabSize, len));
      this.pos = 0;
    }
    this.active.write(str, this.pos, len, 'latin1');
    this.pos += len;
    this.total += len;
    return base;
  }

  finish() {
    if (this.pos > 0) this.slabs.push(this.active.subarray(0, this.pos));
    const out = Buffer.concat(this.slabs, this.total);
    this.slabs = [];
    return out;
  }
}

const SI_PREFIX_PER_METRE = {
  '.EXA.': 1e-18, '.PETA.': 1e-15, '.TERA.': 1e-12, '.GIGA.': 1e-9,
  '.MEGA.': 1e-6, '.KILO.': 1e-3, '.HECTO.': 1e-2, '.DECA.': 1e-1,
  '$': 1,
  '.DECI.': 1e1, '.CENTI.': 1e2, '.MILLI.': 1e3, '.MICRO.': 1e6,
  '.NANO.': 1e9, '.PICO.': 1e12, '.FEMTO.': 1e15, '.ATTO.': 1e18,
};
const CONVERSION_NAME_PER_METRE = { FOOT: 1 / 0.3048, FEET: 1 / 0.3048, INCH: 1 / 0.0254, INCHES: 1 / 0.0254 };

export function siPrefixPerMetre(prefix) { return SI_PREFIX_PER_METRE[prefix]; }

export function parseMeasureNumeric(token) {
  const m = /(?:^|\()\s*([+-]?(?:\d+\.\d*|\.\d+|\d+)(?:[eE][+-]?\d+)?)/.exec(token ?? '');
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) ? val : null;
}

export function formatStepReal(value) {
  if (value === 0) return '0.0';
  const abs = Math.abs(value);
  if (abs < 1e-4 || abs >= 1e15) return value.toExponential(6).toUpperCase();
  const rounded = +value.toFixed(6);
  const s = String(Object.is(rounded, -0) ? 0 : rounded);
  return (s.includes('.') || s.includes('e') || s.includes('E')) ? s : `${s}.0`;
}

export function resolveProjectUnitsPerMetre({
  unitsInContextId, unitAssignments, siLengthUnits, unknownSiPrefixes, conversionLengthUnits, measureWithUnits,
}) {
  const resolveUnit = (uid, visiting) => {
    if (siLengthUnits.has(uid)) return siLengthUnits.get(uid);
    if (unknownSiPrefixes.has(uid)) {
      throw new Error(`Unrecognised IfcSIPrefix ${unknownSiPrefixes.get(uid)} on length unit #${uid}; pass explicit --spacing`);
    }
    const conv = conversionLengthUnits.get(uid);
    if (!conv || visiting.has(uid)) return null;
    visiting.add(uid);
    try {
      const mwu = conv.factorId !== null ? measureWithUnits.get(conv.factorId) : null;
      if (mwu && mwu.value > 0) {
        const baseUnitsPerMetre = resolveUnit(mwu.baseUnitId, visiting);
        if (baseUnitsPerMetre !== null && baseUnitsPerMetre > 0) {
          const unitsPerMetre = baseUnitsPerMetre / mwu.value;
          if (Number.isFinite(unitsPerMetre) && unitsPerMetre > 0) return unitsPerMetre;
        }
      }
      return CONVERSION_NAME_PER_METRE[conv.name] ?? null;
    } finally { visiting.delete(uid); }
  };
  if (unitsInContextId !== null && unitAssignments.has(unitsInContextId)) {
    for (const uid of unitAssignments.get(unitsInContextId)) {
      const resolved = resolveUnit(uid, new Set());
      if (resolved !== null) return resolved;
    }
  }
  const firstSi = siLengthUnits.values().next();
  if (!firstSi.done) return firstSi.value;
  if (unknownSiPrefixes.size > 0) {
    const [uid, prefix] = unknownSiPrefixes.entries().next().value;
    throw new Error(`Unrecognised IfcSIPrefix ${prefix} on length unit #${uid}; pass explicit --spacing`);
  }
  return 1;
}

export async function compileTileTemplate({ sourcePath, info, tiles, rootEntityTypes, probeMetaById }) {
  const tokens = new GrowableTokens(Math.max(65536, (info.entityCount || 16384) * 4));
  const raw = new RawSlabBuilder();
  const expandedAggs = [];
  const probeMetaList = [];
  const probeIdToIdx = new Map();
  for (const [id, meta] of probeMetaById) {
    probeIdToIdx.set(id, probeMetaList.length);
    probeMetaList.push(meta);
  }

  let tile0Lines = 0, tileNLines = 0, tile0Entities = 0, tileNEntities = 0, rootGuidSeq = 0;

  await forEachDataRecord(sourcePath, (record, rawLineCount) => {
    const hdr = parseEntityHeader(record);
    const origId = hdr ? hdr.id : -1;
    tile0Lines += rawLineCount;
    if (hdr) tile0Entities++;

    if (info.projectAggIds.has(origId)) {
      const expanded = expandProjectAggregate(record, tiles, info.stride);
      tokens.push(OP_TILE0_EXPANDED_AGG, expandedAggs.length, 0);
      expandedAggs.push(Buffer.from(`${expanded}\n`, 'latin1'));
      return;
    }
    if (origId === info.projectId) {
      const base = raw.appendLatin1(`${record}\n`);
      tokens.push(OP_TILE0_ONLY, base, base + record.length + 1);
      return;
    }

    tileNLines += rawLineCount;
    if (hdr) tileNEntities++;
    const probeIdx = probeIdToIdx.get(origId);
    if (probeIdx !== undefined) tokens.push(OP_SAMPLE_MARK, origId, probeIdx);

    const base = raw.appendLatin1(`${record}\n`);
    const defMatch = /^\s*#\d+\s*=\s*([A-Za-z0-9_]+)?/.exec(record);
    const defEnd = defMatch ? defMatch[0].indexOf('=') + 1 : 0;
    const entityType = defMatch?.[1]?.toUpperCase() ?? '';
    const mayHaveGuid = defEnd > 0 && rootEntityTypes.has(entityType);

    let rootDollarIdx = -1;
    if (hdr?.type === 'IFCLOCALPLACEMENT') {
      const rm = ROOT_PLACE_RE.exec(record);
      if (rm) rootDollarIdx = rm[1].length;
    }

    const n = record.length;
    let i = 0, litStart = 0, inQuote = false, inComment = false;
    let seenOpenParen = defEnd === 0, firstArgReady = false;
    const flushLit = (endIdx) => { if (endIdx > litStart) tokens.push(OP_LITERAL, base + litStart, base + endIdx); };

    while (i < n) {
      if (i === rootDollarIdx && !inQuote && !inComment) {
        flushLit(i);
        tokens.push(OP_ROOT_PLACE_DOLLAR, 0, 0);
        litStart = ++i;
        continue;
      }
      const ch = record.charCodeAt(i);
      if (inComment) {
        if (ch === 0x2a && i + 1 < n && record.charCodeAt(i + 1) === 0x2f) { i += 2; inComment = false; continue; }
        i++; continue;
      }
      if (inQuote) {
        if (ch === 0x27) {
          if (i + 1 < n && record.charCodeAt(i + 1) === 0x27) { i += 2; continue; }
          inQuote = false;
        }
        i++; continue;
      }
      if (ch === 0x2f && i + 1 < n && record.charCodeAt(i + 1) === 0x2a) { i += 2; inComment = true; continue; }
      if (ch === 0x27) {
        if (firstArgReady && mayHaveGuid) {
          firstArgReady = false;
          const end = record.indexOf("'", i + 1);
          if (end === i + 23 && record.charCodeAt(end + 1) !== 0x27) {
            if (parseGuidWords(record.slice(i + 1, end), GUID_SCRATCH)) {
              flushLit(i + 1);
              tokens.push(OP_GUID, rootGuidSeq++, base + i + 1);
              litStart = end;
              i = end + 1;
              continue;
            }
          }
        }
        inQuote = true; i++; continue;
      }
      if (firstArgReady && ch !== 0x20 && ch !== 0x09 && ch !== 0x0a && ch !== 0x0d) firstArgReady = false;
      if (ch === 0x28 && !seenOpenParen) { seenOpenParen = true; firstArgReady = true; i++; continue; }
      if (ch === 0x23 && i + 1 < n) {
        const next = record.charCodeAt(i + 1);
        if (next >= 0x30 && next <= 0x39) {
          let j = i + 1, num = 0;
          while (j < n) {
            const d = record.charCodeAt(j);
            if (d < 0x30 || d > 0x39) break;
            num = num * 10 + (d - 0x30);
            j++;
          }
          flushLit(i);
          tokens.push((info.projectId !== null && i >= defEnd && num === info.projectId) ? OP_REF_PROJECT : OP_REF_SHIFT, num, 0);
          i = j; litStart = j; continue;
        }
      }
      i++;
    }
    flushLit(n + 1);
    if (probeIdx !== undefined) tokens.push(OP_SAMPLE_END, 0, 0);
  });

  return { rawBytes: raw.finish(), tokens: tokens.trim(), expandedAggs, probeMetaList, tile0Lines, tileNLines, tile0Entities, tileNEntities };
}
