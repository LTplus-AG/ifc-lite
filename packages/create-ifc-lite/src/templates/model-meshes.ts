/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import { writeFileSync } from 'fs';
import { join } from 'path';

/** Write `src/model-meshes.ts`: the loading code that all browser viewers share. */
export function writeModelMeshesSource(targetDir: string): void {
  writeFileSync(join(targetDir, 'src', 'model-meshes.ts'), `import { DEFAULT_HUNG_JOB_TIMEOUT_MS, GeometryProcessor, type MeshData } from '@ifc-lite/geometry';
import {
  geometryClassOf,
  isPlacedGeometryClass,
  selectModelMeshes,
} from '@ifc-lite/geometry/geometry-class';

/**
 * Create a processor that delivers every part as an ordinary mesh.
 *
 * By default the worker pool packs parts that repeat often into
 * \`event.instancedShards\`, and they are missing from \`event.meshes\`.
 * \`enableInstancing: false\` keeps them there, at the cost of more memory and
 * draw calls on models with many repeats.
 */
export function createGeometryProcessor(): GeometryProcessor {
  return new GeometryProcessor({ enableInstancing: false });
}

/** Rooms, zones, openings and virtual elements are not built parts and can cover walls and doors. */
const notBuilt = ['IfcSpace', 'IfcSpatialZone', 'IfcOpeningElement', 'IfcOpeningStandardCase', 'IfcVirtualElement'];

/** Singular or plural, for a status line. */
export function describeSkipped(count: number): string {
  return count === 1
    ? '1 shape did not finish and was skipped'
    : count + ' shapes did not finish and were skipped';
}

/** Plain-words summary of missing parts for a status line, or empty when complete. */
export function describeMissing(skipped: number, partialUnitRefused: boolean): string {
  const notes: string[] = [];
  if (partialUnitRefused) {
    notes.push('parts of the file are missing because their length unit cannot be used');
  }
  if (skipped > 0) {
    notes.push(describeSkipped(skipped));
  }
  return notes.join('; ');
}

/**
 * Stream the meshes of the model, ready to draw, in batches.
 *
 * Leaves out two kinds of shape that would cover the building:
 * - Type geometry: shapes of IFC type objects such as door or window types that
 *   have no place in the building. A file that holds only type geometry (a type
 *   library) still delivers its shapes, at the end.
 * - Rooms, zones, openings and virtual elements. To draw one of them, take it
 *   off the list \`notBuilt\`.
 *
 * \`signal\` stops the load and its workers.
 *
 * \`positions\` are relative to \`mesh.origin\`: render position = origin + position.
 *
 * If the whole file's length unit cannot be used, the load stops with an error.
 * If only some projects have an unusable length unit, \`onPartialUnitRefused\`
 * runs and the other projects are still delivered. A shape that never finishes
 * is skipped; \`onSkipped\` reports how many, and the rest is still delivered
 * so the camera can be fitted.
 */
export async function* streamModelMeshes(
  geometry: GeometryProcessor,
  bytes: Uint8Array,
  {
    signal,
    onSkipped,
    onPartialUnitRefused,
  }: {
    signal?: AbortSignal;
    onSkipped?: (count: number) => void;
    onPartialUnitRefused?: () => void;
  } = {},
): AsyncGenerator<MeshData[], void, undefined> {
  const typeGeometry: MeshData[] = [];
  let hasPlacedGeometry = false;
  let skippedCount = 0;
  let partialUnitRefused = false;

  for await (const event of geometry.processAdaptive(bytes, {
    signal,
    hungJobTimeoutMs: DEFAULT_HUNG_JOB_TIMEOUT_MS,
  })) {
    if (event.type === 'unitRefused') {
      if ('partial' in event && event.partial === true) {
        partialUnitRefused = true;
        continue;
      }
      throw new Error("This file's length unit cannot be used.");
    }
    if (event.type === 'complete' && event.skippedHungElements) {
      skippedCount = event.skippedHungElements.expressIds.length;
    }
    if (event.type !== 'batch') continue;
    const visible: MeshData[] = [];
    for (const mesh of event.meshes) {
      if (!isPlacedGeometryClass(geometryClassOf(mesh))) {
        typeGeometry.push(mesh);
        continue;
      }
      hasPlacedGeometry = true;
      if (!notBuilt.includes(mesh.ifcType ?? '')) visible.push(mesh);
    }
    if (visible.length > 0) yield visible;
  }

  if (signal?.aborted) return;
  if (!hasPlacedGeometry) {
    const library = selectModelMeshes(typeGeometry);
    if (library.length > 0) yield library;
  }
  if (skippedCount > 0) onSkipped?.(skippedCount);
  if (partialUnitRefused) onPartialUnitRefused?.();
}

/** What \`Renderer.addMeshes\` reports when the graphics card refuses the upload. */
type GpuUploadOutcome =
  | { ok: true }
  | { ok: false; reason: 'device-lost' }
  | { ok: false; reason: 'error'; error: unknown };

/**
 * Hand streamed meshes to the WebGPU renderer.
 * Stops with a message if the graphics card refuses the upload.
 */
export function uploadMeshes(
  renderer: { addMeshes(meshes: MeshData[], streaming?: boolean): GpuUploadOutcome },
  meshes: MeshData[],
): void {
  const upload = renderer.addMeshes(meshes, true);
  if (upload.ok) return;
  if (upload.reason === 'device-lost') {
    throw new Error('The graphics card refused the upload.');
  }
  const detail = upload.error instanceof Error ? upload.error.message : String(upload.error);
  throw new Error('The graphics card refused the upload: ' + detail);
}
`);
}
