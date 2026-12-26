// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Choose an interior diagonal in either a 2D or a 3D quadrilateral.

use crate::{Point2, Point3};

/// Split a quad across the diagonal that lies INSIDE the ring.
///
/// This arm used to hard-code the 0-2 diagonal with no test at all, while the
/// very next arm tested convexity. A fan is only valid from a vertex that SEES
/// the whole ring, so on a CONCAVE quad the 0-2 split can cross outside the
/// polygon: for the dart `[(0,0), (2,2), (4,0), (2,10)]` (reflex at vertex 1) the
/// ring's signed area is +16.0 while `tri(0,1,2)` is -4.0 and `tri(0,2,3)` is
/// +20.0, so the first triangle is wound BACKWARDS and lies entirely outside the
/// polygon while the second covers that outside region twice. Every extruded
/// profile cap reaches this (`extrusion.rs` via `triangulate_polygon_with_holes`),
/// as do the faceted-brep, advanced-face and sectioned processors.
///
/// `orient(a, b, c)` is twice the signed area of that triangle. `c1` is the
/// convexity of vertex 1, `c3` that of vertex 3, and `c1 + c3` is twice the
/// ring's own signed area. A simple quad has at most ONE reflex vertex and the
/// only interior diagonal is the one incident to it, so: the two agreeing in sign
/// means neither 1 nor 3 is reflex and 0-2 is interior; disagreeing means one of
/// them is, and 1-3 is. Either way both emitted triangles carry the ring's
/// winding. A degenerate (collinear) vertex scores 0, which agrees with anything
/// and keeps the old 0-2 split.
///
/// Kept as an orientation test rather than deleted in favour of the `is_convex`
/// arm below, and not for speed: the delete measured 4 ns per call, under the
/// cost of the `vec!` this call already pays. The reason that binds is winding.
/// A concave quad that fell through would reach `safe_earcut`, and earcutr
/// re-winds EVERY output counter-clockwise regardless of input, so a
/// clockwise concave quad would come back flipped. This arm splits it across
/// the interior diagonal in the ring's own winding, which
/// `concave_quad_split_is_correct_for_a_clockwise_ring` pins; deleting the
/// arm fails that test with both triangles at +16. Convex quads keep
/// byte-identical output either way.
#[inline]
pub(super) fn quad_indices(p: &[Point2<f64>]) -> Vec<usize> {
    let orient = |a: &Point2<f64>, b: &Point2<f64>, c: &Point2<f64>| {
        (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)
    };
    let c1 = orient(&p[0], &p[1], &p[2]);
    let c3 = orient(&p[2], &p[3], &p[0]);
    quad_pattern(c1 * c3 >= 0.0).iter().map(|&i| i as usize).collect()
}

/// The two quad splits: `0-2` when vertices 1 and 3 agree in convexity,
/// otherwise `1-3`. One home for both the 2D and the 3D test.
#[inline]
fn quad_pattern(zero_two: bool) -> [u32; 6] {
    if zero_two {
        [0, 1, 2, 0, 2, 3]
    } else {
        [1, 2, 3, 1, 3, 0]
    }
}

/// [`quad_indices`] for a planar quad in 3D, without projecting it (#7686,
/// GEOM-3 / PROC-S10).
///
/// The 2D test compares the orientation of triangles `(0,1,2)` and `(2,3,0)`;
/// for a planar quad both cross products are parallel to the face normal, so
/// their dot product has the sign of that product. Convex quads keep the
/// `0-2` split byte for byte; a reflex vertex 1 or 3 takes the interior `1-3`
/// diagonal, and both triangles carry the ring's own winding.
#[inline]
pub fn quad_split_3d(p: &[Point3<f64>]) -> [u32; 6] {
    let c1 = (p[1] - p[0]).cross(&(p[2] - p[1]));
    let c3 = (p[3] - p[2]).cross(&(p[0] - p[3]));
    quad_pattern(c1.dot(&c3) >= 0.0)
}
