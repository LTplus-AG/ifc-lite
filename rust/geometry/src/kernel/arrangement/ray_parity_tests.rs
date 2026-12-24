// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The segment-triangle test of a union's free way out (#14476).

use super::super::Tri;
use super::exact_seg_touches_tri;

/// #14476: a segment that only touches a triangle meets it.
#[test]
fn a_segment_that_only_touches_a_triangle_meets_it() {
    let t: Tri = [[0., 0., 0.], [4., 0., 0.], [0., 4., 0.]];
    let flipped = [t[0], t[2], t[1]];
    let views: [fn([f64; 3]) -> [f64; 3]; 4] =
        [|p| p, |[x, y, z]| [y, z, x], |[x, y, z]| [z, x, y], |[x, y, z]| [x, y, z + x + 2. * y]];
    for (what, q1, q2, meets) in [
        ("through the inside", [1., 1., -1.], [1., 1., 1.], true),
        ("ends on the inside", [1., 1., 1.], [1., 1., 0.], true),
        ("starts on the inside", [1., 1., 0.], [1., 1., 1.], true),
        ("through an edge", [2., 0., -1.], [2., 0., 1.], true),
        ("ends on an edge", [2., -1., 1.], [2., 0., 0.], true),
        ("through a corner", [4., 0., -1.], [4., 0., 1.], true),
        ("along an edge", [1., 0., 0.], [3., 0., 0.], true),
        ("along the extended edge up to the corner", [-2., 0., 0.], [0., 0., 0.], true),
        ("in the plane, across", [1., -1., 0.], [1., 1., 0.], true),
        ("stops short", [1., 1., 2.], [1., 1., 1e-12], false),
        ("past the long side", [3., 3., -1.], [3., 3., 1.], false),
        ("starts in the plane beside it", [3., 3., 0.], [3., 3., 1.], false),
        ("in the plane, elsewhere", [5., 5., 0.], [6., 5., 0.], false),
        ("in the plane, boxes overlap, beside it", [3., 3., 0.], [3.5, 3., 0.], false),
        ("in the plane, beside it, its line crosses it", [3., 3., 0.], [2.5, 2.5, 0.], false),
        ("in the plane, up to the long side", [3., 3., 0.], [2., 2., 0.], true),
        ("in the plane, wholly inside", [1., 1., 0.], [1.5, 1., 0.], true),
        ("in the plane, past a corner", [3.5, -1., 0.], [5., 1., 0.], false),
        ("a point inside", [1., 1., 0.], [1., 1., 0.], true),
        ("a point beside it", [3., 3., 0.], [3., 3., 0.], false),
    ] {
        for (tri, a, b) in [(t, q1, q2), (t, q2, q1), (flipped, q1, q2)] {
            // Lying flat, standing in two planes, and on a slope.
            for view in views {
                let got = exact_seg_touches_tri(view(a), view(b), &tri.map(view));
                assert_eq!(got, meets, "{what}: {:?}", tri.map(view));
            }
        }
    }
}

/// #14476: a triangle without area is met where it lies and nowhere else.
#[test]
fn a_segment_meets_a_triangle_without_area_only_where_it_lies() {
    let line: Tri = [[0., 0., 0.], [4., 4., 4.], [2., 2., 2.]];
    let long: Tri = [[0., 0., 0.], [40., 40., 40.], [20., 20., 20.]];
    let point: Tri = [[2., 2., 2.]; 3];
    for (what, t, q1, q2, meets) in [
        ("across the line", line, [1., 0., 0.], [1., 2., 2.], true),
        ("along the line", line, [1., 1., 1.], [3., 3., 3.], true),
        ("past the line, in one plane with it", line, [1., 0., 0.], [3., 2., 2.], false),
        ("past the line, not in one plane with it", line, [1., 2., 0.], [2., 3., 4.], false),
        // It crosses the line in all three axis views, each time at another place.
        ("past the line, crossing it in every view", long, [38., 41., 20.], [18., 11., 20.], false),
        ("stops before the line", line, [3., 1., 1.], [2., 1., 1.], false),
        ("through the point", point, [1., 1., 1.], [3., 3., 3.], true),
        ("past the point", point, [1., 1., 2.], [3., 2., 2.], false),
    ] {
        for (a, b) in [(q1, q2), (q2, q1)] {
            for tri in [[0, 1, 2], [1, 2, 0], [2, 0, 1], [1, 0, 2], [0, 2, 1], [2, 1, 0]].map(|o| o.map(|i| t[i])) {
                assert_eq!(exact_seg_touches_tri(a, b, &tri), meets, "{what}: {tri:?}");
            }
        }
    }
}
