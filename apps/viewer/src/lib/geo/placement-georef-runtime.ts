/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The active model's georeference context (its map conversion, projected CRS
 * and coordinate info), published by `CesiumPlacementGizmo` — mounted next
 * to the Cesium overlay in `ViewportContainer`, wherever the expensive
 * federated-geometry `georef` memo already lives — so the docked `placement`
 * side panel's Georeference tab (#5505, wherever it is mounted: sidebar,
 * float, pop-out) can read it without recomputing that memo a second time.
 * Same `useSyncExternalStore` shape as `lib/drawing/drawing-runtime.ts`
 * (#5492), which solved the identical "runtime lives in the viewport, its
 * view can be mounted anywhere" problem for the 2D drawing.
 */

import { useSyncExternalStore } from 'react';
import type { MapConversion, ProjectedCRS } from '@ifc-lite/parser';
import type { CoordinateInfo, Vec3 } from '@ifc-lite/geometry';
import type { TranslationKey } from '@/i18n';

export interface PlacementDraftFitTransform {
  /** Model center in viewer space before the draft offset/rotation. */
  baseCenter: Vec3;
  /** Draft-transformed viewer-space anchor where the gizmo sits. */
  anchorWorld: Vec3;
  /** Viewer-space translation delta from `baseCenter` to the draft center. */
  offset: Vec3;
  /** Draft yaw delta in degrees (CCW around viewer +Y). */
  deltaAngleDeg: number;
  /** Horizontal reach around `anchorWorld` needed to keep the gizmo & rotate ring on screen. */
  gizmoRadius: number;
  /** Vertical reach above `anchorWorld.y` for the height handle. */
  heightAxisMeters: number;
}

export interface PlacementGeorefContext {
  modelId: string;
  mapConversion: MapConversion;
  baseMapConversion: MapConversion;
  projectedCRS?: ProjectedCRS;
  coordinateInfo?: CoordinateInfo;
  lengthUnitScale?: number;
  /** Published by the actual edit controller after CRS classification. */
  canEdit?: boolean;
  unavailableReason?: TranslationKey;
  /** Published only while placement edit mode is active so `Fit all` frames the transformed draft. */
  draftFitTransform?: PlacementDraftFitTransform | null;
}

/**
 * Transform a scene fit AABB into the active placement draft's viewer-space
 * location (preserving ordinary bounds outside edit mode) and include the
 * gizmo ring/height extent around `anchorWorld` so both the orbited model and
 * its rotate handle land inside the canvas on `Fit all`.
 */
export function transformBoundsForPlacementDraft(
  bounds: { min: Vec3; max: Vec3 },
  draft: PlacementDraftFitTransform,
): { min: Vec3; max: Vec3 } {
  const cx = (bounds.min.x + bounds.max.x) / 2;
  const cz = (bounds.min.z + bounds.max.z) / 2;
  const hx = (bounds.max.x - bounds.min.x) / 2;
  const hz = (bounds.max.z - bounds.min.z) / 2;
  const rad = (draft.deltaAngleDeg * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const dx = cx - draft.baseCenter.x;
  const dz = cz - draft.baseCenter.z;
  const rx = cos * dx + sin * dz;
  const rz = -sin * dx + cos * dz;
  const nhx = Math.abs(cos) * hx + Math.abs(sin) * hz;
  const nhz = Math.abs(sin) * hx + Math.abs(cos) * hz;
  const ncx = draft.baseCenter.x + draft.offset.x + rx;
  const ncz = draft.baseCenter.z + draft.offset.z + rz;
  const r = Math.max(0, draft.gizmoRadius);
  const h = Math.max(0, draft.heightAxisMeters);
  return {
    min: {
      x: Math.min(ncx - nhx, draft.anchorWorld.x - r),
      y: Math.min(bounds.min.y + draft.offset.y, draft.anchorWorld.y),
      z: Math.min(ncz - nhz, draft.anchorWorld.z - r),
    },
    max: {
      x: Math.max(ncx + nhx, draft.anchorWorld.x + r),
      y: Math.max(bounds.max.y + draft.offset.y, draft.anchorWorld.y + h),
      z: Math.max(ncz + nhz, draft.anchorWorld.z + r),
    },
  };
}

let context: PlacementGeorefContext | null = null;
const listeners = new Set<() => void>();

export function publishPlacementGeorefContext(next: PlacementGeorefContext | null): void {
  context = next;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getPlacementGeorefContext(): PlacementGeorefContext | null {
  return context;
}

export function usePlacementGeorefContext(): PlacementGeorefContext | null {
  return useSyncExternalStore(subscribe, getPlacementGeorefContext, getPlacementGeorefContext);
}
