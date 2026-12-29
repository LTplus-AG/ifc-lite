/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { Point3d, Interval, Transform } from 'rhino3dm';
import type { Rhino } from '../runtime.js';
import type { RhinoUserStrings } from '../types.js';

// Narrow the generated declarations for runtime enum values, pair arrays and nullable returns.
interface EnumValue { value: number }
export interface Rgba8 { r: number; g: number; b: number; a: number }
type Class<T> = abstract new (...args: never[]) => T;
interface Table<T> { count: number; get(index: number): T }
interface WithUserStrings { getUserStrings(): RhinoUserStrings }

export interface RMesh {
  vertices: { count: number; point3dAt(index: number): Point3d };
  translate(x: number, y: number, z: number): boolean;
  toThreejsBuffers(rotateToYUp: boolean): { position: Float32Array; normal: Float32Array; index: Uint32Array };
}
export interface RBrep { faces: Table<{ getMesh(type: EnumValue): RMesh | null }> }
interface RExtrusion { getMesh(type: EnumValue): RMesh | null }
interface RSubD { subdivide(levels: number): boolean }
export interface RPointCloud { count: number; containsColors: boolean; getPoints(): Point3d[]; getColors(): Rgba8[] }
interface RTextDot { point: Point3d; text: string }
export interface RCurve {
  domain: Interval; spanCount: number; isClosed: boolean;
  pointAt(t: number): Point3d;
  tryGetPolyline(): [boolean, Table<Point3d> | null];
}
interface RInstanceReference { parentIdefId: string; xform: Transform }

export interface RAttributes extends WithUserStrings {
  objectId: string; name: string; layerIndex: number; visible: boolean; isInstanceDefinitionObject: boolean;
  mode: EnumValue; colorSource: EnumValue; objectColor: Rgba8;
  materialSource: EnumValue; materialIndex: number;
  getGroupList(): number[] | null;
}
export interface RLayer extends WithUserStrings {
  // The reader derives fullPath from the repaired parent tree. See orderLayers.
  name: string; id: string; parentLayerId: string;
  color: Rgba8; isVisible: boolean; renderMaterialIndex: number;
}
interface RAnchor {
  earthBasepointLatitude: number; earthBasepointLongitude: number; earthBasepointElevation: number;
  modelBasePoint: Point3d;
  earthLocationIsSet(): boolean;
}
export interface RFile {
  applicationName: string;
  settings: { modelUnitSystem: EnumValue };
  earthAnchorPoint: RAnchor;
  strings: { count: number; getKey(i: number): string; getValue(i: number): string };
  layers: Table<RLayer>;
  materials: Table<{ name: string; diffuseColor: Rgba8; transparency: number }>;
  allGroups: Table<{ name: string }>;
  instanceDefinitions: Table<{ id: string; name: string; updateType: EnumValue; getObjectIds(): string[] }>;
  objects: Iterable<{ attributes: RAttributes; geometry: object }> & { count: number };
}

export interface ReadApi {
  File3dm: { fromByteArray(bytes: Uint8Array): RFile | null };
  Mesh: (new () => RMesh) & { createFromSubDControlNet(subd: RSubD): RMesh | null };
  Brep: Class<RBrep>; Extrusion: Class<RExtrusion>; SubD: Class<RSubD>;
  PointCloud: Class<RPointCloud>; TextDot: Class<RTextDot>; Curve: Class<RCurve>;
  InstanceReferenceGeometry: Class<RInstanceReference>;
  UnitSystem: Record<string, EnumValue | undefined>;
  MeshType: { Any: EnumValue };
  ObjectMode: { Hidden: EnumValue };
  ObjectColorSource: Record<'ColorFromLayer' | 'ColorFromObject' | 'ColorFromMaterial' | 'ColorFromParent', EnumValue>;
  ObjectMaterialSource: Record<'MaterialFromLayer' | 'MaterialFromObject' | 'MaterialFromParent', EnumValue>;
  InstanceDefinitionUpdateType: Record<'Linked' | 'LinkedAndEmbedded', EnumValue>;
}

const READ_API_KEYS = Object.keys({
  File3dm: true, Mesh: true, Brep: true, Extrusion: true, SubD: true,
  PointCloud: true, TextDot: true, Curve: true, InstanceReferenceGeometry: true,
  UnitSystem: true, MeshType: true, ObjectMode: true,
  ObjectColorSource: true, ObjectMaterialSource: true, InstanceDefinitionUpdateType: true,
} satisfies Record<keyof ReadApi, true>);

function isReadApi(value: unknown): value is ReadApi {
  return typeof value === 'object' && value !== null && READ_API_KEYS.every(key => key in value);
}

export function readApi(rhino: Rhino): ReadApi {
  // The generated declarations contradict the runtime (see the top of this file); verify the required
  // top-level bindings at the runtime boundary and narrow from `unknown` to `ReadApi`.
  const runtime: unknown = rhino;
  if (!isReadApi(runtime)) {
    throw new Error('rhino3dm runtime is missing required read API bindings');
  }
  return runtime;
}
