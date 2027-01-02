/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { EntityBoundsInput, IDSReportInput } from '@ifc-lite/bcf';
import { isSpatialStructureTypeName } from '@ifc-lite/data';
import type { EntityWorldAabb, GeometryResult, Vec3 } from '@ifc-lite/geometry';
import { totalYupOffset } from '@ifc-lite/geometry/world-frame';
import { storedFlatWorldBox } from '@/lib/geometry-backing/stored-flat-evidence';
import { displayedTranslation } from '@/lib/model-placement/state';
import { toRenderTranslation } from '@/lib/model-placement/translation';
import { useViewerStore } from '@/store';
import { resolvePresentationIds } from '@/lib/presentation/resolvePresentationIds';
import { worldBoxToRenderFrame } from '@/lib/render-frame/world-box';
import { createEntityBoundsLookup } from '@/utils/viewportUtils';

type BoundsGeometry = Pick<GeometryResult, 'meshes' | 'instancedGeometryAabbs'> & Partial<Pick<GeometryResult, 'coordinateInfo'>>;

// Raw occurrence and stored boxes are absolute. Bring them to the owner's
// frame first, just like the resident vertices, then place all three alike.
function placedBox(box: EntityWorldAabb, geometry: BoundsGeometry | null | undefined, delta: Vec3): EntityBoundsInput {
  const local = worldBoxToRenderFrame(box, geometry);
  const move = ([x, y, z]: readonly number[]) => ({ x: x + delta.x, y: y + delta.y, z: z + delta.z });
  return { min: move(local.min), max: move(local.max) };
}

/**
 * Every grouped failure needs bounds: one missing box removes the group's
 * camera. Instanced occurrences never enter the flat mesh array, and after
 * streaming releases that array the live scene can be the only source (#7974).
 * All lookups use renderer global ids; report keys remain modelId:expressId.
 */
export function collectIdsBcfEntityBounds(
  report: Pick<IDSReportInput, 'specificationResults'>,
  includePassingEntities: boolean,
  models: ReadonlyMap<string, { geometryResult?: BoundsGeometry | null }>,
  legacyGeometry: BoundsGeometry | null,
  toViewerGlobalId: (modelId: string, expressId: number) => number | undefined,
  sceneBounds: (id: number) => EntityBoundsInput | null | undefined,
  resolveHighlightIds: ((ids: number[]) => number[]) | undefined,
  /** A part whose place is not known: the element gets no bounds, rather than those of its other parts (#14770). */
  outOfPlace: ((id: number) => boolean) | undefined,
  instancedBounds: (id: number) => EntityBoundsInput | null | undefined,
  shared: Vec3,
): Map<string, EntityBoundsInput> {
  const state = useViewerStore.getState();
  const result = new Map<string, EntityBoundsInput>();
  const seen = new Set<string>();
  const meshReaders = new Map<BoundsGeometry, ReturnType<typeof createEntityBoundsLookup>>();
  const geometries = [...models.values()].flatMap(model => model.geometryResult ? [model.geometryResult] : []);
  const singleGeometry = geometries.length === 1 ? geometries[0] : undefined;

  for (const spec of report.specificationResults) {
    for (const entity of spec.entityResults) {
      if (entity.passed && !includePassingEntities) continue;
      const key = `${entity.modelId}:${entity.expressId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const id = toViewerGlobalId(entity.modelId, entity.expressId);
      if (id == null) continue;

      // Legacy reports can name their sole model "default". Never borrow a
      // different model's geometry when multiple models are loaded.
      const geometry = models.get(entity.modelId)?.geometryResult
        ?? (models.size <= 1 ? singleGeometry ?? legacyGeometry : undefined);
      // The scene unions flat and instanced pieces of a hybrid entity. Reading
      // only its retained flat pieces would silently frame a partial element.
      const boxes: EntityBoundsInput[] = [];
      // Spatial contents use containment as well as decomposition. Aggregate-only
      // descendants alone do not represent the contained physical model (#7974).
      // Keep direct spatial geometry; otherwise the exporter supplies model context.
      const presentationIds = isSpatialStructureTypeName(entity.entityType)
        ? [id] : resolvePresentationIds(resolveHighlightIds, [id]);
      if (outOfPlace && presentationIds.some(outOfPlace)) continue;
      const owner = models.size === 1 ? models.keys().next().value ?? entity.modelId : entity.modelId;
      const [dx, dy, dz] = toRenderTranslation(displayedTranslation(state.modelPlacement, owner));
      // Every camera in the archive gets the same final world translation.
      // Move the model's local pieces into that frame before the first union.
      const offset = totalYupOffset(geometry?.coordinateInfo);
      const delta = { x: offset.x - shared.x + dx, y: offset.y - shared.y + dy, z: offset.z - shared.z + dz };
      for (const presentationId of presentationIds) {
        const scene = sceneBounds(presentationId);
        if (scene) {
          boxes.push(scene);
          continue;
        }
        let flat: EntityBoundsInput | null = null;
        if (geometry) {
          let read = meshReaders.get(geometry);
          if (!read) {
            read = createEntityBoundsLookup(geometry.meshes);
            meshReaders.set(geometry, read);
          }
          flat = read(presentationId);
        }
        if (flat) {
          const move = (p: Vec3) => ({ x: p.x + delta.x, y: p.y + delta.y, z: p.z + delta.z });
          boxes.push({ min: move(flat.min), max: move(flat.max) });
        } else {
          const stored = storedFlatWorldBox(state, owner, presentationId);
          if (stored) boxes.push(placedBox(stored, geometry, delta));
        }
        const instance = instancedBounds(presentationId);
        if (instance) boxes.push(instance);
        else {
          const world = geometry?.instancedGeometryAabbs?.get(presentationId);
          if (world) boxes.push(placedBox(world, geometry, delta));
        }
      }
      const bounds = unionIdsBcfBounds(boxes);
      if (bounds) result.set(key, bounds);
    }
  }
  return result;
}

/** Bounds remain in the viewer render frame until the completed project is translated. */
function unionIdsBcfBounds(boxes: readonly EntityBoundsInput[]): EntityBoundsInput | undefined {
  if (boxes.length === 0) return undefined;
  const result = { min: { ...boxes[0].min }, max: { ...boxes[0].max } };
  for (const box of boxes) {
    for (const axis of ['x', 'y', 'z'] as const) {
      result.min[axis] = Math.min(result.min[axis], box.min[axis]);
      result.max[axis] = Math.max(result.max[axis], box.max[axis]);
    }
  }
  return result;
}
