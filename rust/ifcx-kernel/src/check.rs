// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a boolean's result must be, whatever the kernel did.
//!
//! Bake takes a kernel's mesh as it is, so the kernel has to notice a bad one itself. That the
//! result is closed is exact. That its volume follows from the operands is a coarse test against
//! a solid lost or added as a whole: a hole that was not cut stays within its bounds. The volume
//! the operands share would not narrow them, since it comes from the same intersections and
//! always adds up. For those, the kernel's own report that they conform has to do.

use std::collections::HashMap;

use ifc_lite_geometry::kernel::arrangement::Tri;

/// The least distance, in kernel units, within which the kernel takes a face to lie in a plane:
/// 8 cells of its 2^-16 grid.
const LEAST_REACH: f64 = 8.0 / 65_536.0;
/// The same for a face far out, as a part of its largest coordinate: 2^-22.
const FAR_REACH: f64 = 1.0 / 4_194_304.0;

/// `union` covers the largest operand and is no more than all of them.
pub(crate) fn union(operands: &[Vec<Tri>], out: &[Tri]) -> Result<(), &'static str> {
    let operands = operands.iter().map(Vec::as_slice);
    let volumes = operands.clone().map(volume);
    let largest = volumes.clone().fold(0.0, f64::max);
    within(operands, out, largest, volumes.sum())
}

/// `first` minus `cutters` is no more than `first`, and lacks no more than all of `cutters`.
pub(crate) fn difference(
    first: &[Tri],
    cutters: &[Vec<Tri>],
    out: &[Tri],
) -> Result<(), &'static str> {
    let cutters = cutters.iter().map(Vec::as_slice);
    let whole = volume(first);
    let taken = cutters.clone().map(volume).sum::<f64>();
    let operands = std::iter::once(first).chain(cutters);
    within(operands, out, whole - taken, whole)
}

fn within<'a>(
    operands: impl Iterator<Item = &'a [Tri]> + Clone,
    out: &[Tri],
    least: f64,
    most: f64,
) -> Result<(), &'static str> {
    if !closed(out) {
        return Err("the result is not closed");
    }
    let extent = operands
        .clone()
        .flatten()
        .flatten()
        .flatten()
        .fold(0.0_f64, |m, v| m.max(v.abs()));
    // Twice: once for an operand's point, once for the face it is moved to.
    let reach = 2.0 * LEAST_REACH.max(3.0 * extent * FAR_REACH);
    let slack = reach * operands.map(area).sum::<f64>();
    let got = signed_volume(out);
    if got < least.max(0.0) - slack || got > most + slack {
        return Err("the result's volume does not follow from its operands");
    }
    Ok(())
}

/// Whether every edge runs as often one way as the other, by the exact places of its ends. An
/// edge where two parts of a solid touch runs twice each way.
fn closed(tris: &[Tri]) -> bool {
    type Point = [u64; 3];
    let mut edges: HashMap<(Point, Point), i64> = HashMap::new();
    for tri in tris {
        // `+ 0.0` writes -0 as 0, which is the same place.
        let corners = tri.map(|p| p.map(|v| (v + 0.0).to_bits()));
        for k in 0..3 {
            let (from, to) = (corners[k], corners[(k + 1) % 3]);
            if from < to {
                *edges.entry((from, to)).or_default() += 1;
            } else if to < from {
                *edges.entry((to, from)).or_default() -= 1;
            }
        }
    }
    edges.values().all(|&runs| runs == 0)
}

/// The volume a closed mesh encloses, whichever way it winds.
fn volume(tris: &[Tri]) -> f64 {
    signed_volume(tris).abs()
}

fn signed_volume(tris: &[Tri]) -> f64 {
    let Some(origin) = tris.first().map(|t| t[0]) else {
        return 0.0;
    };
    let six: f64 = tris
        .iter()
        .map(|t| t.map(|p| sub(p, origin)))
        .map(|[a, b, c]| dot(a, cross(b, c)))
        .sum();
    six / 6.0
}

fn area(tris: &[Tri]) -> f64 {
    tris.iter()
        .map(|[a, b, c]| norm(cross(sub(*b, *a), sub(*c, *a))) / 2.0)
        .sum()
}

fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn norm(a: [f64; 3]) -> f64 {
    dot(a, a).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;
    use ifc_lite_geometry::kernel::arrangement::{box_mesh, cube_mesh};

    #[test]
    fn a_missing_triangle_is_open() {
        let mut cube = cube_mesh(0.0, 1.0);
        assert!(closed(&cube));
        cube.pop();
        assert!(!closed(&cube));
        assert!(closed(&[]));
    }

    /// Two boxes without the faces they turn to each other: what one opening encloses, the other
    /// takes back, and the volume is right.
    #[test]
    fn openings_that_face_each_other_are_open() {
        let boxes = [
            box_mesh([0.0; 3], [1.0; 3]),
            box_mesh([0.0, 0.0, 1.125], [1.0, 1.0, 2.0]),
        ];
        let faces_the_other = |t: &Tri| t.iter().all(|p| p[2] == 1.0 || p[2] == 1.125);
        let mut out: Vec<Tri> = boxes.iter().flatten().copied().collect();
        assert_eq!(union(&boxes, &out), Ok(()));
        out.retain(|t| !faces_the_other(t));
        assert_eq!(out.len(), 20);
        assert_eq!(union(&boxes, &out), Err("the result is not closed"));
    }

    /// Two cubes that share one edge.
    #[test]
    fn parts_may_touch_along_an_edge() {
        let mut out = cube_mesh(0.0, 1.0);
        out.extend(box_mesh([1.0, 1.0, 0.0], [2.0, 2.0, 1.0]));
        assert!(closed(&out));
    }

    #[test]
    fn volumes_the_operands_rule_out_are_rejected() {
        let (big, small) = (cube_mesh(0.0, 2.0), cube_mesh(0.5, 1.0));
        let both = [big.clone(), small.clone()];
        assert!(union(&both, &big).is_ok());
        assert!(union(&both, &small).is_err());
        assert!(union(&both, &[]).is_err());
        assert!(union(&both, &cube_mesh(0.0, 3.0)).is_err());
        let [big, small] = both.map(|solid| [solid]);
        assert!(difference(&big[0], &small, &big[0]).is_ok());
        assert!(difference(&big[0], &small, &[]).is_err());
        assert!(difference(&small[0], &big, &[]).is_ok());
    }
}
