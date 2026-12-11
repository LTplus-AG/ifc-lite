/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * On-demand single-element geometry resolver for clash focus (`clash-native-focus.ts`).
 *
 * Avoids retaining a whole-model `clashElementCache` across 130k+ elements:
 * - For a GPU-instanced occurrence (`key` ending in `:inst:<tpl>:<offset>`),
 *   resolves ONLY that single occurrence directly via `Scene.getInstancedClashSnapshot()`
 *   (zero sibling expansion!).
 * - For a flat compact mesh (`mesh.compact`), decodes transiently via
 *   `decodeCompactPositionsIndices` (zero `cells` WeakMap hydration!).
 */

import { decodeCompactPositionsIndices } from '@ifc-lite/geometry/compact-shell';
import type { ClashElementRef } from '@ifc-lite/clash';
import { useViewerStore } from '@/store';
import { localIdInParseRange, toGlobalIdFromModels } from '@/store/globalId';
import { getGlobalRenderer } from '@/hooks/useBCF';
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
  // `useIfcLoader` shifts `mesh.expressId` to global IDs when `idOffset > 0`, while unshifted
  // models keep local IDs; match global first unless any mesh carries an unshifted local ID.
  const meshes = model.geometryResult?.meshes;
  if (!meshes || meshes.length === 0) return null;
  const hasPlacement = state.modelPlacement.placements.size > 0 || state.modelPlacement.preview !== null;
  const dt = hasPlacement ? toRenderTranslation(displayedTranslation(state.modelPlacement, ref.model)) : null;
  const hasOffset = (model.idOffset ?? 0) > 0;
  const range = { idOffset: model.idOffset ?? 0, maxExpressId: model.maxExpressId ?? 0 };
  const isUnshifted = hasOffset && range.maxExpressId > 0 && meshes.some((m) =>
    localIdInParseRange(range, m.expressId) === null && !state.resolveGlobalIdInModel(ref.model, m.expressId),
  );
  const collect = (matchGlobal: boolean): FlatPartRef[] => {
    const out: FlatPartRef[] = [];
    for (let i = 0; i < meshes.length; i += 1) {
      const m = meshes[i];
      if (matchGlobal ? m.expressId !== ref.ref : toGlobalIdFromModels(state.models, ref.model, m.expressId) !== ref.ref) continue;
      if (requiredOccKey ? m.occurrenceKey !== requiredOccKey : (m.occurrenceKey && !ref.key.endsWith(`:${m.occurrenceKey}`))) continue;
      const bx = m.origin ? m.origin[0] : 0, by = m.origin ? m.origin[1] : 0, bz = m.origin ? m.origin[2] : 0;
      out.push({ mesh: m, placedOrigin: dt ? [bx + dt[0], by + dt[1], bz + dt[2]] : [bx, by, bz] });
    }
    return out;
  };
  let parts = collect(!isUnshifted);
  if (parts.length === 0 && hasOffset && range.maxExpressId === 0) parts = collect(false);
  if (parts.length === 0) return null;
  if (parts.length === 1 && parts[0].mesh.compact) {
    const cRef = parts[0].mesh.compact;
    const dec = decodeCompactPositionsIndices(cRef, cRef.origin ?? [0, 0, 0], parts[0].placedOrigin);
    return { key: ref.key, positions: dec.positions, indices: dec.indices };
  }
  const geom = decodeFlatElementGeometry(parts);
  return { key: ref.key, positions: geom.positions, indices: geom.indices };
}
