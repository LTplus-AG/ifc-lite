/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { effectiveReferencers, effectiveSourceRecord } from '@ifc-lite/export/step-records';
import { MutablePropertyView, type IfcAttributeValue, type StoreEditor } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import type { SurfaceAppearance, SurfaceStyleColor } from './_emit-helpers.js';
import { iterateExportedEntityIds, refList, type StyleEntity } from './style-entity-reader.js';

export type ReadEntity = (id: number) => StyleEntity | null;
export type RetainedItem = { keep: number } | { source: number; styles: Array<number | number[]>; name: IfcAttributeValue };
export type RetainedRep = { keep: number } | {
  source: number; context: number; identifier: IfcAttributeValue; type: IfcAttributeValue; items: RetainedItem[];
};

export interface PresentationLayer {
  expressId: number;
  assigned: number[];
}

export interface ReplacedItem {
  id: number;
  appearance?: SurfaceAppearance;
}

export interface ReplacedItemGroup {
  key: string;
  ids: number[];
  appearance?: SurfaceAppearance;
}

export interface ReplacedRep {
  id: number;
  context: number;
  items: ReplacedItem[];
}

export interface ReplacedRepGroup {
  context: number;
  reps: number[];
  items: ReplacedItem[];
}

export function mergeSurfaceAppearance(
  current: SurfaceAppearance | undefined,
  next: SurfaceAppearance | undefined,
): SurfaceAppearance | undefined {
  if (!next) return current;
  if (current !== undefined && current.transparency !== undefined) return current;
  return current === undefined || next.transparency !== undefined ? next : current;
}

const ref = (id: number) => `#${id}`;

export function assertWritableSourceRecord(
  store: IfcDataStore,
  editor: StoreEditor,
  expressId: number,
  schema: string | undefined,
): void {
  const view = editor.getMutationView();
  if (view.hasNewEntity(expressId)) return;
  // @raw-entity-enumeration-ok point lookup of one target source record before writing positional edits
  const sourceRef = store.entityIndex.byId.get(expressId) ?? store.deferredEntityIndex?.get(expressId);
  if (!sourceRef || store.source.byteLength === 0) return;
  const sourceText = store.source.decodeUtf8(sourceRef.byteOffset, sourceRef.byteOffset + sourceRef.byteLength);
  const hasPendingEdit = view.getEntityTypeMutation(expressId) !== null
    || view.getAttributeMutationsForEntity(expressId).length > 0
    || (view.getPositionalMutationsForEntity(expressId)?.size ?? 0) > 0;
  let checkView = view;
  if (!hasPendingEdit) {
    checkView = new MutablePropertyView(null, '');
    checkView.setPositionalAttribute(expressId, 2, null, true);
  }
  if (effectiveSourceRecord(checkView, expressId, sourceText, sourceRef.type, schema).unreadable ?? false) {
    throw new Error(
      `setMaterialColorInStore: cannot update source record #${expressId} (${sourceRef.type}) because its STEP argument list does not scan`,
    );
  }
}

export function readPresentationLayers(
  store: IfcDataStore,
  view: ReturnType<StoreEditor['getMutationView']>,
  read: ReadEntity,
): PresentationLayer[] {
  const layers: PresentationLayer[] = [];
  for (const { expressId } of iterateExportedEntityIds(store, view, ['IfcPresentationLayerAssignment', 'IfcPresentationLayerWithStyle'])) {
    layers.push({ expressId, assigned: refList(read(expressId)?.attributes[2]) });
  }
  return layers;
}

// Built once per recolour; each grouping call then looks members up instead of rescanning layers.
export function indexMemberLayers(layers: readonly PresentationLayer[]): ReadonlyMap<number, number[]> {
  const memberLayers = new Map<number, number[]>();
  for (const layer of layers) {
    for (const id of layer.assigned) {
      let list = memberLayers.get(id);
      if (!list) memberLayers.set(id, list = []);
      if (!list.includes(layer.expressId)) list.push(layer.expressId);
    }
  }
  return memberLayers;
}

function layerSetKey(memberLayers: ReadonlyMap<number, number[]>, id: number): string {
  const assignedLayers = memberLayers.get(id) ?? [];
  return assignedLayers.slice().sort((a, b) => a - b).join(',');
}

export function appearanceKey(previous: SurfaceAppearance | undefined, color: SurfaceStyleColor): string {
  const side = previous?.side ?? '.BOTH.';
  const retained = color.alpha === undefined ? previous?.transparency : undefined;
  const transparency = retained === undefined ? 'default' : String(retained);
  return JSON.stringify([side, transparency, previous?.rendering ?? null]);
}

function repAppearanceKey(items: readonly ReplacedItem[], color: SurfaceStyleColor): string {
  return JSON.stringify([...new Set(items.map(item => appearanceKey(item.appearance, color)))].sort());
}

// Group replaced representations by (context, sorted presentation-layer set, effective appearance set)
// so separate contexts (or fallback contexts), distinct layer assignments and distinct
// effective item appearances keep separate representations instead of losing styles.
export function groupReplacedRepresentations(
  replacedReps: readonly ReplacedRep[],
  memberLayers: ReadonlyMap<number, number[]>,
  color: SurfaceStyleColor,
): ReplacedRepGroup[] {
  if (!replacedReps.length) return [];
  const groups = new Map<string, { context: number; reps: Set<number>; items: Map<number, ReplacedItem> }>();
  for (const rep of replacedReps) {
    const key = `${rep.context}|${layerSetKey(memberLayers, rep.id)}|${repAppearanceKey(rep.items, color)}`;
    let group = groups.get(key);
    if (!group) {
      group = { context: rep.context, reps: new Set<number>(), items: new Map<number, ReplacedItem>() };
      groups.set(key, group);
    }
    group.reps.add(rep.id);
    for (const item of rep.items) {
      const existing = group.items.get(item.id);
      if (!existing) group.items.set(item.id, item);
      else {
        const merged = mergeSurfaceAppearance(existing.appearance, item.appearance);
        if (merged !== existing.appearance) group.items.set(item.id, { id: item.id, appearance: merged });
      }
    }
  }
  return [...groups.values()].map(group => ({
    context: group.context,
    reps: [...group.reps],
    items: [...group.items.values()],
  }));
}

// Group replaced items by (sorted presentation-layer set, effective appearance) so each
// distinct layer membership and appearance gets its own IfcStyledItem.
// In IFC4 and IFC4X3, IfcRepresentationItem.LayerAssignment is SET [0:1], so
// keeping a multi-layer item in all of its layers intentionally carries the
// source model's existing cardinality violation forward.
export function groupReplacedItems(
  replacedItems: readonly ReplacedItem[],
  memberLayers: ReadonlyMap<number, number[]>,
  color: SurfaceStyleColor,
): ReplacedItemGroup[] {
  if (!replacedItems.length) return [];
  const groups = new Map<string, { key: string; ids: number[]; seen: Set<number>; appearance?: SurfaceAppearance }>();
  for (const item of replacedItems) {
    const key = `${layerSetKey(memberLayers, item.id)}|${appearanceKey(item.appearance, color)}`;
    let group = groups.get(key);
    if (!group) {
      group = { key, ids: [], seen: new Set<number>(), appearance: item.appearance };
      groups.set(key, group);
    } else {
      group.appearance = mergeSurfaceAppearance(group.appearance, item.appearance);
    }
    if (!group.seen.has(item.id)) {
      group.seen.add(item.id);
      group.ids.push(item.id);
    }
  }
  return [...groups.values()].map(({ key, ids, appearance }) => ({
    key,
    ids,
    ...(appearance !== undefined && { appearance }),
  }));
}

function styledRepItems(rep: StyleEntity | null): number[] {
  return rep?.type.toUpperCase() === 'IFCSTYLEDREPRESENTATION' ? refList(rep.attributes[3]) : [];
}

// Verify affected source layers can be written before emitting any entities, and
// compute detached representations/items that will lose all non-layer parents.
export function prepareLayerReconciliation(
  editor: StoreEditor, store: IfcDataStore, read: ReadEntity, schema: string,
  layers: readonly PresentationLayer[], definitionId: number, oldReps: readonly number[],
  retainedPlans: readonly RetainedRep[], replacedReps: readonly number[], replacedItems: readonly number[],
): Set<number> {
  if (!layers.length) return new Set();
  const keptReps = new Set<number>();
  const keptItemsInCopiedReps = new Set<number>();
  const willHaveCopy = new Set<number>([...replacedReps, ...replacedItems]);
  for (const plan of retainedPlans) {
    if ('keep' in plan) { keptReps.add(plan.keep); continue; }
    willHaveCopy.add(plan.source);
    for (const item of plan.items) {
      if ('keep' in item) keptItemsInCopiedReps.add(item.keep);
      else willHaveCopy.add(item.source);
    }
  }
  const candidates = new Set<number>(willHaveCopy);
  for (const repId of oldReps) {
    candidates.add(repId);
    for (const itemId of styledRepItems(read(repId))) candidates.add(itemId);
  }
  if (layers.every(layer => !layer.assigned.some(id => candidates.has(id)))) return new Set();
  const view = editor.getMutationView();
  const layerIds = new Set(layers.map(layer => layer.expressId));
  const incoming = effectiveReferencers(store, view);
  const detachedReps = new Set<number>();
  const detached = new Set<number>();
  for (const repId of new Set(oldReps)) {
    const rep = read(repId);
    if (!rep) { detached.add(repId); continue; }
    if (!keptReps.has(repId) && incoming(repId).every(parent => layerIds.has(parent) || parent === definitionId)) {
      detachedReps.add(repId);
      detached.add(repId);
    }
    for (const itemId of styledRepItems(rep)) { if (!read(itemId)) detached.add(itemId); }
  }
  for (const repId of detachedReps) {
    for (const itemId of styledRepItems(read(repId))) {
      if (detached.has(itemId) || keptItemsInCopiedReps.has(itemId)) continue;
      if (incoming(itemId).every(parent => layerIds.has(parent) || detachedReps.has(parent))) detached.add(itemId);
    }
  }
  for (const { expressId, assigned } of layers) {
    const changed = assigned.some(id => detached.has(id) || willHaveCopy.has(id));
    if (changed && assigned.some(id => !detached.has(id) || willHaveCopy.has(id))) {
      assertWritableSourceRecord(store, editor, expressId, schema);
    }
  }
  return detached;
}

// Carry layer membership from replaced representations/items to their copies
// and apply the detached set. prepareLayerReconciliation decides detachment
// (and checks layer writability) before any write; this only applies it.
// AssignedItems is SET [1:?], so an emptied layer cannot export '()'; remove
// emptied session-created layers quietly and report emptied source layers in
// removedSourceLayerIds (this only occurs when every member was broken/deleted).
export function reconcileLayerMembership(
  editor: StoreEditor, layers: readonly PresentationLayer[], detached: ReadonlySet<number>, copies: Map<number, number[]>,
): number[] {
  if (!layers.length) return [];
  const view = editor.getMutationView();
  const removedSourceLayerIds: number[] = [];
  for (const { expressId, assigned } of layers) {
    const next: number[] = [];
    const seen = new Set<number>();
    let changed = false;
    for (const id of assigned) {
      if (detached.has(id)) changed = true;
      else if (!seen.has(id)) { seen.add(id); next.push(id); }
      for (const copy of copies.get(id) ?? []) {
        if (seen.has(copy)) continue;
        seen.add(copy);
        next.push(copy);
        changed = true;
      }
    }
    if (!changed) continue;
    if (next.length) editor.setPositionalAttribute(expressId, 2, next.map(ref));
    else {
      if (!view.hasNewEntity(expressId)) removedSourceLayerIds.push(expressId);
      editor.removeEntity(expressId);
    }
  }
  return removedSourceLayerIds;
}
