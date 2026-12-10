/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

export type DxfPlanePoint = readonly [number, number, number];

/** Absolute IFC metre frame, frozen at import; absence means legacy site plan. */
export interface DxfReferenceFrame {
  version: 1;
  kind: 'plane-reference';
  originIfc: DxfPlanePoint;
  uIfc: DxfPlanePoint;
  vIfc: DxfPlanePoint;
  frameKey: string;
}

export function isDxfReferenceFrame(value: unknown): value is DxfReferenceFrame {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  const point = (p: unknown): p is DxfPlanePoint => Array.isArray(p) && p.length === 3 && p.every(n => typeof n === 'number' && Number.isFinite(n));
  if (v.version !== 1 || v.kind !== 'plane-reference' || typeof v.frameKey !== 'string' || !v.frameKey || !point(v.originIfc) || !point(v.uIfc) || !point(v.vIfc)) return false;
  const dot = v.uIfc.reduce((sum, n, i) => sum + n * (v.vIfc as DxfPlanePoint)[i], 0);
  return Math.abs(Math.hypot(...v.uIfc) - 1) < 1e-8 && Math.abs(Math.hypot(...v.vIfc) - 1) < 1e-8 && Math.abs(dot) < 1e-8;
}
