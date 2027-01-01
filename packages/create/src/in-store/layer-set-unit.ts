/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The length unit the thicknesses of an IfcMaterialLayerSet are written in, in
 * a file with more than one IfcProject (#14634). A layer set has no place of
 * its own: it is in the unit of the project whose elements or types use it.
 */

import type { MutablePropertyView } from '@ifc-lite/mutations';
import type { IfcDataStore } from '@ifc-lite/parser';
import { elementLengthUnitScale, hasSeveralProjects } from './element-length-unit.js';
import { ProjectUnitRefusalError } from './project-measure-scales.js';
import { AnchorEntityReader } from './resolve-anchor.js';
import { readRelatedLists } from './resolve-relations.js';
import { asRef } from './style-entity-reader.js';

type View = MutablePropertyView | null | undefined;

/**
 * Metres per length unit of the layers of `materialId`, an IfcMaterialLayerSet
 * or the usage of one. `fileScale` is that of the first project: it holds for a
 * file with one project, for a set written in this session and for one nothing
 * uses. `null` when the unit of the project that uses the set cannot be read.
 */
export function layerSetLengthScale(store: IfcDataStore, view: View, materialId: number, fileScale: number): number | null {
  if (!hasSeveralProjects(store)) return fileScale;
  const reader = new AnchorEntityReader(store, view);
  const setOf = (id: number): number | null => {
    const material = reader.entity(id);
    return material?.type.toUpperCase() === 'IFCMATERIALLAYERSETUSAGE' ? asRef(material.attributes[0]) : id;
  };
  const layerSetId = setOf(materialId);
  for (const { relatingId, relatedIds } of readRelatedLists(store, 'IfcRelAssociatesMaterial', view)) {
    // Two usages that name no layer set have nothing in common.
    if (relatingId === undefined || (relatingId !== materialId && (layerSetId === null || setOf(relatingId) !== layerSetId))) continue;
    for (const id of relatedIds) {
      const scale = elementLengthUnitScale(store, id, fileScale);
      if (scale !== fileScale) return scale;
    }
  }
  return fileScale;
}

/**
 * Why the layers of `materialId` cannot be given to `objectIds`, or without
 * them to anything written now; null when they can. In another length unit the
 * same numbers would be read a thousand times too thick or too thin.
 */
export function layerSetUnitRefusal(store: IfcDataStore, view: View, materialId: number, objectIds?: readonly number[]): string | null {
  if (!hasSeveralProjects(store)) return null;
  // Only the ratio of the two units matters here.
  const fileScale = store.lengthUnitScale ?? 1;
  const own = layerSetLengthScale(store, view, materialId, fileScale);
  const scales = objectIds?.map((id) => elementLengthUnitScale(store, id, fileScale)) ?? [fileScale];
  if (own !== null && scales.every((scale) => scale !== null && Math.abs(scale / own - 1) <= 1e-9)) return null;
  return `The material layers of #${materialId} are in the length unit of another project of this file, or in one that cannot be read, `
    + 'so they would get a wrong thickness here. Nothing was changed.';
}

/** `layerSetUnitRefusal` for writers that refuse by throwing. */
export function assertLayerSetUnit(store: IfcDataStore, view: View, materialId: number, objectIds?: readonly number[]): void {
  const refusal = layerSetUnitRefusal(store, view, materialId, objectIds);
  if (refusal) throw new ProjectUnitRefusalError(refusal);
}
