/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { EffectiveChange } from '@ifc-lite/mutations';
import type { ExportPass, StepExportOptions } from './step-exporter.js';
import { currentSetLine, decodeNativeSetLine } from './step-native-set-record.js';
import type { PropertyMutationGroups } from './step-property-set-collection.js';
import { decodeRange } from './source-ref-bounds.js';
import { namedExpressIds } from './step-ref-scan.js';
import { isOmittedFromPassOutput } from './step-omission-predicates.js';
import { entityLineText, getTypeOwnedHasPropertySetIds, type PropertySetContext } from './step-property-set-readers.js';
import type { SharedSetDetachments } from './step-pset-copy-on-write.js';
import type { SetOffer } from './step-reattached-psets.js';
import { isTypeClass } from './type-owned-psets.js';

function readableLine(ctx: PropertySetContext, id: number): string | null {
  try {
    const current = currentSetLine(ctx, id);
    if (current) return current;
  } catch {
    // swallow-ok: an unwritable edit cannot replace the original reference graph. Use source bytes below.
  }
  const deferred = ctx.dataStore.deferredEntityIndex?.get(id);
  return deferred && ctx.isReadableSourceRef(deferred)
    ? decodeRange(ctx.dataStore.source, deferred.byteOffset, deferred.byteOffset + deferred.byteLength)
    : entityLineText(ctx, id);
}

/** A selective deletion changes ownership only. Sending the name through the
 * regeneration path would replace every namesake on this host (#13829).
 * `detachedOffers` gets the property sets taken off, for `step-detached-rename-sources.ts`. */
export function collectDetachedSets(
  pass: ExportPass, ctx: PropertySetContext, options: StepExportOptions,
  groups: PropertyMutationGroups, detachments: SharedSetDetachments, detachedOffers: Map<number, SetOffer[]>,
): PropertyMutationGroups['relDefinesByEntity'] {
  if (!groups.detachedSets.length) return groups.relDefinesByEntity;
  const attached = new Map(groups.relDefinesByEntity);
  const identities = new Map<number, readonly (readonly unknown[])[]>();
  function matches(id: number, change: EffectiveChange): boolean {
    const type = change.kind === 'pset-deleted' ? 'IFCPROPERTYSET' : 'IFCELEMENTQUANTITY';
    if (pass.effective.typeOf(id) !== type || pass.effective.isDeleted(id)) return false;
    // The selector may have existed only between two native edits. Once
    // bound, a different record reusing the same pair must stay attached.
    if (change.setExpressId !== undefined) return change.setExpressId === id;
    let identity = identities.get(id);
    if (!identity) {
      // Source-only extractors see the original pair, live extractors see
      // the edited pair. Never combine the name from one with the other id.
      const lines = new Set([entityLineText(ctx, id), readableLine(ctx, id)]);
      identity = [...lines].flatMap(line => line ? [decodeNativeSetLine(line, id).attributes.slice(0, 3)] : []);
      identities.set(id, identity);
    }
    return identity.some(row => row[0] === change.setGlobalId && (typeof row[2] === 'string' ? row[2] : '') === change.setName);
  }

  for (const change of groups.detachedSets) {
    const { entityId } = change;
    const property = change.kind === 'pset-deleted';
    if (pass.effective.isDeleted(entityId) || (!property && options.includeQuantities === false)) continue;
    const kind = property ? 'property-set' : 'quantity-set';
    let changed = false;
    const note = (setId: number, relId?: number) => {
      if (!property || change.setName === undefined) return;
      const offers = detachedOffers.get(entityId), offer: SetOffer = [change.setName, setId, relId];
      if (offers) offers.push(offer);
      else detachedOffers.set(entityId, [offer]);
    };
    const rels = attached.get(entityId);
    if (rels) attached.set(entityId, rels.filter(({ relId, psetId }) => {
      if (!matches(psetId, change)) return true;
      detachments.detach(relId, psetId, entityId);
      note(psetId, relId);
      pass.modifications.recordWithheld(entityId, kind);
      changed = true;
      return false;
    }));
    if (isTypeClass(pass.effective.typeOf(entityId))) {
      const ids = pass.typeOwnedPsetIdsByEntity.get(entityId) ?? getTypeOwnedHasPropertySetIds(ctx, entityId, pass.effective);
      // A later HasPropertySets write can already have removed the renamed
      // set. Recover its membership from this type's original references only.
      if (property && groups.renamedOwners.has(entityId) && !pass.isOverlayCreated(entityId)) {
        const original = getTypeOwnedHasPropertySetIds({ ...ctx, mutationView: null }, entityId, pass.effective);
        for (const id of original) {
          if (ids.includes(id) || !matches(id, change)) continue;
          detachments.withholdTypeOwned(id, entityId);
          note(id);
        }
      }
      const kept = ids.filter(id => {
        if (!matches(id, change)) return true;
        detachments.withholdTypeOwned(id, entityId);
        note(id);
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
    const line = readableLine(ctx, id);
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
