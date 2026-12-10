/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-materialization, time-sliced (<= 3 ms/slice) clash element catalog builder.
 *
 * Replaces eager `withInstancedMeshes()` + `elementsFromStep()` on the viewer's
 * hot path, preserving exact tag filtering, GlobalId fallback, `occurrenceKey`
 * suffixing, model placement, owner-aware released-geometry readback, and
 * `CompactStepExclusions`.
 */

import { compactBounds, meshTriangleCount } from '@ifc-lite/geometry/compact';
import { decodeCompactPositionsIndices } from '@ifc-lite/geometry/compact-shell';
import type { CompactRef } from '@ifc-lite/geometry';
import { getInheritanceChainAcrossSchemas, isIfcTypeLikeEntity, type IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore } from '@/store';
import { localIdInParseRange } from '@/store/globalId';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { displayedTranslation } from '@/lib/model-placement/state';
import { rememberPlacementSnapshot } from '@/lib/model-placement/placement-snapshot';
import { recordGatheredModel } from '@/lib/federation/federation-identity';
import { geometryOwnerNeedsReadback } from '@/lib/geometry-backing/geometry-owner-residency';
import { withInstancedMeshes, withReleasedExportGeometry, type ReleasedExportContext } from '@/utils/instancedExport';
import type { ClashFederationIdentity } from './federation-identity';
import { CompactStepExclusions } from './clash-compact-exclusions';
import {
  absorbF32WorldBounds,
  computeTemplateLocalBounds,
  exactInstancedBoundsScan,
  readOccurrenceOrigin,
  writeCompactOutwardBounds,
  writeInstancedOutwardBounds,
  type TemplateLike,
} from './clash-interval-bounds';
import type { ClashCatalog, FlatPartRef, InstancedOccurrenceRef, PrototypeEntry } from './clash-catalog-geom';

const SLICE_BUDGET_MS = 3;
const NON_CLASHABLE_TAGS: ReadonlySet<string> = new Set([
  'IfcVirtualElement', 'IfcGrid', 'IfcGridAxis', 'IfcAnnotation',
  'IfcMaterial', 'IfcMaterialConstituent', 'IfcMaterialLayer',
]);
const nonClashableCache = new Map<string, boolean>();

function isNonClashableTag(tag: string): boolean {
  const cached = nonClashableCache.get(tag);
  if (cached !== undefined) return cached;
  let skip = NON_CLASHABLE_TAGS.has(tag) || isIfcTypeLikeEntity(tag.toUpperCase());
  if (!skip) {
    const chain = getInheritanceChainAcrossSchemas(tag);
    skip = chain.includes('IfcFeatureElementSubtraction')
      || chain.includes('IfcSpatialElement')
      || chain.includes('IfcSpatialStructureElement');
  }
  nonClashableCache.set(tag, skip);
  return skip;
}

function syntheticKey(modelId: string, expressId: number): string {
  return `expressid:${encodeURIComponent(modelId)}:${expressId}`;
}

export function yieldSlice(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface PendingCatalogElement {
  modelSlot: number;
  key: string;
  ref: number;
  localRef: number;
  tag: string;
  name: string | undefined;
  aabb: [number, number, number, number, number, number];
  aabbExact: boolean;
  approxTris: number;
  kind: 0 | 1;
  flatParts?: FlatPartRef[];
  instRef?: InstancedOccurrenceRef;
}

function addOrigins(
  base: readonly [number, number, number] | undefined,
  delta: readonly [number, number, number] | null,
): [number, number, number] {
  const bx = base ? base[0] : 0, by = base ? base[1] : 0, bz = base ? base[2] : 0;
  if (!delta || (delta[0] === 0 && delta[1] === 0 && delta[2] === 0)) return [bx, by, bz];
  return [bx + delta[0], by + delta[1], bz + delta[2]];
}

/** Check whether any model in scope has released CPU geometry (flat OR instanced-only). */
export function scopeNeedsReleasedReadback(modelIds?: ReadonlySet<string>): boolean {
  const state = useViewerStore.getState();
  const scene = getGlobalRenderer()?.getScene();
  const indices = modelIndices(state.models);
  for (const [modelId, model] of state.models) {
    if (modelIds && !modelIds.has(modelId)) continue;
    const ownerIdx = indices.get(modelId) ?? 0;
    if (geometryOwnerNeedsReadback(model.geometryResult?.meshes ?? [], scene, ownerIdx)) {
      return true;
    }
  }
  return false;
}

/**
 * Build the zero-materialization clash catalog, yielding every <= 3 ms so
 * live viewport orbiting stays locked at 60 FPS even on 1 GB+ models.
 */
export async function buildClashCatalog(
  signal?: AbortSignal,
  modelIds?: ReadonlySet<string>,
): Promise<ClashCatalog> {
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  if (scopeNeedsReleasedReadback(modelIds)) {
    return withReleasedExportGeometry(
      (ctx) => buildClashCatalogInner(signal, modelIds, ctx),
      modelIds,
    );
  }
  return buildClashCatalogInner(signal, modelIds, undefined);
}

async function buildClashCatalogInner(
  signal: AbortSignal | undefined,
  modelIds: ReadonlySet<string> | undefined,
  releasedContext: ReleasedExportContext | undefined,
): Promise<ClashCatalog> {
  const state = useViewerStore.getState();
  const scene = getGlobalRenderer()?.getScene();
  const snap = !releasedContext && scene && typeof scene.getInstancedClashSnapshot === 'function'
    ? scene.getInstancedClashSnapshot()
    : null;
  const ownerIndexMap = modelIndices(state.models);
  const singleModel = state.models.size <= 1;
  const hasPlacement = state.modelPlacement.placements.size > 0 || state.modelPlacement.preview !== null;

  const prototypes: PrototypeEntry[] = [];
  const tplToProtoId = new Map<TemplateLike, number>();
  const registerProto = (tpl: TemplateLike): number => {
    const existing = tplToProtoId.get(tpl);
    if (existing !== undefined) return existing;
    const b = computeTemplateLocalBounds(tpl.positions);
    const id = prototypes.length;
    prototypes.push({
      positions: tpl.positions,
      indices: tpl.indices,
      localMin: b ? b.min : [Infinity, Infinity, Infinity],
      localMax: b ? b.max : [-Infinity, -Infinity, -Infinity],
      allFinite: b ? b.allFinite : false,
    });
    tplToProtoId.set(tpl, id);
    return id;
  };

  const items: PendingCatalogElement[] = [];
  const modelIdList: string[] = [];
  const modelNameList: string[] = [];
  const exclusions = new CompactStepExclusions();
  const federationIdentity: ClashFederationIdentity = new Map();
  const tmpBox = new Float64Array(6);
  let sliceStart = performance.now();

  const maybeYield = async () => {
    if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
    if (performance.now() - sliceStart >= SLICE_BUDGET_MS) {
      await yieldSlice();
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      sliceStart = performance.now();
    }
  };

  for (const [modelId, model] of state.models) {
    if (modelIds && !modelIds.has(modelId)) continue;
    const store: IfcDataStore | undefined = model.ifcDataStore;
    const geometryResult = model.geometryResult;
    if (!store || !geometryResult) continue;

    const modelSlot = modelIdList.length;
    modelIdList.push(modelId);
    modelNameList.push(model.name);
    const idOffset = model.idOffset ?? 0;
    const maxExpressId = model.maxExpressId ?? 0;
    const ownerIdx = ownerIndexMap.get(modelId);
    const dispTrans = hasPlacement ? displayedTranslation(state.modelPlacement, modelId) : null;

    const sourceMeshes = (!snap || releasedContext)
      ? withInstancedMeshes(geometryResult, { modelId, idOffset, maxExpressId, rendererModelIndex: ownerIdx }, releasedContext).meshes
      : geometryResult.meshes;

    const survivingKeysByLocalRef = new Map<number, string[]>();
    const recordSurviving = (localRef: number, key: string) => {
      let arr = survivingKeysByLocalRef.get(localRef);
      if (!arr) { arr = [key]; survivingKeysByLocalRef.set(localRef, arr); }
      else arr.push(key);
    };

    const flatGroups = new Map<string, { localRef: number; tag: string; occKey?: string; parts: FlatPartRef[] }>();
    for (let i = 0; i < sourceMeshes.length; i += 1) {
      if ((i & 255) === 0) await maybeYield();
      const mesh = sourceMeshes[i];
      const tris = meshTriangleCount(mesh);
      if (tris === 0 && !mesh.compact && (!mesh.positions || mesh.positions.length === 0)) continue;
      if (mesh.compact && tris === 0) continue;

      const localRef = mesh.expressId - idOffset;
      const tag = store.entities.getTypeName(localRef) || mesh.ifcType || 'IfcProduct';
      if (isNonClashableTag(tag)) continue;

      const placedOrigin = addOrigins(mesh.origin, dispTrans);
      const occId = mesh.occurrenceKey ?? String(localRef);
      let g = flatGroups.get(occId);
      if (!g) {
        g = { localRef, tag, occKey: mesh.occurrenceKey, parts: [] };
        flatGroups.set(occId, g);
      }
      g.parts.push({ mesh, placedOrigin });
    }

    let modelContributed = 0;
    let groupStep = 0;
    for (const g of flatGroups.values()) {
      if ((groupStep++ & 127) === 0) await maybeYield();
      const acc = new Float64Array([Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity]);
      let allExact = true;
      let totalTris = 0;

      for (const part of g.parts) {
        totalTris += meshTriangleCount(part.mesh);
        if (part.mesh.compact) {
          allExact = false;
          const cRef = part.mesh.compact as CompactRef;
          const cBox = compactBounds(cRef);
          const decodeOrigin = cRef.origin ?? ([0, 0, 0] as const);
          if (writeCompactOutwardBounds(cBox, decodeOrigin, part.placedOrigin, tmpBox, 0)) {
            for (let a = 0; a < 3; a += 1) {
              if (tmpBox[a] < acc[a]) acc[a] = tmpBox[a];
              if (tmpBox[a + 3] > acc[a + 3]) acc[a + 3] = tmpBox[a + 3];
            }
          } else {
            const dec = decodeCompactPositionsIndices(cRef, decodeOrigin, part.placedOrigin);
            absorbF32WorldBounds(dec.positions, undefined, acc);
          }
        } else {
          absorbF32WorldBounds(part.mesh.positions, part.placedOrigin, acc);
        }
      }

      if (acc[0] === Infinity || acc[1] === Infinity || acc[2] === Infinity) continue;

      const storedGuid = store.entities.getGlobalId(g.localRef);
      const storedName = store.entities.getName(g.localRef);
      const baseKey = storedGuid || syntheticKey(modelId, g.localRef);
      const key = g.occKey ? `${baseKey}:${g.occKey}` : baseKey;
      const ref = state.toGlobalId(modelId, g.localRef);

      recordSurviving(g.localRef, key);
      items.push({
        modelSlot, key, ref, localRef: g.localRef, tag: g.tag,
        name: storedName || undefined,
        aabb: [acc[0], acc[1], acc[2], acc[3], acc[4], acc[5]],
        aabbExact: allExact,
        approxTris: totalTris,
        kind: 0,
        flatParts: g.parts,
      });
      modelContributed += 1;
    }

    if (snap) {
      const range = { idOffset, maxExpressId };
      let instStep = 0;
      for (const [globalExpressId, occurrences] of snap.entityMap) {
        if ((instStep++ & 255) === 0) await maybeYield();
        if (snap.isSuppressed(globalExpressId)) continue;
        const local = localIdInParseRange(range, globalExpressId);
        if (local === null || local <= 0) continue;

        const tag = store.entities.getTypeName(local) || 'IfcProduct';
        if (isNonClashableTag(tag)) continue;

        const storedGuid = store.entities.getGlobalId(local);
        const storedName = store.entities.getName(local);
        const baseKey = storedGuid || syntheticKey(modelId, local);
        const ref = state.toGlobalId(modelId, local);

        for (let oi = 0; oi < occurrences.length; oi += 1) {
          const occ = occurrences[oi];
          const tpl = snap.templates[occ.templateIndex];
          if (!tpl || tpl.positions.length === 0) continue;
          const tplOwner = tpl.modelIndex ?? (singleModel ? 0 : undefined);
          if (ownerIdx !== undefined && tplOwner !== ownerIdx) continue;

          const protoId = registerProto(tpl);
          const proto = prototypes[protoId];
          const dv = new DataView(tpl.instanceData);
          const b = occ.byteOffset;
          const mat3: [number, number, number, number, number, number, number, number, number] = [
            dv.getFloat32(b + 0, true), dv.getFloat32(b + 4, true), dv.getFloat32(b + 8, true),
            dv.getFloat32(b + 16, true), dv.getFloat32(b + 20, true), dv.getFloat32(b + 24, true),
            dv.getFloat32(b + 32, true), dv.getFloat32(b + 36, true), dv.getFloat32(b + 40, true),
          ];
          const origin = readOccurrenceOrigin(tpl, b, dv);

          let ok = false;
          let isExact = false;
          if (proto.allFinite) {
            ok = writeInstancedOutwardBounds(proto.localMin, proto.localMax, mat3, origin, tmpBox, 0);
          }
          if (!ok) {
            ok = exactInstancedBoundsScan(proto.positions, mat3, origin, tmpBox, 0);
            isExact = ok;
          }
          if (!ok) continue;

          const occurrenceKey = `${globalExpressId}:inst:${occ.templateIndex}:${occ.byteOffset}`;
          const key = `${baseKey}:${occurrenceKey}`;
          recordSurviving(local, key);
          items.push({
            modelSlot, key, ref, localRef: local, tag,
            name: storedName || undefined,
            aabb: [tmpBox[0], tmpBox[1], tmpBox[2], tmpBox[3], tmpBox[4], tmpBox[5]],
            aabbExact: isExact,
            approxTris: Math.floor(proto.indices.length / 3),
            kind: 1,
            instRef: { protoId, mat3, origin, occurrenceKey },
          });
          modelContributed += 1;
        }
      }
    }

    if (modelContributed > 0) {
      exclusions.addModel(modelId, store, survivingKeysByLocalRef);
      recordGatheredModel(federationIdentity, modelId, model);
    }
  }
  rememberPlacementSnapshot(federationIdentity, state, federationIdentity.keys());
  return packCatalogItems(items, modelIdList, modelNameList, prototypes, exclusions, federationIdentity);
}

function packCatalogItems(
  items: PendingCatalogElement[],
  modelIds: string[],
  modelNames: string[],
  prototypes: PrototypeEntry[],
  exclusions: CompactStepExclusions,
  federationIdentity: ClashFederationIdentity,
): ClashCatalog {
  const count = items.length;
  const modelIdx = new Uint16Array(count);
  const keys = new Array<string>(count);
  const refs = new Int32Array(count);
  const localRefs = new Int32Array(count);
  const tags = new Array<string>(count);
  const names = new Array<string | undefined>(count);
  const objectIds = new Uint32Array(count);
  const aabbs = new Float64Array(count * 6);
  const aabbIsExact = new Uint8Array(count);
  const approxTris = new Uint32Array(count);
  const kind = new Uint8Array(count);
  const flatParts = new Array<FlatPartRef[] | undefined>(count);
  const instRefs = new Array<InstancedOccurrenceRef | undefined>(count);
  const objectIdMap = new Map<string, number>();
  const keyFirstRef = new Map<string, number>();
  const ambiguousModelKeys = new Set<string>();
  let nextObjId = 0;

  for (let i = 0; i < count; i += 1) {
    const it = items[i];
    modelIdx[i] = it.modelSlot; keys[i] = it.key; refs[i] = it.ref; localRefs[i] = it.localRef;
    tags[i] = it.tag; names[i] = it.name;
    const o = i * 6;
    aabbs[o] = it.aabb[0]; aabbs[o + 1] = it.aabb[1]; aabbs[o + 2] = it.aabb[2];
    aabbs[o + 3] = it.aabb[3]; aabbs[o + 4] = it.aabb[4]; aabbs[o + 5] = it.aabb[5];
    aabbIsExact[i] = it.aabbExact ? 1 : 0; approxTris[i] = it.approxTris; kind[i] = it.kind;
    flatParts[i] = it.flatParts; instRefs[i] = it.instRef;
    const objKey = `${it.modelSlot}\0${it.ref}`;
    let oid = objectIdMap.get(objKey);
    if (oid === undefined) { oid = nextObjId++; objectIdMap.set(objKey, oid); }
    objectIds[i] = oid;
    const mk = `${it.modelSlot}\0${it.key}`;
    const prevRef = keyFirstRef.get(mk);
    if (prevRef === undefined) keyFirstRef.set(mk, it.ref);
    else if (prevRef !== it.ref) ambiguousModelKeys.add(mk);
  }
  return {
    count, modelIds, modelNames, modelIdx, keys, refs, localRefs, tags, names,
    objectIds, aabbs, aabbIsExact, approxTris, kind, flatParts, instRefs,
    prototypes, exclusions, federationIdentity, ambiguousModelKeys,
  };
}
