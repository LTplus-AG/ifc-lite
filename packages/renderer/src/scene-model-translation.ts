/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */
import type { MeshData } from '@ifc-lite/geometry';
import type { BatchedMesh, Mesh } from './types.js';
import type { InstancedTemplateGPU, TexturedMesh } from './scene.js';
import { takeDrawablePlace, takeMeshPlace, type ModelTranslations, type ModelYaw, type StagedDrawable, type StagedMesh } from './model-translation.js';
import type { BoundingBox } from './scene-raycaster.js';
import { foldOccurrenceWorldBox, INSTANCE_STRIDE_BYTES } from './instanced-render.js';
import { worldAabbFromPieces } from './scene-geometry.js';
import { invalidateInstancedRteDeltas } from './instanced-rte.js';
import { batchEntities } from './batch-entities.js';
import { emptyInstanceExtent, measureInstance, type InstanceExtent, type InstanceFrame, type InstancePointMap, type InstanceSource } from './instance-frame.js';
import type { InstancedTemplateCpu } from './scene-instance-types.js';
import { instanceWorldBox, retainInstanceSupport } from './scene-instance-bounds.js';
import { mergeOptionalBoxes } from './released-entity-bounds.js';

interface TranslationScene {
  translations: ModelTranslations;
  pieces: Map<number, MeshData[]>;
  bounds: Map<number, BoundingBox>;
  batches: BatchedMesh[];
  meshes: Mesh[];
  textured: TexturedMesh[];
  templates: (InstancedTemplateGPU | undefined)[];
  cpu: (InstancedTemplateCpu | undefined)[];
  occurrences: Map<number, { templateIndex: number; byteOffset: number }[]>;
  device: GPUDevice | undefined;
  evictHighlight: (id: number) => void;
  clearPartial: () => void;
  /** GPU-driven pool hook: a template's records and anchors were rewritten. */
  placedTemplate?: (slot: number) => void;
  unionBounds: (id: number, cpu: InstancedTemplateCpu, offset: number) => {
    minX: number; minY: number; minZ: number; maxX: number; maxY: number; maxZ: number;
  };
  clearUnfolded?: (id: number) => void;
  isSuppressed?: (id: number) => boolean;
  coldFlatBounds?: (id: number) => BoundingBox | null;
  coldFlatEntityIds?: (modelIndex: number) => Iterable<number>;
}

/**
 * Prepare the move of the parts that have no baseline and are moved by the difference, so must move exactly once.
 * Whatever takes memory happens here; the returned function only puts the results in place.
 */
export type StageMove = (from: readonly [number, number, number], to: readonly [number, number, number]) => () => void;

/** The released boxes of `modelIndex` at the scene's offset, which was `previous`. Changes nothing. */
function stageReleasedBounds(scene: TranslationScene, modelIndex: number, previous: readonly [number, number, number]): Map<number, BoundingBox | null> {
  const releasedIds = new Set(scene.translations.releasedEntityIds(modelIndex));
  for (const id of scene.coldFlatEntityIds?.(modelIndex) ?? []) releasedIds.add(id);
  for (const batch of scene.batches) {
    if ((batch.modelIndices?.[0] ?? 0) === modelIndex) for (const id of batchEntities(batch)) releasedIds.add(id);
  }
  for (const mesh of [...scene.textured, ...scene.meshes]) if ((mesh.modelIndex ?? 0) === modelIndex) releasedIds.add(mesh.expressId);
  const staged = new Map<number, BoundingBox | null>();
  for (const id of releasedIds) {
    if (scene.pieces.has(id)) continue;
    const box = scene.bounds.get(id);
    const retained = mergeOptionalBoxes(scene.translations.releasedEntityBounds(id), scene.coldFlatBounds?.(id));
    staged.set(id, retained ?? (box ? scene.translations.placeReleasedBounds(box, previous, modelIndex) : null));
  }
  return staged;
}

export function translateSceneModel(scene: TranslationScene, modelIndex: number, translation: readonly [number, number, number], stageMove?: StageMove): boolean {
  const { translations } = scene, previous = translations.get(modelIndex);
  if (!translations.set(modelIndex, translation) && !translations.isUnfinished(modelIndex)) return false;
  // Shapes, their batches and what new shapes are routed by must never stand at two offsets: a batch rebuilt in between
  // would be made of both. So all their places are made first and then taken at once.
  const shapes: StagedMesh[] = [], drawables: StagedDrawable[] = [], moving: [number, MeshData[]][] = [];
  let released: Map<number, BoundingBox | null>;
  try {
    translations.beginMove(modelIndex);
    released = stageReleasedBounds(scene, modelIndex, previous);
    const nonWarmFlatIds = new Set<number>(scene.translations.releasedEntityIds(modelIndex));
    for (const id of scene.coldFlatEntityIds?.(modelIndex) ?? []) nonWarmFlatIds.add(id);
    const seen = new Set<MeshData>();
    for (const entry of scene.pieces) {
      const [id, pieces] = entry;
      const hasWarmInModel = pieces.some((piece) => (piece.modelIndex ?? 0) === modelIndex);
      if (!hasWarmInModel && !nonWarmFlatIds.has(id)) continue;
      moving.push(entry);
      if (!hasWarmInModel) continue;
      for (const piece of pieces) {
        if (seen.has(piece)) continue;
        seen.add(piece);
        shapes.push(translations.stageMesh(piece));
      }
    }
    for (const drawable of [...scene.textured, ...scene.batches]) {
      const place = translations.stageDrawable(drawable);
      if (place) drawables.push(place);
    }
    stageMove?.(previous, translation)();
  } catch (error) {
    translations.set(modelIndex, previous); // nothing has moved
    throw error;
  }
  for (const place of shapes) takeMeshPlace(place);
  for (const place of drawables) takeDrawablePlace(place);
  const flatRebuilt = new Set<number>();
  for (const [id, box] of released) {
    scene.clearUnfolded?.(id);
    if (box) { scene.bounds.set(id, box); flatRebuilt.add(id); }
  }
  // From here on each part is placed from its baseline alone, so a move that stops is made again as a whole.
  for (const id of released.keys()) scene.evictHighlight(id);
  for (const [id] of moving) scene.bounds.delete(id);
  for (const [id, pieces] of moving) {
    scene.clearUnfolded?.(id);
    scene.evictHighlight(id);
    const flat = mergeOptionalBoxes(
      mergeOptionalBoxes(worldAabbFromPieces(pieces, id), scene.translations.releasedEntityBounds(id)),
      scene.coldFlatBounds?.(id),
    );
    if (flat) scene.bounds.set(id, flat);
    flatRebuilt.add(id);
  }
  for (const mesh of scene.meshes) scene.translations.placeAuthoredMesh(mesh);
  scene.clearPartial();
  placeSceneInstances(scene, modelIndex, flatRebuilt);
  translations.endMove(modelIndex);
  return true;
}

/** Rewrite `modelIndex`'s occurrence transforms (`ModelTranslations.placeInstances`,
 * the current translation + yaw) and refold the affected bounds. Shared by
 * `translateSceneModel`, `rotateSceneModelInstances` and `frameSceneModelInstances`,
 * the writers of an instanced occurrence's transform (#4890, #14862). */
function placeSceneInstances(scene: TranslationScene, modelIndex: number, flatRebuilt?: ReadonlySet<number>): void {
  // CPU placement can succeed before the record or cull upload fails. Until both and
  // the bounds have finished, resend even an unchanged pose (including yaw/frame retries).
  const retry = scene.translations.instancesPending(modelIndex);
  scene.translations.beginInstances(modelIndex);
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
    ) || retry) {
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
  // only after all its matrices have moved (a multi-template entity must not lose pieces),
  // and re-fold surviving instances for any entity whose flat bounds just replaced the cache.
  for (const [id, occurrences] of scene.occurrences) {
    const ownsModel = occurrences.some((occ) => scene.templates[occ.templateIndex]?.modelIndex === modelIndex);
    if (!ownsModel && !flatRebuilt?.has(id)) continue;
    const suppressed = scene.isSuppressed?.(id) === true;
    if (ownsModel) {
      const flat = mergeOptionalBoxes(
        mergeOptionalBoxes(
          scene.pieces.has(id) ? worldAabbFromPieces(scene.pieces.get(id)!, id) : null,
          scene.translations.releasedEntityBounds(id),
        ),
        scene.coldFlatBounds?.(id),
      );
      if (flat) scene.bounds.set(id, flat); else scene.bounds.delete(id);
      scene.evictHighlight(id);
    }
    for (const occ of occurrences) {
      const gpu = scene.templates[occ.templateIndex], cpu = scene.cpu[occ.templateIndex];
      if (!gpu || !cpu) continue;
      if (suppressed) {
        if (gpu.modelIndex === modelIndex) {
          foldOccurrenceWorldBox(gpu, instanceWorldBox(cpu, new DataView(cpu.instanceData), occ.byteOffset, cpu.canonicalAnchors));
        }
        continue;
      }
      const world = scene.unionBounds(id, cpu, occ.byteOffset);
      if (gpu.modelIndex === modelIndex) foldOccurrenceWorldBox(gpu, world);
    }
    scene.clearUnfolded?.(id);
  }
  scene.translations.endInstances(modelIndex);
}

/** Turn `modelIndex`'s GPU-instanced occurrences about `yaw` (or clear the
 * rotation with `null`) — the instanced-geometry half of a whole-model
 * rotation (#4890); flat/authored/batched geometry rotates through the
 * viewer's bake instead, so nothing else here needs revisiting. */
export function rotateSceneModelInstances(scene: TranslationScene, modelIndex: number, yaw: ModelYaw | null): boolean {
  if (!scene.translations.setYaw(modelIndex, yaw) && !scene.translations.instancesPending(modelIndex)) return false;
  placeSceneInstances(scene, modelIndex);
  return true;
}

/** Show `modelIndex`'s GPU-instanced occurrences in `frame` (or their own with
 * `null`): the instanced half of a federation alignment (#14862), whose other
 * half is baked into the flat vertices by the viewer. */
export function frameSceneModelInstances(scene: TranslationScene, modelIndex: number, frame: InstanceFrame | null): boolean {
  if (!scene.translations.setInstanceFrame(modelIndex, frame) && !scene.translations.instancesPending(modelIndex)) return false;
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
export function releaseInstanceVertices(templates: readonly (InstancedTemplateCpu | undefined)[]): boolean {
  let released = false;
  for (const template of templates) {
    if (!template) continue;
    retainInstanceSupport(template);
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
