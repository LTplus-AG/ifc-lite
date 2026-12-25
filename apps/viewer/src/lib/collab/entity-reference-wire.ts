/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { isInstantiable, type IfcDataStore } from '@ifc-lite/parser';
import { entityForPath, pathForEntity } from './entity-paths';
import { attributeNamesForStore, referenceAttributeSlotsForStore } from './schema-attribute-names';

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

/** The room paths a reference attribute, or a list of references, points at. */
export function roomReferencePaths(value: unknown): string[] {
  return (Array.isArray(value) ? value : [value]).flatMap((item) => {
    const path = item && typeof item === 'object' ? (item as Record<string, unknown>)[PATH_KEY] : undefined;
    return typeof path === 'string' ? [path] : [];
  });
}

/** Resolve stable room paths into this recipient's local STEP ID space. */
export function decodeRoomAttributeValue(store: IfcDataStore, value: unknown):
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
        const id = entityForPath(store, path);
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
