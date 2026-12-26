/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { ProfileEntry } from '@ifc-lite/drawing-2d';
import type { IfcDataStore } from '@ifc-lite/parser';
import { drawingRenderShift } from '@/hooks/drawingRenderShift';
import { roomSymbolicSource } from '@/lib/collab/room-symbolic-source';
import { useViewerStore, type ViewerState } from '@/store';
import { displayedTranslation } from './state';
import { createEffectivePlacementDeltaResolver } from './symbolic-placement-transform';
import { toRenderTranslation } from './translation';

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

/** Keep cached IFC profiles in their source frame. Projection consumes a placed
 * matrix just like body geometry, including moves across projection bands and
 * per-element placement mutations / room placement chains (#14913). */
export function placedConstructionProfiles(
  profiles: ProfileEntry[],
  source: Pick<IfcDataStore, 'source'> | null,
  state: ViewerState = useViewerStore.getState(),
): ProfileEntry[] {
  if (!source || profiles.length === 0) return profiles;
  const entry = [...state.models].find(([, model]) => model.ifcDataStore === source);
  const owner = entry?.[0] ?? (state.models.size === 0 && state.ifcDataStore === source ? 'legacy' : undefined);
  if (!owner) return profiles;
  const modelDelta = entry
    ? toRenderTranslation(displayedTranslation(state.modelPlacement, owner))
    : ([0, 0, 0] as const);
  const hasModelDelta = modelDelta.some((value) => value !== 0);
  const store = source as IfcDataStore;
  const ci = entry?.[1].geometryResult?.coordinateInfo ?? state.geometryResult?.coordinateInfo;
  const shift = ci ? drawingRenderShift(ci) : { x: 0, y: 0, z: 0 };
  const rtcIfc: [number, number, number] = [shift.x, -shift.z, shift.y];
  const resolveDelta = createEffectivePlacementDeltaResolver(
    store,
    state.mutationViews.get(owner),
    roomSymbolicSource(store),
    rtcIfc,
  );
  if (!hasModelDelta && !resolveDelta) return profiles;
  return profiles.map((profile) => {
    const deltaIfc = resolveDelta?.(profile.expressId) ?? null;
    if (!deltaIfc && !hasModelDelta) return profile;
    let transform: Float32Array;
    let extrusionDir = profile.extrusionDir;
    if (deltaIfc) {
      const renderDelta = ifcDeltaToRenderColMajor(deltaIfc);
      transform = leftMulColMajor4x4(renderDelta, profile.transform);
      extrusionDir = rotateExtrusionDir(renderDelta, profile.extrusionDir);
    } else {
      transform = profile.transform.slice();
    }
    if (hasModelDelta) {
      for (let axis = 0; axis < 3; axis++) transform[12 + axis] += modelDelta[axis]!;
    }
    return { ...profile, transform, extrusionDir };
  });
}
