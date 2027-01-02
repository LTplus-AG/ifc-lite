// SPDX-License-Identifier: MPL-2.0
//! Whether the triangles that a repair drew anew keep clear of every other one (#14983).

use super::area::corners;
use super::shell_contact::{boxes_overlap, tri_bounds, triangles_touch_or_intersect};
use crate::float_order::sort_pairs_nan_last;
use crate::kernel::predicates::orient3d_explicit;
use crate::kernel::Sign;
use crate::math::geom2d::orientation;
use crate::math::tol;
use crate::math::v3::{add, dist, dot, norm, scale, sub, tri_normal, V3};
use crate::Mesh;

pub(super) type Triangle = [V3; 3];

/// A triangle with the lowest and the highest corner of a box around it.
type Placed = (Triangle, V3, V3);

/// Most pairs with a new triangle that are looked at; the answer above it is no. The
/// solids in the files of #14983 have at most about 900,000, at the finest level.
const MAX_PAIRS: usize = 1_000_000;

/// Whether the triangles marked in `new` keep clear of every other one. Of two different
/// faces, a corner that only one has is `distance` off the other, and a side on the outline
/// of one, or inside a round one, is `distance` off such a side of the other. Excepted are
/// sides that both faces have, and two sides with a common corner. And nothing touches or
/// crosses besides what is shared.
///
/// Of sides a hair more is asked, [`tol::SIDES_APART_REL`], so that no rounding passes them.
/// How a plane face is split into triangles does not count. Two faces that leave a common
/// corner at a very flat angle pass.
///
/// `new`, `faces` and `round` have one entry for each triangle, and `distance` is in the unit of
/// the mesh. The triangles of a face come one after another: one that does not is taken
/// for another face, and less is excepted.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn keep_apart(mesh: &Mesh, new: &[bool], faces: &[u32], round: &[bool], distance: f64) -> bool {
    keep_apart_up_to(MAX_PAIRS, mesh, new, faces, round, distance)
}

fn keep_apart_up_to(most: usize, mesh: &Mesh, new: &[bool], faces: &[u32], round: &[bool], distance: f64) -> bool {
    let (triangles, rest) = mesh.indices.as_chunks::<3>();
    let complete = rest.is_empty() && [new.len(), faces.len(), round.len()] == [triangles.len(); 3];
    if !complete || !distance.is_finite() || distance < 0.0 {
        return false;
    }
    // A number that is none would be near nothing.
    let at = |t: &[u32; 3]| corners(mesh, t).filter(|t| t.iter().flatten().all(|c| c.is_finite()));
    let (mut all, mut low, mut high, mut sum) = (Vec::with_capacity(new.len()), [f64::MAX; 3], [f64::MIN; 3], [0.0; 3]);
    for t in triangles {
        let Some(t) = at(t) else { return false };
        // With that much room on one side of each, all that are near enough overlap.
        let (lo, hi) = tri_bounds(&t);
        let hi = hi.map(|c| c + distance);
        for k in 0..3 {
            (low[k], high[k]) = (low[k].min(lo[k]), high[k].max(hi[k]));
            sum[k] += hi[k] - lo[k];
        }
        all.push((t, lo, hi));
    }
    // Sorted along an axis, only triangles that overlap in it come to be compared. The
    // fewest do where they are shortest against the whole. That is seldom its longest
    // side: the strips of a round bar run all along it.
    let share = |k: usize| sum[k] / (high[k] - low[k]);
    let axis = (1..3).fold(0, |axis, k| if share(k) < share(axis) { k } else { axis });
    let mut order: Vec<(f64, f64)> = all.iter().enumerate().map(|(i, t)| (t.1[axis], i as f64)).collect();
    sort_pairs_nan_last(&mut order);
    // An old triangle is compared with the new ones alone, and passes the others over.
    let fresh: Vec<(f64, f64)> = order.iter().copied().filter(|&(_, i)| new[i as usize]).collect();
    // The triangles of a face, around one of them.
    let around = |i: usize| {
        let other = |&face: &u32| face != faces[i];
        let from = faces[..i].iter().rposition(other).map_or(0, |k| k + 1);
        &all[from..faces[i..].iter().position(other).map_or(all.len(), |k| i + k)]
    };
    let (mut pairs, mut passed) = (0, 0);
    for (k, &(_, i)) in order.iter().enumerate() {
        let i = i as usize;
        passed += usize::from(new[i]);
        let (a, a_low, a_high) = &all[i];
        for &(from, j) in if new[i] { &order[k + 1..] } else { &fresh[passed..] } {
            if from > a_high[axis] {
                break;
            }
            pairs += 1;
            if pairs > most {
                return false;
            }
            let j = j as usize;
            let (b, b_low, b_high) = &all[j];
            if !boxes_overlap(a_low, a_high, b_low, b_high) {
                continue;
            }
            if meet(a, b) || faces[i] != faces[j] && !clear((a, around(i), round[i]), (b, around(j), round[j]), distance) {
                return false;
            }
        }
    }
    true
}

/// Whether two triangles have a point in common besides a corner or an edge of both.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn meet(a: &Triangle, b: &Triangle) -> bool {
    let (one, other) = (own(a, b), own(b, a));
    let ((k, n), (l, m)) = (&one, &other);
    match (*n, *m) {
        (3, 3) | (2, 2) => cross(a, b, &one, &other),
        // In two planes they have the edge alone. In one they lie on its two sides, or
        // one on the other. A view along an axis tells which, unless it is along that
        // plane too: then all is on one line, and no corner is beside the edge.
        (1, 1) => {
            let ([p, s, t], q) = (k.map(|k| a[k]), b[l[0]]);
            let side = |c: [f64; 3], u: usize, v: usize| orientation([s[u], s[v]], [t[u], t[v]], [c[u], c[v]]);
            orient3d_explicit(s, t, p, q) == Sign::Zero
                && [(0, 1), (1, 2), (2, 0)].iter().all(|&(u, v)| side(p, u, v) * side(q, u, v) >= 0)
        }
        _ => true,
    }
}

/// Whether two triangles that share one corner or none, as [`own`] says, touch besides it.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cross(a: &Triangle, b: &Triangle, (k, n): &([usize; 3], usize), (l, m): &([usize; 3], usize)) -> bool {
    match (*n, *m) {
        (3, 3) => triangles_touch_or_intersect(a, b),
        // From the shared corner both run on to their far sides. If they have more in
        // common, the far side that comes first lies in the other triangle.
        (2, 2) => triangles_touch_or_intersect(&far_side(a, k), b) || triangles_touch_or_intersect(&far_side(b, l), a),
        _ => false,
    }
}

/// Which corners `a` has, those first that `b` has not, and how many these are.
pub(super) fn own(a: &Triangle, b: &Triangle) -> ([usize; 3], usize) {
    let (mut order, mut n, mut end) = ([0; 3], 0, 3);
    for (k, c) in a.iter().enumerate() {
        if b.contains(c) {
            end -= 1;
            order[end] = k;
        } else {
            order[n] = k;
            n += 1;
        }
    }
    (order, n)
}

/// The side between the first two corners in `order`, as a triangle without area.
pub(super) fn far_side(t: &Triangle, order: &[usize; 3]) -> Triangle {
    [t[order[0]], t[order[1]], t[order[1]]]
}

/// Whether two triangles that do not meet are `distance` apart as far as [`keep_apart`]
/// asks. Each comes with the triangles of its face, and with whether that is round.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn clear((a, of_a, round_a): (&Triangle, &[Placed], bool), (b, of_b, round_b): (&Triangle, &[Placed], bool), distance: f64) -> bool {
    let corners = |t: &Triangle, other: &Triangle, face: &[Placed]| t.iter().all(|p| off(*p, other) >= distance || uses(face, p, p) > 0);
    corners(a, b, of_b)
        && corners(b, a, of_a)
        && (0..9).all(|k| {
            let ([p, q], [r, s]) = ([a[k % 3], a[(k + 1) % 3]], [b[k / 3], b[(k / 3 + 1) % 3]]);
            [r, s].contains(&p)
                || [r, s].contains(&q)
                || between([p, q], [r, s]) >= distance * (1.0 + tol::SIDES_APART_REL)
                || uses(of_b, &p, &q) + uses(of_a, &r, &s) > 0
                || !round_a && uses(of_a, &p, &q) > 1
                || !round_b && uses(of_b, &r, &s) > 1
        })
}

/// How many triangles of a face have the side from `p` to `q`, or the corner if they are
/// one. On the outline of the face a side has one of them, and inside it two.
fn uses(face: &[Placed], p: &V3, q: &V3) -> usize {
    face.iter().filter(|(t, ..)| t.contains(p) && t.contains(q)).count()
}

/// How near two sides come. Where they run nearly along each other the place on the first
/// may be a little off. So the second is found from it, and every end is measured too.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn between([p, q]: [V3; 2], [r, s]: [V3; 2]) -> f64 {
    let (u, v, w) = (sub(q, p), sub(s, r), sub(p, r));
    let (uu, uv, vv, uw, vw) = (dot(u, u), dot(u, v), dot(v, v), dot(u, w), dot(v, w));
    let det = uu * vv - uv * uv;
    let at = add(p, scale(u, if det > 0.0 { ((uv * vw - vv * uw) / det).clamp(0.0, 1.0) } else { 0.0 }));
    let places = [(at, r, s), (p, r, s), (q, r, s), (r, p, q), (s, p, q)];
    places.iter().fold(f64::INFINITY, |least, &(c, from, to)| least.min(dist(c, on_side(c, from, to))))
}

/// How far a point is off a triangle. The normal of a needle 10 m long and a thousandth
/// of a millimetre high is still right, and so is the height above it. Where in the needle
/// the nearest point lies would not be: weights from dot products put it centimetres away.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn off(p: V3, &[a, b, c]: &Triangle) -> f64 {
    let normal = tri_normal(a, b, c);
    let (mut least, mut above) = (f64::INFINITY, true);
    for (from, to) in [(a, b), (b, c), (c, a)] {
        least = least.min(dist(p, on_side(p, from, to)));
        above &= dot(tri_normal(from, to, p), normal) > 0.0;
    }
    if above { least.min((dot(sub(p, a), normal) / norm(normal)).abs()) } else { least }
}

/// The point of a side that is nearest to `p`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn on_side(p: V3, from: V3, to: V3) -> V3 {
    let along = sub(to, from);
    let length = dot(along, along);
    add(from, scale(along, if length > 0.0 { (dot(sub(p, from), along) / length).clamp(0.0, 1.0) } else { 0.0 }))
}

#[cfg(test)]
#[path = "apart_tests.rs"]
mod tests;
