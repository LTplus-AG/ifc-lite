/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/**
 * The matrix that turns the normals of a repeated part, from the linear part of its transform (both column-major).
 *
 * Points and normals share a matrix only while it turns, moves or scales evenly. An alignment between coordinate
 * systems can scale plan and height differently; a sloped face then keeps its true direction only under the inverse
 * transpose (#14909). The math is `normalMap` in `@ifc-lite/geometry/linear-map`, shared with the GLB reader. Normalize
 * the result. `vs_instanced` and the tile shader do the same on the graphics card.
 */
export { normalMap as instanceNormalMatrix, type LinearMap as InstanceLinear } from '@ifc-lite/geometry/linear-map';
