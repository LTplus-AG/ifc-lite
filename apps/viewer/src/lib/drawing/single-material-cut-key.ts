/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The plan cut's join key for elements made of ONE material (#1891 follow-up).
 *
 * `sameMaterialCutKey` joins touching cuts by `DrawingPolygon.materialId`, which the geometry
 * carries only for the layers of a layer set of two or more layers. A wall associated with a
 * plain `IfcMaterial` (or a one-layer set) has none, so two such walls of one material kept a
 * line across their joint while layered walls joined. This resolves the element's own material
 * from its model (including live `mutationViews` edits), occurrence first and then its type, the
 * order every material reader uses, and keys on it in the same `kind|modelIndex|id` shape.
 *
 * An element with more than one material (a list, a constituent or profile set of several
 * materials, or several associations), an air-gap / unresolved member, or an unverified
 * source-less set gets no key and never joins.
 */

import { RelationshipType } from '@ifc-lite/data';
import type { MutablePropertyView } from '@ifc-lite/mutations';
import {
  effectiveMetadataRecord,
  EntityExtractor,
  resolveAllMaterialDefIds,
  type EffectiveRelationship,
  type EffectiveRelationshipOverlay,
  type IfcDataStore,
} from '@ifc-lite/parser';
import { sameMaterialCutKey, type DrawingPolygon } from '@ifc-lite/drawing-2d';
import type { ViewerState } from '@/store';
import { getLegacyMutationView } from '@/sdk/adapters/model-compat';
import { effectiveMutationRelationships } from '@/sdk/adapters/query-overlay-relations';
import { toGlobalIdFromModels } from '@/store/globalId';
import { drawingEntityOf } from './drawing-geometry-context.js';

type CutKeyModels = Pick<ViewerState, 'models' | 'resolveGlobalIdFromModels' | 'mutationViews'>;

interface SetLayout {
  readonly membersSlot: number | null;
  readonly memberTypes: ReadonlySet<string>;
  readonly materialSlot: number | null;
}

const LAYER_TYPES = new Set(['IFCMATERIALLAYER', 'IFCMATERIALLAYERWITHOFFSETS']);
const PROFILE_TYPES = new Set(['IFCMATERIALPROFILE', 'IFCMATERIALPROFILEWITHOFFSETS']);
const CONSTITUENT_TYPES = new Set(['IFCMATERIALCONSTITUENT']);
const MATERIAL_TYPES = new Set(['IFCMATERIAL']);

const LAYER_SET_LAYOUT: SetLayout = { membersSlot: 0, memberTypes: LAYER_TYPES, materialSlot: 0 };
const PROFILE_SET_LAYOUT: SetLayout = { membersSlot: 2, memberTypes: PROFILE_TYPES, materialSlot: 2 };
const CONSTITUENT_SET_LAYOUT: SetLayout = { membersSlot: 2, memberTypes: CONSTITUENT_TYPES, materialSlot: 2 };

const SET_LAYOUTS: Readonly<Record<string, SetLayout>> = {
  IFCMATERIALLAYERSET: LAYER_SET_LAYOUT,
  IFCMATERIALLAYER: { ...LAYER_SET_LAYOUT, membersSlot: null },
  IFCMATERIALLAYERWITHOFFSETS: { ...LAYER_SET_LAYOUT, membersSlot: null },
  IFCMATERIALPROFILESET: PROFILE_SET_LAYOUT,
  IFCMATERIALPROFILE: { ...PROFILE_SET_LAYOUT, membersSlot: null },
  IFCMATERIALPROFILEWITHOFFSETS: { ...PROFILE_SET_LAYOUT, membersSlot: null },
  IFCMATERIALCONSTITUENTSET: CONSTITUENT_SET_LAYOUT,
  IFCMATERIALCONSTITUENT: { ...CONSTITUENT_SET_LAYOUT, membersSlot: null },
  IFCMATERIALLIST: { membersSlot: 0, memberTypes: MATERIAL_TYPES, materialSlot: null },
};

const USAGE_TARGET: Readonly<Record<string, string>> = {
  IFCMATERIALLAYERSETUSAGE: 'IFCMATERIALLAYERSET',
  IFCMATERIALPROFILESETUSAGE: 'IFCMATERIALPROFILESET',
};

const MATERIAL_JOIN_TYPES = new Set([
  'IFCRELASSOCIATESMATERIAL',
  'IFCRELDEFINESBYTYPE',
  'IFCMATERIAL',
  'IFCMATERIALPROFILESETUSAGETAPERING',
  ...Object.keys(USAGE_TARGET),
  ...Object.keys(SET_LAYOUTS),
]);

interface MaterialRecord {
  readonly type: string;
  readonly attributes?: readonly unknown[];
}

type EntityReader = (id: number) => MaterialRecord | null;

interface CutOverlay {
  readonly supersededSourceIds: ReadonlySet<number>;
  readonly materials: ReadonlyMap<number, readonly EffectiveRelationship[]>;
  readonly types: ReadonlyMap<number, readonly EffectiveRelationship[]>;
}

/** Build the inverse links once for this model's cut, preserving overlay order. */
function indexCutOverlay(overlay: EffectiveRelationshipOverlay): CutOverlay {
  const materials = new Map<number, EffectiveRelationship[]>();
  const types = new Map<number, EffectiveRelationship[]>();
  for (const rel of overlay.relationships) {
    const kind = rel.relationshipType.toUpperCase();
    const index = kind === 'IFCRELASSOCIATESMATERIAL' ? materials : kind === 'IFCRELDEFINESBYTYPE' ? types : null;
    if (!index) continue;
    for (const id of rel.related) {
      const rows = index.get(id);
      // A repeated RelatedObjects member still represents one relationship.
      if (!rows) index.set(id, [rel]);
      else if (rows[rows.length - 1] !== rel) rows.push(rel);
    }
  }
  return { materials, types, supersededSourceIds: overlay.supersededSourceIds };
}

interface StoreMaterialCache {
  readonly view: MutablePropertyView | undefined;
  readonly overlay: CutOverlay | null;
  readonly readEntity: EntityReader;
  readonly byDefId: Map<number, number | null>;
}

function refId(value: unknown): number | null {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (typeof value === 'string' && /^#\d+$/.test(value)) {
    const id = Number(value.slice(1));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }
  return null;
}

function createEntityReader(store: IfcDataStore, view?: MutablePropertyView): EntityReader {
  let extractor: EntityExtractor | undefined;
  return (id) => {
    if (view) {
      if (view.isDeleted(id)) return null;
      const effective = effectiveMetadataRecord(store, id, view);
      if (effective) return effective;
      const deferred = store.deferredEntityIndex?.get(id);
      if (!deferred || !store.source?.length) return null;
      extractor ??= new EntityExtractor(store.source);
      const raw = extractor.extractEntity(deferred);
      return raw ? effectiveMetadataRecord(store, id, view, { type: raw.type, attributes: raw.attributes, names: [] }) : null;
    }
    const direct = typeof store.getEntity === 'function' ? store.getEntity(id) : null;
    if (direct) return direct;
    const deferred = store.deferredEntityIndex?.get(id);
    if (!deferred || !store.source?.length) return null;
    extractor ??= new EntityExtractor(store.source);
    return extractor.extractEntity(deferred);
  };
}

function effectiveRelatedTargets(
  store: IfcDataStore,
  view: MutablePropertyView,
  overlay: CutOverlay,
  relType: RelationshipType.AssociatesMaterial | RelationshipType.DefinesByType,
  expressId: number,
): number[] {
  if (view.isDeleted(expressId)) return [];
  const edges: Array<{ relId: number; target: number }> = [];
  if (typeof store.relationships?.inverse?.getEdges === 'function') {
    for (const e of store.relationships.inverse.getEdges(expressId, relType)) {
      if (view.isDeleted(e.target)) continue;
      const liveIds = [e.relationshipId, ...(e.shadowedRelationshipIds ?? [])]
        .filter((relId) => !overlay.supersededSourceIds.has(relId) && !view.isDeleted(relId));
      if (liveIds.length > 0) {
        edges.push({ relId: Math.min(...liveIds), target: e.target });
      }
    }
  } else if (store.relationships) {
    for (const target of store.relationships.getRelated(expressId, relType, 'inverse')) {
      if (!view.isDeleted(target)) edges.push({ relId: 0, target });
    }
  }
  const index = relType === RelationshipType.AssociatesMaterial ? overlay.materials : overlay.types;
  for (const rel of index.get(expressId) ?? []) {
    for (const target of rel.relating) {
      if (!view.isDeleted(target)) edges.push({ relId: rel.relationshipId, target });
    }
  }
  if (!store.relationships && overlay.supersededSourceIds.size === 0 && relType === RelationshipType.AssociatesMaterial) {
    for (const target of store.onDemandMaterialMap?.get(expressId) ?? []) {
      if (!view.isDeleted(target)) edges.push({ relId: 0, target });
    }
  }
  edges.sort((a, b) => a.relId - b.relId);
  const out: number[] = [];
  for (const e of edges) {
    if (!out.includes(e.target)) out.push(e.target);
  }
  return out;
}

function effectiveMaterialDefIds(
  store: IfcDataStore,
  view: MutablePropertyView | undefined,
  overlay: CutOverlay | null,
  expressId: number,
): number[] {
  if (!view || !overlay) return resolveAllMaterialDefIds(store, expressId);
  if (view.isDeleted(expressId)) return [];
  const baseId = view.resolveBaseEntityId?.(expressId) ?? expressId;
  const subjects = baseId !== expressId ? [baseId, expressId] : [expressId];
  const own = [...new Set(subjects.flatMap((subject) =>
    effectiveRelatedTargets(store, view, overlay, RelationshipType.AssociatesMaterial, subject)))];
  if (own.length > 0) return own;
  const currentTypes = effectiveRelatedTargets(store, view, overlay, RelationshipType.DefinesByType, expressId);
  const typeIds = currentTypes.length > 0 || expressId === baseId
    ? currentTypes
    : effectiveRelatedTargets(store, view, overlay, RelationshipType.DefinesByType, baseId);
  for (const typeId of typeIds) {
    const typeDefs = effectiveRelatedTargets(store, view, overlay, RelationshipType.AssociatesMaterial, typeId);
    if (typeDefs.length > 0) return typeDefs;
  }
  return [];
}

/** Sole `IfcMaterial` id of a set/list/member record, or `null` if empty, multi-material, air-gap, or incomplete. */
function soleLayoutMaterial(readEntity: EntityReader, id: number, record: MaterialRecord, layout: SetLayout): number | null {
  const slots = layout.membersSlot === null ? [id] : record.attributes?.[layout.membersSlot];
  if (!Array.isArray(slots) || slots.length === 0) return null;
  let sole: number | null = null;
  for (const slot of slots) {
    const memberId = refId(slot);
    if (memberId === null) return null;
    const member = layout.membersSlot === null ? record : readEntity(memberId);
    if (!member || !layout.memberTypes.has(member.type.toUpperCase())) return null;
    const matId = layout.materialSlot === null ? memberId : refId(member.attributes?.[layout.materialSlot]);
    if (matId === null) return null;
    if (layout.materialSlot !== null) {
      const mat = readEntity(matId);
      if (!mat || mat.type.toUpperCase() !== 'IFCMATERIAL') return null;
    }
    if (sole === null) sole = matId;
    else if (sole !== matId) return null;
  }
  return sole;
}

/** Strict single `IfcMaterial` resolution for `defId` (rejects air-gaps, partial sets, and unverified source-less sets). */
function soleDefinitionMaterial(
  store: IfcDataStore,
  view: MutablePropertyView | undefined,
  readEntity: EntityReader,
  defId: number,
): number | null {
  const visited = new Set<number>();
  let id = defId;
  while (!visited.has(id)) {
    visited.add(id);
    // Without raw STEP bytes, only a direct IfcMaterial or an overlay-created definition can be verified.
    if (!store.source?.length && !view?.getNewEntity(id)) {
      if (view?.isDeleted(id)) return null;
      const baseType = view ? effectiveMetadataRecord(store, id, view)?.type : store.entities?.getTypeName(id);
      return baseType?.toUpperCase() === 'IFCMATERIAL' ? id : null;
    }
    const record = readEntity(id);
    if (!record) return null;
    const typeUpper = record.type.toUpperCase();
    if (typeUpper === 'IFCMATERIAL') return id;
    if (typeUpper === 'IFCMATERIALPROFILESETUSAGETAPERING') {
      const startId = refId(record.attributes?.[0]);
      const endId = refId(record.attributes?.[3]);
      if (startId === null || endId === null) return null;
      const start = readEntity(startId);
      const end = readEntity(endId);
      if (start?.type.toUpperCase() !== 'IFCMATERIALPROFILESET' || end?.type.toUpperCase() !== 'IFCMATERIALPROFILESET') return null;
      const startMat = soleLayoutMaterial(readEntity, startId, start, PROFILE_SET_LAYOUT);
      const endMat = soleLayoutMaterial(readEntity, endId, end, PROFILE_SET_LAYOUT);
      return startMat !== null && startMat === endMat ? startMat : null;
    }
    const targetType = USAGE_TARGET[typeUpper];
    if (targetType) {
      const next = refId(record.attributes?.[0]);
      if (next === null || readEntity(next)?.type.toUpperCase() !== targetType) return null;
      id = next;
      continue;
    }
    const layout = SET_LAYOUTS[typeUpper];
    return layout ? soleLayoutMaterial(readEntity, id, record, layout) : null;
  }
  return null;
}

/** The one material, in the renderer's id space, of the element `globalId`, or null. */
function soleMaterial(
  state: CutKeyModels,
  legacyStore: IfcDataStore | null,
  storeCaches: Map<string, StoreMaterialCache>,
  globalId: number,
): number | null {
  const owner = drawingEntityOf(state, globalId);
  if (!owner) return null;
  const legacy = owner.modelId === 'legacy';
  const store = legacy ? legacyStore : state.models.get(owner.modelId)?.ifcDataStore;
  if (!store) return null;
  let cache = storeCaches.get(owner.modelId);
  if (!cache) {
    const rawView = state.mutationViews
      ? (legacy ? getLegacyMutationView(state.mutationViews) : state.mutationViews.get(owner.modelId))
      : undefined;
    const hasEdits = Boolean(
      rawView && (rawView.getEffectiveChanges().length > 0 || rawView.getNewEntities().length > 0 || rawView.getTombstones().size > 0),
    );
    const view = hasEdits ? rawView : undefined;
    const overlay = view ? indexCutOverlay(effectiveMutationRelationships(store, view)) : null;
    cache = { view, overlay, readEntity: createEntityReader(store, view), byDefId: new Map() };
    storeCaches.set(owner.modelId, cache);
  }
  const definitions = effectiveMaterialDefIds(store, cache.view, cache.overlay, owner.expressId);
  if (definitions.length !== 1) return null;
  const defId = definitions[0];
  let materialId = cache.byDefId.get(defId);
  if (materialId === undefined) {
    materialId = soleDefinitionMaterial(store, cache.view, cache.readEntity, defId);
    cache.byDefId.set(defId, materialId);
  }
  return materialId === null ? null : toGlobalIdFromModels(state.models, owner.modelId, materialId);
}

/**
 * A `likeCuts` key like `sameMaterialCutKey`, which also joins elements whose single material the
 * geometry did not carry. Resolves once per element: a plan holds many polygons per element.
 */
export function singleMaterialCutKey(state: CutKeyModels, legacyStore: IfcDataStore | null): (polygon: DrawingPolygon) => string | null {
  const resolved = new Map<number, number | null>();
  const storeCaches = new Map<string, StoreMaterialCache>();
  return (polygon) => {
    if (polygon.materialId !== undefined) return sameMaterialCutKey(polygon);
    if (sameMaterialCutKey({ ...polygon, materialId: 0 }) === null) return null;
    let material = resolved.get(polygon.entityId);
    if (material === undefined) {
      material = soleMaterial(state, legacyStore, storeCaches, polygon.entityId);
      resolved.set(polygon.entityId, material);
    }
    return material === null ? null : sameMaterialCutKey({ ...polygon, materialId: material });
  };
}

/** Signature of live `mutationViews` edits affecting material-join resolution (empty string when none). */
export function materialJoinMutationSignature(
  state: Pick<ViewerState, 'models' | 'mutationViews'>,
  legacyStore: IfcDataStore | null,
): string {
  if (!state.mutationViews || state.mutationViews.size === 0) return '';
  const targets: Array<readonly [string, IfcDataStore, MutablePropertyView]> = [];
  if (state.models.size === 0) {
    const view = getLegacyMutationView(state.mutationViews);
    if (legacyStore && view) targets.push(['legacy', legacyStore, view]);
  } else {
    for (const [modelId, model] of [...state.models.entries()].sort(([a], [b]) => a.localeCompare(b))) {
      const store = model.ifcDataStore as IfcDataStore | undefined;
      const view = state.mutationViews.get(modelId);
      if (store && view) targets.push([modelId, store, view]);
    }
  }
  const entries: unknown[] = [];
  for (const [modelId, store, view] of targets) {
    const changes = view.getEffectiveChanges();
    const createdRows = view.getNewEntities();
    const tombstones = view.getTombstones();
    if (changes.length === 0 && createdRows.length === 0 && tombstones.size === 0) continue;
    const touched = new Set<number>();
    for (const c of changes) {
      if (c.kind === 'attribute' || c.kind === 'type' || c.kind === 'entity-added' || c.kind === 'entity-deleted') {
        touched.add(c.entityId);
      }
    }
    for (const row of createdRows) touched.add(row.expressId);
    for (const id of tombstones) touched.add(id);
    for (const id of [...touched].sort((a, b) => a - b)) {
      const rawType = (store.source?.length && typeof store.getEntity === 'function' ? store.getEntity(id)?.type : undefined)
        ?? store.deferredEntityIndex?.get(id)?.type
        ?? store.entities?.getTypeName(id)
        ?? '';
      const origUpper = rawType.toUpperCase();
      const effUpper = (view.getEntityTypeMutation(id)?.newType ?? view.getNewEntity(id)?.type ?? rawType).toUpperCase();
      const deleted = view.isDeleted(id);
      const relevant = MATERIAL_JOIN_TYPES.has(origUpper)
        || MATERIAL_JOIN_TYPES.has(effUpper)
        || (deleted && (origUpper.endsWith('TYPE') || effUpper.endsWith('TYPE') || origUpper === '' || origUpper === 'UNKNOWN'))
        || (!store.source?.length && (origUpper === '' || origUpper === 'UNKNOWN'));
      if (!relevant) continue;
      const created = view.getNewEntity(id);
      const positional = [...(view.getPositionalMutationsForEntity(id) ?? [])].sort(([a], [b]) => a - b);
      const named = [...view.getAttributeMutationsForEntity(id)].sort((a, b) => a.name.localeCompare(b.name));
      entries.push([modelId, id, effUpper, deleted ? 1 : 0, created?.attributes ?? null, positional, named]);
    }
  }
  return entries.length === 0 ? '' : JSON.stringify(entries);
}
