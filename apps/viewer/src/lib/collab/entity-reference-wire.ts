/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcAttributeValue } from '@ifc-lite/data';
import { isInstantiable, type IfcDataStore } from '@ifc-lite/parser';
import { entityForPath, pathForEntity } from './entity-paths';
import { attributeNamesForStore, referenceAttributeSlotsForStore, referenceOnlyAttributeSlotsForStore } from './schema-attribute-names';

const PATH_KEY = 'ifc-lite::entityPath';
const STEP_REFERENCE = /^#([1-9]\d*)$/;
const MAX_VALUE_NODES = 10_000;
const MAX_VALUE_DEPTH = 256;

export interface ReferenceTraversalBudget { remainingNodes: number }

function scalarTypedMarker(value: object): boolean {
  if (Array.isArray(value)) return false;
  const typed = (value as { typed?: unknown }).typed;
  if (!typed || typeof typed !== 'object' || Array.isArray(typed)) return false;
  const marker = typed as Record<string, unknown>;
  return typeof marker.type === 'string' && 'value' in marker && !isInstantiable(marker.type);
}

function assertValueBudget(nodes: number, depth: number, budget?: ReferenceTraversalBudget): void {
  if (nodes > MAX_VALUE_NODES) {
    throw new Error(`collaboration attribute value exceeds ${MAX_VALUE_NODES} nodes`);
  }
  if (depth > MAX_VALUE_DEPTH) {
    throw new Error(`collaboration attribute value exceeds depth ${MAX_VALUE_DEPTH}`);
  }
  if (budget && --budget.remainingNodes < 0) {
    throw new Error('collaboration source reference graph exceeds its traversal work budget');
  }
}

function assertChildBudget(
  childCount: number,
  pendingCount: number,
  nodes: number,
  depth: number,
  budget?: ReferenceTraversalBudget,
): void {
  if (childCount === 0) return;
  if (depth + 1 > MAX_VALUE_DEPTH) {
    throw new Error(`collaboration attribute value exceeds depth ${MAX_VALUE_DEPTH}`);
  }
  const needed = childCount + pendingCount;
  if (needed > MAX_VALUE_NODES - nodes) {
    throw new Error(`collaboration attribute value exceeds ${MAX_VALUE_NODES} nodes`);
  }
  if (budget && needed > budget.remainingNodes) {
    throw new Error('collaboration source reference graph exceeds its traversal work budget');
  }
}

const STEP_REAL_ATTRIBUTES: Readonly<Record<string, ReadonlySet<string>>> = {
  IFCBUILDINGSTOREY: new Set(['Elevation']),
};

/** Unwrap `@ifc-lite/mutations`'s `{ real: number }` STEP-formatting wrapper on known real-typed IFC attributes. */
export function normalizeStepRealAttribute(entityType: string, attrName: string, value: unknown): unknown {
  const plainName = attrName.startsWith('bsi::ifc::prop::')
    ? attrName.slice('bsi::ifc::prop::'.length)
    : attrName;
  if (!STEP_REAL_ATTRIBUTES[entityType.toUpperCase()]?.has(plainName)) return value;
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && keys[0] === 'real' && typeof record.real === 'number' && Number.isFinite(record.real)) {
      return record.real;
    }
  }
  return value;
}

export function referencedExpressIds(
  value: unknown, allowReferences: boolean, ids = new Set<number>(), budget?: ReferenceTraversalBudget,
): Set<number> {
  if (!allowReferences) return ids;
  const pending: Array<{ value: unknown; depth: number }> = [{ value, depth: 0 }];
  const visited = new Set<object>();
  let nodes = 0;
  while (pending.length > 0) {
    const { value: item, depth } = pending.pop()!;
    assertValueBudget(++nodes, depth, budget);
    if (typeof item === 'string') {
      const match = STEP_REFERENCE.exec(item);
      if (match) ids.add(Number(match[1]));
    } else if (item && typeof item === 'object' && !visited.has(item)) {
      visited.add(item);
      if (scalarTypedMarker(item)) continue;
      if (Array.isArray(item)) {
        assertChildBudget(item.length, pending.length, nodes, depth, budget);
        for (let index = item.length - 1; index >= 0; index -= 1) {
          pending.push({ value: item[index], depth: depth + 1 });
        }
      } else {
        const values = Object.values(item);
        assertChildBudget(values.length, pending.length, nodes, depth, budget);
        for (let index = values.length - 1; index >= 0; index -= 1) {
          pending.push({ value: values[index], depth: depth + 1 });
        }
      }
    }
  }
  return ids;
}

/** A value of a file record as an edit writes it: the parser reads a reference as its bare number, `20` for `#20`. A
 * number of its own is typed where references are allowed too, and stays: `['IFCMONETARYMEASURE', 5]`. Bounded and
 * iterative so malformed deep source lists fail explicitly before any shell is published. */
export function withStepReferences(
  value: unknown,
  mayRefer: boolean,
  budget?: ReferenceTraversalBudget,
): unknown {
  if (!mayRefer) return value;
  let normalized: unknown;
  const pending: TransformFrame[] = [{ value, depth: 0, assign: next => { normalized = next; } }];
  let nodes = 0;
  while (pending.length > 0) {
    const frame = pending.pop()!;
    assertValueBudget(++nodes, frame.depth, budget);
    const item = frame.value;
    if (typeof item === 'number' && Number.isInteger(item) && item > 0) {
      frame.assign(`#${item}`);
    } else if (Array.isArray(item)) {
      if (item.length === 0) {
        frame.assign([]);
      } else {
        assertChildBudget(item.length, pending.length, nodes, frame.depth, budget);
        if (typeof item[0] === 'string' && /^IFC/i.test(item[0])) {
          frame.assign(item);
        } else {
          const output = new Array<unknown>(item.length);
          frame.assign(output);
          for (let index = item.length - 1; index >= 0; index -= 1) {
            pending.push({ value: item[index], depth: frame.depth + 1, assign: next => { output[index] = next; } });
          }
        }
      }
    } else {
      frame.assign(item);
    }
  }
  return normalized;
}

interface TransformFrame {
  value: unknown;
  depth: number;
  assign(value: unknown): void;
}

function setOwn(target: Record<string, unknown>, key: string, value: unknown): void {
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });
}

/** Replace sender-local STEP references with stable room paths. */
export function encodeRoomAttributeValue(
  store: IfcDataStore,
  value: unknown,
  allowReferences: boolean,
  resolvePath: (expressId: number) => string | null = expressId => pathForEntity(store, expressId),
  budget?: ReferenceTraversalBudget,
): unknown {
  if (!allowReferences) return value;
  let encoded: unknown;
  const pending: TransformFrame[] = [{ value, depth: 0, assign: next => { encoded = next; } }];
  let nodes = 0;
  while (pending.length > 0) {
    const frame = pending.pop()!;
    assertValueBudget(++nodes, frame.depth, budget);
    const item = frame.value;
    if (typeof item === 'string') {
      const match = STEP_REFERENCE.exec(item);
      const path = match ? resolvePath(Number(match[1])) : null;
      frame.assign(path ? { [PATH_KEY]: path } : item);
    } else if (Array.isArray(item)) {
      assertChildBudget(item.length, pending.length, nodes, frame.depth, budget);
      const output = new Array<unknown>(item.length);
      frame.assign(output);
      for (let index = item.length - 1; index >= 0; index -= 1) {
        pending.push({ value: item[index], depth: frame.depth + 1, assign: next => { output[index] = next; } });
      }
    } else if (item && typeof item === 'object' && !scalarTypedMarker(item)) {
      const entries = Object.entries(item);
      assertChildBudget(entries.length, pending.length, nodes, frame.depth, budget);
      const output: Record<string, unknown> = {};
      frame.assign(output);
      for (let index = entries.length - 1; index >= 0; index -= 1) {
        const [key, child] = entries[index];
        pending.push({ value: child, depth: frame.depth + 1, assign: next => setOwn(output, key, next) });
      }
    } else {
      frame.assign(item);
    }
  }
  return encoded;
}

/** The places of all elements that a room value refers to. */
export function referencedRoomPaths(value: unknown, paths = new Set<string>()): Set<string> {
  const pending = [value];
  for (let nodes = 0; pending.length > 0; nodes++) {
    assertValueBudget(nodes, 0);
    const item = pending.pop();
    if (!item || typeof item !== 'object') continue;
    const path = (item as Record<string, unknown>)[PATH_KEY];
    if (typeof path === 'string') paths.add(path);
    else for (const child of Object.values(item)) if (child && typeof child === 'object') pending.push(child);
  }
  return paths;
}

/** Encode a named/positional outbound edit using the entity's schema slot metadata. */
export function encodeRoomAttributeEdit(
  store: IfcDataStore,
  entityId: number,
  attrName: string,
  value: unknown,
): unknown {
  const plainName = attrName.startsWith('bsi::ifc::prop::')
    ? attrName.slice('bsi::ifc::prop::'.length)
    : attrName;
  const sourceType = store.entities.getTypeName(entityId);
  const entityType = sourceType && sourceType !== 'Unknown'
    ? sourceType
    : store.getEntity?.(entityId)?.type ?? sourceType;
  const index = attributeNamesForStore(store, entityType).indexOf(plainName);
  const allowsReferences = index >= 0
    ? referenceAttributeSlotsForStore(store, entityType)[index] ?? false
    : false;
  return encodeRoomAttributeValue(store, normalizeStepRealAttribute(entityType, plainName, value), allowsReferences);
}

/** Resolve stable room paths into this recipient's local STEP ID space. */
export function decodeRoomAttributeValue(store: IfcDataStore, value: unknown, resolveId = (path: string) => entityForPath(store, path)):
  { ok: true; value: unknown } | { ok: false; reason: string } {
  let decoded: unknown;
  const pending: TransformFrame[] = [{ value, depth: 0, assign: next => { decoded = next; } }];
  let nodes = 0;
  try {
    while (pending.length > 0) {
      const frame = pending.pop()!;
      assertValueBudget(++nodes, frame.depth);
      const item = frame.value;
      if (Array.isArray(item)) {
        assertChildBudget(item.length, pending.length, nodes, frame.depth);
        const output = new Array<unknown>(item.length);
        frame.assign(output);
        for (let index = item.length - 1; index >= 0; index -= 1) {
          pending.push({ value: item[index], depth: frame.depth + 1, assign: next => { output[index] = next; } });
        }
      } else if (item && typeof item === 'object' && Object.keys(item).length === 1 && PATH_KEY in item) {
        const path = (item as Record<string, unknown>)[PATH_KEY];
        if (typeof path !== 'string') return { ok: false, reason: 'invalid room reference' };
        const id = resolveId(path);
        if (id === null) return { ok: false, reason: `unresolved room reference: ${path}` };
        frame.assign(`#${id}`);
      } else if (item && typeof item === 'object' && !scalarTypedMarker(item)) {
        const entries = Object.entries(item);
        assertChildBudget(entries.length, pending.length, nodes, frame.depth);
        const output: Record<string, unknown> = {};
        frame.assign(output);
        for (let index = entries.length - 1; index >= 0; index -= 1) {
          const [key, child] = entries[index];
          pending.push({ value: child, depth: frame.depth + 1, assign: next => setOwn(output, key, next) });
        }
      } else {
        frame.assign(item);
      }
    }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
  return { ok: true, value: decoded };
}

/** Keep accepted wire values in the shape the mutation view and STEP writer share. */
function isIfcSlotValue(value: unknown): value is IfcAttributeValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return true;
  if (Array.isArray(value)) return value.every(isIfcSlotValue);
  if (typeof value !== 'object') return false;
  if ('literal' in value) return !('real' in value || 'typed' in value) && typeof value.literal === 'string';
  if ('real' in value) return !('typed' in value) && typeof value.real === 'number';
  if (!('typed' in value) || !value.typed || typeof value.typed !== 'object') return false;
  const marker = value.typed as { type?: unknown; value?: unknown };
  return typeof marker.type === 'string' && (typeof marker.value === 'string' || typeof marker.value === 'number'
    || typeof marker.value === 'boolean' || (Array.isArray(marker.value) && marker.value.every(n => typeof n === 'number')));
}

const isReferenceToken = (value: unknown): value is string =>
  typeof value === 'string' && /^#0*[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value.slice(1)));

/** Placement vectors may also need positional writes on unpacked source records. */
export function placementVectorAttribute(type: string): string | undefined {
  const upper = type.toUpperCase();
  if (upper === 'IFCCARTESIANPOINT') return 'Coordinates';
  if (upper === 'IFCDIRECTION') return 'DirectionRatios';
}

function validPlacementVector(value: IfcAttributeValue, direction: boolean): boolean {
  if (!Array.isArray(value) || value.length < (direction ? 2 : 1) || value.length > 3) return false;
  const numbers = value.map(component => component && typeof component === 'object' && 'real' in component
    ? component.real
    : component);
  return numbers.every(Number.isFinite) && (!direction || numbers.some(number => number !== 0));
}

// The STEP reader exposes a qualified value as [type, value]. Writing that
// pair as a positional aggregate would change its meaning.
function hasDefinedValueTuple(value: IfcAttributeValue): boolean {
  return Array.isArray(value) && ((value.length === 2 && typeof value[0] === 'string'
    && /^IFC[A-Z][A-Z0-9_]*$/i.test(value[0])) || value.some(hasDefinedValueTuple));
}

export function isCurveTrimAttribute(type: string, name: string | undefined): boolean {
  return type.toUpperCase() === 'IFCTRIMMEDCURVE' && (name === 'Trim1' || name === 'Trim2');
}

function trimValues(value: IfcAttributeValue, referenceType: (id: number) => string): IfcAttributeValue[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > 2) return undefined;
  const result: IfcAttributeValue[] = [];
  let hasPoint = false;
  let hasParameter = false;
  for (const member of value) {
    if (isReferenceToken(member)) {
      if (hasPoint || referenceType(Number(member.slice(1))).toUpperCase() !== 'IFCCARTESIANPOINT') return undefined;
      hasPoint = true;
      result.push(member);
      continue;
    }
    const parameter = Array.isArray(member) && member.length === 2
      && typeof member[0] === 'string' && member[0].toUpperCase() === 'IFCPARAMETERVALUE'
      ? member[1]
      : member && typeof member === 'object' && 'typed' in member && member.typed.type.toUpperCase() === 'IFCPARAMETERVALUE'
        ? member.typed.value : undefined;
    if (hasParameter || typeof parameter !== 'number' || !Number.isFinite(parameter)) return undefined;
    hasParameter = true;
    result.push({ typed: { type: 'IfcParameterValue', value: parameter } });
  }
  return result;
}

/** Refuse damaged or ill-shaped references before they replace valid IFC data. */
export function decodeRoomSlotValue(
  store: IfcDataStore, type: string, index: number, value: unknown, sourceMixedReferenceType?: (id: number) => string,
  slotStore: IfcDataStore = store,
):
  { ok: true; value: IfcAttributeValue } | { ok: false; reason: string; expectedReferences?: true } {
  const decoded = decodeRoomAttributeValue(store, value);
  if (!decoded.ok) return decoded;
  // A portable export resolves paths in the room but validates against the file.
  const slot = referenceOnlyAttributeSlotsForStore(slotStore, type)[index];
  const name = attributeNamesForStore(slotStore, type)[index];
  const candidate = decoded.value;
  if (!isIfcSlotValue(candidate)) return { ok: false, reason: 'unsupported IFC attribute value' };
  const vector = placementVectorAttribute(type);
  if (vector && name === vector && !validPlacementVector(candidate, vector === 'DirectionRatios')) {
    return { ok: false, reason: 'expected a valid numeric placement vector' };
  }
  const omitted = candidate === null || candidate === '$' || candidate === '*';
  // Room edits use an empty RelatedObjects to unlink the last child while
  // retaining the relation's identity for undo and redo on every peer.
  const roomUnlink = name === 'RelatedObjects'
    && /^(IFCRELAGGREGATES|IFCRELNESTS)$/i.test(type);
  const matchesSlot = slot === 'one' ? isReferenceToken(candidate)
    : Array.isArray(candidate) && (slot !== 'nonempty-list' || candidate.length > 0 || roomUnlink)
      && candidate.every(isReferenceToken);
  if (slot && !omitted && !matchesSlot) {
    return { ok: false, reason: 'expected IFC references in this room attribute', expectedReferences: true };
  }
  if (sourceMixedReferenceType) {
    if (isCurveTrimAttribute(type, name)) {
      const trims = trimValues(candidate, sourceMixedReferenceType);
      return trims ? { ok: true, value: trims } : { ok: false, reason: 'invalid IFC curve trim' };
    }
    if (hasDefinedValueTuple(candidate)) return { ok: false, reason: 'unsupported IFC defined value in this room attribute' };
  }
  return { ok: true, value: candidate };
}
