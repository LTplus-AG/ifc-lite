/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */


import { metricKeys, validAreas } from './report-data';
import { normaliseOsm } from './surroundings';
import type { Study } from './types';

export const MAX_MODELS = 256;
export const MAX_FINGERPRINT = 512_000;
const MAX_FACES = 10_000;
const MAX_CELLS = 1_000_000;
const MAX_TRIANGLE_COORDINATES = 3_000_000;
const MAX_LAYOUT = 100_000;
const MAX_OSM_BYTES = 16 * 1024 * 1024;
const MAX_HEIGHTS = 2_000_000;
const MAX_CONTEXT_BUILDINGS = 100_000;

function text(value: unknown, max = 1024): value is string {
  return typeof value === 'string' && value.length <= max;
}

export function validStudyName(value: unknown): value is string {
  return text(value, 240) && value.trim().length > 0;
}

function record(value: unknown, required: string, optional = ''): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
  const requiredKeys = required.split(' ');
  const allowed = new Set([...requiredKeys, ...optional.split(' ').filter(Boolean)]);
  for (const key in value) {
    if (!Object.hasOwn(value, key) || !allowed.has(key)) return false;
  }
  return requiredKeys.every(key => Object.prototype.propertyIsEnumerable.call(value, key));
}

function array(value: unknown, max: number): value is unknown[] {
  if (!Array.isArray(value) || value.length > max) return false;
  // Reject sparse arrays and named properties, which structured clone preserves.
  let index = 0;
  for (const key in value) {
    if (key !== String(index++) || !Object.hasOwn(value, key)) return false;
  }
  return index === value.length;
}

function finite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function positive(value: unknown): value is number {
  return finite(value) && value > 0;
}

function nonnegative(value: unknown): boolean {
  return finite(value) && value >= 0;
}

function integer(value: unknown, min: number, max = Number.MAX_SAFE_INTEGER): value is number {
  return finite(value) && Number.isSafeInteger(value) && value >= min && value <= max;
}

function vector(value: unknown): boolean {
  return array(value, 3) && value.length === 3 && value.every(finite);
}

function point(value: unknown): boolean {
  return record(value, 'x y z') && finite(value.x) && finite(value.y) && finite(value.z);
}

function coordinates(value: Record<string, unknown>): boolean {
  return finite(value.latitude) && Math.abs(value.latitude) <= 90 &&
    finite(value.longitude) && Math.abs(value.longitude) <= 180;
}

function options(value: unknown): value is Study['options'] {
  return record(value, 'site year month step minutes') &&
    integer(value.year, 100, 9998) && integer(value.month, 0, 12) &&
    positive(value.step) && integer(value.minutes, 1) &&
    record(value.site, 'latitude longitude east north zone', 'assumed projected') &&
    coordinates(value.site) && vector(value.site.east) && vector(value.site.north) && text(value.site.zone) &&
    (value.site.assumed === undefined || typeof value.site.assumed === 'boolean') &&
    (value.site.projected === undefined || typeof value.site.projected === 'boolean');
}

function weather(value: unknown): boolean {
  return value === undefined ||
    (record(value, 'station latitude longitude distanceKm offset hash') &&
      coordinates(value) && nonnegative(value.distanceKm) && finite(value.offset) &&
      text(value.station) && text(value.hash));
}

function viewpoint(value: unknown): boolean {
  return value === null ||
    (record(value, 'position target up fov projectionMode', 'orthoSize') &&
      point(value.position) && point(value.target) && point(value.up) && positive(value.fov) &&
      (value.projectionMode === 'perspective' || value.projectionMode === 'orthographic') &&
      (value.orthoSize === undefined || positive(value.orthoSize)));
}

function panelSpec(value: unknown): boolean {
  return record(value, 'width height watts count margin gap') &&
    positive(value.width) && positive(value.height) && positive(value.watts) &&
    integer(value.count, 0) && nonnegative(value.margin) && nonnegative(value.gap);
}

function layout(value: unknown, keys: Set<string>): boolean {
  return record(value, 'key x y width height energy') && text(value.key) && keys.has(value.key) &&
    finite(value.x) && finite(value.y) && positive(value.width) && positive(value.height) && finite(value.energy);
}

function grid(value: unknown, size: number): boolean {
  return array(value, size) && value.length === size && value.every(finite);
}

function between(value: unknown, min: number, max: number): boolean {
  return finite(value) && value >= min && value <= max;
}

function terrainGrid(value: unknown): boolean {
  return record(value, 'size step heights') && integer(value.size, 1, Math.floor(Math.sqrt(MAX_HEIGHTS))) &&
    positive(value.step) && grid(value.heights, value.size ** 2);
}

function overrides(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) return false;
  let count = 0;
  for (const key in value) {
    if (++count > MAX_CONTEXT_BUILDINGS || !Object.hasOwn(value, key) || !key || !text(key) ||
        !positive(Object.getOwnPropertyDescriptor(value, key)?.value)) return false;
  }
  return true;
}

function contextSettings(value: unknown): boolean {
  return record(value, 'radius terrainRadius horizonRadius origin excluded overrides') &&
    between(value.radius, 100, 2000) && between(value.terrainRadius, 500, 5000) &&
    between(value.horizonRadius, 10_000, 80_000) && vector(value.origin) &&
    array(value.excluded, MAX_CONTEXT_BUILDINGS) && value.excluded.every(key => text(key) && !!key) &&
    overrides(value.overrides);
}

/** The worker reads this text as stored, so it must be exactly what the importer writes; no buildings is fine. */
function osmExtract(value: string): boolean {
  try {
    return normaliseOsm(value) === value;
  } catch {
    return false;
  }
}

function contextSnapshot(value: unknown): boolean {
  return record(value, 'latitude longitude acquired osm terrain hash settings') && coordinates(value) &&
    text(value.acquired, 64) && Number.isFinite(Date.parse(value.acquired)) &&
    text(value.hash, 64) && /^[0-9a-f]{64}$/i.test(value.hash) &&
    text(value.osm, MAX_OSM_BYTES) && new Blob([value.osm]).size <= MAX_OSM_BYTES && osmExtract(value.osm) &&
    contextSettings(value.settings) &&
    record(value.terrain, 'near far elevation attribution') && finite(value.terrain.elevation) &&
    text(value.terrain.attribution) && terrainGrid(value.terrain.near) && terrainGrid(value.terrain.far);
}

function coverage(value: unknown): boolean {
  return value === undefined ||
    (record(value, 'snapshot count estimated duplicates observerHeight horizon') &&
      integer(value.count, 0, MAX_CONTEXT_BUILDINGS) && integer(value.estimated, 0, value.count) &&
      integer(value.duplicates, 0, MAX_CONTEXT_BUILDINGS) && finite(value.observerHeight) &&
      grid(value.horizon, 720) && contextSnapshot(value.snapshot));
}

/** The producer's own rule, so a grid neither leaves the face nor stops short of it. */
function cellCount(span: number, step: number): number {
  return Math.ceil(span / step);
}

export function validStudy(value: unknown): value is Study {
  if (!record(value, 'version name created options faces models fingerprint spec placements excluded pinned metric active viewpoint', 'weather context') ||
      value.version !== 1 || !validStudyName(value.name) || !text(value.created, 64) ||
      !Number.isFinite(Date.parse(value.created)) || !options(value.options) || !weather(value.weather) || !coverage(value.context) ||
      !text(value.fingerprint, MAX_FINGERPRINT) || !panelSpec(value.spec) || !viewpoint(value.viewpoint) ||
      !array(value.models, MAX_MODELS) || !value.models.every(model => text(model)) ||
      !array(value.faces, MAX_FACES) || !value.faces.length || !metricKeys.some(key => key === value.metric) ||
      !text(value.active)) return false;

  const { step } = value.options;
  let cells = 0;
  let triangleCoordinates = 0;
  const keys = new Set<string>();
  for (const face of value.faces) {
    if (!record(face, 'key id model guid name origin u v normal width height nx ny areas triangles values', 'cellSize') ||
        (face.cellSize !== undefined && !positive(face.cellSize)) || !text(face.key) || !face.key || keys.has(face.key) || !integer(face.id, 1) ||
        !text(face.model) || !face.model || !text(face.guid) || !text(face.name) ||
        !vector(face.origin) || !vector(face.u) || !vector(face.v) || !vector(face.normal) ||
        !positive(face.width) || !positive(face.height) ||
        !integer(face.nx, 1, MAX_CELLS) || !integer(face.ny, 1, MAX_CELLS)) return false;
    const cell = face.cellSize ?? step;
    if (face.nx !== cellCount(face.width, cell) || face.ny !== cellCount(face.height, cell)) return false;

    const size = face.nx * face.ny;
    cells += size;
    if (cells > MAX_CELLS || !array(face.areas, size) || !validAreas(face.areas, size) ||
        !array(face.triangles, MAX_TRIANGLE_COORDINATES - triangleCoordinates) ||
        face.triangles.length % 6 !== 0 || !face.triangles.every(finite)) return false;
    triangleCoordinates += face.triangles.length;

    const values = face.values;
    if (!record(values, 'hours shadow', 'direct diffuse total ac ifcShadow buildingShadow terrainShadow ifcAcLoss buildingAcLoss terrainAcLoss') ||
        !grid(values.hours, size) || !grid(values.shadow, size) ||
        !metricKeys.every(key => values[key] === undefined || key === 'hours' || key === 'shadow' ||
          grid(values[key], size))) return false;
    keys.add(face.key);
  }

  return (value.active === '' || keys.has(value.active)) &&
    array(value.placements, MAX_LAYOUT) &&
    array(value.pinned, MAX_LAYOUT - value.placements.length) &&
    array(value.excluded, MAX_LAYOUT - value.placements.length - value.pinned.length) &&
    value.placements.every(panel => layout(panel, keys)) && value.pinned.every(panel => layout(panel, keys)) &&
    value.excluded.every(key => text(key) && keys.has(key));
}
