// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048: finite-but-extreme and non-finite inputs to the site heading and
//! the profile bounding-box centring.

use ifc_lite_geometry::{rotation_angle_about_z, Point2, Profile2D};

fn column0(x: f64, y: f64, z: f64) -> [f64; 16] {
    let mut m = [0.0; 16];
    m[0] = x;
    m[1] = y;
    m[2] = z;
    m[15] = 1.0;
    m
}

#[test]
fn heading_of_a_non_finite_axis_is_none() {
    // NaN and inf failed `x*x + y*y < 1e-10` and came back as Some(NaN) and
    // Some(0.0): a heading read off a corrupt matrix.
    assert_eq!(rotation_angle_about_z(&column0(f64::NAN, 0.0, 0.0)), None);
    assert_eq!(rotation_angle_about_z(&column0(f64::INFINITY, 0.0, 0.0)), None);
    assert_eq!(rotation_angle_about_z(&column0(0.0, f64::NEG_INFINITY, 0.0)), None);
    assert_eq!(rotation_angle_about_z(&column0(1.0, 0.0, f64::NAN)), None);
}

#[test]
fn heading_is_scale_invariant() {
    // A uniformly scaled 30° heading reads 30° at any scale; a tiny scale
    // underflowed the squared test into None.
    let a = 30f64.to_radians();
    for scale in [1.0, 3.0, 1e-6, 1e-12, 1e200] {
        let got = rotation_angle_about_z(&column0(scale * a.cos(), scale * a.sin(), 0.0))
            .unwrap_or_else(|| panic!("scale {scale}: no heading"));
        assert!((got - a).abs() < 1e-12, "scale {scale}: {got}");
    }
}

#[test]
fn heading_of_a_huge_tilted_axis_matches_its_proportional_axis() {
    // #14114 review: |(1e308, 0, 1.7e308)| overflows even through `hypot`, so
    // a length-relative test on the raw components refused it, while the
    // proportional (1, 0, 1.7) has heading 0. Both must agree.
    assert_eq!(rotation_angle_about_z(&column0(1.0, 0.0, 1.7)), Some(0.0));
    assert_eq!(rotation_angle_about_z(&column0(1e308, 0.0, 1.7e308)), Some(0.0));
    // The near-vertical refusal holds at that scale too.
    assert_eq!(rotation_angle_about_z(&column0(1e300, 0.0, 1.7e308)), None);
}

#[test]
fn heading_of_a_degenerate_axis_is_none() {
    assert_eq!(rotation_angle_about_z(&[0.0; 16]), None);
    // A near-vertical X-axis projects to nothing stable.
    assert_eq!(rotation_angle_about_z(&column0(1e-9, 0.0, 1.0)), None);
}

#[test]
fn centring_a_profile_at_extreme_coordinates_stays_finite() {
    // `(min + max) / 2` overflowed to inf here, and every point became -inf.
    let mut profile = Profile2D::new(vec![
        Point2::new(1.0e308, 0.0),
        Point2::new(1.5e308, 0.0),
        Point2::new(1.5e308, 2.0),
        Point2::new(1.0e308, 2.0),
    ]);
    profile.center_on_bbox();
    let want = [(-0.25e308, -1.0), (0.25e308, -1.0), (0.25e308, 1.0), (-0.25e308, 1.0)];
    for (p, (x, y)) in profile.outer.iter().zip(want) {
        assert!((p.x - x).abs() <= 1e-12 * x.abs(), "x {} vs {x}", p.x);
        assert_eq!(p.y, y);
    }
}

#[test]
fn centring_an_ordinary_profile_is_unchanged() {
    let mut profile = Profile2D::new(vec![
        Point2::new(0.0, 0.0),
        Point2::new(4.0, 0.0),
        Point2::new(4.0, 2.0),
        Point2::new(0.0, 2.0),
    ]);
    profile.center_on_bbox();
    let pts: Vec<(f64, f64)> = profile.outer.iter().map(|p| (p.x, p.y)).collect();
    assert_eq!(pts, vec![(-2.0, -1.0), (2.0, -1.0), (2.0, 1.0), (-2.0, 1.0)]);
}
