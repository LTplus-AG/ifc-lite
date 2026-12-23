/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Deletion tombstones for changes-only IFC5 (IFCX) exports (#14757).
 *
 * A deleted entity has no live row, so the rows alone cannot state its
 * deletion. A changes-only file therefore carries one `ifclite::deleted: true`
 * node per source entity the mutations deleted, keyed by the same path the
 * entity had in the source (its GlobalId, or the deterministic UUID the
 * exporter gives an entity without one). This is the encoding the IFClite
 * layer format and the IFCX restore path already read (see
 * docs/architecture/layer-prs/02-layer-format.md §2.3).
 */

import type { IfcDataStore } from '@ifc-lite/parser';
import { IFCLITE_ATTR } from '@ifc-lite/ifcx';
import type { EffectiveEntityIndex } from './effective-index.js';
import { generateUuid, stripNodePathPrefix } from './ifc5-export-helpers.js';
import type { IfcxNodeOutput } from './ifc5-types.js';

/** Inline schema declaring the tombstone key, so strict IFCX validators accept it. */
export const IFCX_TOMBSTONE_SCHEMAS: Record<string, unknown> = {
  [IFCLITE_ATTR.DELETED]: { value: { dataType: 'Boolean' } },
};

/**
 * One tombstone node per source entity the effective index reports as deleted.
 * Entities created and then deleted in the same session have no source row,
 * so they produce nothing: the net effect on the file is nothing.
 */
export function buildChangesOnlyTombstones(
  dataStore: IfcDataStore,
  effective: EffectiveEntityIndex,
  stripPathPrefix?: string,
): IfcxNodeOutput[] {
  const { entities, strings } = dataStore;
  const nodes: IfcxNodeOutput[] = [];
  // @raw-entity-enumeration-ok scan the columnar source domain for source rows the overlay deleted
  for (let i = 0; i < entities.count; i++) {
    const id = entities.expressId[i];
    if (dataStore.derivedEntities?.added.has(id)) continue;
    if (!effective.isDeleted(id)) continue;
    // Same path rule as the exporter's `entityUuids`, so the tombstone lands on the source path.
    const globalId = strings.get(entities.globalId[i]) || '';
    const path = globalId ? stripNodePathPrefix(globalId, stripPathPrefix) : generateUuid(id);
    nodes.push({ path, attributes: { [IFCLITE_ATTR.DELETED]: true } });
  }
  return nodes;
}
