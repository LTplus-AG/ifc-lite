/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { Renderer } from '@ifc-lite/renderer';
import type { GeometryResult } from '@ifc-lite/geometry';
import { featureRefusal } from '../feature-refusals';
import type { Refusal } from '../refusal';

/** Checked rollback for flat terrain. A lost/refusing GPU still receives the
 * original CPU buffers through Scene's no-GPU queue for its recovery path. */
export function uploadTerrainReplacement(renderer: Renderer, modelIndex: number, next: GeometryResult,
  previous: GeometryResult, baseline: GeometryResult): { ok: true } | { ok: false; displayed: GeometryResult; queued: boolean; refusal: Refusal } {
  const scene = renderer.getScene();
  // A cut can bring back a piece that was not shown, so both lists count.
  const ids = [...new Set([...previous.meshes, ...next.meshes].map(mesh => mesh.expressId))];
  const upload = (geometry: GeometryResult): string | null => {
    try {
      const result = renderer.addMeshes(geometry.meshes.filter(mesh => mesh.indices.length).map(mesh => ({ ...mesh, modelIndex })), false);
      return result.ok ? null : result.reason;
    } catch (error) { return error instanceof Error ? error.message : String(error); }
  };
  scene.removeMeshesForEntities(ids);
  const failure = upload(next);
  if (failure === null) return { ok: true };
  // A failed append may have partially registered CPU pieces. Remove those
  // before rollback, or the next successful rebuild could duplicate them.
  scene.removeMeshesForEntities(ids);
  const rollbackFailure = upload(previous);
  if (rollbackFailure === null) return { ok: false, displayed: previous, queued: false,
    refusal: featureRefusal('site.terrainUpload', { reason: failure }) };
  scene.removeMeshesForEntities(ids);
  scene.queueMeshes(baseline.meshes.map(mesh => ({ ...mesh, modelIndex })));
  renderer.requestRender();
  return { ok: false, displayed: baseline, queued: true,
    refusal: featureRefusal('site.terrainRollback', { reason: failure, rollback: rollbackFailure }) };
}
