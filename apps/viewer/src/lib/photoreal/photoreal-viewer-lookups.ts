/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The viewer-store lookups a Render scene walk needs: owner IFC classes and
 * name-based material presets (#12436). Kept out of `photoreal-scene.ts` so
 * the collector stays pure and testable without a store.
 *
 * A piece sliced from an `IfcMaterialLayer` names its `IfcMaterial` directly
 * (`MeshData.materialId`). Any other piece takes every material its element
 * is associated with, directly or through its type, read through the model's
 * live edits. A preset applies only when every member material agrees: the
 * thickest layer of a stud wall is its metal studs, but its faces are
 * plasterboard, and a window's constituent set pairs glass with a frame no
 * piece can be told apart from here. A set the store cannot open (a
 * server-loaded model without source bytes) gets no preset.
 */

import type { MeshData } from '@ifc-lite/geometry';
import type { RenderOptions } from '@ifc-lite/renderer';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  collectMaterialLeaves, extractAllMaterialsOnDemand, resolveAllMaterialDefIds,
  type IfcDataStore, type MaterialInfo, type MaterialLeaf,
} from '@ifc-lite/parser';
import { viewerEntityStore, viewerEntityType, type ViewerEntityStore } from '@/components/viewer/walk/walkEntityType.js';
import { photorealPresetForNames, type PhotorealPresetId } from './photoreal-material-presets.js';
import type { PhotorealVisibility } from './photoreal-scene.js';

export type PhotorealEntityStore = typeof viewerEntityStore;

/** `[category, name]` of one member material. */
type MaterialNames = readonly [string | undefined, string | undefined];

/** Every member material of one association. Layers without a material (air gaps) are skipped. */
function membersOf(info: MaterialInfo): MaterialNames[] | null {
  if (info.unresolved) return null;
  const parts = info.layers ?? info.profiles ?? info.constituents;
  if (parts) {
    return parts
      .filter((part) => part.materialName !== undefined || part.materialCategory !== undefined)
      .map((part) => [part.materialCategory, part.materialName]);
  }
  if (info.materials) return info.materials.map((material) => [material.category, material.name]);
  return [[info.category, info.name]];
}

function agreedPreset(members: Iterable<MaterialNames> | null): PhotorealPresetId | undefined {
  if (!members) return undefined;
  let agreed: PhotorealPresetId | undefined;
  for (const names of members) {
    const preset = photorealPresetForNames(names);
    if (!preset || (agreed && preset !== agreed)) return undefined;
    agreed = preset;
  }
  return agreed;
}

const leafNames = (leaf: MaterialLeaf): MaterialNames => [leaf.category, leaf.name];

/** Entities whose edits can change an element's materials. */
const MATERIAL_KINDS = /^IFC(MATERIAL|RELASSOCIATESMATERIAL|RELDEFINESBYTYPE)/;

/** Whether any live edit touches a material, its assignment, or a type link. Unknown kinds count. */
function editsMaterials(store: IfcDataStore, view: MutablePropertyView): boolean {
  return view.getEffectiveChanges().some(({ entityId }) => {
    // @raw-entity-enumeration-ok point lookup of one edited entity's source kind; overlay entities fall through to the view
    const type = store.entityIndex.byId.get(entityId)?.type ?? view.getNewEntity(entityId)?.type;
    return type === undefined || MATERIAL_KINDS.test(type.toUpperCase());
  });
}

/**
 * Every member material of one piece, or null when a set cannot be opened.
 * Usually this goes through the parser's per-definition memo. Models with
 * material edits, or without source bytes, take the full effective reader,
 * which re-reads each association (about 100 µs per element).
 */
function membersFor(md: MeshData, entityStore: PhotorealEntityStore, edited: (element: ViewerEntityStore) => boolean):
  MaterialNames[] | null {
  // `materialId` shares the global id space with `expressId` (#3525).
  if (md.materialId !== undefined) {
    const material = entityStore(md.materialId);
    return material ? collectMaterialLeaves(material.dataStore, material.expressId, material.view).map(leafNames) : null;
  }
  const element = entityStore(md.expressId);
  if (!element) return null;
  const { dataStore, expressId, view } = element;
  if (dataStore.source?.length && !edited(element)) {
    return resolveAllMaterialDefIds(dataStore, expressId).flatMap((defId) => collectMaterialLeaves(dataStore, defId).map(leafNames));
  }
  const members: MaterialNames[] = [];
  for (const info of extractAllMaterialsOnDemand(dataStore, expressId, view)) {
    const parts = membersOf(info);
    if (!parts) return null;
    members.push(...parts);
  }
  return members;
}

/**
 * A per-collection lookup: memoised by element or layer material, so the
 * many pieces of one element resolve once. Make a new one per scene walk so
 * a material edit is seen by the next rebuild.
 */
export function createPhotorealPresetLookup(
  entityStore: PhotorealEntityStore = viewerEntityStore,
): (md: MeshData) => PhotorealPresetId | undefined {
  // Element and material ids share one id space, so one numeric key covers both.
  const memo = new Map<number, PhotorealPresetId | undefined>();
  const editedViews = new Map<MutablePropertyView, boolean>();
  const edited = ({ dataStore, view }: ViewerEntityStore): boolean => {
    if (!view) return false;
    let value = editedViews.get(view);
    if (value === undefined) editedViews.set(view, value = editsMaterials(dataStore, view));
    return value;
  };
  return (md) => {
    const key = md.materialId ?? md.expressId;
    if (memo.has(key)) return memo.get(key);
    const preset = agreedPreset(membersFor(md, entityStore, edited));
    memo.set(key, preset);
    return preset;
  };
}

/** What one scene walk traces, with a fresh material lookup so edits reach the next rebuild. */
export function photorealVisibility({ hiddenIds, isolatedIds }: RenderOptions): PhotorealVisibility {
  return { hiddenIds, isolatedIds, ownerType: viewerEntityType, materialPreset: createPhotorealPresetLookup() };
}
