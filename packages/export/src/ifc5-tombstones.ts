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
import type { Ifc5ExportOptions, IfcxNodeOutput } from './ifc5-types.js';

/** Inline schema declaring the tombstone key, so strict IFCX validators accept it. */
export const IFCX_TOMBSTONE_SCHEMAS: Record<string, unknown> = {
  [IFCLITE_ATTR.DELETED]: { value: { dataType: 'Boolean' } },
};

/**
 * One tombstone node per source entity the effective index reports as deleted and the selection holds.
 * Entities created and then deleted in the same session have no source row,
 * so they produce nothing: the net effect on the file is nothing.
 * A path that `written` already states state at (an edited georeferencing carrier, say) gets none: a tombstone
 * there would remove that state again when the file is applied.
 */
export function buildChangesOnlyTombstones(
  dataStore: IfcDataStore,
  effective: EffectiveEntityIndex,
  { stripPathPrefix, isolatedEntityIds }: Pick<Ifc5ExportOptions, 'stripPathPrefix' | 'isolatedEntityIds'>,
  written: readonly IfcxNodeOutput[],
): IfcxNodeOutput[] {
  const { entities, strings } = dataStore;
  const nodes: IfcxNodeOutput[] = [];
  const livePaths = new Set(written.filter((node) => Object.keys(node.attributes ?? {}).length > 0).map((node) => node.path));
  // A GlobalId path belongs to the first source row that has it, as in the exporter's `owners`; a later duplicate
  // was written at its generated UUID, so a tombstone there must not delete the first element.
  const claimed = new Set<string>();
  // @raw-entity-enumeration-ok scan the columnar source domain for source rows the overlay deleted
  for (let i = 0; i < entities.count; i++) {
    const id = entities.expressId[i];
    if (dataStore.derivedEntities?.added.has(id)) continue;
    const globalId = strings.get(entities.globalId[i]) || '';
    const own = globalId ? stripNodePathPrefix(globalId, stripPathPrefix) : '';
    const path = own && !claimed.has(own) ? own : generateUuid(id);
    if (own && !claimed.has(own)) claimed.add(own);
    if (!effective.isDeleted(id)) continue;
    // isolatedEntityIds is the allowlist of what the file holds: a deletion outside it is not stated.
    if (isolatedEntityIds && !isolatedEntityIds.has(id)) continue;
    if (livePaths.has(path)) continue;
    nodes.push({ path, attributes: { [IFCLITE_ATTR.DELETED]: true } });
  }
  return nodes;
}
