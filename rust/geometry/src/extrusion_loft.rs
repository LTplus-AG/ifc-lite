// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Lofted/tapered profile extrusion (`IfcExtrudedAreaSolidTapered`).
//!
//! Pairs start and end cross sections via arc-length resampling when authoring
//! tools emit mismatched loop lengths, triangulates each cap independently, and
//! stitches outward-wound side walls between paired rings.

use crate::error::{Error, Result};
use crate::extrusion::apply_transform;
use crate::extrusion_generic::{create_cap_mesh, outward_for_area2, ring_signed_area2, Ring};
use crate::math::tol;
use crate::mesh::Mesh;
use crate::profile::Profile2D;
use crate::twisted_quad::add_twisted_quad;
use nalgebra::{Matrix4, Point2, Point3, Vector3};

/// Extrude with a different cross section at the top (lofted/tapered extrusion).
///
/// Used for `IfcExtrudedAreaSolidTapered`. The two profiles must share topology
/// per the IFC WR2 constraint, which we trust to mean **same winding direction
/// and corresponding start vertex** — the side walls are stitched 1:1 by
/// vertex index, so reversed winding or rotated start indices would cross.
/// In practice authoring tools sometimes emit loops with different vertex
/// counts; we resample the shorter loop to the longer one's length (by arc
/// length) so a side wall can always be built. Holes are paired by index; any
/// pair where either side has fewer than 3 vertices is dropped from both caps
/// so the mesh stays manifold.
#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn extrude_profile_lofted(
    start: &Profile2D,
    end: &Profile2D,
    depth: f64,
    transform: Option<Matrix4<f64>>,
) -> Result<Mesh> {
    let points = [start, end].into_iter().flat_map(|p| p.outer.iter().chain(p.holes.iter().flatten()));
    crate::extrusion::validate_extrusion(depth, points)?;
    if start.outer.len() < 3 || end.outer.len() < 3 {
        return Err(Error::InvalidProfile(
            "Lofted extrusion requires both profiles to have ≥3 vertices".to_string(),
        ));
    }

    // Match outer-loop vertex counts so we can pair sides 1:1.
    let unparametrisable =
        || Error::InvalidProfile("Lofted loop perimeter is not finite".to_string());
    let (outer_start, outer_end) =
        match_loop_lengths(&start.outer, &end.outer).ok_or_else(unparametrisable)?;
    let n = outer_start.len();
    debug_assert_eq!(n, outer_end.len());

    // Pair holes by index, dropping any pair where either side has <3 verts
    // (e.g. one profile has an extra hole). The caps must reflect only the
    // holes we'll actually loft, otherwise the cap shows an opening with no
    // matching side wall and the mesh becomes non-manifold.
    let lofted_hole_pairs: Vec<(Vec<Point2<f64>>, Vec<Point2<f64>>)> = start
        .holes
        .iter()
        .zip(end.holes.iter())
        .filter(|(s, e)| s.len() >= 3 && e.len() >= 3)
        .map(|(s, e)| match_loop_lengths(s, e))
        .collect::<Option<_>>()
        .ok_or_else(unparametrisable)?;

    // Build filtered profiles so cap triangulation only sees the holes we loft.
    let mut start_profile = Profile2D::new(outer_start.clone());
    let mut end_profile = Profile2D::new(outer_end.clone());
    for (sh, eh) in &lofted_hole_pairs {
        start_profile.add_hole(sh.clone());
        end_profile.add_hole(eh.clone());
    }

    // Triangulate each cap independently (silhouettes differ).
    let start_tri = start_profile.triangulate()?;
    let end_tri = end_profile.triangulate()?;
    let cap_vertex_count = start_tri.points.len() + end_tri.points.len();
    let cap_index_count = start_tri.indices.len() + end_tri.indices.len();
    let side_vertex_count =
        n * 4 + lofted_hole_pairs.iter().map(|(s, _)| s.len() * 4).sum::<usize>();
    let mut mesh = Mesh::with_capacity(
        cap_vertex_count + side_vertex_count,
        cap_index_count + n * 6,
    );
    create_cap_mesh(&start_tri, 0.0, Vector3::new(0.0, 0.0, -1.0), &mut mesh);
    create_cap_mesh(&end_tri, depth, Vector3::new(0.0, 0.0, 1.0), &mut mesh);
    create_lofted_side_walls(&outer_start, &outer_end, depth, Ring::Outer, &mut mesh);
    for (sh, eh) in &lofted_hole_pairs {
        create_lofted_side_walls(sh, eh, depth, Ring::Hole, &mut mesh);
    }
    if let Some(mat) = transform {
        apply_transform(&mut mesh, &mat);
    }
    // Finite f64 loops can still leave the f32 mesh range (|x| > ~3.4e38) or
    // overflow a wall normal's cross product.
    if !mesh.positions.iter().chain(&mesh.normals).all(|v| v.is_finite()) {
        return Err(Error::InvalidProfile("Lofted extrusion is not finite in f32".to_string()));
    }
    Ok(mesh)
}

/// Owned copies of two loops at one vertex count, or `None` when EITHER loop
/// has a non-finite perimeter (#14048: checking only the resampled one let two
/// equal-length loops at ±5e307 through). The shorter loop is resampled by arc
/// length to the longer one's count, unless the longer loop is collapsed to a
/// point: it has no corners to keep, so it takes the shorter loop's count
/// instead (#14048: resampling a unit square up to five copies of its centre
/// cut its corners and lost a fifth of the base).
fn match_loop_lengths(
    a: &[Point2<f64>],
    b: &[Point2<f64>],
) -> Option<(Vec<Point2<f64>>, Vec<Point2<f64>>)> {
    let swap = a.len() < b.len();
    let (long, short) = if swap { (b, a) } else { (a, b) };
    let long_perimeter = perimeter(long)?;
    let (long, short) = if long.len() == short.len() {
        perimeter(short)?;
        (long.to_vec(), short.to_vec())
    } else if long_perimeter > 0.0 {
        (long.to_vec(), resample_by_arc_length(short, &arc_lengths(short)?, long.len()))
    } else {
        perimeter(short)?;
        (vec![long[0]; short.len()], short.to_vec())
    };
    Some(if swap { (short, long) } else { (long, short) })
}

/// [`resample_by_arc_length`] on its own, with an unparametrisable loop as no
/// points.
#[cfg(test)]
pub(crate) fn resample_loop(loop_pts: &[Point2<f64>], target: usize) -> Vec<Point2<f64>> {
    arc_lengths(loop_pts).map_or_else(Vec::new, |cum| resample_by_arc_length(loop_pts, &cum, target))
}

/// Length of a closed loop's edge from vertex `i` to the next.
fn edge_len(loop_pts: &[Point2<f64>], i: usize) -> f64 {
    let (p0, p1) = (&loop_pts[i], &loop_pts[(i + 1) % loop_pts.len()]);
    let (dx, dy) = (p1.x - p0.x, p1.y - p0.y);
    let d = (dx.powi(2) + dy.powi(2)).sqrt();
    if d.is_infinite() && dx.is_finite() && dy.is_finite() {
        // The squares overflowed (|d| above ~1e154): rescale first.
        let m = dx.abs().max(dy.abs());
        return m * ((dx / m).powi(2) + (dy / m).powi(2)).sqrt();
    }
    d
}

/// A closed loop's perimeter (the last [`arc_lengths`] entry, without the
/// allocation), or `None` when it is NaN or infinite.
fn perimeter(loop_pts: &[Point2<f64>]) -> Option<f64> {
    let total = (0..loop_pts.len()).fold(0.0, |t, i| t + edge_len(loop_pts, i));
    total.is_finite().then_some(total)
}

/// Cumulative arc length around a closed loop (`n + 1` entries from 0), or
/// `None` when its perimeter is NaN or infinite.
fn arc_lengths(loop_pts: &[Point2<f64>]) -> Option<Vec<f64>> {
    let n = loop_pts.len();
    let mut cum = Vec::with_capacity(n + 1);
    cum.push(0.0);
    for i in 0..n {
        cum.push(cum[i] + edge_len(loop_pts, i));
    }
    // NaN corner, or an extent past ~1e308: no arc length.
    cum.last().is_some_and(|t| t.is_finite()).then_some(cum)
}

/// Resample a closed polyline to `target` evenly-spaced points by arc length,
/// over its precomputed (finite) [`arc_lengths`].
fn resample_by_arc_length(loop_pts: &[Point2<f64>], cum: &[f64], target: usize) -> Vec<Point2<f64>> {
    let n = loop_pts.len();
    if n == 0 || target == 0 {
        return Vec::new();
    }
    let total = cum[n];
    // A zero-perimeter loop is one repeated point, and resampling must still
    // return exactly `target` points: the caller pairs the loops 1:1, and a
    // short copy dropped every side wall (or tripped its length assertion).
    if total <= 0.0 {
        return vec![loop_pts[0]; target];
    }
    let mut out = Vec::with_capacity(target);
    for k in 0..target {
        let s = (k as f64 / target as f64) * total;
        // Find segment such that cum[i] <= s < cum[i+1]
        let mut i = 0;
        while i + 1 < cum.len() && cum[i + 1] <= s {
            i += 1;
        }
        if i >= n {
            i = n - 1;
        }
        let seg_len = cum[i + 1] - cum[i];
        let t = if seg_len > 0.0 { (s - cum[i]) / seg_len } else { 0.0 };
        let p0 = &loop_pts[i];
        let p1 = &loop_pts[(i + 1) % n];
        out.push(Point2::new(
            p0.x + (p1.x - p0.x) * t,
            p0.y + (p1.y - p0.y) * t,
        ));
    }
    out
}

/// Side walls between two paired loops at z=0 and z=depth, wound outward from
/// the solid by the same rule as [`crate::extrusion_generic::create_side_walls`]:
/// `ring` says which side of the loop the solid is on, the bottom loop's winding
/// says which way the loop runs. A bottom loop collapsed to a point (or a
/// line) has no winding, so the top loop, which runs the same way (IFC WR2),
/// decides instead; the bottom rule read it as CCW and turned the walls of a
/// cavity opening upward from a bottom apex inside out (#14048).
fn create_lofted_side_walls(
    bottom: &[Point2<f64>],
    top: &[Point2<f64>],
    depth: f64,
    ring: Ring,
    mesh: &mut Mesh,
) {
    let n = bottom.len();
    if n < 2 || top.len() != n {
        return;
    }
    // The shared rule, on whichever loop has a winding: `edge_a × edge_b` and
    // the unmirrored quad face out of a CCW outer loop and a CW hole.
    let area2 = winding_area2(bottom).unwrap_or_else(|| ring_signed_area2(top));
    let outward_is_right_hand = outward_for_area2(area2, ring);
    let winding_sign = if outward_is_right_hand { 1.0 } else { -1.0 };
    for i in 0..n {
        let j = (i + 1) % n;
        let p0 = &bottom[i];
        let p1 = &bottom[j];
        let q0 = &top[i];
        let q1 = &top[j];
        let v0 = Point3::new(p0.x, p0.y, 0.0);
        let v1 = Point3::new(p1.x, p1.y, 0.0);
        let v2 = Point3::new(q1.x, q1.y, depth);
        let v3 = Point3::new(q0.x, q0.y, depth);
        // An edge that turns between the loops: a pinched one is planar.
        if add_twisted_quad(mesh, &[v0, v1, v2, v3], !outward_is_right_hand) {
            continue;
        }
        let edge_a = v1 - v0;
        let edge_b = v3 - v0;
        // A pinched bottom edge (`v0 == v1`) leaves only the `v1, v2, v3`
        // triangle, which takes the normal; a pinched top edge (`v2 == v3`)
        // leaves only `v0, v1, v2`. Each drops just its collapsed triangle:
        // skipping the whole quad cracked the wall, and keeping the collapsed
        // half emitted a zero-area triangle.
        let normal = match edge_a
            .cross(&edge_b)
            .try_normalize(tol::EDGE_CROSS_MIN_LEN)
            .or_else(|| (v2 - v1).cross(&(v3 - v1)).try_normalize(tol::EDGE_CROSS_MIN_LEN))
        {
            Some(n) => n * winding_sign,
            None => continue,
        };
        let idx = mesh.vertex_count() as u32;
        mesh.add_vertex(v0, normal);
        mesh.add_vertex(v1, normal);
        mesh.add_vertex(v2, normal);
        mesh.add_vertex(v3, normal);
        let (keep_first, keep_second) = (p0 != p1, q0 != q1);
        if outward_is_right_hand {
            if keep_first {
                mesh.add_triangle(idx, idx + 1, idx + 2);
            }
            if keep_second {
                mesh.add_triangle(idx, idx + 2, idx + 3);
            }
        } else {
            if keep_first {
                mesh.add_triangle(idx, idx + 2, idx + 1);
            }
            if keep_second {
                mesh.add_triangle(idx, idx + 3, idx + 2);
            }
        }
    }
}

/// A loop's twice-signed area when it is above the anchored shoelace's rounding
/// noise (about `n · ε · extent²`), so its sign is a real winding. A collapsed
/// or collinear loop's near-zero area has a sign of noise: `None`.
fn winding_area2(loop_pts: &[Point2<f64>]) -> Option<f64> {
    let (mut lo, mut hi) = (Point2::new(f64::INFINITY, f64::INFINITY), Point2::new(f64::NEG_INFINITY, f64::NEG_INFINITY));
    for p in loop_pts {
        (lo.x, lo.y, hi.x, hi.y) = (lo.x.min(p.x), lo.y.min(p.y), hi.x.max(p.x), hi.y.max(p.y));
    }
    let extent = (hi.x - lo.x).max(hi.y - lo.y);
    let noise = 4.0 * loop_pts.len() as f64 * f64::EPSILON * extent * extent;
    let area2 = ring_signed_area2(loop_pts);
    (area2.abs() > noise).then_some(area2)
}
