/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { TerrainData } from './terrain';
import type { Vec3 } from './types';

export interface ContextSettings {
  radius: number;
  terrainRadius: number;
  horizonRadius: number;
  // Site ground in the viewer's placed XYZ axes, in metres.
  origin: Vec3;
  excluded: string[];
  overrides: Record<string, number>;
}
export interface Snapshot {
  latitude: number;
  longitude: number;
  acquired: string;
  osm: string;
  terrain: TerrainData;
  hash: string;
  settings: ContextSettings;
}
export interface Building {
  key: string;
  name: string;
  height: number;
  estimated: boolean;
  duplicate: boolean;
  triangles: number[];
}
export interface ContextView {
  buildings: Building[];
  horizon: number[];
  roofs: number[][];
  observerHeight: number;
}
export interface Coverage {
  snapshot: Snapshot;
  count: number;
  estimated: number;
  duplicates: number;
  observerHeight: number;
  horizon: number[];
}
