// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The winding a ray reads where it meets a shell in an edge, a corner or a
//! sliver: from the inside of a closed shell it leaves exactly once (#14136).

use super::*;

/// The faces of the cube from -1 to 1, outward, each split along either diagonal.
fn cube(other_diagonal: bool) -> Vec<[V3; 3]> {
    let mut out = Vec::new();
    for axis in 0..3 {
        for side in [-1.0, 1.0] {
            let corner = |u: f64, v: f64| -> V3 {
                let mut p = [0.0; 3];
                (p[axis], p[(axis + 1) % 3], p[(axis + 2) % 3]) = (side, u, v * side);
                p
            };
            let q = [corner(-1.0, -1.0), corner(1.0, -1.0), corner(1.0, 1.0), corner(-1.0, 1.0)];
            let s = usize::from(other_diagonal);
            out.push([q[s], q[s + 1], q[s + 2]]);
            out.push([q[s], q[s + 2], q[(s + 3) % 4]]);
        }
    }
    out
}

/// Crossings of the ray from the origin along `dir`, and the sum of their signs.
fn read(shell: &[[V3; 3]], dir: V3) -> (usize, i32) {
    let ray = ParityRay::new([0.0; 3], dir, 1e-9);
    let hits = || shell.iter().filter(|t| ray.crosses(t));
    (hits().count(), hits().map(|t| if ray.leaves_through(t) { 1 } else { -1 }).sum())
}

fn reversed(shell: &[[V3; 3]]) -> Vec<[V3; 3]> {
    shell.iter().map(|&[a, b, c]| [a, c, b]).collect()
}

/// Through a face, a face's diagonal, an edge and a corner of the cube, in
/// every direction.
fn directions() -> impl Iterator<Item = V3> {
    let steps = [-1.0, -0.5, 0.0, 0.5, 1.0];
    let all = steps.into_iter().flat_map(move |x| steps.into_iter().flat_map(move |y| steps.map(move |z| [x, y, z])));
    all.filter(|d| *d != [0.0; 3])
}

#[test]
fn a_ray_through_an_edge_or_a_corner_leaves_once() {
    for shell in [cube(false), cube(true)] {
        for dir in directions() {
            assert_eq!(read(&shell, dir), (1, 1), "outward, along {dir:?}");
            assert_eq!(read(&reversed(&shell), dir), (1, -1), "inward, along {dir:?}");
        }
    }
}

/// A corner of the top face moved off its place by next to nothing leaves two
/// slivers, one of them exactly flat, where the ray passes.
#[test]
fn a_ray_through_a_sliver_leaves_once() {
    let [a, b, c, d]: [V3; 4] = [[-1.0, -1.0, 1.0], [1.0, -1.0, 1.0], [1.0, 1.0, 1.0], [-1.0, 1.0, 1.0]];
    let walls: Vec<_> = cube(false).into_iter().filter(|t| t.iter().any(|p| p[2] != 1.0)).collect();
    // The smallest step a stored coordinate can have. Far below it, at 1e-300, the products of the
    // exact side test underflow, but no mesh can hold such a value.
    let least = f64::from(f32::from_bits(1));
    for off in [0.0, least, 1.0e-17, 1.0e-12, 1.0e-7] {
        // On the diagonal from `a` to `c`, or just beside it.
        for m in [[off, -off, 1.0], [-off, off, 1.0], [0.0, 0.0, 1.0 + off], [0.0, 0.0, 1.0 - off]] {
            let mut shell = walls.clone();
            shell.extend([[a, b, m], [b, c, m], [a, m, c], [a, c, d]]);
            for dir in directions() {
                let (hits, winding) = read(&shell, dir);
                assert_eq!((hits % 2, winding), (1, 1), "{hits} hits, m = {m:?}, along {dir:?}");
                assert_eq!(read(&reversed(&shell), dir), (hits, -1), "inward, m = {m:?}, along {dir:?}");
            }
        }
    }
}

#[test]
fn a_triangle_without_an_area_is_not_crossed() {
    let mut shell = cube(false);
    let [o, x]: [V3; 2] = [[-1.0, 0.0, 0.5], [1.0, 0.0, 0.5]];
    shell.extend([[o, x, o], [o, o, x], [x, x, x], [o, [0.0, 0.0, 0.5], x]]);
    for dir in directions() {
        assert_eq!(read(&shell, dir), (1, 1), "along {dir:?}");
    }
}
