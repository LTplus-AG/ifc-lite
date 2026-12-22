/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

// Grouping and ray casting must agree on which triangles form the receiver plane.
// The grid in `rust/solar/src/grid.rs` uses the same tolerance.
export const PLANE_TOLERANCE = 0.000005;
export const PLANE_ALIGNMENT = 1 - 1e-6;
