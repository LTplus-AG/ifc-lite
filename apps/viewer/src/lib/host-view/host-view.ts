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

import { MAX_VIEW_ELEMENTS, MAX_VIEW_PLANES, MAX_VIEW_REF_LENGTH, type HostSavedView, type HostViewCamera, type HostViewElement, type HostViewVec3 } from '@ifc-lite/host-protocol';

// The shape is the host contract's (`@ifc-lite/host-protocol`); this module checks it.
export type { HostSavedView, HostViewCamera, HostViewElement, HostViewPlane, HostViewVec3 } from '@ifc-lite/host-protocol';
export { MAX_VIEW_ELEMENTS } from '@ifc-lite/host-protocol';
const MAX_REF_LENGTH = MAX_VIEW_REF_LENGTH;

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

function vec3(value: unknown, where: string, nonZero = false): HostViewVec3 {
  if (!Array.isArray(value) || value.length !== 3 || !value.every((n) => typeof n === 'number' && Number.isFinite(n))) bad(where);
  const v = value as number[];
  if (nonZero && v[0] === 0 && v[1] === 0 && v[2] === 0) bad(where);
  return [v[0], v[1], v[2]];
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
    direction: vec3(value.direction, 'camera.direction', true),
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
  if (!Array.isArray(value) || value.length > MAX_VIEW_ELEMENTS) return bad(where);
  const out: HostViewElement[] = [];
  for (let i = 0; i < value.length; i++) {
    const entry: unknown = value[i];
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
    const ids = (list: unknown, where: string) => (Array.isArray(list) && list.every(ref) ? [...new Set(list as string[])] : bad(where));
    const models = isRecord(value.models) ? value.models : {};
    view.models = { visible: ids(models.visible, 'models.visible') };
    if (models.hidden !== undefined) view.models.hidden = ids(models.hidden, 'models.hidden');
  }
  if (value.hidden !== undefined) view.hidden = elements(value.hidden, 'hidden');
  if (value.isolated !== undefined) view.isolated = elements(value.isolated, 'isolated');
  if (value.section !== undefined) {
    const planes = isRecord(value.section) ? value.section.planes : undefined;
    if (!Array.isArray(planes) || planes.length > MAX_VIEW_PLANES) bad('section.planes');
    view.section = {
      planes: (planes as unknown[]).map((plane, i) => {
        if (!isRecord(plane)) return bad(`section.planes[${i}]`);
        return { location: vec3(plane.location, `section.planes[${i}].location`), direction: vec3(plane.direction, `section.planes[${i}].direction`, true) };
      }),
    };
  }
  return view;
}
