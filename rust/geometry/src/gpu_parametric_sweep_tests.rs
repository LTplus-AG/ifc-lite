// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{validated_sweep_profile, Point2, Profile2D};

fn strip(width: f64, peak: f64, dent: f64) -> Profile2D {
    let mut outer = vec![Point2::new(width, -100.), Point2::new(2. * width, -100.)];
    if peak != 0. {
        outer.push(Point2::new(2. * width + peak, 0.));
    }
    outer.extend([Point2::new(2. * width, 100.), Point2::new(width, 100.)]);
    if dent != 0. {
        outer.push(Point2::new(width + dent, 0.));
    }
    Profile2D {
        outer,
        holes: vec![],
    }
}

#[test]
fn sweep_removals_cannot_cancel_15452() {
    let axis = Some([0., 1., 0.]);
    for (caps, direction) in [(true, None), (true, axis), (false, axis)] {
        for (peak, dent) in [(4e-5, 0.), (-4e-5, 0.), (4e-5, 4e-5)] {
            let mut raw = strip(0.004, peak, dent);
            raw.outer.rotate_left(2);
            assert!(validated_sweep_profile(raw, caps, direction).is_none());
        }
        for (width, peak) in [(0.004, 0.), (1., 0.), (1., 4e-5), (0.004, 1e-11)] {
            let raw = strip(width, peak, 0.);
            assert_eq!(validated_sweep_profile(raw, caps, direction).unwrap().0, 4);
        }
    }
}

#[test]
fn revolved_outer_peak_exceeds_moment_budget_only_15452() {
    // Removed area fraction 0.36 µm / (2 × 4 mm) = 45 ppm, but
    // centroid radius 8 mm vs 6 mm raises the volume fraction to 60 ppm.
    for caps in [true, false] {
        for flip in [false, true] {
            let mut raw = strip(0.004, 3.6e-7, 0.);
            let mut axis = [0., -1., 0.];
            if flip {
                axis = [1., 0., 0.];
                for p in &mut raw.outer {
                    *p = Point2::new(-p.y, p.x);
                }
            }
            assert!(validated_sweep_profile(raw.clone(), caps, None).is_some());
            assert!(validated_sweep_profile(raw, caps, Some(axis)).is_none());
        }
    }
}

#[test]
fn cancelling_outer_triangles_and_holes_count_toward_volume_15452() {
    let mut raw = strip(0.004, 0., 0.);
    // The chord fan counts 45 ppm of absolute area and 60 ppm of moment.
    raw.outer.splice(
        2..2,
        [
            Point2::new(0.008 + 1.8e-7, -50.),
            Point2::new(0.008, 0.),
            Point2::new(0.008 - 1.8e-7, 50.),
        ],
    );
    assert!(validated_sweep_profile(raw.clone(), false, None).is_some());
    assert!(validated_sweep_profile(raw, false, Some([0., 1., 0.])).is_none());

    // The intact outer ring alone would allow this peak. A centred hole
    // removes 40% of its moment, pushing the change above 50 ppm.
    let mut hollow = strip(0.004, 2.2e-7, 0.);
    let axis = Some([0., 1., 0.]);
    assert!(validated_sweep_profile(hollow.clone(), false, axis).is_some());
    hollow.holes.push(vec![
        Point2::new(0.005, -80.),
        Point2::new(0.005, 80.),
        Point2::new(0.007, 80.),
        Point2::new(0.007, -80.),
    ]);
    assert!(validated_sweep_profile(hollow.clone(), false, None).is_some());
    assert!(validated_sweep_profile(hollow, false, axis).is_none());
}

#[test]
fn renderer_cleanup_also_checks_revolved_holes_15452() {
    let mut profile = Profile2D {
        outer: vec![
            Point2::new(0.002, -110.), Point2::new(0.010, -110.),
            Point2::new(0.010, 110.), Point2::new(0.002, 110.),
        ],
        holes: vec![strip(0.004, 0., 0.).outer],
    };
    profile.holes[0].reverse();
    let axis = Some([0., 1., 0.]);
    assert!(validated_sweep_profile(profile.clone(), false, axis).is_some());
    profile.holes[0].splice(2..2, [Point2::new(0.00804, 0.), Point2::new(0.0080393, -1.)]);
    assert!(validated_sweep_profile(profile, false, axis).is_none());
}
