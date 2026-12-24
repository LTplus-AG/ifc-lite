/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The collection phase of `StepExporter.export()` (#2475, the collection
 * block): builds the visible-only closure (`pass.allowedEntityIds` /
 * `hiddenProductIds`), groups the overlay's mutation history by entity and
 * kind, and applies the georeferencing edits. Nothing here WRITES a STEP
 * line — every write happens in a later phase (`step-source-iteration.ts`,
 * `step-property-sets.ts`, `step-georeferencing.ts`'s own new-entity lines,
 * `step-overlay-entities.ts`) that reads what this phase left on `pass`.
 *
 * `PropertyMutationGroups` (`step-property-set-collection.ts`) already names the
 * boundary this module sits behind: "the mutation groupings `export()`
 * builds before the collection phase runs." This is that builder, plus the
 * two collection calls (`buildRelDefinesByPropertiesIndex` /
 * `collectPropertyAndQuantitySetMutations`) it was already handing them to.
 *
 * `hasAnyUnreadableSourceRef` and the `mayNameOmittedRefs` /
 * `isOmittedFromOutput` predicates it feeds do NOT live here: they read
 * `pass.effective` and this phase's OUTPUT (`allowedEntityIds`,
 * `overlayActive`), but nothing in THIS module reads them back, so moving them
 * here would not shrink a dependency, only relocate it. That argument was
 * always about this module specifically. They live in
 * `step-omission-predicates.ts`, called from `export()` immediately after this
 * phase returns (#2475).
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { SetRenameConflictError, type EffectiveChange, type MutablePropertyView } from '@ifc-lite/mutations';
import { collectReferencedEntityIds, getVisibleEntityIds } from './reference-collector.js';
import { collectStyleEntities } from './style-closure.js';
import { collectGeoreferencingEntities } from './georef-closure.js';
import { getSubsetEntityIds } from './subset-roots.js';
import { buildRelDefinesByPropertiesIndex } from './step-property-set-index.js';
import { collectPropertyAndQuantitySetMutations } from './step-property-set-collection.js';
import { nominateViewBaseQuantitySets } from './step-derived-quantities.js';
import { getCurrentQuantitySetName, getElementQuantityName, getTypeOwnedHasPropertySetIds, type PropertySetContext } from './step-property-set-readers.js';
import { isTypeClass } from './type-owned-psets.js';
import { applyGeoreferencingMutations, type GeorefContext } from './step-georeferencing.js';
import { splitRelationsForIfc2x3, type DefinedRelation } from './step-relation-splits.js';
import { isOmittedFromPassOutput } from './step-omission-predicates.js';
import type { ExportPass, StepExportOptions } from './step-exporter.js';

/**
 * The exporter state this phase cannot read off the pass.
 *
 * `propertySetContext` and `georefContext` are thunks, not values, matching
 * every other call site of theirs in `export()`: this phase calls
 * `propertySetContext()` twice (once for `buildRelDefinesByPropertiesIndex`,
 * once for `collectPropertyAndQuantitySetMutations`) and moving that call
 * out from under the two sites — deriving one value up front instead —
 * would be a behaviour change nothing here asked for.
 */
export interface CollectionContext {
  readonly dataStore: IfcDataStore;
  readonly mutationView: MutablePropertyView | null;
  readonly propertySetContext: () => PropertySetContext;
  readonly georefContext: (deltaOnly: boolean) => GeorefContext;
}

/**
 * Populate `pass` with everything the overlay's edits and `options` imply,
 * in place. The caller owns three gates and this phase does not re-derive
 * any of them: `applyMutations` (`options.applyMutations !== false`, read
 * once in `export()` — see the "read ONCE" comment there for why a second
 * read would be a bug, not a style choice), `options.visibleOnly`, and
 * `options.georefMutations`.
 */
export function collectModifications(
  pass: ExportPass,
  options: StepExportOptions,
  applyMutations: boolean,
  ctx: CollectionContext,
): void {
  if (options.subsetEntityIds && options.visibleOnly) {
    throw new Error(
      'StepExportOptions.subsetEntityIds and visibleOnly are mutually exclusive: '
      + 'each computes its own root set and hiddenProductIds/allowedEntityIds pair, '
      + 'so combining them would make one silently overwrite the other\'s closure.',
    );
  }

  if (options.subsetEntityIds && ctx.dataStore.source) {
    // Anonymized-subset export (#2934): the seed set is caller-supplied
    // rather than derived from viewer visibility, but the CLOSURE mechanics —
    // walk from roots, exclude everything else, collect style entities — are
    // exactly `visibleOnly`'s, so both branches end in `applyExportClosure`.
    const subset = getSubsetEntityIds(
      pass.effective,
      options.subsetEntityIds,
      options.subsetIdentifyingTypes,
    );
    applyExportClosure(pass, ctx, subset.roots, subset.excludedIds);
  } else if (options.visibleOnly && ctx.dataStore.source) {
    const visible = getVisibleEntityIds(
      ctx.dataStore,
      options.hiddenEntityIds ?? new Set(),
      options.isolatedEntityIds ?? null,
      pass.effective,
    );
    applyExportClosure(pass, ctx, visible.roots, visible.hiddenProductIds);
  }

  let definedRelations: ReadonlyMap<number, DefinedRelation> | undefined;
  // Process mutations if we have a mutation view
  if (ctx.mutationView && applyMutations) {
    const mutationView = ctx.mutationView;
    const mutations = mutationView.getMutations();
    for (const warning of mutationView.getRenameWarnings?.() ?? []) {
      if (!pass.warnings.includes(warning)) pass.warnings.push(warning);
    }

    // Attribute values come from the *overlay*, never from the mutation
    // history. The history is append-only and undo writes its reverse edit
    // with `skipHistory: true`, so a superseded UPDATE_ATTRIBUTE record keeps
    // its stale `newValue` forever — replaying it resurrects edits the user
    // undid (#1957). The overlay is what the editor shows, and it is already
    // the source for psets, quantities, positional attributes and retypes
    // below, so attributes were the sole outlier.
    for (const [entityId, attrs] of mutationView.getAttributeMutationsByEntity()) {
      pass.modifiedEntities.add(entityId);
      let target = pass.modifiedAttributes.get(entityId);
      if (!target) {
        target = new Map();
        pass.modifiedAttributes.set(entityId, target);
      }
      for (const [name, value] of attrs) target.set(name, value);
    }

    // Group mutations by entity, separating property vs quantity mutations
    const renamedOwners = new Set<number>();
    const entityPropMutations = new Map<number, Set<string>>();
    const entityQuantMutations = new Map<number, Set<string>>();
    for (const mutation of mutations) {
      // Handled above, off the overlay. Skipped explicitly because an
      // UPDATE_ATTRIBUTE record can also carry a `psetName` (georef fields
      // encode their target entity there) and must not be mistaken for a
      // property-set edit.
      if (mutation.type === 'UPDATE_ATTRIBUTE') continue;

      if (!mutation.psetName || mutation.setGlobalId !== undefined
        || mutation.type === 'DETACH_PROPERTY_SET' || mutation.type === 'DETACH_QUANTITY_SET') continue;
      if (mutation.propertyRename || mutation.renameRemoval) renamedOwners.add(mutation.entityId);

      const isQuantity = mutation.type === 'CREATE_QUANTITY' || mutation.type === 'UPDATE_QUANTITY'
        || mutation.type === 'DELETE_QUANTITY' || mutation.type === 'DELETE_QUANTITY_SET';
      const targetMap = isQuantity ? entityQuantMutations : entityPropMutations;

      if (!targetMap.has(mutation.entityId)) {
        targetMap.set(mutation.entityId, new Set());
      }
      targetMap.get(mutation.entityId)!.add(mutation.psetName);
    }
    const detachedSets: EffectiveChange[] = [];
    collectEffectiveSetChanges(mutationView, entityPropMutations, renamedOwners, detachedSets);
    if (options.includeQuantities !== false) nominateViewBaseQuantitySets(mutationView, entityQuantMutations);

    // Build a reverse index of IfcRelDefinesByProperties → (relId, psetId)
    // pairs keyed on each related entity. The two property/quantity loops
    // below previously walked every entity in `entityIndex.byId` per
    // modified entity (O(E·N)); the index keeps the per-entity step
    // O(K) where K is the number of rels referencing that entity.
    const setCtx = ctx.propertySetContext();
    const { byEntity: relDefinesByEntity, relations } = buildRelDefinesByPropertiesIndex(setCtx, pass.effective);
    definedRelations = relations;
    if (options.includeQuantities !== false && entityQuantMutations.size > 0 && mutationView.hasQuantityBase?.() === false) {
      checkUnbackedQuantityRenames(pass, setCtx, mutationView, mutations, entityQuantMutations, relDefinesByEntity);
    }

    // A source IfcRelDefinesByProperties whose EVERY related object the
    // session deleted has nothing left to relate, and emitting it leaves a
    // `#id` pointing at a record the export skipped. Dropped only when all of
    // them are gone: a rel that still names a live entity is that entity's
    // only link to its psets, and nothing here rewrites a RelatedObjects list.
    for (const [relId, { related }] of relations) {
      if (related.length > 0 && related.every((id) => pass.effective.isDeleted(id))) {
        pass.skipRelationshipIds.add(relId);
      }
    }

    collectPropertyAndQuantitySetMutations(
      pass,
      options,
      { entityPropMutations, entityQuantMutations, relDefinesByEntity, relations, renamedOwners, detachedSets },
      ctx.propertySetContext(),
    );

    for (const [entityId] of pass.modifiedAttributes) {
      // An overlay-CREATED entity carrying attribute edits is emitted once,
      // by the new-entities pass, and already counted in `newEntityCount`.
      // Counting it here too made the header claim two affected entities for
      // one created-then-renamed wall.
      if (pass.isOverlayCreated(entityId)) continue;
      // A source entity with no bytes never gets its line rewritten (the
      // source-iteration pass skips it), so an attribute edit against it
      // must not inflate the count either.
      if (!pass.hasEmittableHostBytes(entityId)) continue;
      // Under `deltaOnly` this only NOMINATES the host's ATTRIBUTE edits:
      // nothing writes an in-place attribute edit into a delta except the
      // type-object line rewrite, so the ledger drops it at settle time
      // unless that pass reports having carried it (#2462). That nomination
      // is deliberately made at INTENT: the per-kind warning exists to NAME
      // an edit the delta could not carry, and an undeliverable edit is
      // exactly the one that must still be named.
      //
      // A FULL export has no such warning, so an edit that resolved to
      // nothing has nothing to say and nothing to claim — it waits for the
      // rewrite instead. `setAttribute` to the value already in the slot, and
      // `setAttribute` naming a slot the class does not declare, both leave
      // the line byte-identical and used to count anyway (#2483).
      //
      // Recorded unconditionally. It used to be skipped for a host that also
      // had a pset or qset edit, because the count was per entity and the
      // other loop had already nominated it — which is exactly what let a
      // pset emission mark the rename delivered and suppress its warning. The
      // ledger de-duplicates the COUNT per entity now, so the two edits can
      // and must be nominated separately.
      pass.inPlaceNominees.attribute.add(entityId);
      if (options.deltaOnly === true) pass.modifications.nominate(entityId, 'attribute');
    }
  }

  if (pass.schema === 'IFC2X3' && (definedRelations || pass.converting)) {
    // Without `applyMutations` the file is written as opened, so the session's edits must not be read here.
    const setContext = pass.overlayActive ? ctx.propertySetContext() : { ...ctx.propertySetContext(), mutationView: null };
    splitRelationsForIfc2x3(pass, options, setContext,
      definedRelations ?? buildRelDefinesByPropertiesIndex(setContext, pass.effective).relations,
      id => !isOmittedFromPassOutput(pass, id));
  }

  // Process georeferencing mutations (only when applyMutations is enabled)
  if (applyMutations && options.georefMutations) {
    const before = pass.warnings.length;
    applyGeoreferencingMutations(pass, options.georefMutations, ctx.georefContext(options.deltaOnly === true));
    pass.georeferencingWarnings.push(...pass.warnings.slice(before));
  }
}

function addSetTarget(map: Map<number, Set<string>>, entityId: number, setName: string): void {
  if (!setName) return;
  let sets = map.get(entityId);
  if (!sets) map.set(entityId, sets = new Set());
  sets.add(setName);
}

/** Enumerate effective detachments and property/set renames when a restored overlay has no journal. */
function collectEffectiveSetChanges(
  mutationView: MutablePropertyView,
  entityPropMutations: Map<number, Set<string>>,
  renamedOwners: Set<number>,
  detachedSets: EffectiveChange[],
): void {
  if (typeof mutationView.getEffectiveChanges !== 'function') return;
  const recordRenameRow = (
    entityId: number,
    setName: string,
    mut: ReturnType<NonNullable<MutablePropertyView['getPropertyMutation']>> | undefined,
  ) => {
    if (!mut?.renamedFrom && !mut?.renameDestination && !mut?.renameRemoval) return;
    renamedOwners.add(entityId);
    addSetTarget(entityPropMutations, entityId, setName);
    if (mut.renamedFrom?.psetName) addSetTarget(entityPropMutations, entityId, mut.renamedFrom.psetName);
  };
  let setsByEntity: Map<number, ReturnType<MutablePropertyView['getForEntity']>> | undefined;
  for (const change of mutationView.getEffectiveChanges()) {
    if (change.setName === undefined) continue;
    if (change.setGlobalId !== undefined) {
      detachedSets.push(change);
      continue;
    }
    if (change.kind === 'property' && change.name) {
      recordRenameRow(
        change.entityId,
        change.setName,
        mutationView.getPropertyMutation?.(change.entityId, change.setName, change.name),
      );
      continue;
    }
    if (change.kind !== 'pset-added' && change.kind !== 'pset-deleted') continue;
    for (const [, mut] of mutationView.getPropertyMutationsForSet?.(change.entityId, change.setName) ?? []) {
      recordRenameRow(change.entityId, change.setName, mut);
    }
    if (change.kind === 'pset-added' && typeof mutationView.getForEntity === 'function') {
      setsByEntity ??= new Map();
      let sets = setsByEntity.get(change.entityId);
      if (!sets) setsByEntity.set(change.entityId, sets = mutationView.getForEntity(change.entityId, () => []));
      const added = sets.find((set) => set.name === change.setName);
      if (added?.renamedFrom) {
        renamedOwners.add(change.entityId);
        addSetTarget(entityPropMutations, change.entityId, added.name);
        addSetTarget(entityPropMutations, change.entityId, added.renamedFrom);
      }
    }
  }
}

/** Guard standalone views without a quantityExtractor from silently orphaning prior quantity edits on set rename (#15089). */
function checkUnbackedQuantityRenames(
  pass: ExportPass, ctx: PropertySetContext, view: MutablePropertyView,
  mutations: ReturnType<MutablePropertyView['getMutations']>,
  entityQuantMutations: Map<number, Set<string>>,
  relDefinesByEntity: Map<number, Array<{ relId: number; psetId: number }>>,
): void {
  const conflicts: Array<{ kind: 'quantity'; recordId: number; entityId: number; before: string; after: string; members: readonly string[]; reason: 'pending-on-source' | 'pending-on-target' | 'deleted-source' | 'deleted-target' }> = [];
  const isQuantMut = (t: string) => t === 'CREATE_QUANTITY' || t === 'UPDATE_QUANTITY' || t === 'DELETE_QUANTITY' || t === 'DELETE_QUANTITY_SET';
  for (const [entityId, names] of entityQuantMutations) {
    if (pass.effective.isDeleted(entityId)) continue;
    const setIds = (relDefinesByEntity.get(entityId) ?? []).map(r => r.psetId);
    if (isTypeClass(pass.effective.typeOf(entityId))) setIds.push(...getTypeOwnedHasPropertySetIds(ctx, entityId, pass.effective));
    for (const recordId of setIds) {
      if (pass.effective.typeOf(recordId) !== 'IFCELEMENTQUANTITY') continue;
      let renameIdx = -1;
      for (let i = mutations.length - 1; i >= 0; i--) {
        const m = mutations[i]!;
        if (!m.undone && m.entityId === recordId && ((m.type === 'UPDATE_ATTRIBUTE' && m.attributeName === 'Name') || (m.type === 'UPDATE_POSITIONAL_ATTRIBUTE' && m.attributeName === '@2'))) { renameIdx = i; break; }
      }
      if (renameIdx < 0) continue;
      const before = getElementQuantityName(ctx, recordId) ?? '', after = getCurrentQuantitySetName(ctx, recordId) ?? '';
      if (!before || after === before) continue;
      const priorSetMut = (s: string) => mutations.some((m, i) => i < renameIdx && !m.undone && m.entityId === entityId && m.psetName === s && isQuantMut(m.type));
      const priorMembers = (s: string): string[] => {
        const live = new Set((view.getQuantitiesForEntity(entityId, () => [], true).find(q => q.name === s)?.quantities ?? []).map(q => q.name));
        const found = new Set<string>();
        for (let i = 0; i < renameIdx; i++) {
          const m = mutations[i]!;
          if (!m.undone && m.entityId === entityId && m.psetName === s && m.propName && isQuantMut(m.type) && (live.has(m.propName) || view.getQuantityMutation?.(entityId, s, m.propName))) found.add(m.propName);
        }
        return [...found].sort();
      };
      const check = (setName: string, delReason: 'deleted-source' | 'deleted-target', editReason: 'pending-on-source' | 'pending-on-target'): void => {
        if (view.isQuantitySetDeleted?.(entityId, setName) && priorSetMut(setName)) conflicts.push({ kind: 'quantity', recordId, entityId, before, after, members: [], reason: delReason });
        else if (names.has(setName)) { const members = priorMembers(setName); if (members.length > 0) conflicts.push({ kind: 'quantity', recordId, entityId, before, after, members, reason: editReason }); }
      };
      check(before, 'deleted-source', 'pending-on-source');
      if (after !== '') check(after, 'deleted-target', 'pending-on-target');
    }
  }
  if (conflicts.length > 0) throw new SetRenameConflictError(conflicts);
}

/**
 * The closure tail shared by `visibleOnly` and `subsetEntityIds`: seed
 * `pass.hiddenProductIds` with `excludeIds` (load-bearing BEFORE the walk —
 * `pass.isRefExcludedDuringClosureWalk` reads it, per `step-pass-builder.ts`),
 * walk the forward reference closure from `roots`, then collect the
 * `IFCSTYLEDITEM`/`IFCSTYLEDREPRESENTATION` entities the forward walk cannot
 * reach on its own (nothing references a styled item back).
 *
 * Extracted verbatim from the pre-#2934 `visibleOnly` branch — same three
 * statements, same argument order — so that branch's output is byte-identical
 * to before; the ONLY new caller is `subsetEntityIds`.
 */
function applyExportClosure(
  pass: ExportPass,
  ctx: CollectionContext,
  roots: Set<number>,
  excludeIds: Set<number>,
): void {
  pass.hiddenProductIds = excludeIds;
  pass.allowedEntityIds = collectReferencedEntityIds(
    roots,
    ctx.dataStore.source,
    pass.effective,
    excludeIds,
    pass.isRefExcludedDuringClosureWalk,
  );
  // Second pass: collect IFCSTYLEDITEM/layer-assignment entities that
  // reference included geometry. These reference geometry items but nothing
  // references them back, so the forward closure misses them. `excludeIds`
  // is passed through — see `style-closure.ts` for why a shared
  // IFCPRESENTATIONLAYERASSIGNMENT (one CAD layer naming both a visible and
  // a hidden product's geometry) needs it, not just the styled-item case.
  collectStyleEntities(
    pass.allowedEntityIds,
    ctx.dataStore.source,
    { byId: pass.effective, byType: pass.effective.byType },
    excludeIds,
  );
  // Third pass: collect IFCMAPCONVERSION (+ its IFCPROJECTEDCRS) when the
  // context it converts is already in the closure. IfcMapConversion.SourceCRS
  // points AT the context, never the other way, so the forward closure never
  // reaches it — without this a visible-only/subset export of a georeferenced
  // model silently drops its georeferencing. `excludeIds` is passed through so
  // a deliberately-excluded map conversion (e.g. `subset-roots.ts`'s
  // `IDENTIFYING_TYPES` when the anonymize-export "remove georeferencing"
  // option is on) stays excluded rather than being resurrected here.
  collectGeoreferencingEntities(
    pass.allowedEntityIds,
    ctx.dataStore.source,
    { byId: pass.effective, byType: pass.effective.byType },
    excludeIds,
  );
}
