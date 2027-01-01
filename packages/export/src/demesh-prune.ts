/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Demesher prune: ONE global reverse-reference mark-and-sweep over the
 * replaced products' detached geometry subgraphs (see `demesh-writer.ts` for
 * the authoring side). An old geometry entity is tombstoned only when every
 * entity that references it is itself being tombstoned, so shared
 * representations (`IfcMappedItem` sources, an `IfcProductDefinitionShape`
 * shared by several products) and type-library geometry survive partial
 * selections by construction.
 *
 * The reverse index starts from the UNMODIFIED source bytes via the
 * string-literal-aware `#N` scanner in `reference-collector.ts` and folds in
 * live overlay-created entities and pending positional/named attribute edits
 * when the editor exposes its `MutablePropertyView`. Shared infrastructure
 * (`PROTECTED_TYPES`) still never falls even when orphaned.
 */

import type { IfcAttributeValue, MutablePropertyView } from '@ifc-lite/mutations';
import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import { appendAuthoredEntityRefs, retypeSlots, writtenAttributeEdits } from './effective-index-refs.js';
import { emptyRemainingOpenings, openingCandidate, releaseBakedOpenings, voidsToStrip } from './demesh-openings.js';
import { collectReferencedEntityIds, collectRefsInByteRange } from './reference-collector.js';
import { schemaAttributeNames } from './schema-attribute-names.js';
import type { DemeshApplyReport, DemeshEditorLike } from './demesh-writer.js';

/**
 * Entity types the sweep must never tombstone even when they fall inside a
 * replaced subgraph's closure: shared model infrastructure that the NEW
 * overlay entities (invisible to the source-byte reverse index) or the rest
 * of the file may reference.
 */
export const PROTECTED_TYPES = new Set([
  'IFCGEOMETRICREPRESENTATIONCONTEXT',
  'IFCGEOMETRICREPRESENTATIONSUBCONTEXT',
  'IFCUNITASSIGNMENT',
  'IFCSIUNIT',
  'IFCCONVERSIONBASEDUNIT',
  'IFCOWNERHISTORY',
  'IFCPERSON',
  'IFCORGANIZATION',
  'IFCPERSONANDORGANIZATION',
  'IFCAPPLICATION',
]);

interface WriterTrace { edited: ReadonlySet<number>; authored: ReadonlyMap<number, readonly number[]> }

/**
 * Global reverse-reference mark-and-sweep over the replaced products' old
 * geometry subgraphs (see the module doc). Also strips void relationships
 * for replaced hosts and filters `IfcPresentationLayerAssignment` item
 * lists that pointed at pruned geometry.
 */
export function pruneReplacedSubgraphs(
  store: IfcDataStore,
  editor: DemeshEditorLike,
  replacedOldRep: Map<number, number | null>,
  stripOpenings: boolean,
  report: DemeshApplyReport,
  { edited, authored }: WriterTrace = { edited: new Set(), authored: new Map() },
): void {
  const source = store.source!;
  // @raw-entity-enumeration-ok reverse-reference prune indexes original source bytes; live overlay referrers are folded in below and shared infrastructure is protected
  const byId = store.entityIndex.byId;
  const view = editor.getMutationView?.() ?? null;
  const extractor = new EntityExtractor(source);
  const indexAdapter = {
    get: (id: number) => byId.get(id),
    has: (id: number) => byId.has(id),
  };

  // -- Roots: the detached representation subgraphs.
  const roots = new Set<number>();
  for (const oldRep of replacedOldRep.values()) {
    if (oldRep !== null && byId.has(oldRep)) roots.add(oldRep);
  }

  // Defer stripping until we can see edits below each opening in the reverse index.
  const candidates = new Map<number, number | null>();
  if (stripOpenings) {
    for (const [id, ref] of byId) {
      if (ref.type.toUpperCase() !== 'IFCRELVOIDSELEMENT') continue;
      const opening = openingCandidate(
        view, id, extractor.extractEntity(ref)?.attributes, replacedOldRep, store.schemaVersion, report.warnings,
      );
      if (opening === undefined) continue;
      candidates.set(id, opening);
      if (opening !== null && byId.has(opening)) roots.add(opening);
    }
  }

  if (roots.size === 0 && candidates.size === 0) return;

  // -- Candidate closure: everything transitively reachable from the roots.
  const closure = collectReferencedEntityIds(roots, source, indexAdapter);

  // IfcStyledItem annotates geometry (Item → geometry item) rather than owning
  // it: defer unreferenced Item edges so dead styles do not pin dead geometry,
  // and prune them (plus orphaned style chains) only if their Item falls below.
  const styledItemTargets = collectSourceStyledTargets(byId, closure, extractor, view, store.schemaVersion);
  const createdEffective = view ? collectCreatedEffective(view, store.schemaVersion) : [];
  const overlayStyledTargets = collectOverlayStyledTargets(createdEffective, closure);
  const referencedStyledItems = new Set<number>();

  // -- Reverse-reference index, restricted to edges INTO the closure.
  const referrers = new Map<number, Set<number>>();
  for (const [id, ref] of byId) {
    if (isPresentationLayerType(ref.type) || styledItemTargets.has(id)) continue;
    for (const target of collectRefsInByteRange(source, ref.byteOffset, ref.byteLength)) {
      if (target === id) continue;
      if (closure.has(target)) addReferrer(referrers, target, id);
      if (styledItemTargets.has(target) || overlayStyledTargets.has(target)) referencedStyledItems.add(target);
    }
  }

  // Detach product → old-PDS edges (reverse index came from unmodified source bytes).
  for (const [productId, oldRep] of replacedOldRep) {
    if (oldRep !== null) referrers.get(oldRep)?.delete(productId);
  }

  // Fold in live overlay entities (e.g. pending duplicates sharing old geometry)
  // and pending positional/named edits after detaching replaced source edges.
  if (view) {
    addOverlayReferrers(
      view, byId, store.schemaVersion, createdEffective, closure, referrers,
      overlayStyledTargets, styledItemTargets, referencedStyledItems,
    );
  }

  // Keep the Item of any externally referenced IfcStyledItem (e.g. IfcStyledRepresentation).
  for (const styledId of referencedStyledItems) {
    const target = styledItemTargets.get(styledId) ?? overlayStyledTargets.get(styledId);
    if (target !== undefined && closure.has(target)) addReferrer(referrers, target, styledId);
  }

  // -- Stage 1 sweep: tombstone replaced geometry whose referrers all fell.
  const openingSource = { byId, extractor, protectedTypes: PROTECTED_TYPES, schema: store.schemaVersion, edited };
  const deleted = voidsToStrip(candidates, view, referrers, report.warnings, openingSource);
  const typeOf = (id: number) => byId.get(id)?.type ?? createdEffective.find((row) => row.expressId === id)?.effectiveType;
  const baked = releaseBakedOpenings(candidates, deleted, referrers, typeOf, openingSource, view);
  sweepClosure(closure, byId, referrers, deleted);

  // -- Stage 2 sweep: prune unreferenced IfcStyledItem annotations whose Item
  // fell in Stage 1, along with any surface-style chain that becomes orphaned.
  const deadStyledItems = new Set<number>();
  for (const [styledId, target] of styledItemTargets) {
    if (!referencedStyledItems.has(styledId) && deleted.has(target)) {
      deadStyledItems.add(styledId);
      deleted.add(styledId);
    }
  }
  const deadOverlayStyledItems = new Set<number>();
  for (const [styledId, target] of overlayStyledTargets) {
    if (!referencedStyledItems.has(styledId) && deleted.has(target)) deadOverlayStyledItems.add(styledId);
  }
  if (deadStyledItems.size > 0) {
    const styleClosure = collectReferencedEntityIds(deadStyledItems, source, indexAdapter);
    for (const id of deleted) styleClosure.delete(id);
    if (styleClosure.size > 0) {
      const styleReferrers = new Map<number, Set<number>>();
      for (const [id, ref] of byId) {
        if (deleted.has(id)) continue;
        for (const target of collectRefsInByteRange(source, ref.byteOffset, ref.byteLength)) {
          if (target !== id && styleClosure.has(target)) addReferrer(styleReferrers, target, id);
        }
      }
      if (view) {
        addOverlayReferrers(
          view, byId, store.schemaVersion, createdEffective, styleClosure, styleReferrers,
          undefined, undefined, undefined, deadOverlayStyledItems,
        );
      }
      sweepClosure(styleClosure, byId, styleReferrers, deleted);
    }
  }

  // -- Apply tombstones.
  let openingCount = emptyRemainingOpenings(baked, deleted, editor, authored, report);
  for (const id of deleted) {
    const type = byId.get(id)?.type.toUpperCase();
    if (type === 'IFCRELVOIDSELEMENT' || type === 'IFCOPENINGELEMENT') openingCount++;
    if (editor.removeEntity(id)) report.prunedEntityCount++;
  }
  for (const id of deadOverlayStyledItems) {
    if (editor.removeEntity(id)) report.prunedEntityCount++;
  }
  report.strippedOpeningCount = openingCount;

  // -- Presentation layers: filter tombstoned items out of AssignedItems;
  // a layer left empty is tombstoned too (an empty list is schema-invalid).
  for (const [id, ref] of byId) {
    if (deleted.has(id) || !isPresentationLayerType(ref.type)) continue;
    if (view && hasPendingLayerItemsEdit(view, id, ref.type, store.schemaVersion)) continue;
    const items = extractor.extractEntity(ref)?.attributes?.[2];
    if (!Array.isArray(items)) continue;
    const kept = items.filter((item) => typeof item === 'number' && !deleted.has(item));
    if (kept.length === items.length) continue;
    if (kept.length === 0) {
      if (editor.removeEntity(id)) report.prunedEntityCount++;
    } else {
      editor.setPositionalAttribute(id, 2, kept.map((item) => `#${item as number}`));
    }
  }
}

interface EffectiveCreatedRow {
  expressId: number;
  effectiveType: string;
  values: Array<IfcAttributeValue | string | undefined>;
}

function isPresentationLayerType(type: string): boolean {
  const upper = type.toUpperCase();
  return upper === 'IFCPRESENTATIONLAYERASSIGNMENT' || upper === 'IFCPRESENTATIONLAYERWITHSTYLE';
}

function sweepClosure(
  closure: ReadonlySet<number>,
  byId: IfcDataStore['entityIndex']['byId'],
  referrers: ReadonlyMap<number, ReadonlySet<number>>,
  deleted: Set<number>,
): void {
  let changed = true;
  while (changed) {
    changed = false;
    for (const id of closure) {
      if (deleted.has(id)) continue;
      const ref = byId.get(id);
      if (!ref || PROTECTED_TYPES.has(ref.type.toUpperCase())) continue;
      const incoming = referrers.get(id);
      let live = false;
      if (incoming) {
        for (const from of incoming) {
          if (!deleted.has(from)) { live = true; break; }
        }
      }
      if (!live) { deleted.add(id); changed = true; }
    }
  }
}

function singleAuthoredRef(value: IfcAttributeValue | string | undefined, refs: number[]): number | null {
  refs.length = 0;
  appendAuthoredEntityRefs(value, refs);
  return refs.length === 1 ? refs[0] : null;
}

function collectSourceStyledTargets(
  byId: IfcDataStore['entityIndex']['byId'],
  closure: ReadonlySet<number>,
  extractor: EntityExtractor,
  view: MutablePropertyView | null,
  schema: string | undefined,
): Map<number, number> {
  const targets = new Map<number, number>();
  const refs: number[] = [];
  for (const [id, ref] of byId) {
    if (closure.has(id) || ref.type.toUpperCase() !== 'IFCSTYLEDITEM') continue;
    if (view?.isDeleted?.(id)) continue;
    const effectiveType = view?.getEntityTypeMutation?.(id)?.newType ?? ref.type;
    if (effectiveType.toUpperCase() !== 'IFCSTYLEDITEM') continue;
    const pos = view?.getPositionalMutationsForEntity?.(id) ?? null;
    let itemId: number | null = null;
    if (pos?.has(0)) {
      itemId = singleAuthoredRef(pos.get(0), refs);
    } else {
      const named = view?.getAttributeMutationsForEntity ? writtenAttributeEdits(view, id, effectiveType, schema) : null;
      if (named?.has('Item')) {
        itemId = singleAuthoredRef(named.get('Item'), refs);
      } else {
        const raw = extractor.extractEntity(ref)?.attributes?.[0];
        if (typeof raw === 'number') itemId = raw;
      }
    }
    if (itemId !== null && itemId !== id && closure.has(itemId)) targets.set(id, itemId);
  }
  return targets;
}

function collectCreatedEffective(view: MutablePropertyView, schema: string | undefined): EffectiveCreatedRow[] {
  const created = typeof view.readNewEntities === 'function'
    ? view.readNewEntities()
    : typeof view.getNewEntities === 'function' ? view.getNewEntities() : [];
  const rows: EffectiveCreatedRow[] = [];
  for (const entity of created) {
    if (view.isDeleted?.(entity.expressId)) continue;
    const retype = view.getEntityTypeMutation?.(entity.expressId) ?? null;
    const effectiveType = retype?.newType ?? entity.type;
    const values: Array<IfcAttributeValue | string | undefined> = retype
      ? retypeSlots(entity.attributes, entity.type, retype.newType, schema)
      : entity.attributes.slice();
    if (typeof view.getAttributeMutationsForEntity === 'function') {
      const named = writtenAttributeEdits(view, entity.expressId, effectiveType, schema);
      if (named.size > 0) {
        const names = schemaAttributeNames(effectiveType, schema);
        for (const [name, value] of named) {
          const index = names.indexOf(name);
          if (index >= 0) values[index] = value;
        }
      }
    }
    const positional = view.getPositionalMutationsForEntity?.(entity.expressId) ?? null;
    if (positional) for (const [index, value] of positional) values[index] = value;
    rows.push({ expressId: entity.expressId, effectiveType, values });
  }
  return rows;
}

function collectOverlayStyledTargets(created: readonly EffectiveCreatedRow[], closure: ReadonlySet<number>): Map<number, number> {
  const targets = new Map<number, number>();
  const refs: number[] = [];
  for (const row of created) {
    if (row.effectiveType.toUpperCase() !== 'IFCSTYLEDITEM') continue;
    const itemId = singleAuthoredRef(row.values[0], refs);
    if (itemId !== null && itemId !== row.expressId && closure.has(itemId)) targets.set(row.expressId, itemId);
  }
  return targets;
}

function addReferrer(referrers: Map<number, Set<number>>, target: number, from: number): void {
  let set = referrers.get(target);
  if (!set) { set = new Set(); referrers.set(target, set); }
  set.add(from);
}

function addOverlayReferrers(
  view: MutablePropertyView,
  byId: IfcDataStore['entityIndex']['byId'],
  schema: string | undefined,
  created: readonly EffectiveCreatedRow[],
  closure: ReadonlySet<number>,
  referrers: Map<number, Set<number>>,
  overlayStyledTargets?: ReadonlyMap<number, number>,
  sourceStyledTargets?: ReadonlyMap<number, number>,
  referencedStyledItems?: Set<number>,
  excludeCreated?: ReadonlySet<number>,
): void {
  const refs: number[] = [];
  const recordRefs = (from: number, values: ReadonlyArray<IfcAttributeValue | string | undefined>): void => {
    refs.length = 0;
    for (const value of values) appendAuthoredEntityRefs(value, refs);
    for (const target of refs) {
      if (target === from) continue;
      if (closure.has(target)) addReferrer(referrers, target, from);
      if (referencedStyledItems && (sourceStyledTargets?.has(target) || overlayStyledTargets?.has(target))) {
        referencedStyledItems.add(target);
      }
    }
  };

  for (const row of created) {
    if (excludeCreated?.has(row.expressId)) continue;
    // Skip an unreferenced overlay IfcStyledItem's Item slot (0) in Stage 1 so
    // it does not pin dead geometry; Stage 2 drops it if its Item falls.
    recordRefs(row.expressId, overlayStyledTargets?.has(row.expressId) ? row.values.slice(1) : row.values);
  }

  const hasPositional = typeof view.getPositionalMutationsForEntity === 'function';
  const hasNamed = typeof view.getAttributeMutationsForEntity === 'function';
  if (!hasPositional && !hasNamed) return;
  for (const [id, ref] of byId) {
    if (view.isDeleted?.(id) || sourceStyledTargets?.has(id)) continue;
    const positional = hasPositional ? view.getPositionalMutationsForEntity(id) : null;
    const named = hasNamed ? view.getAttributeMutationsForEntity(id) : [];
    if ((!positional || positional.size === 0) && named.length === 0) continue;
    const values: Array<IfcAttributeValue | string | undefined> = [];
    if (positional) for (const value of positional.values()) values.push(value);
    if (named.length > 0) {
      const effectiveType = view.getEntityTypeMutation?.(id)?.newType ?? ref.type;
      const written = writtenAttributeEdits(view, id, effectiveType, schema, named);
      if (written.size > 0) {
        const names = schemaAttributeNames(effectiveType, schema);
        for (const [name, value] of written) {
          const index = names.indexOf(name);
          if (index >= 0 && positional?.has(index)) continue;
          values.push(value);
        }
      }
    }
    recordRefs(id, values);
  }
}

function hasPendingLayerItemsEdit(
  view: MutablePropertyView,
  id: number,
  sourceType: string,
  schema: string | undefined,
): boolean {
  if (view.isDeleted?.(id)) return true;
  const effectiveType = view.getEntityTypeMutation?.(id)?.newType ?? sourceType;
  if (!isPresentationLayerType(effectiveType)) return true;
  if (view.getPositionalMutationsForEntity?.(id)?.has(2)) return true;
  if (typeof view.getAttributeMutationsForEntity === 'function'
    && writtenAttributeEdits(view, id, effectiveType, schema).has('AssignedItems')) return true;
  return false;
}
