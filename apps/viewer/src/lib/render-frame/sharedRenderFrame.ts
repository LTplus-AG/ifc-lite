// SPDX-License-Identifier: MPL-2.0
import type { CoordinateInfo } from '@ifc-lite/geometry';
import { federationFrameInfo } from '@ifc-lite/geometry/world-frame';
import type { FederatedModel } from '@/store/types';

/** Captures and streamed scan descriptors never define the scene's IFC frame. */
export function frameCandidateModels(models: Iterable<FederatedModel>): FederatedModel[] {
  return [...models].filter(model => {
    if (model.gaussianSplat) return false;
    const geometry = model.geometryResult;
    // Like RTC rebase, distinguish zero-point streamed descriptors from
    // inline IFCX clouds whose coordinates use the model offset (#16156).
    return !geometry?.pointClouds?.length || geometry.meshes.length > 0
      || geometry.pointClouds.some(cloud => cloud.chunk.pointCount !== 0);
  });
}

/** One frame for IFC geometry, point clouds, scene tools, and capture placement. */
export function sharedRenderFrame(
  models: Iterable<FederatedModel>,
  geometryResult?: { coordinateInfo?: CoordinateInfo | null } | null,
): CoordinateInfo | null {
  return federationFrameInfo(frameCandidateModels(models), geometryResult);
}
