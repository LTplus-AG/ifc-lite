/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Zero-materialization, time-sliced (<= 2 ms/slice) clash element catalog builder.
 *
 * Writes directly into growable typed arrays (zero per-element wrapper objects
 * or per-instance mat3/origin arrays, saving ~200 MiB peak RAM on 1 GB+ models),
 * uses O(1) exact bounds for pure-translation instances, and slices relationship
 * exclusion indexing so viewport orbit and Cancel stay responsive.
 */

import type { GeometryResult, MeshData } from '@ifc-lite/geometry';
import { compactBounds, compactRow, compactStep, meshTriangleCount } from '@ifc-lite/geometry/compact';
import { absorbCompactExactBounds } from '@ifc-lite/geometry/compact-shell';
import type { IfcDataStore } from '@ifc-lite/parser';
import { useViewerStore, type FederatedModel, type ViewerState } from '@/store';
import { localIdInParseRange } from '@/store/globalId';
import { getGlobalRenderer } from '@/hooks/useBCF';
import { modelIndices } from '@/lib/model-placement/model-indices';
import { displayedTranslation } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import { rememberPlacementSnapshot } from '@/lib/model-placement/placement-snapshot';
import { recordGatheredModel } from '@/lib/federation/federation-identity';
import type { GeometryOwnerScene } from '@/lib/geometry-backing/geometry-owner-residency';
import { assertModelShapesComplete, keepsFlatMeshesStored, mergeStoredFlatMeshes, readStoredFlatMeshes } from '@/lib/geometry-backing/stored-flat-meshes';
import { storedSceneRead } from '@/lib/geometry-backing/stored-scene-read';
import { storedModelChangesSettled } from '@/lib/geometry-backing/stored-model-residency';
import { withInstancedMeshes, withReleasedExportGeometry, type ReleasedExportContext } from '@/utils/instancedExport';
import { getOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import type { ClashFederationIdentity } from './federation-identity';
import { rememberDetectedLift } from './level-shift';
import { assertUnchanged, ClashRunInterruptedError, sameShapes } from './one-storey-height';
import { withAppliedLift, withPendingInstanceMoves, withPendingMoves } from './pending-moves';
import { CompactStepExclusions } from './clash-compact-exclusions';
import {
  absorbF32WorldBounds,
  computeTemplateLocalBounds,
  exactInstancedBoundsScan,
  readOccurrenceOrigin,
  tryExactIdentityInstancedBounds,
  writeCompactOutwardBounds,
  writeInstancedOutwardBounds,
  type TemplateLike,
} from './clash-interval-bounds';
import { CatalogColumnBuilder } from './clash-catalog-columns';
import { isNonClashableTag } from './clash-non-clashable';
import { assertNoShapeHidden, hiddenInstances } from './clash-previewed-shapes';
import { yieldSlice, type ClashCatalog, type FlatPartRef, type PrototypeEntry } from './clash-catalog-geom';
import { assertShapesHeld, ClashShapesReleasedError, modelsToReadBack, needsReadback } from './clash-released-shapes';
export { yieldSlice };

const SLICE_BUDGET_MS = 2;

function syntheticKey(modelId: string, expressId: number): string {
  return `expressid:${encodeURIComponent(modelId)}:${expressId}`;
}

function addOrigins(
  base: readonly [number, number, number] | undefined,
  delta: readonly [number, number, number] | null,
): [number, number, number] {
  const bx = base ? base[0] : 0, by = base ? base[1] : 0, bz = base ? base[2] : 0;
  if (!delta || (delta[0] === 0 && delta[1] === 0 && delta[2] === 0)) return [bx, by, bz];
  return [bx + delta[0], by + delta[1], bz + delta[2]];
}

/** Build the zero-materialization clash catalog, yielding every <= 2 ms. */
export async function buildClashCatalog(
  signal?: AbortSignal,
  modelIds?: ReadonlySet<string>,
): Promise<ClashCatalog> {
  const unread = storedSceneRead(signal);
  if (unread) await unread; // a drawn scene has no data yet, so its model would be left out (#14752)
  const settling = storedModelChangesSettled(modelIds, signal); // a turn or shift that waits for a reopened model's shapes comes first (#14787)
  if (settling) (await settling)();
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  const begun = useViewerStore.getState();
  const hidden = hiddenInstances(); // once for all models, before the first wait: a preview that starts later takes no shape out of the run (#14813)
  const reopened = [...begun.models.values()].filter((model) => (!modelIds || modelIds.has(model.id)) && keepsFlatMeshesStored(model));
  const stored: StoredModels = reopened.length > 0 ? await readStoredModels(reopened, signal) : new Map(); // no wait for models in memory: a release meanwhile would change what is read
  const readBack = modelsToReadBack(modelIds); // fixed before the read: a model released while the others are read is not among them
  if (readBack.size > 0) {
    return withReleasedExportGeometry((ctx) => buildClashCatalogInner(signal, modelIds, ctx, stored, begun, readBack, hidden), modelIds, undefined, { stored: 'skip', once: true });
  }
  return buildClashCatalogInner(signal, modelIds, undefined, stored, begun, readBack, hidden);
}

type StoredModels = ReadonlyMap<GeometryResult, readonly MeshData[]>;

/** Flat meshes of the models reopened from a stored copy (#14760), read before the catalog fixes the state it is built from. */
async function readStoredModels(reopened: readonly FederatedModel[], signal?: AbortSignal): Promise<StoredModels> {
  const stored = new Map<GeometryResult, readonly MeshData[]>();
  for (const model of reopened) {
    const meshes = await readStoredFlatMeshes(model, { signal });
    if (meshes && model.geometryResult) stored.set(model.geometryResult, meshes);
  }
  return stored;
}

async function buildClashCatalogInner(
  signal: AbortSignal | undefined,
  modelIds: ReadonlySet<string> | undefined,
  preparedContext: ReleasedExportContext | undefined,
  storedModels: StoredModels,
  begun: ViewerState,
  read: ReadonlySet<string>,
  hidden: ReadonlySet<number>,
): Promise<ClashCatalog> {
  const state = useViewerStore.getState(), releasedContext = withAppliedLift(preparedContext, state);
  assertUnchanged(begun, state);
  const startPlacementRev = state.modelPlacement.revision;
  const { models: startModels, pendingMeshTranslations: pending } = state;
  const scene = getGlobalRenderer()?.getScene();
  const snap = !releasedContext && scene && typeof scene.getInstancedClashSnapshot === 'function'
    ? scene.getInstancedClashSnapshot()
    : null;
  const sceneReleased = () => (scene as GeometryOwnerScene | undefined)?.isGeometryDataReleased?.() ?? false;
  const sceneWasReleased = sceneReleased();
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
      positions: tpl.positions, indices: tpl.indices,
      localMin: b ? b.min : [Infinity, Infinity, Infinity],
      localMax: b ? b.max : [-Infinity, -Infinity, -Infinity],
      allFinite: b ? b.allFinite : false,
    });
    tplToProtoId.set(tpl, id);
    return id;
  };

  const cols = new CatalogColumnBuilder();
  const modelIdList: string[] = [];
  const modelNameList: string[] = [];
  const exclusions = new CompactStepExclusions();
  const federationIdentity = new Map<string, unknown>();
  const tmpBox = new Float64Array(6), accBox = new Float64Array(6), mat3Scratch = new Float32Array(9);
  const dvByTpl = new Map<TemplateLike, DataView>();
  let sliceStart = performance.now();

  const inScope = [...startModels.keys()].filter((id) => !modelIds || modelIds.has(id));
  // A release in the scene empties the instances in place; one in the store can install a new models Map around the same models.
  const releasedMeanwhile = () => (snap !== null && !sceneWasReleased && sceneReleased())
    || (useViewerStore.getState().models !== startModels && inScope.some((id) => !read.has(id) && needsReadback(useViewerStore.getState(), id)));
  const checkFrameCurrent = () => {
    if (releasedMeanwhile() && !signal?.aborted) throw new ClashShapesReleasedError();
    if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
    const cur = useViewerStore.getState();
    if (cur.modelPlacement.revision !== startPlacementRev || !sameShapes(startModels, cur.models)) {
      throw new ClashRunInterruptedError('modelsChanged');
    }
  };
  const maybeYield = async () => {
    checkFrameCurrent();
    if (performance.now() - sliceStart >= SLICE_BUDGET_MS) {
      await yieldSlice();
      checkFrameCurrent();
      sliceStart = performance.now();
    }
  };

  for (const [modelId, model] of state.models) {
    if (modelIds && !modelIds.has(modelId)) continue;
    const store: IfcDataStore | undefined = model.ifcDataStore ?? undefined;
    const geometryResult = model.geometryResult;
    if (!store || !geometryResult) continue;

    if (!read.has(modelId) && needsReadback(useViewerStore.getState(), modelId)) throw new ClashShapesReleasedError(modelId);
    const modelSlot = modelIdList.length;
    modelIdList.push(modelId);
    modelNameList.push(model.name);
    const idOffset = model.idOffset ?? 0;
    const maxExpressId = model.maxExpressId ?? 0;
    const range = { idOffset, maxExpressId };
    const ownerIdx = ownerIndexMap.get(modelId);
    const useFallback = !snap || Boolean(releasedContext);
    // `withInstancedMeshes` already calls `placedViewGeometry` on fallback flat meshes;
    // raw resident flat meshes need the render-frame (Y-up) displayed translation once.
    const dispTrans = !useFallback && hasPlacement
      ? toRenderTranslation(displayedTranslation(state.modelPlacement, modelId))
      : null;

    const stored = storedModels.get(geometryResult);
    if (!stored && getOpfsAnalysisBacking(store)) throw new ClashRunInterruptedError('modelsChanged');
    const resident = withPendingMoves(geometryResult.meshes, pending);
    const flatMeshes = stored ? mergeStoredFlatMeshes(state, modelId, stored, resident) : resident;
    const sourceMeshes = useFallback
      ? withPendingInstanceMoves(withInstancedMeshes(flatMeshes === geometryResult.meshes ? geometryResult : { ...geometryResult, meshes: flatMeshes }, { modelId, idOffset, maxExpressId, rendererModelIndex: ownerIdx }, releasedContext).meshes, flatMeshes.length, pending)
      : flatMeshes;
    assertModelShapesComplete(state, model, sourceMeshes, flatMeshes.length);
    assertNoShapeHidden(state, model, snap ? hidden : undefined); // without `snap`, the shapes above come from the scene as it is now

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
      assertShapesHeld([{ mesh }]);
      const tris = Math.floor(meshTriangleCount(mesh));
      if (tris === 0 || (mesh.compact ? compactRow(mesh.compact).vertexCount === 0 : (!mesh.positions || mesh.positions.length < 3))) continue;

      const localRef = localIdInParseRange(range, mesh.expressId)
        ?? state.resolveGlobalIdInModel(modelId, mesh.expressId)?.expressId
        ?? (idOffset === 0 ? mesh.expressId : null);
      if (localRef === null) continue;
      const tag = store.entities.getTypeName(localRef) || mesh.ifcType || 'IfcProduct';
      if (isNonClashableTag(tag)) continue;

      const placedOrigin = addOrigins(mesh.origin, dispTrans);
      const occId = mesh.occurrenceKey ? `${localRef}\0${mesh.occurrenceKey}` : String(localRef);
      let g = flatGroups.get(occId);
      if (!g) { g = { localRef, tag, occKey: mesh.occurrenceKey || undefined, parts: [] }; flatGroups.set(occId, g); }
      g.parts.push({ mesh, placedOrigin });
    }

    let modelContributed = 0;
    let groupStep = 0;
    for (const g of flatGroups.values()) {
      if ((groupStep++ & 127) === 0) await maybeYield();
      accBox[0] = Infinity; accBox[1] = Infinity; accBox[2] = Infinity;
      accBox[3] = -Infinity; accBox[4] = -Infinity; accBox[5] = -Infinity;
      let allExact = true, totalTris = 0;
      assertShapesHeld(g.parts);

      for (const part of g.parts) {
        totalTris += Math.floor(meshTriangleCount(part.mesh));
        const cRef = part.mesh.compact;
        if (cRef) {
          allExact = false;
          const cBox = compactBounds(cRef);
          const latticePad = compactStep(compactRow(cRef).level);
          const decodeOrigin = cRef.origin ?? ([0, 0, 0] as const);
          if (writeCompactOutwardBounds(cBox, decodeOrigin, part.placedOrigin, tmpBox, 0, latticePad)) {
            for (let a = 0; a < 3; a += 1) {
              if (tmpBox[a] < accBox[a]) accBox[a] = tmpBox[a];
              if (tmpBox[a + 3] > accBox[a + 3]) accBox[a + 3] = tmpBox[a + 3];
            }
          } else {
            absorbCompactExactBounds(cRef, decodeOrigin, part.placedOrigin, accBox);
          }
        } else {
          absorbF32WorldBounds(part.mesh.positions, part.placedOrigin, accBox);
        }
      }

      if (accBox[0] === Infinity || accBox[1] === Infinity || accBox[2] === Infinity) continue;

      const storedGuid = store.entities.getGlobalId(g.localRef);
      const storedName = store.entities.getName(g.localRef);
      const baseKey = storedGuid || syntheticKey(modelId, g.localRef);
      const key = g.occKey ? `${baseKey}:${g.occKey}` : baseKey;
      const ref = state.toGlobalId(modelId, g.localRef);

      recordSurviving(g.localRef, key);
      cols.pushFlat(modelSlot, key, ref, g.localRef, g.tag, storedName || undefined, accBox, allExact, totalTris, g.parts);
      modelContributed += 1;
    }
    flatGroups.clear();

    if (snap) {
      let instStep = 0;
      for (const [globalExpressId, occurrences] of snap.entityMap) {
        if ((instStep++ & 255) === 0) await maybeYield();
        if (hidden.has(globalExpressId)) continue;
        const local = localIdInParseRange(range, globalExpressId)
          ?? state.resolveGlobalIdInModel(modelId, globalExpressId)?.expressId
          ?? null;
        if (local === null || local <= 0) continue;

        const tag = store.entities.getTypeName(local) || 'IfcProduct';
        if (isNonClashableTag(tag)) continue;

        const storedGuid = store.entities.getGlobalId(local);
        const storedName = store.entities.getName(local);
        const baseKey = storedGuid || syntheticKey(modelId, local);
        const ref = state.toGlobalId(modelId, local);
        const move = pending?.get(globalExpressId);

        for (let oi = 0; oi < occurrences.length; oi += 1) {
          const occ = occurrences[oi];
          const tpl = snap.templates[occ.templateIndex];
          if (!tpl || tpl.positions.length < 3 || tpl.indices.length < 3) continue;
          const tplOwner = tpl.modelIndex ?? (singleModel ? 0 : undefined);
          if (ownerIdx !== undefined && tplOwner !== ownerIdx) continue;
          const b = occ.byteOffset;
          if (b < 0 || b + 60 > tpl.instanceData.byteLength) continue;

          const protoId = registerProto(tpl);
          const proto = prototypes[protoId];
          let dv = dvByTpl.get(tpl);
          if (!dv || dv.buffer !== tpl.instanceData) { dv = new DataView(tpl.instanceData); dvByTpl.set(tpl, dv); }
          mat3Scratch[0] = dv.getFloat32(b + 0, true); mat3Scratch[1] = dv.getFloat32(b + 4, true); mat3Scratch[2] = dv.getFloat32(b + 8, true);
          mat3Scratch[3] = dv.getFloat32(b + 16, true); mat3Scratch[4] = dv.getFloat32(b + 20, true); mat3Scratch[5] = dv.getFloat32(b + 24, true);
          mat3Scratch[6] = dv.getFloat32(b + 32, true); mat3Scratch[7] = dv.getFloat32(b + 36, true); mat3Scratch[8] = dv.getFloat32(b + 40, true);
          // Live scene instance buffers & canonical anchors are already maintained in the placed render frame
          // by `useModelPlacementSync` -> `Scene.translateSceneModel`/`placeSceneInstances` (matching `withInstancedMeshes`).
          const placed = readOccurrenceOrigin(tpl, b, dv);
          const origin = move ? addOrigins(placed, move) : placed;

          let ok = false, isExact = false;
          if (tryExactIdentityInstancedBounds(proto.localMin, proto.localMax, proto.allFinite, mat3Scratch, origin, tmpBox, 0)) {
            ok = true; isExact = true;
          } else if (proto.allFinite) {
            ok = writeInstancedOutwardBounds(proto.localMin, proto.localMax, mat3Scratch, origin, tmpBox, 0);
          }
          if (!ok) { ok = exactInstancedBoundsScan(proto.positions, mat3Scratch, origin, tmpBox, 0); isExact = ok; }
          if (!ok) continue;

          const key = `${baseKey}:${globalExpressId}:inst:${occ.templateIndex}:${occ.byteOffset}`;
          recordSurviving(local, key);
          cols.pushInstanced(
            modelSlot, key, ref, local, tag, storedName || undefined, tmpBox, isExact,
            Math.floor(proto.indices.length / 3), protoId, mat3Scratch, origin,
          );
          modelContributed += 1;
        }
      }
    }

    if (modelContributed > 0) {
      await exclusions.addModelSliced(modelId, store, survivingKeysByLocalRef, signal);
      recordGatheredModel(federationIdentity, modelId, model);
    }
    survivingKeysByLocalRef.clear();
  }
  rememberPlacementSnapshot(federationIdentity, state, federationIdentity.keys());
  rememberDetectedLift(federationIdentity, state);
  const catalog = await finalizeCatalog(cols, modelIdList, modelNameList, prototypes, exclusions, federationIdentity, signal);
  checkFrameCurrent();
  return catalog;
}

async function finalizeCatalog(
  cols: CatalogColumnBuilder, modelIds: string[], modelNames: string[], prototypes: PrototypeEntry[],
  exclusions: CompactStepExclusions, federationIdentity: ClashFederationIdentity, signal?: AbortSignal,
): Promise<ClashCatalog> {
  if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
  const count = cols.count, ic = cols.instCount;
  const objectIds = new Uint32Array(count);
  const objectIdMap = new Map<string, number>(), keyFirstRef = new Map<string, number>();
  const ambiguousModelKeys = new Set<string>();
  let nextObjId = 0, sliceStart = performance.now();

  for (let i = 0; i < count; i += 1) {
    if ((i & 2047) === 0 && performance.now() - sliceStart >= SLICE_BUDGET_MS) {
      await yieldSlice();
      if (signal?.aborted) throw new DOMException('Clash run aborted', 'AbortError');
      sliceStart = performance.now();
    }
    const m = cols.modelIdx[i], r = cols.refs[i];
    const objKey = `${m}\0${r}`;
    let oid = objectIdMap.get(objKey);
    if (oid === undefined) { oid = nextObjId++; objectIdMap.set(objKey, oid); }
    objectIds[i] = oid;
    const mk = `${m}\0${cols.keys[i]}`;
    const prevRef = keyFirstRef.get(mk);
    if (prevRef === undefined) keyFirstRef.set(mk, r);
    else if (prevRef !== r) ambiguousModelKeys.add(mk);
  }
  return {
    count, modelIds, modelNames,
    modelIdx: cols.modelIdx.subarray(0, count), keys: cols.keys,
    refs: cols.refs.subarray(0, count), localRefs: cols.localRefs.subarray(0, count),
    tags: cols.tags, names: cols.names, objectIds,
    aabbs: cols.aabbs.subarray(0, count * 6), aabbIsExact: cols.aabbIsExact.subarray(0, count),
    approxTris: cols.approxTris.subarray(0, count), kind: cols.kind.subarray(0, count),
    flatParts: cols.flatParts, instSlotOfElem: cols.instSlotOfElem.subarray(0, count),
    instProtoIds: cols.instProtoIds.subarray(0, ic), instMat3: cols.instMat3.subarray(0, ic * 9),
    instOrigins: cols.instOrigins.subarray(0, ic * 3),
    prototypes, exclusions, federationIdentity, ambiguousModelKeys,
  };
}
