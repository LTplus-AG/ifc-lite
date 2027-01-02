// SPDX-License-Identifier: MPL-2.0

//! Which of the boxes past the top of a wall stays as drawn (#16102).

use super::super::super::CutterKind;
use super::*;
use crate::GeometryRouter;
use nalgebra::Matrix3;

/// A cavity 1.1 mm wide and a slot 0.2 mm beside it that ends 45 um short of both
/// faces. Their centres lie less than a millimetre apart, and two grid steps
/// further on a little more. Or the cavity lies in the middle of a window. Only the
/// cavity stays, in either order, and the other one passes both faces. If the two
/// lists don't match box by box, all go through, as on main.
#[test]
fn only_the_cavity_keeps_its_depth_however_near_the_next_opening_is() {
    let step = 1.0 / 65536.0;
    let (cover, film, up) = ([0.0625, 0.1875], [3.0 * step, 0.25 - 3.0 * step], [2.0, 3.125]);
    let strips = |aside: f64| {
        [[[1.0, 1.0 + 72.0 * step], cover, up], [[1.0 + (85.0 + aside) * step, 1.0 + (117.0 + aside) * step], film, up]]
    };
    let nested = [[[1.25, 1.75], cover, [2.25, 2.875]], [[1.0, 2.0], film, up]];
    let half = [2.0, 0.125, 1.5];
    let host = RectParam { r: Matrix3::identity(), center: Point3::from(half), half };
    let wall = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(4.0, 0.25, 3.0));
    let execution = Execution::new(Default::default());
    for pair in [strips(0.0), strips(2.0), nested] {
        for cavity in [0, 1] {
            let file = if cavity == 0 { pair } else { [pair[1], pair[0]] };
            let end = |b: [[f64; 2]; 3], k: usize| Point3::new(b[0][k], b[1][k], b[2][k]);
            let openings = file.map(|b| CutterKind::Rectangular(end(b, 0), end(b, 1), Some(Vector3::y()))).to_vec();
            let drawn = VoidContext {
                merged_openings: GeometryRouter::merge_rectangular_openings(&openings), openings, param: None, bool2d: None,
            };
            let ctx = execution.keep_cavities(&wall, &drawn).unwrap();
            let marks: Vec<_> = ctx.openings.iter().map(|o| o.cutter().kept()).collect();
            assert_eq!(marks, [cavity == 0, cavity == 1]);
            let authored = file.map(|b| ([0, 1, 2].map(|k| b[k][0] - half[k]), [0, 1, 2].map(|k| b[k][1] - half[k]), 1));
            let ends = |ctx: &VoidContext| {
                let mut cut = authored;
                assert!(execution.extend_overhanging_through_openings(&wall, ctx, &host, &mut cut));
                cut.map(|(lo, hi, _)| [lo[1], hi[1]])
            };
            let through = [-half[1], half[1]];
            let mut expected = [through; 2];
            expected[cavity] = [cover[0] - half[1], cover[1] - half[1]];
            assert_eq!(ends(&ctx), expected, "{file:?}");

            let mut longer = ctx.clone();
            longer.openings.push(ctx.openings[1 - cavity].clone());
            assert_eq!(ends(&longer), [through; 2], "one more in the file's list");
        }
    }
    // As many, but shifted: the mark belongs to a box at another place.
    let far = |x: f64| CutterKind::Cavity(Point3::new(x, 0.0625, 2.0), Point3::new(x + 0.5, 0.1875, 3.125), Some(Vector3::y()));
    let shifted = VoidContext { openings: vec![far(3.0)], merged_openings: vec![far(3.0)], param: None, bool2d: None };
    let mut cut = [([-1.0, -0.12496, 0.5], [0.0, 0.12496, 1.625], 1)];
    assert!(execution.extend_overhanging_through_openings(&wall, &shifted, &host, &mut cut));
    assert_eq!([cut[0].0[1], cut[0].1[1]], [-half[1], half[1]]);
}
