/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Axis conversion from semantic (down/front/side) to geometric (x/y/z)
export const AXIS_MAP: Record<'down' | 'front' | 'side', 'x' | 'y' | 'z'> = {
  down: 'y',
  front: 'z',
  side: 'x',
};

/** Inverse of {@link AXIS_MAP} — restoring a persisted `SectionConfig`
 * (world-space `x`/`y`/`z`) back into the store's semantic `sectionPlane`
 * (issue #4153 gap) needs the reverse lookup. */
export const AXIS_MAP_REVERSE: Record<'x' | 'y' | 'z', 'down' | 'front' | 'side'> = {
  y: 'down',
  z: 'front',
  x: 'side',
};
