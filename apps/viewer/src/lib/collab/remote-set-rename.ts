/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Resolves inbound shared-room property edits that arrive under an older set
 * name after a peer has already renamed that set record (#15089 condition 4).
 */

import { PropertyValueType } from '@ifc-lite/data';
import { extractPropertiesOnDemand, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';

type ScalarValue = string | number | boolean | null;
type WithId = { name: string; properties: ReadonlyArray<{ name: string }>; expressId?: number; predefined?: boolean };

const priorNamesByView = new WeakMap<MutablePropertyView, Map<number, Set<string>>>();

function currentRecordName(view: MutablePropertyView, store: IfcDataStore, setId: number): string | null {
  const pos = view.getPositionalMutationsForEntity(setId);
  if (pos?.has(2)) {
    const val = pos.get(2);
    return typeof val === 'string' && val.trim() !== '$' ? val : null;
  }
  const named = view.getAttributeMutationsForEntity(setId).find(a => a.name === 'Name');
  if (named !== undefined) return named.value === '$' ? null : named.value;
  const fromTable = store.entities?.getName?.(setId);
  if (fromTable) return fromTable;
  const raw = store.getEntity?.(setId)?.attributes?.[2];
  return typeof raw === 'string' && raw.length > 0 ? raw : null;
}

/** Remember a set record's pre-rename name before a remote `Name` / `@2` update overwrites it. */
export function recordRemoteSetName(view: MutablePropertyView, store: IfcDataStore, setId: number): void {
  const before = currentRecordName(view, store, setId);
  if (!before) return;
  let byRecord = priorNamesByView.get(view);
  if (!byRecord) priorNamesByView.set(view, byRecord = new Map());
  let names = byRecord.get(setId);
  if (!names) byRecord.set(setId, names = new Set());
  names.add(before);
}

function recordId(set: object): number | undefined {
  return 'expressId' in set && typeof set.expressId === 'number' ? set.expressId : undefined;
}

/**
 * If `pset` no longer exists on `entityId` because a set record that previously
 * carried `pset` was renamed to `currentName`, return `currentName` unless
 * another set of `entityId` already carries `currentName` and `prop`.
 */
function resolveInboundPsetName(
  view: MutablePropertyView,
  store: IfcDataStore,
  entityId: number,
  pset: string,
  prop: string,
): string {
  if (view.getForEntity(entityId).some(s => s.name === pset)) return pset;
  if (!store.source?.length) return pset;
  const liveSets = extractPropertiesOnDemand(store, entityId, view, entityId) as WithId[];
  const origSets = extractPropertiesOnDemand(store, entityId) as WithId[];
  const origNameById = new Map<number, string>();
  for (const s of origSets) {
    const id = recordId(s);
    if (id !== undefined) origNameById.set(id, s.name);
  }
  const priorMap = priorNamesByView.get(view);
  const hadPriorName = (id: number): boolean => {
    if (origNameById.get(id) === pset || priorMap?.get(id)?.has(pset)) return true;
    return view.getMutations().some(m =>
      m.entityId === id
      && ((m.type === 'UPDATE_ATTRIBUTE' && m.attributeName === 'Name')
        || (m.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && m.attributeName === '@2'))
      && (m.oldValue === pset || m.newValue === pset),
    );
  };
  const candidates = liveSets.filter(s => {
    if (s.predefined || !s.name || s.name === pset) return false;
    const id = recordId(s);
    return id !== undefined && hadPriorName(id);
  });
  if (candidates.length === 0) return pset;
  const chosen = candidates.find(s => s.properties.some(p => p.name === prop)) ?? candidates[0];
  const chosenIndex = liveSets.indexOf(chosen);
  const chosenHasProp = chosen.properties.some(p => p.name === prop);
  const conflict = liveSets.some((s, idx) =>
    !s.predefined && idx !== chosenIndex && s.name === chosen.name
    && (s.properties.some(p => p.name === prop) || (!chosenHasProp && idx < chosenIndex)),
  );
  if (conflict) {
    console.warn(`[collab] Kept remote property edit "${pset}.${prop}" on #${entityId} under old set name: another set named "${chosen.name}" already has "${prop}".`);
    return pset;
  }
  return chosen.name;
}

/** Apply an inbound remote property edit, following a set that was already renamed locally. */
export function applyRemoteProperty(
  view: MutablePropertyView,
  store: IfcDataStore,
  entityId: number,
  pset: string,
  prop: string,
  value: ScalarValue,
  type: PropertyValueType,
  dataType?: string,
): void {
  const targetSet = resolveInboundPsetName(view, store, entityId, pset, prop);
  view.setProperty(entityId, targetSet, prop, value, type, undefined, false, dataType);
}

/** Apply an inbound remote property deletion, following a set that was already renamed locally. */
export function applyRemotePropertyDelete(
  view: MutablePropertyView,
  store: IfcDataStore,
  entityId: number,
  pset: string,
  prop: string,
): void {
  const targetSet = resolveInboundPsetName(view, store, entityId, pset, prop);
  view.deleteProperty(entityId, targetSet, prop);
}
