// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::math::geom2d::{perp_distance, segments_intersect};
use crate::profile::Profile2D;
use crate::Point2;
use crate::math::tol;

mod eligibility;
// Tests reach the moved helper through `super::*`, as they did before the move.
#[cfg(test)]
use eligibility::loop_doubles_back;

/// RDP epsilon as fraction of bounding-box diagonal. Larger ⇒ coarser
/// approximation. For a unit-diameter circle, an N-segment polygon's
/// max sagitta is `r * (1 - cos(π/N))`; targeting N≈16 (recognizable
/// circle) on a 1m-diagonal bbox needs eps ≈ 1/100 of the diagonal.
const RDP_EPSILON_RATIO: f64 = 1.0 / 100.0;
/// Absolute lower bound on RDP epsilon, in profile units (typically meters).
/// Prevents collapsing tiny profiles where ratio-derived epsilon would be
/// numerically negligible.
const RDP_EPSILON_MIN: f64 = 5.0e-3;
/// Absolute upper bound on RDP epsilon, in METRES (converted to profile units
/// through the file's length-unit scale at the call site). The diagonal-scaled
/// epsilon is right for a ~1 m round window (the #635 target: N≈16) but grows
/// with profile size: a 2.5 m-diagonal curved slab got a 25 mm chord budget and
/// its correctly-tessellated 4-arc boundary was decimated to 17 points (#1788,
/// ISSUE_098 `1AR_PAV_CS008` slabs: −1.2% volume, voxel-IoU 0.64 vs
/// IfcOpenShell). 10 mm keeps window-scale behaviour unchanged (their ratio
/// epsilon is ≤ ~12 mm anyway) while bounding large-profile deviation.
const RDP_EPSILON_MAX_M: f64 = 1.0e-2;
/// Only attempt simplification when the polyline has at least this many
/// vertices. Below this the polyline is already cheap enough.
const SMOOTH_CURVE_MIN_VERTICES: usize = 24;
/// Never simplify below this many vertices — keeps the approximation
/// recognizably round (16-gon reads as a circle).
const SIMPLIFIED_MIN_VERTICES: usize = 12;

/// Mirror every point of a `Profile2D` about the local Y-axis (x → −x).
///
/// `IfcMirroredProfileDef` per IFC4 §8.6.2.21 produces a profile that is
/// the parent profile reflected about its own Y-axis. Reflection is
/// orientation-reversing, so we also reverse the winding order of each
/// contour to keep outer loops CCW and holes CW — without this the
/// downstream earcut tessellator would emit inside-out triangles.
pub(super) fn mirror_profile_about_y_axis(profile: &mut Profile2D) {
    for p in &mut profile.outer {
        p.x = -p.x;
    }
    profile.outer.reverse();
    for hole in &mut profile.holes {
        for p in hole.iter_mut() {
            p.x = -p.x;
        }
        hole.reverse();
    }
}

/// Ramer-Douglas-Peucker simplification of an open polyline.
/// Iterative implementation (no recursion) to keep stack usage small —
/// arbitrary IFC profiles can run into the thousands of vertices.
fn rdp_simplify_open(points: &[Point2<f64>], epsilon: f64) -> Vec<Point2<f64>> {
    let n = points.len();
    if n < 3 {
        return points.to_vec();
    }
    let mut keep = vec![false; n];
    keep[0] = true;
    keep[n - 1] = true;
    // Stack of (start, end) index pairs to process.
    let mut stack: Vec<(usize, usize)> = Vec::new();
    stack.push((0, n - 1));
    while let Some((start, end)) = stack.pop() {
        if end <= start + 1 {
            continue;
        }
        let a = points[start];
        let b = points[end];
        let mut max_dist = 0.0;
        let mut max_idx = start;
        for (i, p) in points.iter().enumerate().take(end).skip(start + 1) {
            let d = perp_distance([p.x, p.y], [a.x, a.y], [b.x, b.y]);
            if d > max_dist {
                max_dist = d;
                max_idx = i;
            }
        }
        if max_dist > epsilon {
            keep[max_idx] = true;
            stack.push((start, max_idx));
            stack.push((max_idx, end));
        }
    }
    points
        .iter()
        .enumerate()
        .filter_map(|(i, p)| if keep[i] { Some(*p) } else { None })
        .collect()
}

/// Vertex-count ceiling for the brute-force O(n²) self-intersection scan.
/// Above this the scan is too expensive to run per profile; the *caller*
/// treats an over-ceiling simplified loop as unconfirmed and falls back to the
/// faithful original (fail-safe) rather than trusting it. A simplification that
/// still has this many vertices barely beat the original anyway, so the
/// fallback is essentially free.
const SELF_INTERSECT_SCAN_MAX_VERTICES: usize = 1024;

/// Whether the closed polygon described by `loop_` (open form — the closing
/// edge from the last vertex back to the first is implied) has any pair of
/// non-adjacent edges that meet (cross, touch or overlap), decided with the
/// exact orientation predicate. Used to reject a simplification that turned a
/// simple profile loop into a self-intersecting one.
///
/// Brute-force O(n²), so only meaningful up to `SELF_INTERSECT_SCAN_MAX_VERTICES`
/// vertices; above that it returns `false` without scanning and callers must
/// apply their own size cap (see `simplify_smooth_curve_polyline`). Adjacent
/// edges (which legitimately share a vertex) are skipped, so the shared
/// endpoints of consecutive segments never register as intersections; any
/// contact between two NON-adjacent edges does (#7773: the float orientation
/// this used to compute misjudged near-collinear crossings, and counted a
/// collinear overlap as clear).
fn closed_loop_self_intersects(loop_: &[Point2<f64>]) -> bool {
    let n = loop_.len();
    if !(4..=SELF_INTERSECT_SCAN_MAX_VERTICES).contains(&n) {
        return false;
    }
    for i in 0..n {
        let a = loop_[i];
        let b = loop_[(i + 1) % n];
        for j in (i + 1)..n {
            // Skip the two segments adjacent to edge i (they share a vertex).
            // `j > i` already holds, so only the wrap-around adjacency
            // (j is the segment just before i) and the immediate successor
            // (j == i + 1) can touch edge i.
            if (j + 1) % n == i || (i + 1) % n == j {
                continue;
            }
            let c = loop_[j];
            let d = loop_[(j + 1) % n];
            if segments_intersect([a.x, a.y], [b.x, b.y], [c.x, c.y], [d.x, d.y]) {
                return true;
            }
        }
    }
    false
}

/// Best-effort downsampling of a polyline that might approximate a smooth
/// curve. Closed-loop aware (last == first is preserved). Returns the
/// original polyline unchanged when it doesn't look over-tessellated or
/// when simplification would drop it below `SIMPLIFIED_MIN_VERTICES`.
/// Only the preview quality levels call it (#16016).
///
/// See [`eligibility::smooth_curve_diagonal`] for the detection criteria.
/// `length_unit_scale` converts profile units to metres (the decoder's
/// `length_unit_scale()`); pass `1.0` for metre-authored / unit-less input.
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn simplify_smooth_curve_polyline(
    points: &[Point2<f64>],
    length_unit_scale: f64,
) -> Vec<Point2<f64>> {
    let raw_len = points.len();
    if raw_len < SMOOTH_CURVE_MIN_VERTICES {
        return points.to_vec();
    }

    // A closed polyline may or may not duplicate its first vertex at the
    // end. Strip the duplicate for the analysis and add it back at the
    // end if the input had it.
    let closed = raw_len >= 2
        && (points[0].x - points[raw_len - 1].x).abs() < tol::POINT_COINCIDENT_EPS
        && (points[0].y - points[raw_len - 1].y).abs() < tol::POINT_COINCIDENT_EPS;
    let core: &[Point2<f64>] = if closed {
        &points[..raw_len - 1]
    } else {
        points
    };
    let n = core.len();
    if n < SMOOTH_CURVE_MIN_VERTICES {
        return points.to_vec();
    }

    let Some(diag) = eligibility::smooth_curve_diagonal(core) else {
        return points.to_vec();
    };

    // Diagonal-relative epsilon, floored (tiny profiles) and capped at the
    // ABSOLUTE `RDP_EPSILON_MAX_M` budget in profile units, so a large
    // profile's chord error can't grow with its size (#1788). The cap is NOT
    // raised to the (unit-dependent) `RDP_EPSILON_MIN` floor — it is the
    // physical 10 mm bound and must win even where the floor exceeds it
    // (e.g. coarse length units); degenerate scales keep legacy behaviour.
    let eps_cap_units = if length_unit_scale.is_finite() && length_unit_scale > 0.0 {
        RDP_EPSILON_MAX_M / length_unit_scale
    } else {
        f64::INFINITY
    };
    let epsilon = (diag * RDP_EPSILON_RATIO).max(RDP_EPSILON_MIN).min(eps_cap_units);

    // Pin the seam at the first authored vertex, even for an implicitly
    // closed input. Strip that extra endpoint before testing the reduction.
    let mut working: Vec<Point2<f64>> = core.to_vec();
    working.push(core[0]); // pin the loop closed for RDP
    let simplified = rdp_simplify_open(&working, epsilon);

    // Drop the duplicated closing vertex from RDP's output before the
    // sufficiency check.
    let mut simplified_core = simplified;
    if simplified_core.len() >= 2 {
        let last = simplified_core.len() - 1;
        if (simplified_core[0].x - simplified_core[last].x).abs() < tol::POINT_COINCIDENT_EPS
            && (simplified_core[0].y - simplified_core[last].y).abs() < tol::POINT_COINCIDENT_EPS
        {
            simplified_core.pop();
        }
    }

    if simplified_core.len() < SIMPLIFIED_MIN_VERTICES || simplified_core.len() >= n {
        // Either too aggressive or no real reduction — keep the original
        // so we never make an opening worse than it already was.
        return points.to_vec();
    }

    // Backstop: a valid simplification of a simple polygon stays simple. The
    // thin-profile check prevents RDP from crossing a thin seam in
    // the common case, but pin placement and non-uniform sampling can still
    // produce a self-intersecting loop, so reject any result we can't confirm
    // is simple and keep the faithful original. Loops too large to scan within
    // the O(n²) budget are treated as unconfirmed (fail-safe) rather than
    // assumed clean — a simplification that still has >1024 vertices barely
    // beat the original, so falling back to it costs almost nothing.
    if simplified_core.len() > SELF_INTERSECT_SCAN_MAX_VERTICES
        || closed_loop_self_intersects(&simplified_core)
    {
        return points.to_vec();
    }

    if closed {
        let first = simplified_core[0];
        simplified_core.push(first);
    }
    simplified_core
}

#[cfg(test)]
#[path = "simplify_tests.rs"]
mod tests;
