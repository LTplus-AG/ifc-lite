/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { EffectiveChange } from '@ifc-lite/mutations';
import type { ExportPass, StepExportOptions } from './step-exporter.js';
import { currentSetLine, decodeNativeSetLine } from './step-native-set-record.js';
import type { PropertyMutationGroups } from './step-property-set-collection.js';
import { namedExpressIds } from './step-ref-scan.js';
import { isOmittedFromPassOutput } from './step-omission-predicates.js';
import { entityLineText, getTypeOwnedHasPropertySetIds, type PropertySetContext } from './step-property-set-readers.js';
import type { SharedSetDetachments } from './step-pset-copy-on-write.js';
import { isTypeClass } from './type-owned-psets.js';

/** A selective deletion changes ownership only. Sending the name through the
 * regeneration path would replace every namesake on this host (#13829). */
export function collectDetachedSets(
  pass: ExportPass, ctx: PropertySetContext, options: StepExportOptions,
  groups: PropertyMutationGroups, detachments: SharedSetDetachments,
): PropertyMutationGroups['relDefinesByEntity'] {
  if (!groups.detachedSets.length) return groups.relDefinesByEntity;
  const attached = new Map(groups.relDefinesByEntity);
  const identities = new Map<number, readonly unknown[]>();
  function matches(id: number, change: EffectiveChange): boolean {
    const type = change.kind === 'pset-deleted' ? 'IFCPROPERTYSET' : 'IFCELEMENTQUANTITY';
    if (pass.effective.typeOf(id) !== type || pass.effective.isDeleted(id)) return false;
    let identity = identities.get(id);
    if (!identity) {
      // Select against the same source identity the extractor saw. Native
      // edits to the definition still belong to its remaining owners.
      const line = entityLineText(ctx, id) ?? currentSetLine(ctx, id);
      if (!line) return false;
      identity = decodeNativeSetLine(line, id).attributes.slice(0, 3);
      identities.set(id, identity);
    }
    return identity[0] === change.setGlobalId && identity[2] === change.setName;
  }

  for (const change of groups.detachedSets) {
    const { entityId } = change;
    const property = change.kind === 'pset-deleted';
    if (pass.effective.isDeleted(entityId) || (!property && options.includeQuantities === false)) continue;
    const kind = property ? 'property-set' : 'quantity-set';
    let changed = false;
    const rels = attached.get(entityId);
    if (rels) attached.set(entityId, rels.filter(({ relId, psetId }) => {
      if (!matches(psetId, change)) return true;
      detachments.detach(relId, psetId, entityId);
      pass.modifications.recordWithheld(entityId, kind);
      changed = true;
      return false;
    }));
    if (isTypeClass(pass.effective.typeOf(entityId))) {
      const ids = pass.typeOwnedPsetIdsByEntity.get(entityId) ?? getTypeOwnedHasPropertySetIds(ctx, entityId, pass.effective);
      const kept = ids.filter(id => {
        if (!matches(id, change)) return true;
        detachments.withholdTypeOwned(id, entityId);
        return false;
      });
      if (kept.length !== ids.length) {
        pass.typeOwnedPsetIdsByEntity.set(entityId, kept);
        if (property) {
          if (!pass.typeOwnedPsetNamesByEntity.has(entityId)) pass.typeOwnedPsetNamesByEntity.set(entityId, new Set());
        } else if (!pass.typeOwnedQuantityIdsByEntity.has(entityId)) pass.typeOwnedQuantityIdsByEntity.set(entityId, new Map());
        pass.rewrittenEntityIds.add(entityId);
        changed = true;
      }
    }
    if (!changed) continue;
    pass.modifiedEntities.add(entityId);
    if (!pass.isOverlayCreated(entityId) && pass.hasEmittableHostBytes(entityId)) pass.modifications.nominate(entityId, kind);
  }
  return attached;
}

/** An orphaned definition may still be referenced outside ownership, e.g.
 * by IfcRelDefinesByTemplate. Retain its member graph as well. Scan once
 * per selective export, never per detached owner. */
export function retainDetachedReferences(pass: ExportPass, ctx: PropertySetContext): void {
  const omitted = pass.skipPropertySetIds;
  if (!omitted.size) return;
  const pending: number[] = [];
  function visit(id: number): void {
    const line = currentSetLine(ctx, id);
    if (!line) return;
    for (const ref of namedExpressIds(line.slice(line.indexOf('(')), omitted)) {
      if (omitted.delete(ref)) pending.push(ref);
    }
  }
  for (const ids of pass.effective.byType.values()) {
    for (const id of ids) {
      if (omitted.has(id) || pass.skipRelationshipIds.has(id) || isOmittedFromPassOutput(pass, id)) continue;
      // The source HasPropertySets still lists the removed ids. Ownership
      // was settled against the rewritten list by SharedSetDetachments.
      if (pass.typeOwnedPsetIdsByEntity.has(id)) continue;
      visit(id);
    }
  }
  while (pending.length) visit(pending.pop()!);
}
