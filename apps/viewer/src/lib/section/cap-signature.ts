/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

import type { SectionPlane } from '@/store/types';

/** What identifies a cap's cut: equal signatures mean the same polygons for the same model state. */
export function capSignature(plane: Pick<SectionPlane, 'axis' | 'position' | 'flipped' | 'custom'>): string {
  const c = plane.custom;
  return JSON.stringify([plane.axis, plane.position, plane.flipped, c ? [c.normal, c.distance, c.pickedAt, c.tangent, c.bitangent] : null]);
}
