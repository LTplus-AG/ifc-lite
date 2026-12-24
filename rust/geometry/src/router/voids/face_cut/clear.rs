// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Proof that an opening misses a body.
//!
//! A cut that finds no crossing has only looked at planes and outlines. Taking
//! that for a miss would leave a wall uncut without a word, so it is shown a
//! second way, from the corners and triangles the body came with. What the
//! cut takes for a contact has no part in it: an overlap of more than [`SLACK`] is no miss.

use super::{near, Budget, Refuse, Solid};
use crate::math::v3::{add, cross, dot, norm, scale, sub, V3};
use crate::mesh::Mesh;

/// Files write lengths to about this much.
const SLACK: f64 = 1.0e-6;

/// Whether `cutter` is shown to take nothing from `body`, a body of `mesh`.
/// `earlier` are cutters whose space is already empty. `false` says only that
/// no proof was found.
pub(super) fn proven(
    body: &Solid,
    cutter: &Solid,
    mesh: &Mesh,
    earlier: &[Solid],
    budget: &Budget,
) -> Result<bool, Refuse> {
    if apart(body, cutter, budget)? {
        return Ok(true);
    }
    for e in earlier {
        budget.spend(e.faces.len(), e.pts.len() + cutter.pts.len())?;
        // Within the planes of a solid that is itself within them.
        if e.faces.iter().all(|f| highest(f.n, e.pts.iter().chain(&cutter.pts)) <= f.d + SLACK) {
            return Ok(true);
        }
    }
    nothing_inside(body, cutter, mesh, budget)
}

/// How far the furthest of `pts` lies along `n`.
fn highest<'a>(n: V3, pts: impl IntoIterator<Item = &'a V3>) -> f64 {
    pts.into_iter().map(|&p| dot(n, p)).fold(f64::NEG_INFINITY, f64::max)
}

/// Whether an axis or the normal of a face has all of one solid on one side of
/// some plane and all of the other on the other side.
fn apart(body: &Solid, cutter: &Solid, budget: &Budget) -> Result<bool, Refuse> {
    let (a, b) = (&body.bounds, &cutter.bounds);
    if (0..3).any(|k| a.max[k] - b.min[k] <= SLACK || b.max[k] - a.min[k] <= SLACK) {
        return Ok(true);
    }
    let corners = &body.pts[..body.authored];
    budget.spend(cutter.faces.len() + body.faces.len(), corners.len() + cutter.pts.len())?;
    let split = |n: V3, own: &[V3], other: &[V3]| {
        highest(n, own) + highest(n.map(|x| -x), other) <= SLACK
    };
    Ok(cutter.faces.iter().any(|f| split(f.n, &cutter.pts, corners))
        || body.faces.iter().filter(|f| near(&f.bounds, b, 0.0)).any(|f| split(f.n, corners, &cutter.pts)))
}

/// Whether no triangle of the body comes into the space around `cutter`, and
/// the body is not all around that space either. The space reaches along every
/// face's normal as far as the furthest corner, so it holds all of the cutter,
/// and more than that when the cutter is not convex.
fn nothing_inside(body: &Solid, cutter: &Solid, mesh: &Mesh, budget: &Budget) -> Result<bool, Refuse> {
    budget.spend(cutter.faces.len(), cutter.pts.len())?;
    let space: Vec<(V3, f64)> = cutter.faces.iter().map(|f| (f.n, highest(f.n, &cutter.pts) - SLACK)).collect();
    let middle = scale(cutter.pts.iter().fold([0.0; 3], |sum, &p| add(sum, p)), 1.0 / cutter.pts.len() as f64);
    let mut angle = 0.0;
    for &t in &body.source {
        let corners: [V3; 3] = std::array::from_fn(|c| {
            let at = mesh.indices[t as usize * 3 + c] as usize * 3;
            std::array::from_fn(|k| f64::from(mesh.positions[at + k]))
        });
        if reaches_into(&corners, &space, budget)? {
            return Ok(false);
        }
        angle += solid_angle(corners.map(|p| sub(p, middle)));
    }
    // 4 pi from inside a closed body, nothing from outside.
    Ok(space.iter().all(|&(n, d)| dot(n, middle) < d) && angle.abs() < 1.0)
}

/// Whether anything of a triangle is left after cutting it off at each plane.
pub(super) fn reaches_into(corners: &[V3; 3], space: &[(V3, f64)], budget: &Budget) -> Result<bool, Refuse> {
    let mut left = corners.to_vec();
    for &(n, d) in space {
        // Every plane can add a corner.
        budget.spend(1, left.len())?;
        let mut kept = Vec::with_capacity(left.len() + 1);
        for (i, &a) in left.iter().enumerate() {
            let b = left[(i + 1) % left.len()];
            let (da, db) = (dot(n, a) - d, dot(n, b) - d);
            if da <= 0.0 {
                kept.push(a);
            }
            if (da <= 0.0) != (db <= 0.0) {
                kept.push(add(a, scale(sub(b, a), da / (da - db))));
            }
        }
        left = kept;
        if left.is_empty() {
            return Ok(false);
        }
    }
    Ok(true)
}

/// How much of the view from the origin a triangle fills, signed by its side.
fn solid_angle([a, b, c]: [V3; 3]) -> f64 {
    let [la, lb, lc] = [a, b, c].map(norm);
    let around = la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb;
    2.0 * dot(a, cross(b, c)).atan2(around)
}
