// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What a boolean's operands say about its result.
//!
//! Bake takes a kernel's mesh as it is, so the kernel has to notice a bad one itself. These tests
//! allow for the distance the kernel may move a point and never for more, so they pass every
//! result that is right and miss an error thinner than that.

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

/// `first` minus `cutter` is no more than `first`, and lacks no more than `cutter`.
pub(crate) fn difference(first: &[Tri], cutter: &[Tri], out: &[Tri]) -> Result<(), &'static str> {
    let whole = volume(first);
    within(
        [first, cutter].into_iter(),
        out,
        whole - volume(cutter),
        whole,
    )
}

fn within<'a>(
    operands: impl Iterator<Item = &'a [Tri]> + Clone,
    out: &[Tri],
    least: f64,
    most: f64,
) -> Result<(), &'static str> {
    let extent = operands
        .clone()
        .flatten()
        .flatten()
        .flatten()
        .fold(0.0_f64, |m, v| m.max(v.abs()));
    // Twice: once for an operand's point, once for the face it is moved to.
    let reach = 2.0 * LEAST_REACH.max(3.0 * extent * FAR_REACH);
    if open(out, reach) {
        return Err("the result is not closed");
    }
    let slack = reach * operands.map(area).sum::<f64>();
    let got = signed_volume(out);
    if got < least.max(0.0) - slack || got > most + slack {
        return Err("the result's volume does not follow from its operands");
    }
    Ok(())
}

/// Whether the edges without a partner enclose an area. A point one triangle has on the edge of
/// the next leaves such edges too, but they run along each other and enclose none.
fn open(tris: &[Tri], reach: f64) -> bool {
    type Point = [u64; 3];
    let mut edges: HashMap<(Point, Point), i64> = HashMap::new();
    let mut order = Vec::new();
    for tri in tris {
        for k in 0..3 {
            let [a, b] = [tri[k], tri[(k + 1) % 3]];
            let [ka, kb] = [a, b].map(|p| p.map(|v| (v + 0.0).to_bits()));
            if ka == kb {
                continue;
            }
            let (key, step) = if ka < kb {
                ((ka, kb), 1)
            } else {
                ((kb, ka), -1)
            };
            *edges.entry(key).or_insert_with(|| {
                order.push((key, if step > 0 { [a, b] } else { [b, a] }));
                0
            }) += step;
        }
    }
    let Some(origin) = tris.first().map(|t| t[0]) else {
        return false;
    };
    // In the triangles' order, so that every target adds up the same.
    let (mut enclosed, mut length) = ([0.0; 3], 0.0);
    for (key, [a, b]) in &order {
        let times = edges[key] as f64;
        if times != 0.0 {
            let turn = cross(sub(*a, origin), sub(*b, origin));
            for (sum, v) in enclosed.iter_mut().zip(turn) {
                *sum += times * v / 2.0;
            }
            length += times.abs() * norm(sub(*b, *a));
        }
    }
    norm(enclosed) > reach * length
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
    use ifc_lite_geometry::kernel::arrangement::cube_mesh;

    #[test]
    fn a_missing_triangle_is_open() {
        let mut cube = cube_mesh(0.0, 1.0);
        assert!(!open(&cube, 1e-6));
        cube.pop();
        assert!(open(&cube, 1e-6));
        assert!(!open(&[], 1e-6));
    }

    /// One triangle of the cube split at the middle of an edge its neighbour keeps whole.
    #[test]
    fn a_point_on_the_next_triangles_edge_is_not_open() {
        let mut cube = cube_mesh(0.0, 1.0);
        let [a, b, c] = cube.pop().expect("a cube has triangles");
        let middle = [0, 1, 2].map(|k| (a[k] + b[k]) / 2.0);
        cube.extend([[a, middle, c], [middle, b, c]]);
        assert!(!open(&cube, 1e-6));
    }

    #[test]
    fn volumes_the_operands_rule_out_are_rejected() {
        let (big, small) = (cube_mesh(0.0, 2.0), cube_mesh(0.5, 1.0));
        let both = [big.clone(), small.clone()];
        assert!(union(&both, &big).is_ok());
        assert!(union(&both, &small).is_err());
        assert!(union(&both, &[]).is_err());
        assert!(union(&both, &cube_mesh(0.0, 3.0)).is_err());
        assert!(difference(&big, &small, &big).is_ok());
        assert!(difference(&big, &small, &[]).is_err());
        assert!(difference(&small, &big, &[]).is_ok());
    }
}
