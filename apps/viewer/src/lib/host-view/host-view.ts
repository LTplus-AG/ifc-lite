/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * A saved view as a host stores it: the camera, which models are shown, the
 * hidden or isolated elements and the section planes. The host configuration
 * can name one to open at (`open.view`), `ViewerHandle.applyView` applies one
 * later, and the "Save view" action hands the current one to the host in the
 * same shape, so views round-trip.
 *
 * Positions are in the IFC world frame of the loaded models (project
 * coordinates in metres, Z up), the frame BCF viewpoints use. Elements are
 * named by IFC GlobalId, qualified by the model (a federation slot id) when
 * more than one model is open, because discipline models may repeat a GlobalId.
 *
 * This module is in the eager bundle (the configuration check uses it): types
 * and the shape check only. Applying and capturing are lazy chunks.
 */

export type HostViewVec3 = [number, number, number];

export interface HostViewCamera {
  projection: 'perspective' | 'orthographic';
  position: HostViewVec3;
  /** Viewing direction; need not be unit length. */
  direction: HostViewVec3;
  up: HostViewVec3;
  /** Perspective only: the vertical field of view in degrees. */
  fieldOfView?: number;
  /** Orthographic: required, the height of the view in metres (BCF `ViewToWorldScale`). */
  viewToWorldScale?: number;
}

/** One element: its IFC GlobalId and the model (slot) it belongs to. `model` may be absent in older views. */
export interface HostViewElement {
  model?: string;
  globalId: string;
}

/** A clipping plane: the half-space on the side `direction` points to is cut away, as in BCF. */
export interface HostViewPlane {
  location: HostViewVec3;
  direction: HostViewVec3;
}

export interface HostSavedView {
  version: 1;
  camera: HostViewCamera;
  /**
   * The models shown and, when `hidden` is present, the models hidden; a loaded model in neither keeps
   * its visibility. Without `hidden` (older views) every loaded model not in `visible` is hidden.
   * Omitted: model visibility is left as it is.
   */
  models?: { visible: string[]; hidden?: string[] };
  /** Elements hidden. Omitted or empty: nothing is hidden. */
  hidden?: HostViewElement[];
  /** When present, only these elements are shown. Omitted: nothing is isolated. */
  isolated?: HostViewElement[];
  /** Section planes. Omitted or empty: no section. */
  section?: { planes: HostViewPlane[] };
}

/** The most elements one list (hidden or isolated) may name. */
export const MAX_VIEW_ELEMENTS = 200_000;
/** The most section planes a view may carry; the viewer shows at most its own limit of them. */
const MAX_VIEW_PLANES = 64;
const MAX_REF_LENGTH = 128;

/** Why a view was refused; the message names the member (the rules are in docs/guide/viewer-deployment-config.md). */
export class HostViewError extends Error {
  constructor(what: string) {
    super(`Invalid saved view: ${what}`);
    this.name = 'HostViewError';
  }
}

const bad = (what: string): never => { throw new HostViewError(what); };
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function ref(value: unknown): value is string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > MAX_REF_LENGTH) return false;
  for (let i = 0; i < value.length; i++) { const c = value.charCodeAt(i); if (c < 32 || c === 127) return false; }
  return true;
}

/**
 * A host's array, read by index: a hole reads as undefined and fails the entry's check, where
 * `every`/`map` would skip it. No host iterator decides what is read.
 */
function entries(value: unknown, where: string, maxLength: number): unknown[] {
  const length = Array.isArray(value) ? value.length : -1; // read once
  if (length < 0 || length > maxLength) return bad(where);
  const out: unknown[] = [];
  for (let i = 0; i < length; i++) out.push((value as unknown[])[i]);
  return out;
}

function vec3(value: unknown, where: string, nonZero = false): HostViewVec3 {
  const v = entries(value, where, 3);
  if (v.length !== 3 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) bad(where);
  const [x, y, z] = v as HostViewVec3;
  if (nonZero && x === 0 && y === 0 && z === 0) bad(where);
  return [x, y, z];
}

/** A non-zero direction scaled to unit length. Scaled by its largest component first, so no length over- or underflows. */
function unit(value: unknown, where: string): HostViewVec3 {
  const [x, y, z] = vec3(value, where, true);
  const largest = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  const [a, b, c] = [x / largest, y / largest, z / largest];
  const length = Math.hypot(a, b, c); // between 1 and √3
  return [a / length, b / length, c / length];
}

function positive(value: unknown, where: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) bad(where);
  return value as number;
}

function camera(value: unknown): HostViewCamera {
  if (!isRecord(value)) return bad('camera');
  const projection = value.projection;
  if (projection !== 'perspective' && projection !== 'orthographic') bad('camera.projection');
  const out: HostViewCamera = {
    projection: projection as HostViewCamera['projection'],
    position: vec3(value.position, 'camera.position'),
    // Normalised: the apply path puts the orbit target at position + direction × the camera's distance.
    direction: unit(value.direction, 'camera.direction'),
    up: vec3(value.up, 'camera.up', true),
  };
  if (value.fieldOfView !== undefined) {
    const fov = positive(value.fieldOfView, 'camera.fieldOfView');
    if (fov >= 180) bad('camera.fieldOfView');
    out.fieldOfView = fov;
  }
  if (value.viewToWorldScale !== undefined || projection === 'orthographic') out.viewToWorldScale = positive(value.viewToWorldScale, 'camera.viewToWorldScale');
  return out;
}

function elements(value: unknown, where: string): HostViewElement[] {
  const list = entries(value, where, MAX_VIEW_ELEMENTS);
  const out: HostViewElement[] = [];
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!isRecord(entry) || !ref(entry.globalId) || (entry.model !== undefined && !ref(entry.model))) bad(`${where}[${i}]`);
    const e = entry as { model?: string; globalId: string };
    out.push(e.model === undefined ? { globalId: e.globalId } : { model: e.model, globalId: e.globalId });
  }
  return out;
}

/**
 * Check an untrusted view against the version 1 shape and copy it. Members
 * this viewer does not know are dropped; a malformed known member refuses the
 * whole view, so a host never gets half of what it stored.
 */
export function parseHostSavedView(value: unknown): HostSavedView {
  if (!isRecord(value)) return bad('not an object');
  if (value.version !== 1) bad('version');
  const view: HostSavedView = { version: 1, camera: camera(value.camera) };
  if (value.models !== undefined) {
    const ids = (value: unknown, where: string) => { const list = entries(value, where, MAX_VIEW_ELEMENTS); return list.every(ref) ? [...new Set(list)] : bad(where); };
    const models = isRecord(value.models) ? value.models : {};
    view.models = { visible: ids(models.visible, 'models.visible') };
    if (models.hidden !== undefined) view.models.hidden = ids(models.hidden, 'models.hidden');
  }
  if (value.hidden !== undefined) view.hidden = elements(value.hidden, 'hidden');
  if (value.isolated !== undefined) view.isolated = elements(value.isolated, 'isolated');
  if (value.section !== undefined) {
    const planes = entries(isRecord(value.section) ? value.section.planes : undefined, 'section.planes', MAX_VIEW_PLANES);
    view.section = {
      planes: planes.map((plane, i) => {
        if (!isRecord(plane)) return bad(`section.planes[${i}]`);
        return { location: vec3(plane.location, `section.planes[${i}].location`), direction: vec3(plane.direction, `section.planes[${i}].direction`, true) };
      }),
    };
  }
  return view;
}
