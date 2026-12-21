/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** Geometry in placed viewer metres (+Y up), relative to the viewer origin. */
export type Vec3 = [number, number, number];
export interface Source {
  id: number; // viewer global ID
  model: string;
  guid: string;
  name: string;
  triangles: Float32Array; // xyz xyz xyz per triangle
  receiver: boolean;
}
export interface Face {
  key: string;
  id: number;
  model: string;
  guid: string;
  name: string;
  origin: Vec3;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
  width: number;
  height: number;
  cellSize?: number; // edge cells clip at width and height
  nx: number;
  ny: number;
  /** Cell areas in row-major order. Zero outside face. */
  areas: number[];
  /** Triangle coordinates in local u,v metres (6 numbers per triangle). */
  triangles: number[];
}
export interface Site {
  assumed?: boolean;
  projected?: boolean;
  latitude: number;
  longitude: number;
  /** East and north unit vectors in viewer space. */
  east: Vec3;
  north: Vec3;
  zone: string;
}
export interface Weather {
  station: string;
  latitude: number;
  longitude: number;
  offset: number; // standard offset hours east of UTC
  distanceKm: number;
  dni: number[];
  dhi: number[];
  ghi: number[];
  temperature: number[];
  wind: number[];
}
export interface StudyOptions {
  site: Site;
  year: number;
  month: number; // 0 annual, 1..12
  step: number; // metres
  minutes: number;
  weather?: Weather;
}
export interface CellValues {
  hours: number[];
  shadow: number[];
  ifcShadow?: number[];
  buildingShadow?: number[];
  terrainShadow?: number[];
  ifcAcLoss?: number[];
  buildingAcLoss?: number[];
  terrainAcLoss?: number[];
  direct?: number[];
  diffuse?: number[];
  total?: number[];
  /** Period AC kWh for one reference module per cell. */
  ac?: number[];
}
export type Metric = keyof CellValues;
export interface Surface extends Face { values: CellValues }
export interface PanelSpec {
  width: number;
  height: number;
  watts: number;
  count: number;
  margin: number;
  gap: number;
}
export interface ModulePlacement {
  key: string; // face key
  x: number;
  y: number;
  width: number;
  height: number;
  energy: number;
}

export interface Study {
  context?: import('./surroundings-types').Coverage;
  version: 1;
  name: string;
  created: string;
  options: Omit<StudyOptions, 'weather'>;
  weather?: Pick<Weather, 'station' | 'latitude' | 'longitude' | 'distanceKm' | 'offset'> & { hash: string };
  faces: Surface[];
  models: string[];
  fingerprint: string;
  spec: PanelSpec;
  placements: ModulePlacement[];
  excluded: string[];
  pinned: ModulePlacement[];
  metric: Metric;
  active: string;
  viewpoint: import('@/store/types').CameraViewpoint | null;
}
