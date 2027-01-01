/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * Single source of truth for the IFC-class → `typeVisibility` toggle mapping.
 *
 * The same mapping was previously copy-pasted into three places
 * (`ViewportContainer.tsx` mesh filter, `basketVisibleSet.ts` visible-set
 * resolution, and `GLBExportDialog.tsx` export gating). Keeping it in one
 * table means a new class → toggle association is added once and every
 * consumer (viewport, Cesium, basket, export) stays in lockstep.
 */

import { isAnalyticalProduct } from '../lib/visibility/analytical-classes.mjs';
import type { TypeVisibility, StructuralViewMode } from './types.js';

/** Which `typeVisibility` boolean gates each IFC class. */
type TypeVisibilityKey = keyof Pick<
  TypeVisibility,
  'spaces' | 'spatialZones' | 'openings' | 'virtualElements' | 'site' | 'ifcAnnotations'
>;

/**
 * The slice of `typeVisibility` these helpers read — the toggles that gate a
 * whole IFC class. Consumers that only forward the gate (the 2D drawing hook)
 * take this rather than the full `TypeVisibility`, which also carries controls
 * with no class mapping (`ifcGrid`).
 */
export type TypeVisibilityGate = Pick<TypeVisibility, TypeVisibilityKey>;

/**
 * IFC class → toggle key. When the mapped toggle is `false` the class is
 * hidden from the viewport / export.
 *
 * Every consumer gates FLAT meshes by `ifcType`, and the GPU-instanced shard
 * carries no class, so the wasm partition keeps these classes off the shard
 * (`CLASS_TOGGLED_TYPES`, `rust/wasm-bindings/src/api/gpu_meshes/batch_partition.rs`).
 * A class added here must be added there too; the wasm contract test builds
 * its fixture from this table and fails if one reaches the shard (#5409).
 *
 * `IfcGeographicElement` (terrain, `.TERRAIN.` etc.) rides the `site` toggle:
 * the Site row is labelled "Terrain & context" and users reasonably expect
 * modelled terrain to disappear with it (issue #1480). It renders as a normal
 * product mesh, so — like `IfcSite` — it is otherwise unaffected by any
 * type-visibility control.
 */
const IFC_TYPE_TO_VISIBILITY_KEY: Readonly<Record<string, TypeVisibilityKey>> = {
  IfcSpace: 'spaces',
  IfcSpatialZone: 'spatialZones',
  IfcOpeningElement: 'openings',
  // IFC4's standard-case opening is an opening too; matched by exact name
  // like every row here, so it needs its own (#5409).
  IfcOpeningStandardCase: 'openings',
  IfcVirtualElement: 'virtualElements',
  IfcSite: 'site',
  IfcGeographicElement: 'site',
  // IfcAnnotation can carry real 3D solid geometry (Bonsai plan-view boxes,
  // Revit "Model Text" breps) on top of the 2D symbolic curve overlay; the
  // `ifcAnnotations` toggle hides both (issues #1354, #1480).
  IfcAnnotation: 'ifcAnnotations',
};

/**
 * True when a mesh of `ifcType` should be visible under the current
 * `typeVisibility` toggles. Classes with no mapped toggle are always visible.
 */
export function isTypeVisible(
  ifcType: string | undefined,
  typeVisibility: TypeVisibilityGate,
  mode: StructuralViewMode = 'both',
): boolean {
  // Instanced meshes may carry no class; their owners are gated by the shared ID mask.
  if (!ifcType) return true;
  if (mode === 'analytical' && !isAnalyticalProduct(ifcType)) return false;
  if (mode === 'physical' && isAnalyticalProduct(ifcType)) return false;
  const key = IFC_TYPE_TO_VISIBILITY_KEY[ifcType];
  if (key === undefined) return true;
  return typeVisibility[key];
}

/** The toggle that hides a class, if it has one. */
export function typeVisibilityKey(ifcType: string): TypeVisibilityKey | undefined {
  return IFC_TYPE_TO_VISIBILITY_KEY[ifcType];
}

/** Whether a whole-class toggle gates `ifcType`: such meshes must stay flat, since an instance record carries no class (#5409). */
export function isClassToggledType(ifcType: string): boolean {
  return IFC_TYPE_TO_VISIBILITY_KEY[ifcType] !== undefined;
}

const VISIBILITY_KEYS = [...new Set(Object.values(IFC_TYPE_TO_VISIBILITY_KEY))];

/** Whether `isTypeVisible` can drop anything: a structural mode or any class toggle off. */
export function classFilterActive(typeVisibility: TypeVisibilityGate, mode: StructuralViewMode = 'both'): boolean {
  return mode !== 'both' || VISIBILITY_KEYS.some((key) => !typeVisibility[key]);
}

/** Global id to class after edits, for retyped entities (`retypedClasses`). */
export type RetypedClasses = ReadonlyMap<number, string>;

/** `isTypeVisible` for a mesh, by its entity's class after a retype, else the
 *  class it was meshed with. `expressId` is the global id every mesh list carries (#10119). */
export function isMeshTypeVisible(
  mesh: { expressId: number; ifcType?: string },
  typeVisibility: TypeVisibilityGate,
  mode: StructuralViewMode | undefined,
  retyped: RetypedClasses | undefined,
): boolean {
  return isTypeVisible(retyped?.get(mesh.expressId) ?? mesh.ifcType, typeVisibility, mode);
}

/**
 * Build the set of IFC class names that are currently hidden by the toggles —
 * used by the GLB exporter to drop them on a visible-only export so the file
 * matches the viewport.
 */
export function buildHiddenIfcTypes(
  typeVisibility: TypeVisibilityGate,
): Set<string> {
  const out = new Set<string>();
  for (const [ifcType, key] of Object.entries(IFC_TYPE_TO_VISIBILITY_KEY)) {
    if (!typeVisibility[key]) out.add(ifcType);
  }
  return out;
}
