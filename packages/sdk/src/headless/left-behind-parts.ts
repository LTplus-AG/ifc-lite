/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Warn when headless `removeEntity` removes a product whose parts stay behind (#16138). */

import { storeHasSourceEntity, type MutablePropertyView } from '@ifc-lite/mutations';
import {
  extractExactRelatedIds, getInheritanceChainAcrossSchemas, normalizeIfcTypeName,
  resolveEffectiveRelationshipOverlay, type EffectiveRelationshipOverlay, type IfcDataStore,
} from '@ifc-lite/parser';
import { stepText } from './overlay.js';

const DECOMP_RELS = ['IfcRelAggregates', 'IfcRelNests'] as const;
/** `IfcSpatialElement` since IFC4; IFC2X3 starts at `IfcSpatialStructureElement`. */
const SPATIAL_BASES = ['IfcSpatialElement', 'IfcSpatialStructureElement'] as const;
const MAX_LISTED_IDS = 10;
const activeFlushes = new Set<() => void>();
const proc = typeof process === 'object' && process !== null
  && typeof process.on === 'function' && typeof process.off === 'function' ? process : null;
const flushAllOnExit = (): void => { for (const fn of [...activeFlushes]) fn(); };
const isDecomp = (type: string): boolean => type === 'IfcRelAggregates' || type === 'IfcRelNests';

function isAlive(store: IfcDataStore, view: MutablePropertyView, id: number): boolean {
  return !view.isDeleted(id) && (storeHasSourceEntity(store, id) || (view.readNewEntity?.(id) ?? view.getNewEntity(id)) != null);
}

/** Constant-time label of a product before removal (no overlay or relation scans). `null` for anything
 * that is no product, and for spatial elements: a storey's children are not its parts. */
function elementLabel(store: IfcDataStore, view: MutablePropertyView, id: number): string | null {
  if (view.isDeleted(id)) return null;
  const created = view.readNewEntity?.(id) ?? view.getNewEntity(id);
  const inSource = storeHasSourceEntity(store, id);
  const rawType = view.getEntityTypeMutation(id)?.newType ?? created?.type ?? (inSource ? store.entities.getTypeName(id) : undefined);
  const type = rawType && rawType !== 'Unknown' ? normalizeIfcTypeName(rawType) : null;
  const chain = type ? getInheritanceChainAcrossSchemas(type) : [];
  if (!chain.includes('IfcProduct') || SPATIAL_BASES.some((base) => chain.includes(base))) return null;
  let name = created ? (stepText(created.attributes[2]) ?? '') : (inSource ? store.entities.getName(id) : '');
  for (const entry of view.getAttributeMutationsForEntity(id)) if (entry.name === 'Name') name = entry.value;
  const pos = view.getPositionalMutationsForEntity(id);
  if (pos?.has(2)) name = stepText(pos.get(2)) ?? '';
  return name ? `${type} #${id} "${name}"` : `${type} #${id}`;
}

function readRelOverlay(store: IfcDataStore, view: MutablePropertyView): EffectiveRelationshipOverlay | null {
  if (!view.hasPendingChanges()) return null;
  return resolveEffectiveRelationshipOverlay(store, {
    createdEntities: () => view.readNewEntities?.() ?? view.getNewEntities(),
    mutatedEntityIds: () => view.getEffectiveChanges().flatMap(({ entityId }) => {
      if (view.isDeleted(entityId)) return [];
      const src = store.entities.getTypeName(entityId), next = view.getEntityTypeMutation(entityId)?.newType;
      return src === 'Unknown' || src.toUpperCase().startsWith('IFCREL') || next?.toUpperCase().startsWith('IFCREL') ? [entityId] : [];
    }),
    namedAttributes: (id) => view.getAttributeMutationsForEntity(id).map(({ name, value }) => [name, value] as const),
    positionalAttributes: (id) => view.getPositionalMutationsForEntity(id) ?? [],
    entityType: (id) => view.getEntityTypeMutation(id)?.newType,
    isDeleted: (id) => view.isDeleted(id),
  });
}

export function createLeftBehindPartsTracker(store: IfcDataStore) {
  const pending = new Map<number, string>();
  let activeView: MutablePropertyView | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = (): void => {
    if (timer !== null) { clearTimeout(timer); timer = null; }
    if (activeFlushes.delete(flush) && activeFlushes.size === 0) proc?.off('beforeExit', flushAllOnExit);
    if (pending.size === 0) return;
    const batch = [...pending]; pending.clear();
    const view = activeView;
    const gone = view ? batch.filter(([id]) => view.isDeleted(id)) : [];
    if (!view || gone.length === 0) return;
    const goneSet = new Set(gone.map(([id]) => id));
    const relOverlay = readRelOverlay(store, view);
    const isDeletedRel = (relId: number) => view.isDeleted(relId) || (relOverlay?.supersededSourceIds.has(relId) ?? false);
    const overlayParts = new Map<number, number[]>(), overlayParented = new Set<number>();
    for (const rel of relOverlay?.relationships ?? []) {
      if (!isDecomp(rel.relationshipType)) continue;
      if (rel.relating.some((p) => isAlive(store, view, p))) for (const c of rel.related) overlayParented.add(c);
      for (const p of rel.relating) if (goneSet.has(p)) {
        const list = overlayParts.get(p) ?? [];
        for (const c of rel.related) list.push(c);
        overlayParts.set(p, list);
      }
    }
    const hasParent = (partId: number): boolean => overlayParented.has(partId) || DECOMP_RELS.some((relType) =>
      extractExactRelatedIds(store, partId, relType, 'inverse', isDeletedRel).some((p) => isAlive(store, view, p)));

    for (const [parentId, label] of gone) {
      const candidates = new Set<number>();
      for (const relType of DECOMP_RELS) for (const id of extractExactRelatedIds(store, parentId, relType, 'forward', isDeletedRel)) candidates.add(id);
      for (const id of overlayParts.get(parentId) ?? []) candidates.add(id);
      const staying = [...candidates].filter((id) => isAlive(store, view, id) && !hasParent(id));
      if (staying.length === 0) continue;
      const listed = staying.slice(0, MAX_LISTED_IDS).map((id) => `#${id}`).join(', ')
        + (staying.length > MAX_LISTED_IDS ? `, and ${staying.length - MAX_LISTED_IDS} more` : '');
      console.warn(
        `[@ifc-lite/sdk] Deleted ${label}, leaving ${staying.length} ${staying.length === 1 ? 'part' : 'parts'} `
        + `(IfcRelAggregates/IfcRelNests) in the model without a parent: ${listed}. `
        + 'To delete the parts too, collect them level by level with bim.decomposes(ref) before deleting the parent '
        + '(nested assemblies need going through each level) and remove each with bim.store.removeEntity(part.ref); '
        + 'if the parent is already deleted, undo the deletion or reopen the file first.',
      );
    }
  };

  return {
    beforeRemove: (view: MutablePropertyView, parentId: number): string | null => elementLabel(store, view, parentId),
    afterRemove: (view: MutablePropertyView, parentId: number, label: string | null): void => {
      if (label === null) return;
      activeView = view;
      pending.set(parentId, label);
      if (timer !== null) return;
      timer = setTimeout(flush, 0);
      const handle: unknown = timer;
      if (typeof handle === 'object' && handle !== null && 'unref' in handle && typeof handle.unref === 'function') handle.unref();
      if (activeFlushes.size === 0) proc?.on('beforeExit', flushAllOnExit);
      activeFlushes.add(flush);
    },
    flush,
  };
}
