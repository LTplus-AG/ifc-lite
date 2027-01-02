/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { EntityExtractor, type IfcDataStore } from '@ifc-lite/parser';
import type { StoreEditor } from '@ifc-lite/mutations';
import { assertElementUnit, effectiveStoreyElevation } from '@ifc-lite/create';
import { refusal, RefusalError } from '@/lib/refusal';
import { getIfcLengthUnitScale } from '@/lib/geo/effective-georef';
import { referenceFloor } from '@/lib/geo/storey-heights';
import type { FederatedModel } from '../types.js';

/**
 * IfcBuildingStorey.ObjectPlacement is optional in the schema —
 * some authoring tools leave it null when the file was never
 * meant to host geometry. Authoring actions need a placement to
 * anchor their new entities against, so we materialise a default
 * IfcLocalPlacement at the inferred floor when one's missing
 * and patch the storey's attribute via the overlay.
 *
 * Idempotent: if the storey already has a placement (number or
 * `#X` string ref), this is a no-op. Returns true when a
 * placement was created.
 *
 * In a model rebuilt from a shared room, a storey whose placement
 * the room does not state is refused: the file may well have one,
 * and a default would put the element in the wrong place (#14903).
 */
export function ensureStoreyPlacement(
  dataStore: IfcDataStore,
  editor: StoreEditor,
  storeyExpressId: number,
  model: FederatedModel | undefined,
): boolean {
  const shared = editor.getMutationView().isDeleted(storeyExpressId) ? undefined : dataStore.sharedFile;
  if (!shared && !editor.hasEntity(storeyExpressId)) return false;
  const overlay = editor.getNewEntity(storeyExpressId);
  let attrs: unknown[];
  if (overlay) {
    attrs = overlay.attributes.slice();
  } else if (shared) {
    if (shared.fileUnavailable || shared.unavailableStoreys?.has(storeyExpressId)) {
      throw new RefusalError(refusal('notices.edit.sharedFileRecordsUnusable'));
    }
    const hasContext = [...shared.records.values()].some((r) => /^IFCGEOMETRICREPRESENTATION(SUB)?CONTEXT$/i.test(r.type));
    const record = shared.records.get(storeyExpressId);
    if (!record || !hasContext) throw new RefusalError(refusal('notices.edit.sharedWithoutRecords'));
    attrs = record.attributes.slice();
  } else {
    // @raw-entity-enumeration-ok Source byte span supplies attributes for a live storey; the positional overlay is checked below.
    const ref = dataStore.entityIndex.byId.get(storeyExpressId);
    if (!ref) return false;
    const extractor = new EntityExtractor(dataStore.source);
    const entity = extractor.extractEntity(ref);
    if (!entity) return false;
    attrs = entity.attributes.slice();
  }

  // IfcProduct.ObjectPlacement is at index 5 across IFC2X3 / IFC4.
  const view = editor.getMutationView(), positional = view.getPositionalMutationsForEntity(storeyExpressId);
  const existing = positional?.has(5) ? positional.get(5) : attrs[5];
  if (typeof existing === 'number' && Number.isFinite(existing)) return false;
  if (typeof existing === 'string' && existing.startsWith('#')) return false;

  // The height below is written in the unit of the file (#14634).
  assertElementUnit(dataStore, view, storeyExpressId);

  // An unplaced storey's plan frame is identity. Keep it world-rooted, at
  // the same floor as the preview, converting metres to file units once.
  const elevation = effectiveStoreyElevation(dataStore, view, storeyExpressId);
  const floor = referenceFloor(dataStore, view, storeyExpressId, elevation, model) ?? elevation;
  const z = floor / (getIfcLengthUnitScale(dataStore) || 1);
  const originPt = editor.addEntity('IfcCartesianPoint', [[0, 0, z]]).expressId;
  const axisPlacement = editor.addEntity('IfcAxis2Placement3D', [`#${originPt}`, null, null]).expressId;
  const localPlacement = editor.addEntity('IfcLocalPlacement', [null, `#${axisPlacement}`]).expressId;

  editor.setPositionalAttribute(storeyExpressId, 5, `#${localPlacement}`);
  return true;
}
