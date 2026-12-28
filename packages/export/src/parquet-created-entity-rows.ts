/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { getInheritanceChainAcrossSchemas, type IfcDataStore } from '@ifc-lite/parser';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { EffectiveEntityIndex } from './effective-index.js';
import { effectiveCreatedRootRecord, type RetypeLookup } from './effective-root-fields.js';

interface EntityColumns {
  ExpressId: number[];
  GlobalId: string[];
  Name: string[];
  Description: string[];
  Type: string[];
  ObjectType: string[];
  HasGeometry: boolean[];
  IsType: boolean[];
  ContainedInStorey: number[];
  DefinedByType: number[];
  GeometryIndex: number[];
}

/** Append live creations after the parsed rows; the caller filters tombstoned source rows. */
export function appendCreatedParquetEntityRows(
  columns: EntityColumns,
  store: IfcDataStore,
  view: MutablePropertyView,
  effective: EffectiveEntityIndex,
  retypeOf: RetypeLookup,
): void {
  for (const created of view.readNewEntities?.() ?? view.getNewEntities()) {
    if (!effective.isOverlayCreated(created.expressId) || effective.isDeleted(created.expressId)) continue;
    const { record, fields } = effectiveCreatedRootRecord(
      created, created.expressId, view, retypeOf(created.expressId), store,
    );
    columns.ExpressId.push(created.expressId);
    columns.GlobalId.push(fields.globalId);
    columns.Name.push(fields.name);
    columns.Description.push(fields.description);
    columns.Type.push(record.type);
    columns.ObjectType.push(fields.objectType);
    // Geometry and relationship-derived indexes are absent until their own
    // Parquet tables can write the authored mesh/relationship rows.
    columns.HasGeometry.push(false);
    columns.IsType.push(getInheritanceChainAcrossSchemas(record.type).includes('IfcTypeObject'));
    columns.ContainedInStorey.push(-1);
    columns.DefinedByType.push(-1);
    columns.GeometryIndex.push(-1);
  }
}
