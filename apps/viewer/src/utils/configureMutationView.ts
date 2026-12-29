/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { configureAuthoredQuantityReader, refreshedBaseQuantitySets, withRefreshedBaseQuantities } from '@ifc-lite/create';
import { isEditedQuantityRefreshEnabled } from '@/lib/quantities/edited-quantity-refresh';
import { isUnboundedStreamingStore } from '@/store/unboundedStreaming';
import { MutablePropertyView } from '@ifc-lite/mutations';
import { typeQuantityReader } from './type-quantity-base.js';
import {
  getRawNamedAttributes,
  extractPredefinedPropertySetRefs,
  extractPropertiesOnDemand,
  extractQuantitiesOnDemand,
  type IfcDataStore,
} from '@ifc-lite/parser';

/**
 * Resolve an entity's BASE (pre-overlay) value for one of the IfcRoot /
 * IfcElement attributes editable via `setAttribute` — GlobalId, Name,
 * Description, ObjectType, Tag. Backs `MutablePropertyView.getEffectiveChanges()`'s
 * `previousValue` for attribute edits (issue #1915), reading the columnar
 * entity table directly rather than the overlay's own `oldValue`, which
 * undo can leave stale (see `MutablePropertyView.getEffectiveChanges()` doc).
 * Returns `null` for an attribute the table doesn't expose a base reader for
 * (e.g. `Tag` on a store without `getTag`), or an empty base value.
 */
export function resolveBaseAttributeValue(
  dataStore: IfcDataStore,
  entityId: number,
  attrName: string,
): string | null {
  const entities = dataStore.entities;
  if (!entities) return null;
  // IfcClassification / IfcClassificationReference are not IfcRoot records:
  // their Name occupies different EXPRESS slots from the columnar root table.
  // Use the canonical named source reader so native undo restores their actual
  // base value and no-op effective changes disappear (#7131).
  const type = entities.getTypeName(entityId).toUpperCase();
  if (type === 'IFCCLASSIFICATION' || type === 'IFCCLASSIFICATIONREFERENCE') {
    if (!dataStore.source?.length) return null;
    const entity = dataStore.getEntity(entityId);
    const raw = entity ? getRawNamedAttributes(entity, dataStore.schemaVersion === 'IFC5' ? undefined : dataStore.schemaVersion)
      .find(attribute => attribute.name === attrName)?.raw : undefined;
    return typeof raw === 'number' ? `#${raw}` : typeof raw === 'string' ? raw : null;
  }
  switch (attrName) {
    case 'GlobalId':
      return entities.getGlobalId(entityId) || null;
    case 'Name':
      return entities.getName(entityId) || null;
    case 'Description':
      return entities.getDescription(entityId) || null;
    case 'ObjectType':
      return entities.getObjectType(entityId) || null;
    case 'Tag':
      return entities.getTag ? entities.getTag(entityId) || null : null;
    default:
      return null;
  }
}

import {
  mutationViewBaseStore,
  mutationViewIdentity,
  registerMutationViewConfigurator,
  setConfiguredReaders,
  setMutationViewBaseStore,
  snapshotMutationViewForInspection,
} from './mutation-view-hooks.js';

export { mutationViewBaseStore, mutationViewIdentity, snapshotMutationViewForInspection };

// Both the list of sets to rewrite and the individual values must use the
// same choice, even when the user toggles refresh between writer batches.
const exportRefresh = new WeakMap<MutablePropertyView, boolean>();
const refreshEnabled = (view: MutablePropertyView) => exportRefresh.get(view) ?? isEditedQuantityRefreshEnabled();

/**
 * Configure a mutation view so its base reads match the viewer's property panel.
 * Type entities need a dedicated extraction path because their own HasPropertySets
 * are not exposed through the regular occurrence property extractor.
 *
 * Safe to call again on the same view with a newer store that has source bytes
 * (the loader's partial -> full swap): the property, quantity and attribute
 * readers are all replaced, so the view then reads the new store's base data
 * (#5672). The constructor's base property table cannot be re-pointed, so a
 * sourceless (table-backed) store is not a valid rebind target.
 */
export function configureMutationView(
  mutationView: MutablePropertyView,
  dataStore: IfcDataStore
): void {
  setMutationViewBaseStore(mutationView, dataStore);
  mutationView.setAttributeSource(dataStore);
  if (dataStore.source?.length > 0) {
    mutationView.setOnDemandExtractor((id, current = mutationView, occurrenceId = id, options) => extractPropertiesOnDemand(dataStore, id, current, occurrenceId, options), { readsByName: true });
    mutationView.setPredefinedSetNames((id, occurrenceId, current = mutationView) => extractPredefinedPropertySetRefs(dataStore, id, current, occurrenceId));
  } else if (dataStore.sourceKind === 'tabular' && dataStore.properties) {
    // The table is all there is, also when it is empty: without a reader the view would take an empty one for a file it cannot see.
    mutationView.setOnDemandExtractor((id) => dataStore.properties.getForEntity(id));
  }

  if (dataStore.source?.length > 0) {
    const typeQuantities = typeQuantityReader(dataStore);
    mutationView.onExportSnapshot = snapshot => { exportRefresh.set(snapshot, isEditedQuantityRefreshEnabled()); };
    configureAuthoredQuantityReader(dataStore, mutationView, (entityId, view, occurrenceId) => {
      const ofType = typeQuantities(entityId, view);
      if (ofType) return ofType;
      const own = extractQuantitiesOnDemand(dataStore, entityId, view);
      if (own.length === 0) return own;
      // Opt-in (#9026): a loaded element's own set follows its edited geometry. A copy reads its source's sets as before.
      return refreshEnabled(view) && entityId === occurrenceId ? withRefreshedBaseQuantities(dataStore, view, entityId, own) : own;
    });
    // The export writes a refreshed set as it writes an edited one, so the file says what the tab does.
    mutationView.setQuantityBaseRevisions((view) => (refreshEnabled(view) ? refreshedBaseQuantitySets(dataStore, view) : []));
  } else if (!isUnboundedStreamingStore(dataStore) && typeof dataStore.quantities?.getForEntity === 'function') {
    // Server-parsed and other sourceless table-backed stores have no STEP source
    // bytes, so wire their quantity table directly (#14667). Streamed models
    // (`UnboundedDataStore`) hold only a bounded LRU cache in `quantities` and
    // must keep `hasQuantityBase() === false`.
    mutationView.setQuantityExtractor((entityId) => dataStore.quantities.getForEntity(entityId));
  }

  mutationView.setAttributeExtractor((entityId: number, attrName: string) =>
    resolveBaseAttributeValue(dataStore, entityId, attrName));
  setConfiguredReaders(mutationView);
}

registerMutationViewConfigurator(configureMutationView);
