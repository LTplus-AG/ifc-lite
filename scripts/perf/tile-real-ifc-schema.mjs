/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * IFC schema `IfcRoot` membership loader (directly from `@ifc-lite/data`'s
 * generated EXPRESS schema tables) and compact bounded 128-bit IFC GlobalId
 * reservation table for `tile-real-ifc.mjs`.
 */

import { readFileSync } from 'node:fs';

const SCHEMA_URLS = {
  IFC2X3: new URL('../../packages/data/src/ifc-schema/generated/entities-ifc2x3.ts', import.meta.url),
  IFC4: new URL('../../packages/data/src/ifc-schema/generated/entities-ifc4.ts', import.meta.url),
  IFC4X3: new URL('../../packages/data/src/ifc-schema/generated/entities-ifc4x3.ts', import.meta.url),
};
const IFC4_CORRECTIONS_URL = new URL(
  '../../packages/data/src/ifc-schema/ifc4-express-corrections.ts',
  import.meta.url,
);

const IFC_B64 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_$';
const IFC_B64_REV = new Int8Array(128).fill(-1);
for (let i = 0; i < IFC_B64.length; i++) IFC_B64_REV[IFC_B64.charCodeAt(i)] = i;

const rootTypesCache = new Map();
let ifc4UndeclaredCache = null;

function decodeCompactSchemaTable(text) {
  const table = JSON.parse(text);
  const s = table.s;
  const shapes = table.k.map((keys) => keys.map((i) => s[i]));
  const decode = (x) => {
    if (typeof x === 'number') {
      if (x >= 0) return s[x];
      return x === -1 ? true : x === -2 ? false : x === -3 ? undefined : null;
    }
    const tag = x[0];
    if (tag === -1) return x[1];
    if (tag === 0) {
      const out = new Array(x.length - 1);
      for (let i = 1; i < x.length; i++) out[i - 1] = decode(x[i]);
      return out;
    }
    const keys = shapes[tag - 1];
    const out = {};
    for (let i = 0; i < keys.length; i++) out[keys[i]] = decode(x[i + 1]);
    return out;
  };
  return decode(table.v);
}

function getIfc4Undeclared() {
  if (ifc4UndeclaredCache !== null) return ifc4UndeclaredCache;
  const src = readFileSync(IFC4_CORRECTIONS_URL, 'utf8');
  const setMatch = /IFC4_UNDECLARED_ENTITIES[\s\S]*?new Set\(\[([\s\S]*?)\]\)/.exec(src);
  const dropped = new Set();
  if (setMatch) {
    for (const m of setMatch[1].matchAll(/'([A-Za-z0-9_]+)'/g)) dropped.add(m[1].toUpperCase());
  }
  ifc4UndeclaredCache = dropped;
  return dropped;
}

function loadIfcRootTypesForFamily(family) {
  const cached = rootTypesCache.get(family);
  if (cached) return cached;
  const src = readFileSync(SCHEMA_URLS[family], 'utf8');
  const match = /const ENCODED_ENTITIES_[A-Z0-9_]+\s*=\s*("(?:\\.|[^"\\])*")/.exec(src);
  if (!match) throw new Error(`Could not decode IFC schema table for ${family}`);
  const rows = decodeCompactSchemaTable(JSON.parse(match[1]));
  const dropped = family === 'IFC4' ? getIfc4Undeclared() : null;
  const parentByUpper = new Map();
  for (const row of rows) {
    const upper = row.name.toUpperCase();
    if (dropped?.has(upper)) continue;
    parentByUpper.set(upper, row.parent ? row.parent.toUpperCase() : null);
  }
  const roots = new Set();
  for (const upper of parentByUpper.keys()) {
    let cur = upper;
    let guard = 0;
    while (cur && guard++ < 64) {
      if (cur === 'IFCROOT') { roots.add(upper); break; }
      cur = parentByUpper.get(cur) ?? null;
    }
  }
  rootTypesCache.set(family, roots);
  return roots;
}

function mapSchemaTokenToFamily(token) {
  const u = (token ?? '').trim().toUpperCase();
  if (u.startsWith('IFC2X')) return 'IFC2X3';
  if (u.startsWith('IFC4X')) return 'IFC4X3';
  if (u.startsWith('IFC4')) return 'IFC4';
  return null;
}

/**
 * Return the uppercase `IfcRoot` subtype set for the schema identifier(s)
 * declared in `FILE_SCHEMA`. Falls back to the union of IFC2X3/IFC4/IFC4X3
 * `IfcRoot` sets when `FILE_SCHEMA` is absent or unrecognized.
 */
export function getIfcRootTypes(schemaTokens) {
  const families = new Set();
  if (Array.isArray(schemaTokens)) {
    for (const tok of schemaTokens) {
      const fam = mapSchemaTokenToFamily(tok);
      if (fam) families.add(fam);
    }
  }
  if (families.size === 1) {
    return loadIfcRootTypesForFamily(families.values().next().value);
  }
  const targets = families.size > 0 ? [...families] : ['IFC2X3', 'IFC4', 'IFC4X3'];
  const cacheKey = `UNION:${targets.sort().join('+')}`;
  const cached = rootTypesCache.get(cacheKey);
  if (cached) return cached;
  const union = new Set();
  for (const fam of targets) {
    for (const name of loadIfcRootTypesForFamily(fam)) union.add(name);
  }
  rootTypesCache.set(cacheKey, union);
  return union;
}

/** Parse a valid 22-char IFC Base64 GlobalId into 4 unsigned 32-bit words (128 bits lossless). */
export function parseGuidWords(str, out) {
  if (typeof str !== 'string' || str.length !== 22) return false;
  const c0 = str.charCodeAt(0);
  if (c0 >= 128) return false;
  const d0 = IFC_B64_REV[c0];
  if (d0 < 0 || d0 > 3) return false;
  let w0 = 0, w1 = 0, w2 = 0, w3 = d0;
  for (let k = 1; k < 22; k++) {
    const code = str.charCodeAt(k);
    if (code >= 128) return false;
    const d = IFC_B64_REV[code];
    if (d < 0) return false;
    w0 = ((w0 << 6) | (w1 >>> 26)) >>> 0;
    w1 = ((w1 << 6) | (w2 >>> 26)) >>> 0;
    w2 = ((w2 << 6) | (w3 >>> 26)) >>> 0;
    w3 = ((w3 << 6) | d) >>> 0;
  }
  out[0] = w0;
  out[1] = w1;
  out[2] = w2;
  out[3] = w3;
  return true;
}

function hashGuidWords(w0, w1, w2, w3) {
  let h = (Math.imul(w0 ^ w2, 0x9e3779b1) ^ Math.imul(w1 ^ w3, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d) >>> 0;
  return (h ^ (h >>> 15)) >>> 0;
}

/** The GlobalId table's hard ceiling (16 B/slot, so 16 GiB): only ever grown as far as a run needs. */
export const MAX_GUID_SLOTS = 1 << 30;

/**
 * Size the GlobalId table for the whole run before writing anything. Tile 0 keeps the source GlobalIds pass 1
 * reserved; every other tile adds one GlobalId per root record carrying one (a GlobalId the source repeats takes a
 * slot per record). The table grows at 70% load, so a run that cannot fit fails here rather than gigabytes into the
 * output. An explicit cap must hold the run; otherwise the cap is what the run needs.
 */
export function sizeGuidTable(guidTable, guidRecords, tiles, explicitMaxSlots) {
  const needed = guidTable.count + guidRecords * (tiles - 1);
  let slots = 1024;
  while ((needed + 1) * 10 >= slots * 7) slots *= 2;
  if (slots > MAX_GUID_SLOTS || (explicitMaxSlots !== null && slots > explicitMaxSlots)) {
    throw new Error(
      `IfcRoot GlobalId table needs ${slots} slots for ${guidRecords} root records x ${tiles} tiles`
        + (explicitMaxSlots !== null ? ` (cap ${explicitMaxSlots}); raise --max-guid-slots` : ''),
    );
  }
  guidTable.maxSlots = slots;
}

/**
 * Compact open-addressed 128-bit GlobalId reservation table backed by a flat
 * `Uint32Array` (16 bytes/slot, zero JS string retention), capped at `maxSlots`
 * (default 1 << 22 = 4,194,304 slots = 64 MiB, ~2.9M unique IfcRoot GlobalIds).
 */
export class GuidTable {
  constructor(initialSlots = 1024, maxSlots = 1 << 22) {
    if (!Number.isInteger(initialSlots) || initialSlots < 1 || initialSlots > (1 << 30) || (initialSlots & (initialSlots - 1)) !== 0) {
      throw new Error(`initialSlots must be a positive power of 2 <= 2^30, got ${initialSlots}`);
    }
    if (!Number.isInteger(maxSlots) || maxSlots < initialSlots || maxSlots > (1 << 30) || (maxSlots & (maxSlots - 1)) !== 0) {
      throw new Error(`maxSlots must be a power of 2 in [initialSlots, 2^30], got ${maxSlots}`);
    }
    this.capacity = initialSlots;
    this.maxSlots = maxSlots;
    this.count = 0;
    this.hasZero = false;
    this.slots = new Uint32Array(initialSlots * 4);
    this._tmp = new Uint32Array(4);
  }

  clone() {
    const copy = new GuidTable(this.capacity, this.maxSlots);
    copy.count = this.count;
    copy.hasZero = this.hasZero;
    copy.slots.set(this.slots);
    return copy;
  }

  _grow() {
    const nextCap = this.capacity * 2;
    if (nextCap > this.maxSlots) {
      throw new Error(
        `IfcRoot GlobalId table exceeded bounded capacity (${this.count} unique GUIDs, cap ${this.maxSlots} slots)`,
      );
    }
    const oldSlots = this.slots;
    const oldCap = this.capacity;
    const newSlots = new Uint32Array(nextCap * 4);
    const mask = nextCap - 1;
    for (let i = 0; i < oldCap; i++) {
      const off = i * 4;
      const w0 = oldSlots[off], w1 = oldSlots[off + 1], w2 = oldSlots[off + 2], w3 = oldSlots[off + 3];
      if ((w0 | w1 | w2 | w3) === 0) continue;
      let idx = hashGuidWords(w0, w1, w2, w3) & mask;
      while (true) {
        const dst = idx * 4;
        if ((newSlots[dst] | newSlots[dst + 1] | newSlots[dst + 2] | newSlots[dst + 3]) === 0) {
          newSlots[dst] = w0; newSlots[dst + 1] = w1; newSlots[dst + 2] = w2; newSlots[dst + 3] = w3;
          break;
        }
        idx = (idx + 1) & mask;
      }
    }
    this.slots = newSlots;
    this.capacity = nextCap;
  }

  /** Insert `guid` if absent. Returns `true` if newly inserted, `false` if already present or invalid. */
  add(guid) {
    if (!parseGuidWords(guid, this._tmp)) return false;
    const w0 = this._tmp[0], w1 = this._tmp[1], w2 = this._tmp[2], w3 = this._tmp[3];
    if ((w0 | w1 | w2 | w3) === 0) {
      if (this.hasZero) return false;
      this.hasZero = true;
      this.count++;
      return true;
    }
    const findOrInsert = () => {
      const mask = this.capacity - 1;
      const slots = this.slots;
      let idx = hashGuidWords(w0, w1, w2, w3) & mask;
      while (true) {
        const off = idx * 4;
        const s0 = slots[off], s1 = slots[off + 1], s2 = slots[off + 2], s3 = slots[off + 3];
        if ((s0 | s1 | s2 | s3) === 0) return off;
        if (s0 === w0 && s1 === w1 && s2 === w2 && s3 === w3) return -1;
        idx = (idx + 1) & mask;
      }
    };
    let off = findOrInsert();
    if (off === -1) return false;
    if ((this.count + 1) * 10 >= this.capacity * 7) {
      this._grow();
      off = findOrInsert();
    }
    this.slots[off] = w0;
    this.slots[off + 1] = w1;
    this.slots[off + 2] = w2;
    this.slots[off + 3] = w3;
    this.count++;
    return true;
  }

  /** Check whether `(w0, w1, w2, w3)` is already present in this table without mutating it. */
  hasWords(w0, w1, w2, w3) {
    if ((w0 | w1 | w2 | w3) === 0) return this.hasZero;
    const mask = this.capacity - 1;
    const slots = this.slots;
    let idx = hashGuidWords(w0, w1, w2, w3) & mask;
    while (true) {
      const off = idx * 4;
      const s0 = slots[off], s1 = slots[off + 1], s2 = slots[off + 2], s3 = slots[off + 3];
      if ((s0 | s1 | s2 | s3) === 0) return false;
      if (s0 === w0 && s1 === w1 && s2 === w2 && s3 === w3) return true;
      idx = (idx + 1) & mask;
    }
  }
}

/** Deterministically derive a valid 22-char IFC GlobalId from `(tile, original, attempt)`. */
export function remapGuid(orig, tile, attempt = 0) {
  if (tile === 0 || orig.length !== 22) return orig;
  let h1 = 0xcbf29ce484222325n ^ BigInt(tile * 0x9e3779b1) ^ (BigInt(attempt) * 0x9e3779b97f4a7c15n);
  let h2 = 0x84222325cbf29ce4n ^ BigInt((tile + 1) * 0x517cc1b7) ^ (BigInt(attempt) * 0xbf58476d1ce4e5b9n);
  const prime = 0x100000001b3n;
  const mask64 = 0xffffffffffffffffn;
  for (let i = 0; i < orig.length; i++) {
    const c = BigInt(orig.charCodeAt(i));
    h1 = ((h1 ^ c) * prime) & mask64;
    h2 = ((h2 ^ (c + BigInt(i * 31))) * prime) & mask64;
  }
  const bits = (h1 << 64n) | h2;
  let out = IFC_B64[Number((bits >> 126n) & 3n)];
  for (let i = 1; i < 22; i++) {
    const shift = BigInt(126 - i * 6);
    out += IFC_B64[Number((bits >> shift) & 63n)];
  }
  return out;
}

/** Allocate a deterministic 22-char GlobalId guaranteed not to collide with any reserved or emitted ID. */
export function allocateUniqueGuid(orig, tile, guidTable) {
  if (!guidTable) return remapGuid(orig, tile, 0);
  for (let attempt = 0; attempt < 1024; attempt++) {
    const cand = remapGuid(orig, tile, attempt);
    if (guidTable.add(cand)) return cand;
  }
  throw new Error(`Could not allocate a unique GlobalId for ${orig} on tile ${tile} after 1024 attempts`);
}
