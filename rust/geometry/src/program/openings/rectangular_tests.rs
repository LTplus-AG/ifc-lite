// SPDX-License-Identifier: MPL-2.0
use super::*;

#[test]
fn the_same_turn_can_fit_the_grid_only_on_the_narrower_opening_14855() {
    // A 10 microradian turn moves the ends by 5 and 15 micrometres.
    // The host axes are permuted and signed relative to the opening.
    let host = Matrix3::new(0., -1., 0., 1., 0., 0., 0., 0., 1.);
    for angle in [-2.0e-5_f64, -1.0e-5, 1.0e-5, 2.0e-5] {
        let (s, c) = angle.sin_cos();
        let opening = |width| RectParam {
            r: Matrix3::new(c, -s, 0., s, c, 0., 0., 0., 1.),
            center: crate::Point3::origin(),
            half: [width / 2.0, 0.05, 0.5],
        };
        assert_eq!(share_frame(&host, vec![opening(1.0)]).is_some(), angle.abs() == 1.0e-5);
        assert!(share_frame(&host, vec![opening(3.0)]).is_none());
    }
}
