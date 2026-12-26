/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { ProfileEntry } from '@ifc-lite/drawing-2d';
import type { IfcDataStore } from '@ifc-lite/parser';
import { drawingRenderShift } from '@/hooks/drawingRenderShift';
import { roomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { getLegacySourceMutationView } from '@/sdk/adapters/model-compat';
import { useViewerStore, type ViewerState } from '@/store';
import {
  buildRenderPointTransform,
  overlayAlignmentMap,
  overlaySourceCoordinateInfo,
  type RenderPointTransform,
} from './render-point-transform';
import { displayedTranslation, placementFor } from './state';
import { createEffectivePlacementDeltaResolver } from './symbolic-placement-transform';

/** Convert a row-major IFC Z-up delta `D_ifc` into column-major WebGL Y-up `S * D_ifc * S^-1`. */
function ifcDeltaToRenderColMajor(d: readonly number[]): Float64Array {
  return new Float64Array([
    d[0]!, d[8]!, -d[4]!, 0,
    d[2]!, d[10]!, -d[6]!, 0,
    -d[1]!, -d[9]!, d[5]!, 0,
    d[3]!, d[11]!, -d[7]!, 1,
  ]);
}

function leftMulColMajor4x4(a: Float64Array, b: Float32Array): Float32Array {
  const out = new Float32Array(16);
  for (let col = 0; col < 4; col++) {
    const b0 = b[col * 4]!, b1 = b[col * 4 + 1]!, b2 = b[col * 4 + 2]!, b3 = b[col * 4 + 3]!;
    for (let row = 0; row < 4; row++) {
      out[col * 4 + row] = a[row]! * b0 + a[4 + row]! * b1 + a[8 + row]! * b2 + a[12 + row]! * b3;
    }
  }
  return out;
}

function rotateExtrusionDir(a: Float64Array, dir: Float32Array): Float32Array {
  const x = dir[0]!, y = dir[1]!, z = dir[2]!;
  return new Float32Array([
    a[0]! * x + a[4]! * y + a[8]! * z,
    a[1]! * x + a[5]! * y + a[9]! * z,
    a[2]! * x + a[6]! * y + a[10]! * z,
  ]);
}

function applyModelRenderTransform(
  m: Float32Array,
  ext: Float32Array,
  transform: RenderPointTransform,
  offset: readonly [number, number, number],
): { transform: Float32Array; extrusionDir: Float32Array } | null {
  const ox = m[12]! + offset[0], oy = m[13]! + offset[1], oz = m[14]! + offset[2];
  const o = transform(ox, oy, oz);
  if (!o) return null;
  const c0 = transform(ox + m[0]!, oy + m[1]!, oz + m[2]!);
  const c1 = transform(ox + m[4]!, oy + m[5]!, oz + m[6]!);
  const c2 = transform(ox + m[8]!, oy + m[9]!, oz + m[10]!);
  const e = transform(ox + ext[0]!, oy + ext[1]!, oz + ext[2]!);
  if (!c0 || !c1 || !c2 || !e) return null;
  return {
    transform: new Float32Array([
      c0[0] - o[0], c0[1] - o[1], c0[2] - o[2], 0,
      c1[0] - o[0], c1[1] - o[1], c1[2] - o[2], 0,
      c2[0] - o[0], c2[1] - o[1], c2[2] - o[2], 0,
      o[0], o[1], o[2], 1,
    ]),
    extrusionDir: new Float32Array([e[0] - o[0], e[1] - o[1], e[2] - o[2]]),
  };
}

/** Keep cached IFC profiles in their source frame. Projection consumes a placed
 * matrix just like body geometry, including federation alignment, manual model
 * rotation/translation, and per-element placement mutations / room chains (#14913). */
export function placedConstructionProfiles(
  profiles: ProfileEntry[],
  source: Pick<IfcDataStore, 'source'> | null,
  state: ViewerState = useViewerStore.getState(),
  extractionShift?: { readonly x: number; readonly y: number; readonly z: number },
): ProfileEntry[] {
  if (!source || profiles.length === 0) return profiles;
  const entry = [...state.models].find(([, model]) => model.ifcDataStore === source);
  const legacyMatch = !entry && state.ifcDataStore === source;
  if (!entry && !legacyMatch) return profiles;
  const mutationView = entry
    ? state.mutationViews.get(entry[0])
    : getLegacySourceMutationView(state);
  const modelTransform = entry
    ? buildRenderPointTransform({
      alignmentMap: overlayAlignmentMap(entry[1]),
      rotation: placementFor(state.modelPlacement, entry[0]).rotation,
      translation: displayedTranslation(state.modelPlacement, entry[0]),
    })
    : null;
  const store = source as IfcDataStore;
  const liveCi = entry?.[1].geometryResult?.coordinateInfo ?? state.geometryResult?.coordinateInfo;
  const nativeCi = entry ? overlaySourceCoordinateInfo(entry[1]) : liveCi;
  const liveShift = liveCi ? drawingRenderShift(liveCi) : { x: 0, y: 0, z: 0 };
  const sourceShift = extractionShift ?? liveShift;
  const nativeShift = nativeCi ? drawingRenderShift(nativeCi) : sourceShift;
  const rtcIfc: [number, number, number] = [sourceShift.x, -sourceShift.z, sourceShift.y];
  const resolveDelta = createEffectivePlacementDeltaResolver(
    store,
    mutationView,
    roomSymbolicSource(store),
    rtcIfc,
  );
  const frameOffset: [number, number, number] = [
    sourceShift.x - nativeShift.x,
    sourceShift.y - nativeShift.y,
    sourceShift.z - nativeShift.z,
  ];
  const hasFrameOffset = frameOffset.some((value) => value !== 0);
  if (!modelTransform && !resolveDelta && !hasFrameOffset) return profiles;
  const out: ProfileEntry[] = [];
  for (const profile of profiles) {
    const deltaIfc = resolveDelta?.(profile.expressId) ?? null;
    if (!deltaIfc && !modelTransform && !hasFrameOffset) {
      out.push(profile);
      continue;
    }
    let transform = profile.transform;
    let extrusionDir = profile.extrusionDir;
    if (deltaIfc) {
      const renderDelta = ifcDeltaToRenderColMajor(deltaIfc);
      transform = leftMulColMajor4x4(renderDelta, transform);
      extrusionDir = rotateExtrusionDir(renderDelta, extrusionDir);
    }
    if (modelTransform) {
      const mapped = applyModelRenderTransform(transform, extrusionDir, modelTransform, frameOffset);
      if (!mapped) continue;
      transform = mapped.transform;
      extrusionDir = mapped.extrusionDir;
    } else if (hasFrameOffset) {
      transform = transform === profile.transform ? transform.slice() : transform;
      transform[12] += frameOffset[0];
      transform[13] += frameOffset[1];
      transform[14] += frameOffset[2];
    }
    out.push({ ...profile, transform, extrusionDir });
  }
  return out;
}
