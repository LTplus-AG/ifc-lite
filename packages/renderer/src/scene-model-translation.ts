/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { BatchedMesh, Mesh } from './types.js';
import type { InstancedTemplateGPU, TexturedMesh } from './scene.js';
import type { ModelTranslations, ModelYaw } from './model-translation.js';
import type { BoundingBox } from './scene-raycaster.js';
import { foldOccurrenceWorldBox, INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import { worldAabbFromPieces } from './scene-geometry.js';
import { invalidateInstancedRteDeltas } from './instanced-rte.js';
import { batchEntities } from './batch-entities.js';
import { emptyInstanceExtent, measureInstance, type InstanceExtent, type InstanceFrame, type InstancePointMap, type InstanceSource } from './instance-frame.js';

type Triple = [number, number, number];
interface CpuTemplate {
  instanceData: ArrayBuffer;
  canonicalAnchors: Float64Array;
  canonicalMatrixTranslations: Float32Array;
  localMin: Triple;
  localMax: Triple;
}
interface TranslationScene {
  translations: ModelTranslations;
  pieces: Map<number, MeshData[]>;
  bounds: Map<number, BoundingBox>;
  batches: BatchedMesh[];
  meshes: Mesh[];
  textured: TexturedMesh[];
  templates: (InstancedTemplateGPU | undefined)[];
  cpu: (CpuTemplate | undefined)[];
  occurrences: Map<number, { templateIndex: number; byteOffset: number }[]>;
  device: GPUDevice | undefined;
  evictHighlight: (id: number) => void;
  clearPartial: () => void;
  /** GPU-driven pool hook: a template's records and anchors were rewritten. */
  placedTemplate?: (slot: number) => void;
  unionBounds: (id: number, view: DataView, offset: number, anchors: Float64Array, min: Triple, max: Triple) => {
    minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number;
  };
  clearUnfolded?: (id: number) => void;
}

export function translateSceneModel(scene: TranslationScene, modelIndex: number, translation: readonly [number, number, number]): boolean {
  const unfinished = scene.translations.unfinishedMove(modelIndex), previous = unfinished ?? scene.translations.get(modelIndex);
  if (!scene.translations.set(modelIndex, translation) && !unfinished) return false;
  scene.translations.beginMove(modelIndex, previous); // the caller ends it, once its own parts have moved too
  const releasedIds = new Set(scene.translations.releasedEntityIds(modelIndex));
  for (const batch of scene.batches) {
    if ((batch.modelIndices?.[0] ?? 0) === modelIndex) for (const id of batchEntities(batch)) releasedIds.add(id);
  }
  for (const mesh of [...scene.textured, ...scene.meshes]) if ((mesh.modelIndex ?? 0) === modelIndex) releasedIds.add(mesh.expressId);
  for (const id of releasedIds) {
    if (scene.pieces.has(id)) continue;
    const box = scene.bounds.get(id);
    const released = scene.translations.releasedEntityBounds(id);
    if (released) scene.bounds.set(id, released);
    else if (box) scene.bounds.set(id, scene.translations.placeReleasedBounds(box, previous, modelIndex));
    scene.evictHighlight(id);
  }
  const seen = new Set<MeshData>();
  for (const [id, pieces] of scene.pieces) {
    if (!pieces.some((piece) => (piece.modelIndex ?? 0) === modelIndex)) continue;
    scene.bounds.delete(id);
    scene.clearUnfolded?.(id);
    scene.evictHighlight(id);
    for (const piece of pieces) {
      if (seen.has(piece)) continue;
      seen.add(piece);
      scene.translations.placeMesh(piece);
    }
    const flat = worldAabbFromPieces(pieces, id);
    if (flat) scene.bounds.set(id, flat);
  }
  for (const mesh of scene.meshes) scene.translations.placeAuthoredMesh(mesh);
  for (const mesh of scene.textured) scene.translations.moveDrawable(mesh);
  for (const batch of scene.batches) scene.translations.moveDrawable(batch);
  scene.clearPartial();
  placeSceneInstances(scene, modelIndex);
  return true;
}

/** Rewrite `modelIndex`'s occurrence transforms (`ModelTranslations.placeInstances`,
 * the current translation + yaw) and refold the affected bounds. Shared by
 * `translateSceneModel`, `rotateSceneModelInstances` and `frameSceneModelInstances`,
 * the writers of an instanced occurrence's transform (#4890, #14862). */
function placeSceneInstances(scene: TranslationScene, modelIndex: number): void {
  for (let i = 0; i < scene.templates.length; i++) {
    const gpu = scene.templates[i], cpu = scene.cpu[i];
    if (!gpu || !cpu || gpu.modelIndex !== modelIndex) continue;
    if (scene.translations.placeInstances(
      cpu.instanceData,
      modelIndex,
      INSTANCE_STRIDE_BYTES,
      cpu.canonicalAnchors,
      cpu.canonicalMatrixTranslations,
      { min: cpu.localMin, max: cpu.localMax },
    )) {
      // A GPU-pool template holds the shared 16 B stand-in (never written); the pool re-uploads via placedTemplate.
      if (gpu.instanceBuffer.size >= cpu.instanceData.byteLength) scene.device?.queue.writeBuffer(gpu.instanceBuffer, 0, cpu.instanceData);
      // placeInstances moved the canonical anchors the delta stream derives from.
      invalidateInstancedRteDeltas(gpu.rteDeltas);
      scene.placedTemplate?.(i);
    }
    gpu.bounds = null;
    // A yaw (unlike a pure translation) changes each occurrence's WORLD-AXIS
    // extents, so its cached bounding-sphere radius must be re-derived, not
    // carried over — except a poisoned (Infinity) template, which stays sticky.
    if (gpu.maxOccRadius !== Infinity) gpu.maxOccRadius = 0;
  }
  // Visit occurrences once, not once per template. Rebuild the full entity union
  // only after all its matrices have moved (a multi-template entity must not lose pieces).
  for (const [id, occurrences] of scene.occurrences) {
    if (!occurrences.some((occ) => scene.templates[occ.templateIndex]?.modelIndex === modelIndex)) continue;
    const flat = scene.pieces.has(id) ? worldAabbFromPieces(scene.pieces.get(id)!, id) : scene.translations.releasedEntityBounds(id);
    if (flat) scene.bounds.set(id, flat); else scene.bounds.delete(id);
    scene.evictHighlight(id);
    for (const occ of occurrences) {
      const gpu = scene.templates[occ.templateIndex], cpu = scene.cpu[occ.templateIndex];
      if (!gpu || !cpu) continue;
      const world = scene.unionBounds(id, new DataView(cpu.instanceData), occ.byteOffset, cpu.canonicalAnchors, cpu.localMin, cpu.localMax);
      if (gpu.modelIndex === modelIndex) foldOccurrenceWorldBox(gpu, world);
    }
    scene.clearUnfolded?.(id);
  }
}

/** Turn `modelIndex`'s GPU-instanced occurrences about `yaw` (or clear the
 * rotation with `null`) — the instanced-geometry half of a whole-model
 * rotation (#4890); flat/authored/batched geometry rotates through the
 * viewer's bake instead, so nothing else here needs revisiting. */
export function rotateSceneModelInstances(scene: TranslationScene, modelIndex: number, yaw: ModelYaw | null): boolean {
  if (!scene.translations.setYaw(modelIndex, yaw)) return false;
  placeSceneInstances(scene, modelIndex);
  return true;
}

/** Show `modelIndex`'s GPU-instanced occurrences in `frame` (or their own with
 * `null`): the instanced half of a federation alignment (#14862), whose other
 * half is baked into the flat vertices by the viewer. */
export function frameSceneModelInstances(scene: TranslationScene, modelIndex: number, frame: InstanceFrame | null): boolean {
  if (!scene.translations.setInstanceFrame(modelIndex, frame)) return false;
  placeSceneInstances(scene, modelIndex);
  return true;
}

/** What `map` would do to `modelIndex`'s occurrences, from their source records. Changes nothing. */
export function measureSceneModelInstances(
  scene: Pick<TranslationScene, 'translations' | 'templates' | 'cpu' | 'occurrences'>,
  modelIndex: number, map: InstancePointMap, toleranceM: number,
): InstanceExtent {
  const extent = emptyInstanceExtent();
  const sources = new Map<number, InstanceSource>();
  for (const [id, occurrences] of scene.occurrences) for (const { templateIndex, byteOffset } of occurrences) {
    const cpu = scene.cpu[templateIndex];
    if (!cpu || scene.templates[templateIndex]?.modelIndex !== modelIndex) continue;
    let source = sources.get(templateIndex);
    if (!source) sources.set(templateIndex, source = scene.translations.instanceSource(cpu.instanceData, cpu.canonicalAnchors));
    measureInstance(extent, map, source, byteOffset / INSTANCE_STRIDE_BYTES, { min: cpu.localMin, max: cpu.localMax }, id, toleranceM);
  }
  return extent;
}

/** Release template vertices while retaining the occurrence records required for
 * model placement, visibility and bounds in GPU-resident mode. Returns whether any template held some. */
export function releaseInstanceVertices(templates: readonly ({ positions: Float32Array; normals: Float32Array; indices: Uint32Array } | undefined)[]): boolean {
  let released = false;
  for (const template of templates) {
    if (!template) continue;
    released ||= template.positions.length > 0;
    template.positions = new Float32Array();
    template.normals = new Float32Array();
    template.indices = new Uint32Array();
  }
  return released;
}

/** Entity edits rewrite textured vertices independently of model origins. */
export function refreshTexturedBounds(translations: ModelTranslations, drawable: TexturedMesh, mesh: MeshData): void {
  const box = worldAabbFromPieces([mesh]);
  drawable.bounds = box ? { min: [box.min.x, box.min.y, box.min.z], max: [box.max.x, box.max.y, box.max.z] } : undefined;
  translations.registerDrawable(drawable, drawable.modelIndex ?? 0);
}
