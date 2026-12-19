// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `difference_result_looks_degenerate`, moved out of `csg/mod.rs` (which
//! sits at its module-size budget) to make room for #3440 step 2's
//! feature-gated topology check without raising the ratchet.

use super::ClippingProcessor;
use crate::mesh::Mesh;
use nalgebra::Point3;

/// Per-axis `(min, max)` of every position in `f64`, or `None` when the mesh
/// is empty or holds a non-finite coordinate. [`Mesh::bounds`] folds with
/// `f32::min`/`max`, which skip NaN, so an all-NaN mesh reads as the inverted
/// box `(f32::MAX, f32::MIN)` and passes every containment test.
fn finite_bounds(mesh: &Mesh) -> Option<(Point3<f64>, Point3<f64>)> {
    let mut points = mesh.positions.chunks_exact(3);
    let first = points.next()?;
    let mut min = Point3::new(f64::from(first[0]), f64::from(first[1]), f64::from(first[2]));
    let mut max = min;
    for p in std::iter::once(first).chain(points) {
        for axis in 0..3 {
            let v = f64::from(p[axis]);
            if !v.is_finite() {
                return None;
            }
            min[axis] = min[axis].min(v);
            max[axis] = max[axis].max(v);
        }
    }
    Some((min, max))
}

/// Two `f32` steps at the larger magnitude of `lo` and `hi`: the rounding a
/// kernel vertex on the host's boundary can pick up on its way back to `f32`.
fn f32_rounding_slack(lo: f64, hi: f64) -> f64 {
    let m = lo.abs().max(hi.abs()) as f32;
    let step = f32::from_bits(m.to_bits() + 1) - m;
    2.0 * f64::from(step)
}

impl ClippingProcessor {
    /// Heuristic: does this look like a botched CSG difference?
    ///
    /// Kernel-neutral check used by the boolean processor (e.g. the
    /// polygonal-bounded half-space clip) to fall back to a robust
    /// unbounded plane clip when a difference result looks collapsed
    /// relative to its host. Historically this caught a Linux-specific
    /// Manifold pathology where a wall body clipped by an
    /// `IfcPolygonalBoundedHalfSpace` prism collapsed to a near-empty
    /// result (1 triangle from a 12-triangle host box).
    ///
    /// Rules:
    ///  * An empty result is a legit outcome (cutter contains host) —
    ///    NOT degenerate.
    ///  * A closed-volume result needs at least 4 triangles. Anything
    ///    below that is structurally broken.
    ///  * For hosts with >= 12 triangles (typical IFC solid input), the
    ///    output should retain at least 25 % of the host's triangle
    ///    count when the cutter is partial.
    ///  * A result with a non-finite position, or a host whose bounds are
    ///    not finite, cannot be shown to sit inside the host: degenerate.
    pub(crate) fn difference_result_looks_degenerate(host: &Mesh, result: &Mesh) -> bool {
        let result_tris = result.indices.len() / 3;
        if result_tris == 0 {
            return false;
        }
        if result_tris < 4 {
            return true;
        }
        let host_tris = host.indices.len() / 3;
        if host_tris >= 12 && result_tris.saturating_mul(4) < host_tris {
            return true;
        }

        // "Wrong piece" check: a difference result MUST be a subset of the
        // host volume, so the result's bounding box has to sit inside the
        // host's. When a malformed cutter (typical: IfcFacetedBrep with
        // inward-pointing face normals) inverts the kernel's
        // inside/outside test, Manifold returns the CUTTER mesh instead —
        // which lives partially or wholly outside the host bbox. House.ifc
        // wall #3448 (a 7 m extrusion clipped by a gable-shaped brep)
        // rendered as the gable triangle alone before this guard.
        let (Some((host_min, host_max)), Some((res_min, res_max))) = (finite_bounds(host), finite_bounds(result))
        else {
            return true;
        };
        // 1 % of the host's edge **per axis** — using a single tolerance
        // derived from the longest dimension lets thin walls/plates pass
        // a wrong-piece check on Y/Z that they shouldn't (CodeRabbit
        // review on PR #861). With per-axis slack, a 5 m × 0.4 m × 7 m
        // wall gets ±5 cm tolerance on X, ±4 mm on Y, ±7 cm on Z — so a
        // result that pokes >4 mm past the wall's thickness face is
        // correctly flagged even though it's well within 1 % of the X
        // span.
        //
        // In `f64`, and never below the `f32` rounding at the host's
        // coordinates: a 20 mm plate 5 km from the origin in millimetres has
        // 0.2 mm of slack, but `f32` steps there are 0.5 mm, so in `f32` the
        // slack vanished and one rounding step read as a wrong piece.
        (0..3).any(|axis| {
            let slack = ((host_max[axis] - host_min[axis]) * 0.01)
                .max(f32_rounding_slack(host_min[axis], host_max[axis]));
            res_min[axis] + slack < host_min[axis] || res_max[axis] > host_max[axis] + slack
        })
    }
}

#[cfg(test)]
#[path = "degenerate_check_tests.rs"]
mod tests;
