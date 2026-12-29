/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Resolve one occurrence or compact mesh without caching the entire model. */
import type { CoordinateInfo, MeshData } from '@ifc-lite/geometry';
import { decodeCompactPositionsIndices } from '@ifc-lite/geometry/compact-shell';
import type { ClashElementRef } from '@ifc-lite/clash';
import { useViewerStore, type FederatedModel, type ViewerState } from '@/store';
import type { AppliedEntityLevelOffsets } from '@/store/slices/levelDisplaySlice';
import { getGlobalRenderer } from '@/hooks/useBCF';
import {
  keepsFlatMeshesStored,
  mergeStoredFlatMeshes,
  ModelShapesChangedError,
  ModelShapesUnreadableError,
  readStoredFlatMeshes,
  shapeEdits,
  shapesEditedSince,
  type ShapeEdits,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { storedShapesDisplaced } from '@/lib/geometry-backing/stored-shapes-frame';
import { placementSnapshot, placementSnapshotIsCurrent } from '@/lib/model-placement/placement-snapshot';
import { displayedTranslation } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import { getOpfsAnalysisBacking } from '@/services/opfs-cache/opfs-analysis-backing';
import { decodeFlatElementGeometry, type FlatPartRef } from './clash-catalog-geom';
import { readOccurrenceOrigin } from './clash-interval-bounds';

export interface ResolvedFocusGeometry {
  readonly key: string;
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
}

type AppliedLevelOffsetEntry = ReturnType<AppliedEntityLevelOffsets['get']>;

interface GuardedClashModel {
  readonly model: FederatedModel;
  readonly geometryResult: FederatedModel['geometryResult'];
  readonly meshes: readonly MeshData[] | undefined;
  readonly meshCount: number;
  readonly frame: CoordinateInfo | undefined;
  readonly edits: ShapeEdits;
  readonly place: ReturnType<typeof placementSnapshot>;
  readonly levelOffsets: AppliedLevelOffsetEntry;
  readonly usesStoredCoords: boolean;
}

function sameModelLevelOffsets(before: AppliedLevelOffsetEntry, now: AppliedLevelOffsetEntry): boolean {
  if (before === now) return true;
  if (before?.store !== now?.store) return (before?.offsets.size ?? 0) === 0 && (now?.offsets.size ?? 0) === 0;
  const a = before?.offsets;
  const b = now?.offsets;
  if (a === b) return true;
  if ((a?.size ?? 0) !== (b?.size ?? 0)) return false;
  for (const [id, y] of a ?? []) if (b?.get(id) !== y) return false;
  return true;
}

interface GuardedLiveOperand {
  readonly ref: ClashElementRef;
  readonly geometry: ResolvedFocusGeometry;
}

/** Snapshot of both operands' models (resident or stored) verified through contact-line and solid publication. */
export interface ClashPairGuard {
  readonly models: readonly GuardedClashModel[];
  readonly liveOperands: readonly GuardedLiveOperand[];
  readonly geometryContentVersion: number;
}

/** Compare two focus geometries (positions + indices) within f32 shift tolerance. */
export function focusGeometryMatches(live: ResolvedFocusGeometry, other: ResolvedFocusGeometry | null): boolean {
  if (!other || live.positions.length !== other.positions.length || live.indices.length !== other.indices.length) return false;
  for (let i = 0; i < live.indices.length; i++) if (live.indices[i] !== other.indices[i]) return false;
  for (let i = 0; i < live.positions.length; i++) if (Math.abs(live.positions[i] - other.positions[i]) > 1e-5) return false;
  return true;
}

const INST_SUFFIX_RE = /:(\d+:inst:(\d+):(\d+))$/;
const MAX_CONCURRENT_STORED_READS = 1;
const inFlightStoredReads = new WeakMap<object, Promise<MeshData[] | null>>();
let activeStoredReads = 0;
interface QueuedRead {
  readonly isStillCurrent: () => boolean;
  readonly resolve: (acquired: boolean) => void;
}
const readQueue: QueuedRead[] = [];

function drainReadQueue(): void {
  while (activeStoredReads < MAX_CONCURRENT_STORED_READS && readQueue.length > 0) {
    const next = readQueue.shift()!;
    if (!next.isStillCurrent()) {
      next.resolve(false);
      continue;
    }
    activeStoredReads++;
    next.resolve(true);
  }
}

function acquireReadSlot(isStillCurrent: () => boolean): Promise<boolean> {
  if (!isStillCurrent()) return Promise.resolve(false);
  if (activeStoredReads < MAX_CONCURRENT_STORED_READS) {
    activeStoredReads++;
    return Promise.resolve(true);
  }
  return new Promise<boolean>((resolve) => {
    readQueue.push({ isStillCurrent, resolve });
  });
}

function releaseReadSlot(): void {
  activeStoredReads = Math.max(0, activeStoredReads - 1);
  drainReadQueue();
}

function readModelFlatMeshesCoalesced(
  model: FederatedModel,
  isStillCurrent: () => boolean,
): Promise<MeshData[] | null | undefined> {
  const backing = model.ifcDataStore ? getOpfsAnalysisBacking(model.ifcDataStore) : undefined;
  const key: object | null = backing ?? model.ifcDataStore ?? null;
  const existing = key ? inFlightStoredReads.get(key) : undefined;
  if (existing) return existing;

  const startRead = (): Promise<MeshData[] | null> => {
    const read = readStoredFlatMeshes(model);
    if (key) inFlightStoredReads.set(key, read);
    const cleanup = () => {
      if (key && inFlightStoredReads.get(key) === read) inFlightStoredReads.delete(key);
      releaseReadSlot();
    };
    read.then(cleanup, cleanup);
    return read;
  };

  if (!isStillCurrent()) return Promise.resolve(undefined);
  if (activeStoredReads < MAX_CONCURRENT_STORED_READS) {
    activeStoredReads++;
    return startRead();
  }
  return acquireReadSlot(isStillCurrent).then((acquired) => {
    if (!acquired) return undefined;
    const raced = key ? inFlightStoredReads.get(key) : undefined;
    if (raced) {
      releaseReadSlot();
      return raced;
    }
    return startRead();
  });
}

function resolveFlatElementFromMeshes(
  state: ViewerState,
  ref: ClashElementRef,
  meshes: readonly MeshData[],
  requiredOccKey: string | undefined,
): ResolvedFocusGeometry | null {
  if (meshes.length === 0) return null;
  const hasPlacement = state.modelPlacement.placements.size > 0 || state.modelPlacement.preview !== null;
  const dt = hasPlacement ? toRenderTranslation(displayedTranslation(state.modelPlacement, ref.model)) : null;
  const parts: FlatPartRef[] = [];
  for (const mesh of meshes) {
    if (mesh.expressId !== ref.ref) continue;
    if (requiredOccKey ? mesh.occurrenceKey !== requiredOccKey : (mesh.occurrenceKey && !ref.key.endsWith(`:${mesh.occurrenceKey}`))) continue;
    const [x, y, z] = mesh.origin ?? [0, 0, 0];
    parts.push({ mesh, placedOrigin: dt ? [x + dt[0], y + dt[1], z + dt[2]] : [x, y, z] });
  }
  if (parts.length === 0) return null;
  if (parts.length === 1 && parts[0].mesh.compact) {
    const cRef = parts[0].mesh.compact;
    const dec = decodeCompactPositionsIndices(cRef, cRef.origin ?? [0, 0, 0], parts[0].placedOrigin);
    return { key: ref.key, positions: dec.positions, indices: dec.indices };
  }
  const geom = decodeFlatElementGeometry(parts);
  return { key: ref.key, positions: geom.positions, indices: geom.indices };
}

/**
 * Resolve ONLY the single focused clash operand into transient world-frame
 * f32 triangles, without populating caches or hydrating compact shells.
 */
export function resolveClashElementOnDemand(ref: ClashElementRef): ResolvedFocusGeometry | null {
  const state = useViewerStore.getState();
  const model = state.models.get(ref.model);
  if (!model) return null;

  // 1. Check if this ref names a specific GPU-instanced occurrence (`<base>:<gid>:inst:<tpl>:<offset>`)
  const instMatch = INST_SUFFIX_RE.exec(ref.key);
  const requiredOccKey = instMatch?.[1];
  if (instMatch) {
    const scene = getGlobalRenderer()?.getScene();
    const snap = scene && typeof scene.getInstancedClashSnapshot === 'function' ? scene.getInstancedClashSnapshot() : null;
    if (snap?.isSuppressed(ref.ref)) return null;
    if (snap) {
      const targetTpl = Number(instMatch[2]), targetOff = Number(instMatch[3]);
      const hit = snap.entityMap.get(ref.ref)?.find((o) => o.templateIndex === targetTpl && o.byteOffset === targetOff);
      const tpl = hit ? snap.templates[hit.templateIndex] : undefined;
      if (hit && tpl && tpl.positions.length > 0 && hit.byteOffset >= 0 && hit.byteOffset + 88 <= tpl.instanceData.byteLength) {
        const dv = new DataView(tpl.instanceData), b = hit.byteOffset;
        const m0 = dv.getFloat32(b + 0, true), m1 = dv.getFloat32(b + 4, true), m2 = dv.getFloat32(b + 8, true);
        const m4 = dv.getFloat32(b + 16, true), m5 = dv.getFloat32(b + 20, true), m6 = dv.getFloat32(b + 24, true);
        const m8 = dv.getFloat32(b + 32, true), m9 = dv.getFloat32(b + 36, true), m10 = dv.getFloat32(b + 40, true);
        const [ox, oy, oz] = readOccurrenceOrigin(tpl, b, dv), applyOrigin = ox !== 0 || oy !== 0 || oz !== 0;
        const src = tpl.positions, posCount = Math.floor(src.length / 3) * 3, positions = new Float32Array(posCount);
        for (let i = 0; i < posCount; i += 3) {
          const x = src[i], y = src[i + 1], z = src[i + 2];
          const lx = Math.fround(m0 * x + m4 * y + m8 * z), ly = Math.fround(m1 * x + m5 * y + m9 * z), lz = Math.fround(m2 * x + m6 * y + m10 * z);
          if (applyOrigin) { positions[i] = lx + ox; positions[i + 1] = ly + oy; positions[i + 2] = lz + oz; }
          else { positions[i] = lx; positions[i + 1] = ly; positions[i + 2] = lz; }
        }
        return { key: ref.key, positions, indices: tpl.indices };
      }
    }
  }

  // 2. Flat mesh lookup in model.geometryResult (non-hydrating for compact shells).
  // FederatedModel.geometryResult and clash refs both use renderer-global IDs.
  // Local and shifted ranges can overlap, so mesh values cannot identify an ID space.
  const meshes = model.geometryResult?.meshes;
  if (!meshes || meshes.length === 0) return null;
  return resolveFlatElementFromMeshes(state, ref, meshes, requiredOccKey);
}

/** Capture identity, mesh list, shape revision, and placement frame for BOTH operands' models. */
export function captureClashPairGuard(
  refA: ClashElementRef,
  refB: ClashElementRef,
  storedCoordModels?: ReadonlySet<string>,
  liveOperands: readonly GuardedLiveOperand[] = [],
): ClashPairGuard {
  const state = useViewerStore.getState();
  const seen = new Set<string>();
  const models: GuardedClashModel[] = [];
  for (const modelId of [refA.model, refB.model]) {
    if (seen.has(modelId)) continue;
    seen.add(modelId);
    const model = state.models.get(modelId);
    if (!model) continue;
    const meshes = model.geometryResult?.meshes;
    models.push({
      model,
      geometryResult: model.geometryResult,
      meshes,
      meshCount: meshes?.length ?? 0,
      frame: model.geometryResult?.coordinateInfo,
      edits: shapeEdits(state, modelId),
      place: placementSnapshot(state, [modelId], false),
      levelOffsets: state.appliedEntityLevelOffsets.get(modelId),
      usesStoredCoords: Boolean(storedCoordModels?.has(modelId) && keepsFlatMeshesStored(model)),
    });
  }
  return {
    models,
    liveOperands,
    geometryContentVersion: state.geometryContentVersion,
  };
}

/** Throw when either operand's model changed, was edited/remeshed, moved, turned, or unloaded. */
export function assertClashPairCurrent(guard: ClashPairGuard): void {
  const state = useViewerStore.getState();
  for (const entry of guard.models) {
    const now = state.models.get(entry.model.id);
    if (!now || now.ifcDataStore !== entry.model.ifcDataStore) throw new ModelShapesChangedError(entry.model);
    if (entry.usesStoredCoords && storedShapesDisplaced(state, entry.model)) {
      throw new ModelShapesUnreadableError(entry.model, undefined, 'modelLoad.shapesDisplaced');
    }
    if (now.geometryResult !== entry.geometryResult) throw new ModelShapesChangedError(entry.model);
    const meshes = now.geometryResult?.meshes;
    if (meshes !== entry.meshes || (meshes?.length ?? 0) !== entry.meshCount) throw new ModelShapesChangedError(entry.model);
    if (now.geometryResult?.coordinateInfo !== entry.frame || !placementSnapshotIsCurrent(entry.place, state)) {
      throw new ModelShapesChangedError(entry.model);
    }
    if (shapesEditedSince(entry.edits, state, entry.model.id)) throw new ModelShapesChangedError(entry.model);
    if (!sameModelLevelOffsets(entry.levelOffsets, state.appliedEntityLevelOffsets.get(entry.model.id))) {
      throw new ModelShapesChangedError(entry.model);
    }
  }
  // If another model bumped the shared geometryContentVersion, only reject when one of
  // this clash's own live operands actually changed geometry in place.
  if (state.geometryContentVersion !== guard.geometryContentVersion) {
    for (const op of guard.liveOperands) {
      const current = resolveClashElementOnDemand(op.ref);
      if (!current || !focusGeometryMatches(op.geometry, current)) {
        const model = guard.models.find((m) => m.model.id === op.ref.model)?.model ?? guard.models[0]?.model;
        throw new ModelShapesChangedError(model ?? { name: op.ref.model });
      }
    }
  }
}

function pairIsCurrent(guard: ClashPairGuard): boolean {
  try {
    assertClashPairCurrent(guard);
    return true;
  } catch {
    // swallow-ok: callers re-run assertClashPairCurrent to surface the exact refusal error
    return false;
  }
}

/** Whether one missing operand belongs to a model keeping flat meshes in OPFS. */
export function needsStoredOperand(
  state: Pick<ViewerState, 'models'>,
  ref: ClashElementRef,
  sync: ResolvedFocusGeometry | null,
): boolean {
  if (sync && sync.positions.length > 0 && sync.indices.length > 0) return false;
  if (INST_SUFFIX_RE.test(ref.key)) return false;
  const model = state.models.get(ref.model);
  return Boolean(model && keepsFlatMeshesStored(model));
}

/**
 * When a focused clash operand is absent from memory because its model was reopened
 * from OPFS (#14770), read only the needed stored model(s) via the canonical PR #14831
 * path without retaining the flat meshes in memory. Coalesces in-flight reads per model
 * generation, bounds concurrent reads, drops superseded work before merging, and validates
 * both operands' models (resident and stored) before returning.
 */
export function resolveClashPairWithStoredShapes(
  refA: ClashElementRef,
  refB: ClashElementRef,
  syncA: ResolvedFocusGeometry | null,
  syncB: ResolvedFocusGeometry | null,
  guard: ClashPairGuard,
  isStillCurrent: () => boolean,
): Promise<[ResolvedFocusGeometry, ResolvedFocusGeometry] | null> | null {
  const initialState = useViewerStore.getState();
  const neededModels: FederatedModel[] = [];
  const seen = new Set<string>();
  for (const [ref, sync] of [[refA, syncA], [refB, syncB]] as const) {
    if (!needsStoredOperand(initialState, ref, sync) || seen.has(ref.model)) continue;
    const model = initialState.models.get(ref.model);
    if (model) {
      seen.add(ref.model);
      neededModels.push(model);
    }
  }
  if (neededModels.length === 0) return null;

  return (async () => {
    if (!isStillCurrent()) return null;
    assertClashPairCurrent(guard);
    const flatByModel = new Map<string, readonly MeshData[]>();
    for (const model of neededModels) {
      if (!isStillCurrent()) return null;
      assertClashPairCurrent(guard);
      const flat = await readModelFlatMeshesCoalesced(model, () => isStillCurrent() && pairIsCurrent(guard));
      // Stop superseded focus work before merging any meshes or starting another read.
      if (!isStillCurrent()) return null;
      assertClashPairCurrent(guard);
      if (flat === undefined) return null;
      if (flat) flatByModel.set(model.id, flat);
    }
    if (!isStillCurrent()) return null;
    assertClashPairCurrent(guard);

    const state = useViewerStore.getState();
    const mergedByModel = new Map<string, MeshData[]>();
    for (const [modelId, flat] of flatByModel) {
      const resident = state.models.get(modelId)?.geometryResult?.meshes ?? [];
      mergedByModel.set(modelId, mergeStoredFlatMeshes(state, modelId, flat, resident));
    }
    const resolveOperand = (ref: ClashElementRef, sync: ResolvedFocusGeometry | null): ResolvedFocusGeometry | null => {
      if (sync && sync.positions.length > 0 && sync.indices.length > 0) return sync;
      const merged = mergedByModel.get(ref.model);
      if (!merged) return resolveClashElementOnDemand(ref);
      return resolveFlatElementFromMeshes(state, ref, merged, INST_SUFFIX_RE.exec(ref.key)?.[1]);
    };
    const elA = resolveOperand(refA, syncA);
    const elB = resolveOperand(refB, syncB);
    return elA && elB && elA.positions.length > 0 && elA.indices.length > 0 && elB.positions.length > 0 && elB.indices.length > 0
      ? [elA, elB]
      : null;
  })();
}
