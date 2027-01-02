/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Collect overlay property and quantity edits into ExportPass for generation
 * and type-owned rewrites (#2475, #3184).
 */

import { sameSourceText, sourceSetText, type SourceSetText } from './step-property-set-source-text.js';
import type { IfcDataStore } from '@ifc-lite/parser';
import { ComplexPropertyBudget, extractQuantitiesOnDemand, extractTypeEntityOwnQuantities } from '@ifc-lite/parser';
import { collectDetachedSets, retainDetachedReferences } from './step-detached-sets.js';
import type { EffectiveChange, MutablePropertyView } from '@ifc-lite/mutations';
import { writableQuantitySets } from './quantity-values.js';
import { warnAboutRecords } from './record-warnings.js';
import type { PropertySet, Quantity, QuantitySet } from '@ifc-lite/data';
import { isTypeClass } from './type-owned-psets.js';
import { type PropertySetContext, getPropertySetName, getTypeOwnedHasPropertySetIds, remainsEmptySourcePropertySet } from './step-property-set-readers.js';
import { SharedSetDetachments, noteSourceSet, unmodifiedSourceMembers, editedSourceMemberUnits, type SourceMember, type SourceSetMap } from './step-pset-copy-on-write.js';
import { editedSourceEnumerations, type SourceEnumeration } from './step-property-set-enumerations.js';
import type { ExportPass, StepExportOptions } from './step-exporter.js';
import { overlayPropertyBase, readStorePropertyBase, refuseBlindSetEdits, storePropertyBase } from './step-overlay-property-base.js'; import { withCurrentSetNames } from './step-renamed-quantity-sets.js'; import { collectElementQuantitySets, linkStepQuantityMemberIds, retainQuantityMembers } from './step-quantity-set-sources.js'; import type { DefinedRelation } from './step-relation-splits.js';
import { restoreRejectedSourceMembers, writableListPropertySets } from './step-list-property-filter.js';
import { detachedRenameSources } from './step-detached-rename-sources.js';
import { collectRenameSources, memberReuseDestination } from './step-renamed-members.js';
import { attributeEdit } from './step-native-set-record.js';
import { hasLivePropertyEditForSet, renamedPropertySourceNames } from './step-renamed-set-carry.js';
import { liveSetMembers, refuseUnwritableMembers } from './step-pset-live-members.js';
import { separateSameNameSets } from './step-same-name-sets.js';
import { collectTypeQuantitySources, projectTypeQuantityEdits, retainTypeQuantityMembers } from './step-type-owned-quantities.js';
import type { EmptyPropertySetDeletions } from './step-empty-source-psets.js';
import { baseWithoutKeptReattached, keepsReattachedSet, liveNamedPropertySets, mergeReattachedSet, reattachedMembers, uniqueSourceSetIds, type ReattachedSet, type SetOffer } from './step-reattached-psets.js';

/** The mutation groupings `export()` builds before the collection phase runs. */
export interface PropertyMutationGroups {
  readonly detachedSets: readonly EffectiveChange[];
  readonly renamedOwners: ReadonlySet<number>;
  readonly entityPropMutations: Map<number, Set<string>>;
  readonly emptyDeletions: EmptyPropertySetDeletions;
  readonly entityQuantMutations: Map<number, Set<string>>;
  readonly relDefinesByEntity: Map<number, Array<{ relId: number; psetId: number }>>;
  /** Every effective IfcRelDefinesByProperties → its related objects and sets. */
  readonly relations: ReadonlyMap<number, DefinedRelation>;
}

/**
 * The exporter installs its quantity extractor once per view (#2487). It reads
 * this box so later exports can switch stores without calling setQuantityExtractor
 * again. A caller's replacement extractor ignores the box and stays installed.
 * Weak keys let the session be collected.
 */
export const exporterQuantityBase = new WeakMap<MutablePropertyView, { store: IfcDataStore }>();

/**
 * Collect what the overlay's property-set and quantity-set edits mean for this
 * export: which sets to regenerate (`pass.newPropertySets` /
 * `pass.newQuantitySets`), which source records to withhold
 * (`pass.skipPropertySetIds` / `pass.skipRelationshipIds`), and which type
 * objects need their `HasPropertySets` resolved later
 * (`pass.typeOwnedPsetNamesByEntity`, `…IdsByEntity`, `pass.rewrittenEntityIds`).
 *
 * The caller owns the `mutationView && options.applyMutations !== false` gate;
 * reaching here means overlay edits were both present and enabled.
 */
export function* collectPropertyAndQuantitySetMutations(
  pass: ExportPass,
  options: StepExportOptions,
  groups: PropertyMutationGroups,
  ctx: PropertySetContext,
): Generator<void, void> {
  let processed = 0;
  const { entityPropMutations, entityQuantMutations, relations } = groups;
  const mutationView = ctx.mutationView as MutablePropertyView;
  // A shared set reached by an edit is only withheld once nothing else is
  // left on it; see `step-pset-copy-on-write.ts` (#5794).
  const detachments = new SharedSetDetachments();
  const detachedOffers = new Map<number, SetOffer[]>();
  const relDefinesByEntity = collectDetachedSets(pass, ctx, options, groups, detachments, detachedOffers);
  const complexBudget = ComplexPropertyBudget.forInput(ctx.dataStore.source?.length ?? 0);
  // Collect modified property sets and find original psets to skip
  for (const [entityId, psetNames] of entityPropMutations) {
    if ((++processed & 15) === 0) yield;
    // A deleted entity must not cause the exporter to REMOVE anything.
    //
    // This is the other half of the dangling-reference class, and the half
    // `willBeEmitted` cannot reach: that predicate guards what gets ADDED,
    // and this loop's real work is deciding what gets SKIPPED. An edited
    // pset is replaced wholesale, so its original id goes into
    // `skipPropertySetIds` — but IFC exporters share one IfcPropertySet
    // between entities, and once the host is deleted there is no
    // replacement to take its place. The surviving entity's relation then
    // points at a container nobody wrote. Verified against main at
    // e6516991 (#2030's own merge): edit `Pset_WallCommon` on one of two
    // walls sharing it, delete that wall, and the export drops #11 while
    // #12 still names it. `retainSharedAtoms` rescues a shared ATOM one
    // level down; nothing rescues the shared container.
    //
    // Leaving the pset alone makes it an orphan when nothing else
    // references it, which is valid IFC. Its relation is dropped by the
    // sweep above, which handles a plain delete too — no pset edit needed.
    if (pass.effective.isDeleted(entityId)) continue;
    pass.modifiedEntities.add(entityId);
    // Same rule as the attribute loop below: an overlay-CREATED entity is
    // emitted once, by the new-entities pass, and already counted in
    // `newEntityCount` — as are the pset entities this loop goes on to
    // generate. Only the COUNT is guarded; the entity still records its
    // pset edits and still emits them.
    //
    // A NOMINATION, in both modes, never a count on its own: this site sees
    // a pset NAME the session touched, not whether that name resolves to
    // anything. `deletePropertySet(id, 'AName')` on a host that owns no such
    // set reaches here and changes nothing at all, and used to put "1
    // modification" in the header of a byte-identical file (#2474). What
    // settles it is the generator's `recordEmitted` and the skip branches'
    // `recordWithheld` below.
    if (!pass.isOverlayCreated(entityId) && pass.hasEmittableHostBytes(entityId)) {
      pass.modifications.nominate(entityId, 'property-set');
    }

    const relDefinedPsetNames = new Set<string>();
    const typeOwnedAffected = new Set<string>();
    const isType = isTypeClass(pass.effective.typeOf(entityId));
    const typeIds = isType ? pass.typeOwnedPsetIdsByEntity.get(entityId) ?? getTypeOwnedHasPropertySetIds(ctx, entityId, pass.effective) : [];
    let sourceSetOffers: SetOffer[] = [];
    const keptNamesakes = new Set<string>();
    const emptyOffers: SetOffer[] = [];
    const reattachedOffers: SetOffer[] = [];
    const keptEmptyTypeIds = new Set<number>();
    const removedEmptyTypeIds = new Set<number>();
    const detach = (setId: number, relId: number | undefined) => {
      if (relId === undefined) {
        detachments.withholdTypeOwned(setId, entityId);
      } else {
        detachments.detach(relId, setId, entityId);
        pass.modifications.recordWithheld(entityId, 'property-set');
      }
    };
    const deletedAttachments = groups.emptyDeletions.attachments.get(entityId);
    const reattached = groups.emptyDeletions.reattached.get(entityId);
    const entityRels = relDefinesByEntity.get(entityId) ?? [];
    const liveNamedPsets = liveNamedPropertySets(ctx, mutationView, entityId, entityRels, typeIds, reattached, groups.renamedOwners.has(entityId));
    const renameSources = groups.renamedOwners.has(entityId) ? renamedPropertySourceNames(mutationView, entityId) : undefined;
    const collect = (setId: number, relId?: number) => {
      const name = getPropertySetName(ctx, setId);
      const reattachedSet = reattached?.get(relId)?.has(setId);
      const recordDeleted = !reattachedSet && mutationView.isPropertySetDeleted?.(entityId, name ?? '', setId) === true;
      if (deletedAttachments?.get(relId)?.has(setId) || (recordDeleted
        && (!name || !mutationView.isPropertySetDeleted(entityId, name) || liveNamedPsets.has(name)))) {
        detach(setId, relId);
        if (relId === undefined) removedEmptyTypeIds.add(setId);
        return;
      }
      if (!name) return;
      // A sibling renamed into a vacated name keeps its own record (#15089).
      if (!reattachedSet && !recordDeleted && renameSources?.has(name) && attributeEdit(mutationView, setId, 2, 'Name') !== undefined
        && !hasLivePropertyEditForSet(mutationView, entityId, name)) {
        keptNamesakes.add(name);
        return;
      }
      if (relId !== undefined) relDefinedPsetNames.add(name);
      if (!psetNames.has(name)) return;
      if (remainsEmptySourcePropertySet(ctx, setId)) {
        emptyOffers.push([name, setId, relId]);
      } else if (keepsReattachedSet(ctx, mutationView, entityId, name, setId, Boolean(reattachedSet))) {
        reattachedOffers.push([name, setId, relId]);
      } else {
        sourceSetOffers.push([name, setId, relId]);
      }
    };
    for (const { relId, psetId } of entityRels) collect(psetId, relId);
    for (const id of typeIds) collect(id);

    const overlayBase = pass.isOverlayCreated(entityId)
      ? overlayPropertyBase(ctx, entityId, relDefinesByEntity.get(entityId)) : undefined;
    const storeBase = storePropertyBase(ctx.dataStore, mutationView, entityId);
    if (pass.willBeEmitted(entityId)) refuseBlindSetEdits(ctx.dataStore, mutationView, entityId, storeBase);
    const sourceBase = overlayBase?.properties.length ? overlayBase.properties : storeBase;
    const { base, live, unwritable, conflictLive } = liveSetMembers(ctx, mutationView, entityId,
      sourceSetOffers, sourceBase, complexBudget, groups.renamedOwners.has(entityId), keptNamesakes);
    const effectiveBase = baseWithoutKeptReattached(mutationView, entityId, base, reattachedOffers, sourceSetOffers);
    const allPsets = mutationView.getForEntity(entityId, effectiveBase ? () => effectiveBase : undefined);
    // A predefined set (`IfcDoorLiningProperties`, …) is never regenerated as an ordinary `IfcPropertySet`, even beside an ordinary namesake.
    let relevantPsets = allPsets.filter((pset: PropertySet) => psetNames.has(pset.name) && !pset.predefined);
    const listFilter = writableListPropertySets(
      mutationView, entityId, relevantPsets,
      () => effectiveBase ?? readStorePropertyBase(ctx.dataStore, mutationView, entityId),
      sourceSetOffers.reduce((m, [name]) => m.set(name, (m.get(name) ?? 0) + 1), new Map<string, number>()), live, groups.renamedOwners.has(entityId), pass.countSchema,
      pass.willBeEmitted(entityId) ? (warning) => warnAboutRecords(pass, [entityId], warning) : undefined,
    );
    if (listFilter.rejected.size > 0) pass.modifications.acknowledgeUndelivered(entityId, 'property-set');
    relevantPsets = listFilter.sets;
    if (listFilter.untouched.size > 0) sourceSetOffers = sourceSetOffers.filter(([name]) => !listFilter.untouched.has(name));
    for (const [name, setId, relId] of sourceSetOffers) { detach(setId, relId); if (relId === undefined) typeOwnedAffected.add(name); }
    // The copy references the source member of every property the session left alone, so it keeps its IFC class (#5794).
    const regeneratedPsetNames = new Set(relevantPsets.map((pset: PropertySet) => pset.name));
    const kept = groups.renamedOwners.has(entityId) && reattachedOffers.length > 0
      ? reattachedMembers(ctx, mutationView, entityId, reattachedOffers, complexBudget) : undefined;
    // A replacement HasPropertySets can remove the old set before the
    // selective-detachment pass sees it. Only this type's source sets qualify.
    const offers = detachedOffers.get(entityId) ?? [];
    if (isType && groups.renamedOwners.has(entityId) && !pass.isOverlayCreated(entityId)) {
      const current = new Set(typeIds);
      for (const id of getTypeOwnedHasPropertySetIds({ ...ctx, mutationView: null }, entityId, pass.effective)) {
        if (current.has(id) || pass.effective.isDeleted(id)) continue;
        const name = getPropertySetName(ctx, id);
        if (name) offers.push([name, id]);
      }
    }
    const detached = groups.renamedOwners.has(entityId)
      ? detachedRenameSources(ctx, mutationView, entityId, relevantPsets, offers) : undefined;
    const sourceSetIds = uniqueSourceSetIds(sourceSetOffers);
    const renames = detached && collectRenameSources(mutationView, entityId, relevantPsets, live, conflictLive, kept?.members, detached, sourceSetIds);
    const destination = renames?.destination ?? ((name: string) => name);
    const populatedNames = new Set(sourceSetOffers.map(([name]) => name));
    // A set attached again after its deletion stays as its record says. A set the
    // session wrote under the same name takes in the only one (#15365).
    const mergedSets = new Map<string, ReattachedSet>();
    for (const offer of reattachedOffers) {
      const [name, setId, relId] = offer;
      const at = relevantPsets.findIndex(set => set.name === name && set.properties.length > 0);
      const alone = !populatedNames.has(name) && !renames && reattachedOffers.filter(([other]) => other === name).length === 1;
      const merged = alone && at >= 0 ? mergeReattachedSet(ctx, mutationView, entityId, offer, relevantPsets[at], complexBudget) : undefined;
      if (merged) {
        relevantPsets[at] = merged.set;
        mergedSets.set(name, merged);
        populatedNames.add(name);
        sourceSetOffers.push(offer);
        detach(setId, relId);
        if (relId === undefined) typeOwnedAffected.add(name);
      } else if (relId === undefined) {
        keptEmptyTypeIds.add(setId);
      }
    }
    const filledNames = new Set(relevantPsets.filter(set => set.properties.length > 0).map(set => set.name));
    for (const offer of emptyOffers) {
      const [name, setId, relId] = offer;
      if (filledNames.has(name) && !populatedNames.has(name)) {
        sourceSetOffers.push(offer);
        detach(setId, relId);
        if (relId === undefined) typeOwnedAffected.add(name);
      } else if (relId === undefined) {
        keptEmptyTypeIds.add(setId);
      }
    }
    if (isType) {
      for (const name of psetNames) if (!relDefinedPsetNames.has(name) && !listFilter.untouched.has(name)) typeOwnedAffected.add(name);
      if (typeOwnedAffected.size || removedEmptyTypeIds.size) {
        pass.typeOwnedPsetNamesByEntity.set(entityId, typeOwnedAffected);
        pass.typeOwnedPsetIdsByEntity.set(entityId, typeIds.filter(id => !removedEmptyTypeIds.has(id)));
        pass.retainedEmptyTypePsets.set(entityId, keptEmptyTypeIds);
        pass.rewrittenEntityIds.add(entityId);
      }
    }
    const memberDestination = renames?.memberDestination ?? memberReuseDestination(mutationView, entityId, destination, relevantPsets, sourceSetIds);
    const sourceMembers = new Map<string, Map<string, Array<SourceMember | null>>>(Array.from(renames?.reused ?? [], ([k, v]) => [k, new Map(v)]));
    const sourceEnums = new Map<string, Map<string, SourceEnumeration>>();
    const sourceUnits = new Map<string, ReturnType<typeof editedSourceMemberUnits>>();
    const replaces: SourceSetMap = new Map();
    const sourceText = new Map<string, SourceSetText>();
    const allowUnwritableText = Boolean(ctx.entityExtractor) || !pass.willBeEmitted(entityId);
    for (const [sourceName, psetId, relId] of sourceSetOffers) {
      const psetName = destination(sourceName);
      if (!psetName || !regeneratedPsetNames.has(psetName)) continue;
      const noted = noteSourceSet(replaces, psetName, psetId, relId);
      if (noted === 'first') {
        if (!renames?.renamedDestinations.has(psetName) && memberDestination(sourceName, psetId) === psetName) {
          const untouched = unmodifiedSourceMembers(mutationView, entityId, psetName, live.get(sourceName) ?? []);
          restoreRejectedSourceMembers(mutationView, entityId, psetName, live.get(sourceName) ?? [], listFilter.rejected.get(psetName), untouched);
          for (const [name, rows] of renames?.reused.get(psetName) ?? []) untouched.set(name, rows);
          sourceMembers.set(psetName, untouched);
        }
        const text = sourceSetText(ctx, psetId, false, allowUnwritableText);
        if (text) sourceText.set(psetName, text);
      } else if (noted === 'conflict') {
        sourceMembers.set(psetName, new Map(renames?.reused.get(psetName)));
        // Two sets of one name that say the same thing agree on it; only a disagreement leaves the copy without either.
        if (!sameSourceText(sourceText.get(psetName), sourceSetText(ctx, psetId, false, allowUnwritableText))) sourceText.delete(psetName);
      }
    }
    for (const [name, source] of detached?.whole ?? []) {
      if (isType && !source.relIds.length) detachments.withholdTypeOwned(source.setId, entityId);
      replaces.set(name, source);
      const text = sourceSetText(ctx, source.setId, false, allowUnwritableText);
      if (text) sourceText.set(name, text);
    }
    for (const [name, { members }] of mergedSets) sourceMembers.set(name, members);
    for (const set of relevantPsets) {
      const source = set.renamedFrom ?? set.name;
      const members = renames?.metadata.get(set.name)
        ?? (replaces.get(set.name) !== null && memberDestination(source, replaces.get(set.name)?.setId) === set.name ? live.get(source) : undefined);
      if (!members) continue;
      sourceEnums.set(set.name, editedSourceEnumerations(ctx, mutationView, entityId, set.name, members));
      sourceUnits.set(set.name, editedSourceMemberUnits(mutationView, entityId, set.name, members));
    }
    const refused = new Map(unwritable);
    for (const source of [...(kept ? [kept] : []), ...(detached ? [detached] : []), ...mergedSets.values()]) {
      for (const [name, entries] of source.unwritable) refused.set(name, [...(refused.get(name) ?? []), ...entries]);
    }
    refuseUnwritableMembers(mutationView, entityId, relevantPsets, refused, sourceMembers,
      pass.willBeEmitted(entityId), options.deltaOnly === true, destination, renames?.moved);
    if (renames?.unrecoverable && pass.willBeEmitted(entityId)) throw renames.unrecoverable;
    if (relevantPsets.length > 0) {
      const regenerated = { entityId, psets: relevantPsets, sourceMembers, sourceEnums, sourceUnits, replaces, sourceText };
      // A rename moves members between sets, so its owner's sets of one name keep the lookup by name.
      pass.newPropertySets.push(...(renames ? [regenerated]
        : separateSameNameSets(ctx, mutationView, regenerated, sourceSetOffers, base, allowUnwritableText)));
    }
  }

  // Collect modified quantity sets (only if quantities are included)
  if (options.includeQuantities === false) entityQuantMutations.clear();
  // Install a boxed store-backed quantity extractor once when absent (#2487)
  // so overlays without a base do not drop untouched sibling quantities.
  // Re-pointing the box handles a reused view on a new store without
  // overwriting a caller-installed extractor. Probe `hasQuantityBase` and
  // `setQuantityExtractor` for duck-typed/older views.
  const quantityView = mutationView;
  if (
    entityQuantMutations.size > 0 &&
    typeof quantityView.setQuantityExtractor === 'function' &&
    typeof quantityView.hasQuantityBase === 'function'
  ) {
    const installed = exporterQuantityBase.get(quantityView);
    if (installed) {
      // Ours, or a caller's that replaced ours: re-pointing the box is a
      // no-op in the second case, and calling the setter again is what
      // would not be.
      installed.store = ctx.dataStore;
    } else if (!quantityView.hasQuantityBase()) {
      const box = { store: ctx.dataStore };
      quantityView.setQuantityExtractor((id, live) => {
        const store = (live && exporterQuantityBase.get(live))?.store ?? box.store;
        // @raw-entity-enumeration-ok immutable SOURCE quantity-base dispatch; current Type ownership is resolved separately below
        return isTypeClass(store.entityIndex.byId.get(id)?.type)
          ? extractTypeEntityOwnQuantities(store, id) : extractQuantitiesOnDemand(store, id, live);
      });
      exporterQuantityBase.set(quantityView, box);
    }
  }
  for (const [entityId, qsetNames] of entityQuantMutations) {
    if ((++processed & 15) === 0) yield;
    // Same rule as the property loop above: a deleted entity removes nothing.
    if (pass.effective.isDeleted(entityId)) continue;
    pass.modifiedEntities.add(entityId);
    // See the property loop above — an overlay-created entity is counted as
    // new, not modified. The pset loop's own nomination no longer has to be
    // excluded to avoid a double count: the ledger settles per ENTITY, so a
    // host with both a pset and a qset edit counts once whatever is
    // nominated. Nominating both buys the opposite — an accurate warning
    // when the qset half is the half a delta cannot carry.
    //
    // Settled from effect like its property-set twin (#2474). The reachable
    // no-op here is an UNDONE quantity-set creation whose name matches NO
    // source set: `getMutations()` is append-only, so the `CREATE_QUANTITY`
    // record still names the qset after `removeQuantityMutation` has taken
    // it out of the overlay, and the generator below then finds nothing to
    // write. The same undo against a COLLIDING name is not a no-op — it
    // withholds the source set's lines — which is what the skip loop's
    // `recordWithheld` below settles.
    if (!pass.isOverlayCreated(entityId) && pass.hasEmittableHostBytes(entityId)) {
      pass.modifications.nominate(entityId, 'quantity-set');
    }

    const typeOwned = isTypeClass(pass.effective.typeOf(entityId));
    const typeProjection = typeOwned
      ? projectTypeQuantityEdits(pass, ctx, entityId, qsetNames, relDefinesByEntity.get(entityId) ?? []) : undefined;
    const overlayBase = pass.isOverlayCreated(entityId)
      ? overlayPropertyBase(ctx, entityId, relDefinesByEntity.get(entityId)) : undefined;
    const allQsets = typeProjection?.qsets ?? withCurrentSetNames(ctx, entityId, relDefinesByEntity.get(entityId), qsetNames,
      mutationView.getQuantitiesForEntity(entityId, overlayBase?.quantities.length ? () => overlayBase.quantities : undefined, true));
    let relevantQsets = allQsets.filter((qset: QuantitySet) => qsetNames.has(qset.name));
    let stepMembers: Map<Quantity, number> | undefined;
    relevantQsets = writableQuantitySets(mutationView, entityId, relevantQsets,
      () => {
        const source = typeProjection?.base ?? overlayBase?.quantities ?? extractQuantitiesOnDemand(ctx.dataStore, entityId);
        stepMembers = linkStepQuantityMemberIds(pass, ctx, relevantQsets, source);
        return source;
      },
      (id, _set, _name, warning, detail) => warnAboutRecords(pass, [id], detail ?? warning), 'STEP', q => stepMembers?.get(q), typeProjection?.carried);

    const typeCopy = typeOwned
      ? collectTypeQuantitySources(pass, ctx, entityId, relevantQsets, qsetNames, detachments, typeProjection?.carried) : undefined;
    if (typeCopy) relevantQsets = typeCopy.qsets;
    if (!typeOwned) collectElementQuantitySets(pass, ctx, entityId, relevantQsets, allQsets, relDefinesByEntity.get(entityId) ?? [], detachments);
    else if (relevantQsets.length > 0) pass.newQuantitySets.push({ entityId, qsets: relevantQsets, sourceSets: typeCopy?.sourceSets, replaces: new Map() });
  }

  // Both loops have named every shared relation they reached; only now is it
  // known which of them still relate somebody else.
  detachments.settle(pass, ctx, { relations, relDefinesByEntity: groups.relDefinesByEntity });
  if (groups.detachedSets.length) retainDetachedReferences(pass, ctx);
  retainQuantityMembers(pass);
  // The native type copy may retain opaque members absent from the numeric projection.
  retainTypeQuantityMembers(pass, ctx);
}
