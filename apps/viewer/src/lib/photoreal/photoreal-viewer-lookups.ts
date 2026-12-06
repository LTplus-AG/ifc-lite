/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer-store lookups a Render scene walk needs: owner IFC classes and
 * name-based material presets (#12436). Kept out of `photoreal-scene.ts` so
 * the collector stays pure and testable without a store.
 *
 * A piece sliced from an `IfcMaterialLayer` names its `IfcMaterial` directly
 * (`MeshData.materialId`). Any other piece takes the material its element is
 * associated with, directly or through its type. A set applies a preset only
 * when every member material agrees: the thickest layer of a stud wall is its
 * metal studs, but its faces are plasterboard, and a window's constituent set
 * pairs glass with a frame no piece can be told apart from here.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { RenderOptions } from '@ifc-lite/renderer';
import { collectMaterialLeaves, resolveMaterialDefId, type IfcDataStore, type MaterialLeaf } from '@ifc-lite/parser';
import { viewerEntityStore, viewerEntityType } from '@/components/viewer/walk/walkEntityType.js';
import { photorealPresetForNames, type PhotorealPresetId } from './photoreal-material-presets.js';
import type { PhotorealVisibility } from './photoreal-scene.js';

export type PhotorealEntityStore = (globalId: number) => { dataStore: IfcDataStore; expressId: number } | null;

function agreedPreset(leaves: readonly MaterialLeaf[]): PhotorealPresetId | undefined {
  let agreed: PhotorealPresetId | undefined;
  for (const leaf of leaves) {
    const preset = photorealPresetForNames([leaf.category, leaf.name]);
    if (!preset || (agreed && preset !== agreed)) return undefined;
    agreed = preset;
  }
  return agreed;
}

function leavesFor(md: MeshData, entityStore: PhotorealEntityStore): readonly MaterialLeaf[] {
  // `materialId` shares the global id space with `expressId` (#3525).
  if (md.materialId !== undefined) {
    const material = entityStore(md.materialId);
    return material ? collectMaterialLeaves(material.dataStore, material.expressId) : [];
  }
  const element = entityStore(md.expressId);
  if (!element) return [];
  const defId = resolveMaterialDefId(element.dataStore, element.expressId);
  return defId === undefined ? [] : collectMaterialLeaves(element.dataStore, defId);
}

/**
 * A per-collection lookup: memoised by element or layer material, so the
 * many pieces of one element resolve once. Make a new one per scene walk so
 * a material edit is seen by the next rebuild.
 */
export function createPhotorealPresetLookup(
  entityStore: PhotorealEntityStore = viewerEntityStore,
): (md: MeshData) => PhotorealPresetId | undefined {
  const memo = new Map<string, PhotorealPresetId | undefined>();
  return (md) => {
    const key = md.materialId !== undefined ? `m${md.materialId}` : `e${md.expressId}`;
    if (memo.has(key)) return memo.get(key);
    const preset = agreedPreset(leavesFor(md, entityStore));
    memo.set(key, preset);
    return preset;
  };
}

/** What one scene walk traces, with a fresh material lookup so edits reach the next rebuild. */
export function photorealVisibility({ hiddenIds, isolatedIds }: RenderOptions): PhotorealVisibility {
  return { hiddenIds, isolatedIds, ownerType: viewerEntityType, materialPreset: createPhotorealPresetLookup() };
}
