// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Guard flush-cap extension so moving a cap ring preserves cutter shape (#15465).

use super::exit_cap;
use crate::{Mesh, Point3};

// The tilted split-wall recesses need nearly axial sides (and near-axis bounds
// boxes) to count as straight. Compare squared projections with sin²(0.35°).
const SIN_TOL: f64 = 0.00610861439;

/// Exact bit-key for a finite `f32` with signed zero folded (`-0.0 == +0.0`),
/// avoiding `clippy::float_cmp` on exact corner equality checks.
#[inline]
fn f32_key(x: f32) -> u32 {
    (x + 0.0).to_bits()
}

/// Verify that `positions` and `tris` form a complete, closed 12-triangle
/// axis-aligned box matching `[min_key, max_key]`: every position sits on one
/// of the 8 AABB corners, every one of the 6 AABB faces has exactly 2 distinct
/// non-degenerate triangles sharing a diagonal and covering all 4 corners of
/// that face (either diagonal, separate vertex IDs allowed), and all 12
/// triangles share consistent winding across all 6 faces.
fn is_closed_aabb_mesh(
    positions: &[[f32; 3]],
    tris: &[[u32; 3]; 12],
    min_key: [u32; 3],
    max_key: [u32; 3],
) -> bool {
    let corner = |p: &[f32; 3]| -> Option<u8> {
        let mut code = 0u8;
        for k in 0..3 {
            let pk = f32_key(p[k]);
            if pk == max_key[k] {
                code |= 1 << k;
            } else if pk != min_key[k] {
                return None;
            }
        }
        Some(code)
    };
    if !positions.iter().all(|p| corner(p).is_some()) {
        return false;
    }

    let mut face_counts = [0u8; 6];
    let mut face_omitted = [0u8; 6];
    let mut winding: Option<bool> = None;
    for &[i, j, k] in tris {
        let (Some(ca), Some(cb), Some(cc)) = (
            positions.get(i as usize).and_then(&corner),
            positions.get(j as usize).and_then(&corner),
            positions.get(k as usize).and_then(&corner),
        ) else {
            return false;
        };
        if ca == cb || cb == cc || ca == cc {
            return false;
        }
        // Three distinct cube corners share a constant coordinate on at most
        // one axis, so each non-degenerate face triangle maps to a unique face.
        let Some((m, side)) = (0..3).find_map(|m| {
            let bit = 1u8 << m;
            if (ca | cb | cc) & bit == 0 {
                Some((m, 0usize))
            } else if (ca & cb & cc) & bit != 0 {
                Some((m, 1usize))
            } else {
                None
            }
        }) else {
            return false;
        };
        let (fu, fv) = ((m + 1) % 3, (m + 2) % 3);
        let q = |c: u8| ((c >> fu) & 1) | (((c >> fv) & 1) << 1);
        let (qa, qb, qc) = (q(ca), q(cb), q(cc));
        let mask = (1u8 << qa) | (1u8 << qb) | (1u8 << qc);
        let det = (((qb & 1) as i8) - ((qa & 1) as i8))
            * (((qc >> 1) as i8) - ((qa >> 1) as i8))
            - (((qb >> 1) as i8) - ((qa >> 1) as i8))
                * (((qc & 1) as i8) - ((qa & 1) as i8));
        let outward = if side == 1 { det > 0 } else { det < 0 };
        match winding {
            Some(expected) if outward != expected => return false,
            None => winding = Some(outward),
            _ => {}
        }
        let f = 2 * m + side;
        face_counts[f] += 1;
        face_omitted[f] |= 0b1111u8 ^ mask;
    }
    // Two non-degenerate triangles on a square share a diagonal and cover all
    // 4 corners iff they omit an opposite pair of corners (`0^3` or `1^2`).
    face_counts
        .into_iter()
        .zip(face_omitted)
        .all(|(c, omitted)| c == 2 && matches!(omitted, 0b0110 | 0b1001))
}

/// Fast path strictly for a proven closed single axis-aligned bounds box (such
/// as `flat_contact::with_bounds`'s `make_box_mesh(min, max)`) whose depth axis
/// `d` tilts by at most 0.35° from a world axis.
///
/// Each planar cap moves rigidly iff all 4 of its corners stay inside its
/// moving ring and none of the opposite cap's corners fall into that ring —
/// independent of diagonal triangulation, while excluding open shells,
/// duplicate/reversed faces, hollow tubes, sloped faces, wedges, detached
/// boxes, and unused-vertex extrema.
fn near_axis_aabb_caps(
    positions: &[[f32; 3]],
    tris: &[[u32; 3]],
    frame: &exit_cap::CutterFrame,
    ring: f64,
    caps: &exit_cap::ExitCaps,
) -> Option<(bool, bool)> {
    let d = frame.depth();
    let axis = d.iamax();
    let (u, v) = ((axis + 1) % 3, (axis + 2) % 3);
    if d[u] * d[u] + d[v] * d[v] > SIN_TOL * SIN_TOL {
        return None;
    }

    // Only twelve triangles can pass the box proof. Skip the bounds scan
    // for other cutters and let the general guard judge their faces.
    let tris: &[[u32; 3]; 12] = tris.try_into().ok()?;
    let mut bmin = [f32::INFINITY; 3];
    let mut bmax = [f32::NEG_INFINITY; 3];
    for p in positions {
        for k in 0..3 {
            bmin[k] = bmin[k].min(p[k]);
            bmax[k] = bmax[k].max(p[k]);
        }
    }
    if !(0..3).all(|k| bmin[k].is_finite() && bmax[k].is_finite() && bmin[k] < bmax[k]) {
        return None;
    }
    let min_key = bmin.map(f32_key);
    let max_key = bmax.map(f32_key);
    if !is_closed_aabb_mesh(positions, tris, min_key, max_key) {
        return None;
    }

    let (lo, hi) = frame.caps();
    let (back_edge, front_edge) = (lo + ring, hi - ring);
    let (lo_val, hi_val) = if d[axis] >= 0.0 {
        (bmin[axis], bmax[axis])
    } else {
        (bmax[axis], bmin[axis])
    };
    let face_corners = |val: f32| {
        let corner = |pu: f32, pv: f32| {
            let mut pt = [0.0; 3];
            pt[axis] = f64::from(val);
            pt[u] = f64::from(pu);
            pt[v] = f64::from(pv);
            Point3::from(pt)
        };
        [
            corner(bmin[u], bmin[v]),
            corner(bmin[u], bmax[v]),
            corner(bmax[u], bmin[v]),
            corner(bmax[u], bmax[v]),
        ]
    };
    let lo_corners = face_corners(lo_val);
    let hi_corners = face_corners(hi_val);
    let back = caps.min_moves()
        && lo_corners.iter().all(|p| p.coords.dot(&d) <= back_edge)
        && hi_corners.iter().all(|p| p.coords.dot(&d) > back_edge);
    let front = caps.max_moves()
        && hi_corners.iter().all(|p| p.coords.dot(&d) >= front_edge)
        && lo_corners.iter().all(|p| p.coords.dot(&d) < front_edge);
    Some((back, front))
}

/// Validate raw indexed mesh buffers: complete position/index triplets,
/// non-empty geometry, all finite coordinates, and all vertex indices in bounds.
pub(super) fn raw_mesh_valid(mesh: &Mesh) -> Option<(&[[f32; 3]], &[[u32; 3]])> {
    let (positions, pos_rem) = mesh.positions.as_chunks::<3>();
    let (tris, idx_rem) = mesh.indices.as_chunks::<3>();
    if !pos_rem.is_empty()
        || !idx_rem.is_empty()
        || positions.is_empty()
        || tris.is_empty()
        || !mesh.positions.iter().copied().all(f32::is_finite)
        || !mesh.indices.iter().all(|&i| (i as usize) < positions.len())
    {
        return None;
    }
    Some((positions, tris))
}

/// A cap can clear its host only if moving the selected ring preserves the
/// cutter's sides (#15465). Check both ends against the unmodified triangles.
/// A veto at one end need not prevent clearance at the other.
///
/// Takes finite positions and in-bounds triangles from the preflight in
/// `extend_opening_mesh_through_host`, after any membrane removal. Proven
/// closed single axis-aligned bounds boxes tilted by at most 0.35° from `d`
/// take [`near_axis_aabb_caps`] so their planar caps translate rigidly. Every
/// general mesh uses the strict rule: straight axial walls (including
/// mid-cutter rings after `remove_internal_membrane`) stay in-plane, while any
/// non-axial triangle split across the ring edge or carrying a vertex past
/// `flush` inside the ring vetoes that end — blocking hollow inner walls,
/// sloped faces, shallow wedge roofs, detached inclined caps, unused-vertex
/// blind floors, and steeper tilted caps (within `detect`'s ~10° cone).
pub(super) fn shape_preserving_caps(
    positions: &[[f32; 3]],
    tris: &[[u32; 3]],
    frame: &exit_cap::CutterFrame,
    ring: f64,
    caps: &exit_cap::ExitCaps,
) -> (bool, bool) {
    if tris.is_empty() {
        return (false, false);
    }
    let d = frame.depth();
    let (lo, hi) = frame.caps();
    // Share the 8-corner flush band with `exit_cap::detect`, so rotated or
    // translated cutters far from the origin use one contact tolerance.
    let flush = exit_cap::local::flush_band(frame);
    if !d.iter().copied().all(f64::is_finite)
        || !lo.is_finite()
        || !hi.is_finite()
        || !ring.is_finite()
        || !flush.is_finite()
    {
        return (false, false);
    }
    if let Some(decision) = near_axis_aabb_caps(positions, tris, frame, ring, caps) {
        return decision;
    }
    let mut back = caps.min_moves();
    let mut front = caps.max_moves();
    let (back_edge, front_edge) = (lo + ring, hi - ring);
    let point = |i: u32| Point3::from(positions[i as usize].map(f64::from));
    for &[i, j, k] in tris {
        let (a, b, c) = (point(i), point(j), point(k));
        let depths = [a, b, c].map(|p| p.coords.dot(&d));
        let [u, v, w] = depths;
        let min = u.min(v).min(w);
        let max = u.max(v).max(w);

        let inner_back = back && depths.into_iter().any(|s| s <= back_edge && s > lo + flush);
        let inner_front = front && depths.into_iter().any(|s| s >= front_edge && s < hi - flush);
        let split_back = back && min <= back_edge && max > back_edge;
        let split_front = front && max >= front_edge && min < front_edge;

        let check_back = inner_back || split_back;
        let check_front = inner_front || split_front;
        if check_back || check_front {
            let n = (b - a).cross(&(c - a));
            if n.dot(&d).powi(2) > SIN_TOL * SIN_TOL * n.norm_squared() {
                if check_back {
                    back = false;
                }
                if check_front {
                    front = false;
                }
            }
        }
        if !back && !front {
            break;
        }
    }
    (back, front)
}
