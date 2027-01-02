// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether the operands alone prove that a step leaves nothing (#14799).
//!
//! The kernel cannot say: it moves close faces onto each other and takes faces
//! within a tolerance for one, so a thin rest comes out as empty as no rest.
//! These tests read the operands as they were given, without a tolerance. They
//! miss many empty results (two solids that interlock, a solid inside one that
//! is not star-shaped around it); those stay on record as before.

use super::HalfSpacePlan;
use crate::diagnostics::BoolOp;
use crate::kernel::{predicates::orient3d_explicit, Sign};
use crate::math::v3::{self, cross, dot, sub};
use crate::mesh_check::directed_closed_exact;
use crate::Mesh;

/// Most indices an operand may have. Asked before anything is copied or paired.
/// Fixed counts, so every target stops alike.
const MAX_INDICES: usize = 1 << 20;

/// Most corners one test reads.
const MAX_CORNERS: usize = 1 << 24;

type Corner = v3::V3;

/// True only when `first` `op` `second` is empty as the operands were given.
/// `exact`: per-axis bitmask (`1 << k`), set only when neither operand rounded
/// on that axis when narrowed to `f32`, so touching `f32` endpoints are true
/// contact.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn leaves_nothing(first: &Mesh, second: &Mesh, op: BoolOp, exact: u8) -> bool {
    let intersect = match op {
        BoolOp::Intersection => true,
        BoolOp::Difference => {
            // `lies_inside` reads every corner once per face. Too long is known here.
            if (second.indices.len() / 3).saturating_mul(first.indices.len()) > MAX_CORNERS {
                return false;
            }
            false
        }
        BoolOp::Union | BoolOp::Unknown => return false,
    };
    if !closed(first) || !closed(second) {
        return false;
    }
    let (a, b) = (corners(first), corners(second));
    if intersect { apart(&a, &b, exact) } else { lies_inside(&a, &b) }
}

/// True only when `plane` takes all of `host` as both were given. A distance
/// counts with the most that rounding can have changed it, which is a lot when
/// the plane's point lies far away. A corner in the plane is no proof.
pub(crate) fn plane_takes_all(plane: HalfSpacePlan, host: &Mesh) -> bool {
    let (point, normal, agreement) = plane.components();
    let kept = if agreement { normal } else { -normal };
    closed(host) && corners(host).iter().all(|p| {
        let (mut height, mut reach) = (0.0, 0.0);
        for k in 0..3 {
            height += (p[k] - point[k]) * kept[k];
            reach += (p[k].abs() + point[k].abs()) * kept[k].abs();
        }
        // Both normalizations, the subtraction, the product and the sums stay
        // under 16 steps of the largest term.
        height + 16.0 * f64::EPSILON * reach < 0.0
    })
}

/// Closed bit for bit, with every corner present and finite. What an open mesh
/// lacks could lie anywhere.
fn closed(mesh: &Mesh) -> bool {
    mesh.indices.len() <= MAX_INDICES && directed_closed_exact(mesh)
}

/// The lower and upper corner of the box around a [`closed`] mesh.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn closed_box(mesh: &Mesh) -> Option<[Corner; 2]> {
    if !closed(mesh) {
        return None;
    }
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for &i in &mesh.indices {
        let at = i as usize * 3;
        let p = &mesh.positions[at..at + 3];
        for k in 0..3 {
            let v = f64::from(p[k]);
            low[k] = low[k].min(v);
            high[k] = high[k].max(v);
        }
    }
    Some([low, high])
}

/// The corners of the triangles, three each, of a [`closed`] mesh.
fn corners(mesh: &Mesh) -> Vec<Corner> {
    let corner = |&i: &u32| {
        let at = i as usize * 3;
        [mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]].map(f64::from)
    };
    mesh.indices.iter().map(corner).collect()
}

/// Whether a plane separates `a` from `b`: one across an axis (touching counts
/// only when `exact` on that axis, since `f32` rounding can pull an overlapping
/// face onto the other's plane), or one parallel to a face with a gap wider than
/// rounding.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn apart(a: &[Corner], b: &[Corner], exact: u8) -> bool {
    let span = |solid: &[Corner], k: usize| {
        solid.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), p| (lo.min(p[k]), hi.max(p[k])))
    };
    let mut size = 0.0_f64;
    for k in 0..3 {
        let ((a_lo, a_hi), (b_lo, b_hi)) = (span(a, k), span(b, k));
        if a_hi < b_lo || b_hi < a_lo || ((exact & (1 << k)) != 0 && (a_hi == b_lo || b_hi == a_lo)) {
            return true;
        }
        size = [a_lo, a_hi, b_lo, b_hi].iter().fold(size, |size, c| size.max(c.abs()));
    }
    let unit_slack = if exact == crate::scalar::EXACT_ALL { 4e-15 } else { 2.0 * f64::from(f32::EPSILON) };
    let mut read = 0;
    for (own, other) in [(a, b), (b, a)] {
        for face in own.chunks_exact(3) {
            let normal = cross(sub(face[1], face[0]), sub(face[2], face[0]));
            // Above the rounding of two heights.
            let slack = (normal[0].abs() + normal[1].abs() + normal[2].abs()) * size * unit_slack;
            for side in [1.0, -1.0] {
                let height = |p: &Corner| side * dot(*p, normal);
                // `own` reaches the face itself, so a corner of `other` below it
                // settles this side.
                let floor = height(&face[0]);
                let mut low = f64::INFINITY;
                for p in other {
                    if read == MAX_CORNERS {
                        return false;
                    }
                    read += 1;
                    low = low.min(height(p));
                    if low <= floor {
                        break;
                    }
                }
                if low <= floor {
                    continue;
                }
                if own.len() > MAX_CORNERS - read {
                    return false;
                }
                read += own.len();
                if low - own.iter().fold(floor, |high, p| high.max(height(p))) > slack {
                    return true;
                }
            }
        }
    }
    false
}

/// Whether every corner of `solid` lies on the inner side of every face of
/// `hull`, or on it, and `hull` goes around once. The points on the inner side of
/// every face form a convex region that no face enters, so the whole of `solid`
/// is in it, and what holds for one point of it holds for all.
fn lies_inside(solid: &[Corner], hull: &[Corner]) -> bool {
    let mut inner = Sign::Zero;
    for face in hull.chunks_exact(3) {
        for &p in solid {
            let side = orient3d_explicit(face[0], face[1], face[2], p);
            if side == Sign::Zero {
                continue;
            }
            if inner != Sign::Zero && side != inner {
                return false;
            }
            inner = side;
        }
    }
    inner != Sign::Zero && goes_around_once(solid, hull, inner)
}

/// Whether a ray from inside `solid` leaves `hull` through exactly one face. Two
/// shells around each other turn the same way too, but between them they
/// enclose nothing. `inner`: the side of every face that `solid` is on.
fn goes_around_once(solid: &[Corner], hull: &[Corner], inner: Sign) -> bool {
    let mut from = [0.0; 3];
    for k in 0..3 {
        from[k] = solid.iter().map(|p| p[k]).sum::<f64>() / solid.len() as f64;
    }
    // Clear of every face, whatever the rounding of the mean.
    if hull.chunks_exact(3).any(|face| orient3d_explicit(face[0], face[1], face[2], from) != inner) {
        return false;
    }
    // Through a point off the middle of the first face; the second one is for a
    // ray that meets an edge.
    [[0.5, 0.3, 0.2], [0.17, 0.44, 0.39]].into_iter()
        .find_map(|weights: [f64; 3]| {
            let mut to = [0.0; 3];
            for k in 0..3 {
                to[k] = (0..3).map(|i| weights[i] * hull[i][k]).sum();
            }
            faces_ahead(from, to, hull)
        }) == Some(1)
}

/// How many faces the ray from `from` through `to`, a point of the first face,
/// passes. Every face shows `from` the same side, so one behind it turns the other
/// way around the line. `None` when the line meets an edge.
fn faces_ahead(from: Corner, to: Corner, hull: &[Corner]) -> Option<usize> {
    let turns = |face: &[Corner]| [(0, 1), (1, 2), (2, 0)].map(|(i, j)| orient3d_explicit(from, to, face[i], face[j]));
    let ahead = turns(&hull[..3])[0];
    let mut count = 0;
    for (n, face) in hull.chunks_exact(3).enumerate() {
        let turns = turns(face);
        if turns.contains(&Sign::Positive) && turns.contains(&Sign::Negative) {
            if n == 0 {
                return None;
            }
            continue;
        }
        if turns.contains(&Sign::Zero) {
            return None;
        }
        count += usize::from(turns[0] == ahead);
    }
    Some(count)
}
