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
import { useViewerStore } from '@/store';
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
  const retyped = view.getTypeMutations();
  const isMaterial = (type: string | undefined) => type !== undefined && MATERIAL_KINDS.test(type.toUpperCase());
  return view.getEffectiveChanges().some(({ entityId }) => {
    // @raw-entity-enumeration-ok point lookup of one edited entity's source kind; overlay entities fall through to the view
    const type = store.entityIndex.byId.get(entityId)?.type ?? view.getNewEntity(entityId)?.type;
    return type === undefined || isMaterial(type) || isMaterial(retyped.get(entityId)?.newType);
  });
}

/** Presets of one model at one mutation revision, kept across scene walks. */
interface PresetCache {
  view: MutablePropertyView | null;
  revision: number;
  /** Any live edit touches materials: read every element through the effective reader. */
  edited: boolean;
  /** By element id, or by layer-material id for unedited slices: one id space (#3525). */
  byId: Map<number, PhotorealPresetId | undefined>;
  warned: boolean;
}

const caches = new WeakMap<object, PresetCache>();

function cacheFor({ dataStore, view }: ViewerEntityStore): PresetCache {
  const revision = view?.getMutationRevision() ?? -1;
  let cache = caches.get(dataStore);
  if (!cache || cache.view !== view || cache.revision !== revision) {
    cache = { view, revision, edited: !!view && editsMaterials(dataStore, view), byId: new Map(), warned: false };
    caches.set(dataStore, cache);
  }
  return cache;
}

/**
 * Every member material of one piece, or null when a set cannot be opened.
 * Usually this goes through the parser's per-definition memo. Models with
 * material edits, aliased ids, or no source bytes take the full effective
 * reader, which re-reads each association (about 100 µs per element).
 */
function membersFor(md: MeshData, element: ViewerEntityStore, edited: boolean, entityStore: PhotorealEntityStore):
  MaterialNames[] | null {
  const { dataStore, expressId, view } = element;
  // A slice carries the layer material its geometry was cut from; an edit may have reassigned it.
  if (md.materialId !== undefined && !edited) {
    // `materialId` shares the global id space with `expressId` (#3525).
    const material = entityStore(md.materialId);
    return material ? collectMaterialLeaves(material.dataStore, material.expressId, material.view).map(leafNames) : null;
  }
  if (dataStore.source?.length && !edited && (view?.resolveBaseEntityId(expressId) ?? expressId) === expressId) {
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
 * The preset of one piece. Results are kept per model until its mutation
 * revision moves, so unchanged rebuilds after geometry events cost a map
 * lookup per piece. A preset is decoration: a material record the parser
 * cannot read gives no preset (logged once per model) rather than failing Render.
 */
export function createPhotorealPresetLookup(
  entityStore: PhotorealEntityStore = viewerEntityStore,
): (md: MeshData) => PhotorealPresetId | undefined {
  // The pieces of one element arrive together: skip the store lookup for all but the first.
  const walk = new Map<number, PhotorealPresetId | undefined>();
  return (md) => {
    const sliced = md.materialId !== undefined;
    if (!sliced && walk.has(md.expressId)) return walk.get(md.expressId);
    const element = entityStore(md.expressId);
    if (!element) return undefined;
    const cache = cacheFor(element);
    // An unedited slice is its layer material, shared by every element cut from it; otherwise the element.
    const key = md.materialId !== undefined && !cache.edited ? md.materialId : md.expressId;
    if (!cache.byId.has(key)) {
      let preset: PhotorealPresetId | undefined;
      try {
        preset = agreedPreset(membersFor(md, element, cache.edited, entityStore));
      } catch (error) {
        if (!cache.warned) console.warn('[photoreal] Could not read materials for Render presets', error);
        cache.warned = true;
      }
      cache.byId.set(key, preset);
    }
    const preset = cache.byId.get(key);
    if (!sliced) walk.set(md.expressId, preset);
    return preset;
  };
}

/** Sum of every model's mutation revision; a change means a material may have been edited. */
export function photorealEditRevision(): number {
  let revision = 0;
  for (const view of useViewerStore.getState().mutationViews.values()) revision += view.getMutationRevision();
  return revision;
}

/** Notices model edits between watch ticks, so Render re-collects presets without a geometry event. */
export class PhotorealEditWatch {
  private revision = photorealEditRevision();

  changed(): boolean {
    const revision = photorealEditRevision();
    if (revision === this.revision) return false;
    this.revision = revision;
    return true;
  }
}

/** What one scene walk traces. */
export function photorealVisibility({ hiddenIds, isolatedIds }: RenderOptions): PhotorealVisibility {
  return { hiddenIds, isolatedIds, ownerType: viewerEntityType, materialPreset: createPhotorealPresetLookup() };
}
