// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{extrusion_rounding_bound, profile_widths, Profile2D};
use nalgebra::{Matrix4, Point2, Vector3};

#[test]
fn a_reflected_placement_stays_on_the_cpu_12952() {
    // The CPU mesher keeps index order under a reflection; the shader
    // flips it. A placed frame with det <= 0 must not reach the GPU.
    let half = Vector3::new(1., 1., 1.);
    let id = Matrix4::identity();
    assert!(extrusion_rounding_bound(&id, &id, &id, half, 1.).is_some());
    let mirror = Matrix4::new_nonuniform_scaling(&Vector3::new(1., 1., -1.));
    assert!(extrusion_rounding_bound(&id, &id, &mirror, half, 1.).is_none());
}

#[test]
fn ambiguous_polygon_topologies_do_not_get_gpu_caps_12952() {
    fn ring(points: &[[f64; 2]]) -> Vec<Point2<f64>> {
        points.iter().map(|&[x, y]| Point2::new(x, y)).collect()
    }
    let rectangle = |a: f64, b: f64, c: f64, d: f64| ring(&[[a, b], [c, b], [c, d], [a, d]]);
    let outer = rectangle(0., 0., 10., 10.);
    let hole = rectangle(1., 1., 5., 5.);
    let profile = |outer, holes| profile_widths(&Profile2D { outer, holes }, 0., 0.);
    assert!(profile(outer.clone(), vec![hole.clone(), rectangle(6., 6., 8., 8.)]).is_some());
    assert!(profile(outer.clone(), vec![hole.clone(), rectangle(4., 4., 8., 8.)]).is_none());
    assert!(profile(outer.clone(), vec![hole.clone(), rectangle(2., 2., 3., 3.)]).is_none());
    assert!(profile(outer.clone(), vec![hole, rectangle(6., 6., 10., 8.)]).is_none());
    // Points inside a concave outline are insufficient: the hole's top edge
    // crosses the notch despite having both endpoints inside.
    let concave = ring(&[[0., 0.], [10., 0.], [10., 10.], [6., 10.], [6., 4.], [4., 4.], [4., 10.], [0., 10.]]);
    assert!(profile(concave, vec![rectangle(3., 2., 7., 6.)]).is_none());
    let self_touch = ring(&[[0., 0.], [10., 0.], [10., 10.], [0., 10.], [5., 0.]]);
    assert!(profile(self_touch, vec![]).is_none());
    let backtrack = ring(&[[0., 0.], [10., 0.], [5., 0.], [10., 10.], [0., 10.]]);
    assert!(profile(backtrack, vec![]).is_none());
    let quantized_duplicate = ring(&[[0., 0.], [10., 0.], [10. + 1e-8, 1e-49], [10., 10.], [0., 10.]]);
    assert!(profile(quantized_duplicate, vec![]).is_none());
}
