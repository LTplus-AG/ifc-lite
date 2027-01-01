// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{slenderness, Profile2D};
use nalgebra::Point2;

#[test]
fn slenderness_is_length_over_width_in_any_position_15210() {
    let strip = |angle: f64| {
        let turn = nalgebra::Rotation2::new(angle);
        let outer = [[0., 0.], [4800., 0.], [4800., 0.4], [0., 0.4]]
            .map(|[x, y]| turn * Point2::new(x, y)).to_vec();
        slenderness(&Profile2D { outer, holes: vec![] })
    };
    for angle in [0., 0.002, 0.8, 2.5] {
        assert!((strip(angle) / 12_000. - 1.).abs() < 1e-3, "{angle}: {}", strip(angle));
    }
    let square = [[0., 0.], [3., 0.], [3., 3.], [0., 3.]].map(|[x, y]| Point2::new(x, y)).to_vec();
    assert_eq!(slenderness(&Profile2D { outer: square, holes: vec![] }), 4.);
    let line = [[0., 0.], [3., 0.], [3., 0.]].map(|[x, y]| Point2::new(x, y)).to_vec();
    assert_eq!(slenderness(&Profile2D { outer: line, holes: vec![] }), f64::INFINITY);
}
