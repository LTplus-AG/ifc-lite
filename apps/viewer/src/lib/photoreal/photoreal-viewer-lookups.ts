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
import type { EffectiveChange, MutablePropertyView } from '@ifc-lite/mutations';
import {
  collectMaterialLeaves, extractAllMaterialsOnDemand, resolveAllMaterialDefIds,
  type IfcDataStore, type MaterialInfo, type MaterialLeaf,
} from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { objectIdentity } from '@/utils/objectIdentity.js';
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

/**
 * How a model's live edits reach its materials: not at all, only the
 * `IfcMaterial` records themselves or the names of other material records
 * (a rename keeps every layer where it was), or the sets, layers,
 * associations or type links. Unknown kinds are links. The parser's
 * per-definition memo cannot see edits, so this picks between it and a read
 * through the view. Property and description edits do not count.
 */
type MaterialEdits = 'none' | 'names' | 'links';

/** Attributes that name a material record (`IfcMaterialLayerSet` calls its name `LayerSetName`). */
const RECORD_NAMES = new Set(['Name', 'LayerSetName']);

/**
 * What one change does to materials. `relabel`: renaming a set, layer or
 * relationship moves no layer, but its name may label a member.
 */
function editKind(change: EffectiveChange, type: string | undefined, newType: string | undefined): MaterialEdits | 'relabel' {
  if (type === undefined) return 'links';
  const kind = type.toUpperCase();
  const retypedKind = newType?.toUpperCase();
  if (!MATERIAL_KINDS.test(kind) && !(retypedKind && MATERIAL_KINDS.test(retypedKind))) return 'none';
  if (kind === 'IFCMATERIAL' && retypedKind === undefined) return 'names';
  return change.kind === 'attribute' && RECORD_NAMES.has(change.name ?? '') ? 'relabel' : 'links';
}

/** Changes that move no material name or link. */
const INERT_CHANGES = new Set<EffectiveChange['kind']>(
  ['property', 'quantity', 'pset-added', 'pset-deleted', 'qset-added', 'qset-deleted']);
const inert = ({ kind, name }: EffectiveChange) => INERT_CHANGES.has(kind) || (kind === 'attribute' && name === 'Description');

interface MaterialEditState {
  edits: MaterialEdits;
  /** `IfcMaterial` ids whose name, category or existence the view currently changes. */
  renamed: ReadonlySet<number>;
  /** The edits that reach materials, by content: equal while only other things are edited. */
  reaching: string;
}

function materialEdits(store: IfcDataStore, view: MutablePropertyView | null): MaterialEditState {
  const renamed = new Set<number>();
  if (!view) return { edits: 'none', renamed, reaching: '' };
  const retyped = view.getTypeMutations();
  const reaching: unknown[] = [];
  let links = false, relabelled = false;
  for (const change of view.getEffectiveChanges()) {
    if (inert(change)) continue;
    const { entityId } = change;
    // @raw-entity-enumeration-ok point lookup of one edited entity's source kind; overlay entities fall through to the view
    const kind = editKind(change, store.entityIndex.byId.get(entityId)?.type ?? view.getNewEntity(entityId)?.type,
      retyped.get(entityId)?.newType);
    // Keep walking after a link edit: a source-less store still needs every renamed id.
    if (kind === 'names') renamed.add(entityId);
    else if (kind === 'relabel') relabelled = true;
    else if (kind === 'links') links = true;
    // The change that adds a record does not tell what is in it.
    if (kind !== 'none') reaching.push(change, view.readNewEntity(entityId)?.attributes);
  }
  return { edits: links ? 'links' : renamed.size || relabelled ? 'names' : 'none', renamed, reaching: JSON.stringify(reaching) };
}

/** Presets of one model at one mutation revision. A model without material edits keeps them across unrelated edits. */
interface PresetCache extends MaterialEditState {
  view: MutablePropertyView | null;
  revision: number;
  /** By element id, or by layer-material id for slices: one id space (#3525). */
  byId: Map<number, PhotorealPresetId | undefined>;
  warned: boolean;
  /** The same object while no edit reaches a material: what `photorealPresetKey` tells apart. */
  materials: object;
}

const caches = new WeakMap<object, PresetCache>();

function cacheFor({ dataStore, view }: Pick<ViewerEntityStore, 'dataStore' | 'view'>): PresetCache {
  const revision = view?.getMutationRevision() ?? -1;
  let cache = caches.get(dataStore);
  if (cache?.view === view && cache.revision === revision) return cache;
  const state = materialEdits(dataStore, view);
  // An edit that reaches no material name (a property, an element name) keeps every preset.
  if (cache?.view === view && cache.edits === 'none' && state.edits === 'none') {
    cache.revision = revision;
    return cache;
  }
  const materials = cache?.view === view && cache.reaching === state.reaching ? cache.materials : {};
  cache = { view, revision, ...state, byId: new Map(), warned: false, materials };
  caches.set(dataStore, cache);
  return cache;
}

/** The layer material a slice still names: none once an edit may have reassigned layers. */
const sliceMaterial = (md: Pick<MeshData, 'expressId' | 'materialId'>, edits: MaterialEdits) => (edits === 'links' ? undefined : md.materialId);

/**
 * Leaves of one material definition, through the view only while its model
 * has material edits. A store without source bytes has no records for the view
 * to read; its memo names the definition itself, so a renamed or deleted
 * definition there gives no leaves rather than its old name.
 */
function leavesOf(dataStore: IfcDataStore, defId: number, view: MutablePropertyView | null,
  { edits, renamed }: MaterialEditState) {
  const memo = () => collectMaterialLeaves(dataStore, defId).map(leafNames);
  if (edits === 'none' || !view) return memo();
  if (dataStore.source?.length) return collectMaterialLeaves(dataStore, defId, view).map(leafNames);
  return renamed.has(defId) ? [] : memo();
}

/**
 * Every member material of one piece: its slice's layer material, or every
 * material its element is associated with. Null when a set cannot be opened.
 * Usually this goes through the parser's per-definition memo (see `leavesOf`).
 * Unsliced pieces of models whose edits move layers or associations, aliased
 * ids, and stores without source bytes take the full effective reader (about
 * 100 µs per element).
 */
function membersFor(layerId: number | undefined, element: ViewerEntityStore, state: MaterialEditState,
  entityStore: PhotorealEntityStore): MaterialNames[] | null {
  const { dataStore, expressId, view } = element;
  if (layerId !== undefined) {
    // `materialId` shares the global id space with `expressId` (#3525).
    const material = entityStore(layerId);
    return material ? leavesOf(material.dataStore, material.expressId, material.view, cacheFor(material)) : null;
  }
  if (dataStore.source?.length && state.edits !== 'links' && (view?.resolveBaseEntityId(expressId) ?? expressId) === expressId) {
    return resolveAllMaterialDefIds(dataStore, expressId).flatMap((defId) => leavesOf(dataStore, defId, view, state));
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
 * The preset of one piece. Results are kept per model until an edit can
 * reach its materials, so unchanged rebuilds after geometry events cost a map
 * lookup per piece. A preset is decoration: a material record the parser
 * cannot read gives no preset (logged once per model) rather than failing Render.
 */
export function createPhotorealPresetLookup(
  entityStore: PhotorealEntityStore = viewerEntityStore,
): (md: Pick<MeshData, 'expressId' | 'materialId'>) => PhotorealPresetId | undefined {
  return (md) => {
    const element = entityStore(md.expressId);
    if (!element) return undefined;
    const cache = cacheFor(element);
    const layerId = sliceMaterial(md, cache.edits);
    const key = layerId ?? md.expressId;
    if (cache.byId.has(key)) return cache.byId.get(key);
    let preset: PhotorealPresetId | undefined;
    try {
      preset = agreedPreset(membersFor(layerId, element, cache, entityStore));
    } catch (error) {
      if (!cache.warned) console.warn('[photoreal] Could not read materials for Render presets', error);
      cache.warned = true;
    }
    cache.byId.set(key, preset);
    return preset;
  };
}

/** Stays the same over every edit that cannot change a material preset of `dataStore`'s elements. */
export function photorealPresetKey(dataStore: IfcDataStore, view: MutablePropertyView | null): number {
  return objectIdentity(cacheFor({ dataStore, view }).materials);
}

/**
 * Every model's mutation view and revision; a change means a material may have
 * been edited. Views are told apart by instance, so swapping in a different
 * view at the same revision still counts.
 */
export function photorealEditKey(): string {
  const parts: string[] = [];
  for (const [modelId, view] of useViewerStore.getState().mutationViews) {
    parts.push(`${modelId}:${objectIdentity(view)}:${view.getMutationRevision()}`);
  }
  return parts.sort().join('|');
}

/** Notices model edits between watch ticks, so Render re-collects presets without a geometry event. */
export class PhotorealEditWatch {
  private key = photorealEditKey();

  changed(): boolean {
    const key = photorealEditKey();
    if (key === this.key) return false;
    this.key = key;
    return true;
  }
}

/** What one scene walk traces. */
export function photorealVisibility({ hiddenIds, isolatedIds }: RenderOptions): PhotorealVisibility {
  return { hiddenIds, isolatedIds, ownerType: viewerEntityType, materialPreset: createPhotorealPresetLookup() };
}
