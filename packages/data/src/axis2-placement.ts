/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/** `build_axis2_matrix`'s `try_normalize(1e-9)` on the Axis. */
const AXIS_EPSILON = 1e-9;
/** Projected X below `rust/geometry/src/axis_projection.rs::X_PROJECTION_EPSILON` is numeric noise (#7751). */
const PROJECTION_EPSILON = 1e-9;

/**
 * The local X axis an `IfcAxis2Placement3D` has when its `RefDirection` is
 * absent (`$`), as ifc-lite's renderer computes it (#5922).
 *
 * This is the single TypeScript definition. It mirrors `build_axis2_matrix`
 * in `rust/geometry/src/placement/mod.rs`, fed by the canonical
 * `Axis2Placement` readers for object and shape placements:
 * they pass world X `(1,0,0)` for a `$` RefDirection, and
 * `build_axis2_matrix` projects it onto the plane normal to the normalised
 * Axis. (Conic surface parametrisation in `advanced_face/conics.rs` picks its
 * own reference direction; that is a different concern, not this fill.) That
 * is the schema's `IfcFirstProjAxis(Axis, $)` everywhere except next to the
 * X axis:
 *
 *   - when the projection is no longer than 1e-9, i.e. the Axis is +X or -X
 *     to within rounding, the renderer takes `(0,0,1) x Axis` instead. For
 *     exactly `+X` that is `(0,1,0)`, the schema's own switch to world Y. For
 *     exactly `-X`, where the schema's projection of X vanishes and it gives
 *     no answer, it is `(0,-1,0)`.
 *   - an Axis near X but outside that noise floor is projected, normalised,
 *     like the schema: a +Y offset on +X gives about `(0,-1,0)`. Until #7751
 *     the cut was 1e-6 and that band gave about `(0,+1,0)`.
 */
export function firstProjAxis(axis: readonly [number, number, number]): [number, number, number] {
  let z: [number, number, number] = [0, 0, 1];
  if (Number.isFinite(axis[0]) && Number.isFinite(axis[1]) && Number.isFinite(axis[2])) {
    // `Math.sqrt` of the sum of squares, not `Math.hypot`, to round like
    // nalgebra's `norm()`. Rescale by maxAbs only on float64 square overflow.
    const axisLength = Math.sqrt(axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2]);
    if (Number.isFinite(axisLength)) {
      if (axisLength > AXIS_EPSILON) {
        z = [axis[0] / axisLength, axis[1] / axisLength, axis[2] / axisLength];
      }
    } else {
      const maxAbs = Math.max(Math.abs(axis[0]), Math.abs(axis[1]), Math.abs(axis[2]));
      const sx = axis[0] / maxAbs;
      const sy = axis[1] / maxAbs;
      const sz = axis[2] / maxAbs;
      const scaledLength = Math.sqrt(sx * sx + sy * sy + sz * sz);
      z = [sx / scaledLength, sy / scaledLength, sz / scaledLength];
    }
  }
  // World X minus its component along Z. `X . Z` is just `z[0]`.
  const projected: [number, number, number] = [1 - z[0] * z[0], -z[1] * z[0], -z[2] * z[0]];
  const projectedLength = Math.sqrt(
    projected[0] * projected[0] + projected[1] * projected[1] + projected[2] * projected[2],
  );
  if (projectedLength > PROJECTION_EPSILON) {
    return [projected[0] / projectedLength, projected[1] / projectedLength, projected[2] / projectedLength];
  }
  // The projection collapsed, so Z is +-X to within rounding and |z[2]| < 0.9:
  // `build_axis2_matrix` takes (0,0,1) x Z = (-z[1], z[0], 0) on that branch.
  const fallbackLength = Math.sqrt(z[0] * z[0] + z[1] * z[1]);
  return [-z[1] / fallbackLength, z[0] / fallbackLength, 0];
}
