/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Raw layer equality and relation pseudo-component comparison helpers.
 *
 * `computeLayerId` canonicalizes layers (sorting nodes by path, normalizing
 * strings to NFC, and stripping `ifclite::derived: true` nodes), whereas
 * `extractStackState` reads raw `data` in document order without NFC folding
 * or whole-node derived filtering. Two distinct `IfcxFile` instances with the
 * same `blake3:` id therefore only share a prefix when their raw `data`
 * arrays are structurally identical in exact order.
 */

import type { IfcxFile, IfcxNode } from '@ifc-lite/ifcx';
import type { ComponentAttributes, ComponentKey } from './types.js';

const MAX_COMPARE_DEPTH = 512;

function rawValueEqual(a: unknown, b: unknown, depth: number): boolean {
  if (Object.is(a, b)) return true;
  if (depth > MAX_COMPARE_DEPTH) return false;
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!rawValueEqual(a[i], b[i], depth + 1)) return false;
    }
    return true;
  }
  if (Array.isArray(b)) return false;
  return rawRecordEqual(a as Record<string, unknown>, b as Record<string, unknown>, depth + 1);
}

function rawRecordEqual(
  a: Record<string, unknown> | null | undefined,
  b: Record<string, unknown> | null | undefined,
  depth: number
): boolean {
  if (a === b) return true;
  if (!a && !b) return true;
  if (!a || !b || depth > MAX_COMPARE_DEPTH) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (let i = 0; i < aKeys.length; i++) {
    const k = aKeys[i];
    if (k !== bKeys[i]) return false;
    if (!rawValueEqual(a[k], b[k], depth + 1)) return false;
  }
  return true;
}

/**
 * Exact raw equality of two `IfcxNode[]` arrays: same length, same node order,
 * same raw UTF-16 paths/keys (no NFC normalization), and identical raw
 * `children`, `inherits`, and `attributes` (including any derived markers).
 */
export function layerDataEqual(a: readonly IfcxNode[], b: readonly IfcxNode[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const an = a[i];
    const bn = b[i];
    if (an === bn) continue;
    if (an.path !== bn.path) return false;
    if (!rawRecordEqual(an.children, bn.children, 0)) return false;
    if (!rawRecordEqual(an.inherits, bn.inherits, 0)) return false;
    if (!rawRecordEqual(an.attributes, bn.attributes, 0)) return false;
  }
  return true;
}

/**
 * True when two layers produce identical raw fold behaviour: same object
 * reference, or matching `blake3:` content address verified to have identical
 * raw `data` order and strings (one pass, no hashing).
 */
export function layersEqual(a: IfcxFile, b: IfcxFile): boolean {
  if (a === b) return true;
  const id = a.header.id;
  if (!id.startsWith('blake3:') || b.header.id !== id) return false;
  return layerDataEqual(a.data, b.data);
}

export function commonPrefixLength(a: readonly IfcxFile[], b: readonly IfcxFile[]): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  while (i < n && layersEqual(a[i], b[i])) i++;
  return i;
}

export function commonPrefixLength3(
  a: readonly IfcxFile[],
  b: readonly IfcxFile[],
  c: readonly IfcxFile[]
): number {
  const n = Math.min(a.length, b.length, c.length);
  let i = 0;
  while (i < n && layersEqual(a[i], b[i]) && layersEqual(a[i], c[i])) i++;
  return i;
}

function isPlainAscii(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) > 0x7f) return false;
  }
  return true;
}

/**
 * Fast exact equality for `child:*` / `inherit:*` pseudo-components when both
 * sides carry valid string targets. Returns `true` on `===`, `false` only when
 * both targets are distinct plain-ASCII strings (non-ASCII strings such as
 * NFC/NFD variants defer via `undefined` to canonical comparison), and
 * `undefined` for non-string values.
 */
export function compareRelationPseudo(
  key: ComponentKey,
  x: ComponentAttributes | undefined,
  y: ComponentAttributes | undefined
): boolean | undefined {
  if (x === undefined || y === undefined) return undefined;
  let a: unknown;
  let b: unknown;
  if (key.startsWith('child:')) {
    a = x.child;
    b = y.child;
  } else if (key.startsWith('inherit:')) {
    a = x.inherit;
    b = y.inherit;
  } else {
    return undefined;
  }
  if (typeof a !== 'string' || typeof b !== 'string') return undefined;
  if (a === b) return true;
  if (isPlainAscii(a) && isPlainAscii(b)) return false;
  return undefined;
}

/**
 * Shallow-clone each component record when building an entity-level conflict
 * snapshot so `conflict.base`, `conflict.ours`, and `conflict.theirs` never
 * alias the same inner component objects across sides.
 */
export function cloneComponentMap(
  components: ReadonlyMap<ComponentKey, ComponentAttributes>
): Record<string, ComponentAttributes> {
  const out: Record<string, ComponentAttributes> = {};
  for (const [key, attrs] of components) {
    out[key] = { ...attrs };
  }
  return out;
}
