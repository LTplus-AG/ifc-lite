/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { IfcDataStore } from '@ifc-lite/parser';
import type { StoreEditor } from '@ifc-lite/mutations';
import type { HostAnchor, HostBounds } from './anchor.js';
import type { HostedElementEdit } from './hosted-element-edit.js';
import type { HostedFillRead } from './hosted-fill-read.js';
import type { AnchorEntityReader } from './resolve-anchor.js';
import { applyFrame, composeFrame, inverseFrame, type Frame3, type Vec3 } from './host-geometry-frame.js';
import { localBodyExtent } from './resolve-host.js';
import { across, along, outsideWall, wallFaceFrame } from './wall-face-frame.js';
import { frameBounds } from './hosted-footprint.js';
import { validateWallOpeningBounds } from './hosted-element.js';
import { moveHostedOpeningPlacement } from './hosted-placement-edit.js';
import { scaleHostedShape } from './hosted-shape-edit.js';

/** Work in the opening's tangent frame. Using the host AABB as a width
 * would stretch the thickness too, and collapse width entirely at 90°. */
export function editOnFace(
  store: IfcDataStore, reader: AnchorEntityReader, draft: StoreEditor, host: HostAnchor,
  current: { read: HostedFillRead; openingFrame: Frame3; fillingFrame: Frame3 | null },
  patch: HostedElementEdit, widthScale: number, heightScale: number,
): HostBounds | null {
  const { read, openingFrame: old, fillingFrame } = current;
  if (Math.abs(old.y[2] - 1) > 1e-9 || (!host.wallMesh && Math.abs(old.x[1]) < 1e-12)) return null;
  const view = draft.getMutationView(), k = host.lengthUnitScale || 1;
  const cut = localBodyExtent(store, read.openingId, view);
  if (!cut) throw new Error('Unreadable opening body');
  const depth = cut.max[2] - cut.min[2];
  const width = (cut.max[0] - cut.min[0]) * widthScale;
  const height = (cut.max[1] - cut.min[1]) * heightScale;
  const centre = applyFrame(old, [(cut.min[0] + cut.max[0]) / 2, cut.min[1], (cut.min[2] + cut.max[2]) / 2]);
  const sill = patch.Sill ?? read.sill;
  const shift = (patch.Offset ?? read.offset) - read.offset;
  const point = [centre[0] * k + shift * old.x[0], centre[1] * k + shift * old.x[1]] as const;
  const frame = wallFaceFrame(host, {
    WallFace: patch.WallFace ?? { point },
    Width: width * k, Height: height * k, Sill: sill,
  }, !patch.WallFace && shift === 0 ? [old.x[0], old.x[1]] : undefined);
  if (!frame) return null;
  if (frame === 'outside') throw new Error(outsideWall);
  const newDepth = Math.max(depth, frame.thickness + 0.1 / k);
  const bottom = sill / k;
  const bounds = frameBounds({ ...frame, thickness: newDepth }, width, bottom, height);
  validateWallOpeningBounds(store, view, host, bounds, read.openingId, { frame, width });
  const basis: Frame3 = { o: centre, x: old.x, y: [-old.z[0], -old.z[1], 0], z: [0, 0, 1] };
  const inverse = inverseFrame(basis);
  if (widthScale !== 1 || heightScale !== 1 || newDepth > depth) {
    // Scale across the wall about the cut's starting face. The filling
    // instead translates by half the extra depth, keeping its own thickness.
    const anchor: Vec3 = [0, depth / 2, 0];
    scaleHostedShape(store, reader, draft, read.openingId, composeFrame(inverse, old), anchor, widthScale, heightScale, newDepth / depth);
    if (read.fillingId !== null && fillingFrame && (widthScale !== 1 || heightScale !== 1)) {
      scaleHostedShape(store, reader, draft, read.fillingId, composeFrame(inverse, fillingFrame), [0, 0, 0], widthScale, heightScale);
    }
  }
  const axis = frame.axis[0] * old.x[0] + frame.axis[1] * old.x[1] < 0
    ? [-frame.axis[0], -frame.axis[1]] as const : frame.axis;
  const origin = along(frame.centre, across(axis), newDepth / 2);
  moveHostedOpeningPlacement(reader, draft, read, [...origin, bottom], read.hostId, {
    axis, depthShift: (newDepth - depth) / 2,
  });
  return bounds;
}
