/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Draws the meshes of `lib/mesh-preview` in place of the entities' own, and puts those back as the scene had them.
 *
 * MUST be called AFTER `useGeometryStreaming`'s main geometry effect (React runs a component's effects in
 * declaration order): that effect and the edit drain before it bring the scene to the geometry of the store, and
 * this one then swaps the previewed entities. It runs again whenever they have run, since a rebuild of the scene
 * draws an entity's own meshes. It leaves the main effect's bookkeeping alone: the store's geometry has not changed.
 *
 * MUST be called BEFORE the effects that move or recolour meshes in the scene. They write into the meshes they find
 * there, which the store shares, so an entity has its own meshes back for that commit and the preview in the next.
 */

import { useEffect, type MutableRefObject } from 'react';
import type { Renderer } from '@ifc-lite/renderer';
import type { MeshData } from '@ifc-lite/geometry';
import { drawnPreviews, type DrawnPreview } from '@/lib/file-scene';
import { placeNewMeshesAtCurrentLevel } from '@/lib/level-arrival';
import { useMeshPreviews, type MeshPreview } from '@/lib/mesh-preview';
import { runGpuUpload } from './gpu-upload-guard';

export interface MeshPreviewDrainParams {
  rendererRef: MutableRefObject<Renderer | null>;
  isInitialized: boolean;
  gpuRecoveryEpoch: number;
  isStreaming: boolean;
  geometry: MeshData[] | null;
  /** Everything else that makes the main effect touch the scene. */
  geometryVersion?: number;
  geometryReplacementVersion: number;
  geometryContentVersion?: number;
  releasedRedraws?: number;
  /** Lifts of the Exploded level display. */
  currentLevelY?: ReadonlyMap<number, number>;
  /** Changes that an effect after this one writes into the meshes of the scene. */
  pendingChanges: readonly (ReadonlyMap<number, unknown> | null)[];
}

const NO_LIFT: ReadonlyMap<number, number> = new Map();
const NO_PREVIEWS: ReadonlyMap<number, MeshPreview> = new Map();

function sourceVertices(geometry: MeshData[], id: number): Set<Float32Array> {
  const vertices = new Set<Float32Array>();
  for (const mesh of geometry) if (mesh.expressId === id) vertices.add(mesh.positions);
  return vertices;
}

/** With no scene pieces to identify the original entity, check the store's vertices, including on id reuse. */
function stillOwed(entry: DrawnPreview, geometry: MeshData[] | null, id: number): boolean {
  const { owed } = entry;
  if (!owed?.size || !geometry) return false;
  const current = sourceVertices(geometry, id);
  return current.size === owed.size && [...current].every((vertices) => owed.has(vertices));
}

export function useMeshPreviewDrain({
  rendererRef, isInitialized, gpuRecoveryEpoch, isStreaming, geometry, geometryVersion, geometryReplacementVersion, geometryContentVersion, releasedRedraws,
  currentLevelY = NO_LIFT, pendingChanges,
}: MeshPreviewDrainParams): void {
  const previews = useMeshPreviews((state) => state.previews);
  const changing = pendingChanges.some((change) => change !== null);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer || !isInitialized) return;
    const scene = renderer.getScene();
    const drawn = drawnPreviews(scene);
    // Another file, a rebuilt scene or an edit of the entity: what is there now is not the preview, or is gone for good.
    for (const [id, entry] of drawn) {
      const now = scene.getMeshDataPieces(id);
      if (now ? !now.some((mesh) => entry.drawn.has(mesh.positions)) : !stillOwed(entry, geometry, id)) drawn.delete(id);
    }
    const wanted = changing ? NO_PREVIEWS : previews;
    if (!geometry || isStreaming || (wanted.size === 0 && drawn.size === 0)) return;
    const device = renderer.getGPUDevice();
    const pipeline = renderer.getPipeline();
    if (!device || !pipeline) return;

    const next = new Map<number, DrawnPreview>();
    const fresh: MeshData[] = [];
    for (const id of new Set([...drawn.keys(), ...wanted.keys()])) {
      const [entry, preview] = [drawn.get(id), wanted.get(id)];
      if (entry && !entry.owed && entry.preview === preview) continue;
      const file = entry?.file ?? [...scene.getMeshDataPieces(id) ?? []];
      // Hidden, so its preview is too.
      if (preview && !preview.added && file.length === 0) continue;
      const meshes = preview ? placeNewMeshesAtCurrentLevel([...preview.meshes], currentLevelY) : file;
      fresh.push(...meshes);
      next.set(id, { preview: preview ?? { meshes: file, added: false }, file, drawn: new Set(meshes.map((mesh) => mesh.positions)) });
    }
    if (next.size === 0) return;
    // New meshes make the scene's triangle counts wait for a full replay. None follows: these are all there is.
    const counted = scene.isTriangleCountReplayComplete?.() ?? false;
    scene.removeMeshesForEntities(next.keys());
    const uploaded = runGpuUpload('appendToBatches:mesh-previews', () => {
      if (fresh.length > 0) scene.appendToBatches(fresh, device, pipeline, false);
      else if (scene.hasPendingBatches()) scene.rebuildPendingBatches(device, pipeline);
      return true;
    }) ?? false;
    if (uploaded && counted) scene.setTriangleCountReplayComplete?.(true);
    for (const [id, entry] of next) {
      if (uploaded && !wanted.has(id)) drawn.delete(id);
      else {
        if (!uploaded || !scene.getMeshDataPieces(id)) {
          entry.owed = sourceVertices(geometry, id);
        }
        drawn.set(id, entry);
      }
    }
    renderer.clearCaches();
    renderer.requestRender();
    // A new level lift arrives as `pendingChanges`, which moves what is drawn; it is read here for new meshes only.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [previews, changing, geometry, geometryVersion, geometryReplacementVersion, geometryContentVersion, releasedRedraws, isInitialized, gpuRecoveryEpoch, isStreaming, rendererRef]);
}
