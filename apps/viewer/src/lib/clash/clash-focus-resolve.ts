/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Resolve one occurrence or compact mesh without caching the entire model. */
import type { MeshData } from '@ifc-lite/geometry';
import { decodeCompactPositionsIndices } from '@ifc-lite/geometry/compact-shell';
import type { ClashElementRef } from '@ifc-lite/clash';
import { useViewerStore, type ViewerState } from '@/store';
import { getGlobalRenderer } from '@/hooks/useBCF';
import {
  bindStoredModels,
  keepsFlatMeshesStored,
  mergeStoredFlatMeshes,
  readStoredModels,
  whileBound,
} from '@/lib/geometry-backing/stored-flat-meshes';
import { displayedTranslation } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import { decodeFlatElementGeometry, type FlatPartRef } from './clash-catalog-geom';
import { readOccurrenceOrigin } from './clash-interval-bounds';

export interface ResolvedFocusGeometry {
  readonly key: string;
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
}

const INST_SUFFIX_RE = /:(\d+:inst:(\d+):(\d+))$/;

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

/**
 * When a focused clash operand is absent from memory because its model was reopened
 * from OPFS (#14770), read only the needed stored model(s) via the canonical PR #14831
 * path without retaining the flat meshes in memory. Returns `null` when neither missing
 * operand belongs to a model keeping flat meshes in stored copy.
 */
export function resolveClashPairWithStoredShapes(
  refA: ClashElementRef,
  refB: ClashElementRef,
  syncA: ResolvedFocusGeometry | null,
  syncB: ResolvedFocusGeometry | null,
): Promise<[ResolvedFocusGeometry, ResolvedFocusGeometry] | null> | null {
  const initialState = useViewerStore.getState();
  const neededModels = new Set<string>();
  const needsStored = (ref: ClashElementRef, sync: ResolvedFocusGeometry | null): boolean => {
    if (sync && sync.positions.length > 0 && sync.indices.length > 0) return false;
    if (INST_SUFFIX_RE.test(ref.key)) return false;
    const model = initialState.models.get(ref.model);
    return Boolean(model && keepsFlatMeshesStored(model));
  };
  if (needsStored(refA, syncA)) neededModels.add(refA.model);
  if (needsStored(refB, syncB)) neededModels.add(refB.model);
  if (neededModels.size === 0) return null;
  const bound = bindStoredModels(neededModels);
  if (!bound) return null;

  return whileBound(bound, async () => {
    const stored = await readStoredModels(bound);
    const state = useViewerStore.getState();
    const mergedByModel = new Map<string, MeshData[]>();
    for (const [modelId, flat] of stored.flat) {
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
  });
}
