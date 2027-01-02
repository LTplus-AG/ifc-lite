// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::program::openings::execute::Execution;
use crate::{Point3, Vector3};

/// Whether a 1 x 1 m opening from `lo` to `hi` in a 5 x 5 x 0.4 m plate is
/// extended through both of its faces.
fn opened(lies_flat: bool, dir: Vector3<f64>, lo: f64, hi: f64) -> bool {
    let (min, max) = (Point3::new(1.0, 1.0, lo), Point3::new(2.0, 2.0, hi));
    let (plate_min, plate_max) = (Point3::origin(), Point3::new(5.0, 5.0, 0.4));
    let execution = Execution::new(Default::default());
    let (new_min, new_max) =
        execution.extend_opening_along_direction((min, max), (plate_min, plate_max), dir, 0.0, &|| lies_flat);
    assert_eq!([new_min.x, new_min.y, new_max.x, new_max.y], [1.0, 1.0, 2.0, 2.0]);
    let through = new_min.z < 0.0 && new_max.z > 0.4;
    assert!(through || (new_min, new_max) == (min, max), "half extended: {new_min:?}..{new_max:?}");
    through
}

/// The same plate and opening: cover on either face makes a cavity where the
/// plate lies flat. Where it does not, the opening is a window, as before.
#[test]
fn cover_makes_a_cavity_only_in_a_lying_plate_14976() {
    for dir in [Vector3::z(), -Vector3::z()] {
        for (lo, hi) in [(0.1, 0.312), (0.005, 0.395), (0.0005, 0.35), (0.05, 0.3995), (0.0011, 0.3989)] {
            assert!(!opened(true, dir, lo, hi), "a cavity from {lo} to {hi} was opened");
            assert!(opened(false, dir, lo, hi), "a window from {lo} to {hi} stayed shut");
        }
        for (lo, hi) in [(0.0, 0.4), (0.0009, 0.3991)] {
            assert!(opened(true, dir, lo, hi), "a hole from {lo} to {hi} stayed shut");
        }
        // A pocket starts on a face, whatever the plate.
        assert!(!opened(true, dir, 0.0, 0.3) && !opened(false, dir, 0.0, 0.3));
    }
}

/// A recess whose flush face drifted inward by world-scale f32 rounding in a
/// centred wall frame brings only the flush end to the host face (preventing a
/// sealed mouth skin) while leaving the non-flush inner end untouched (#14570).
#[test]
fn world_rounding_opens_recess_mouth_without_extending_inner_end_14570() {
    let wall = (Point3::new(-2.0, -1.5, -0.106), Point3::new(2.0, 1.5, 0.106));
    let execution = Execution::new(Default::default());
    // 25 um inward drift on the +Z face (typical at 500 m), 12 mm recess depth.
    let max_recess = (Point3::new(-0.5, -0.5, 0.094), Point3::new(0.5, 0.5, 0.106 - 25.0e-6));
    let min_recess = (Point3::new(-0.5, -0.5, -0.106 + 25.0e-6), Point3::new(0.5, 0.5, -0.094));
    let tol_500m = 120.0e-6;
    for dir in [Vector3::z(), -Vector3::z()] {
        let (lo, hi) =
            execution.extend_opening_along_direction(max_recess, wall, dir, tol_500m, &|| false);
        assert_eq!((lo.x, lo.y, lo.z), (max_recess.0.x, max_recess.0.y, max_recess.0.z));
        assert_eq!((hi.x, hi.y), (max_recess.1.x, max_recess.1.y));
        assert!((hi.z - wall.1.z).abs() < 1.0e-12, "flush +Z mouth must reach host face: {hi:?}");

        let (lo, hi) =
            execution.extend_opening_along_direction(min_recess, wall, dir, tol_500m, &|| false);
        assert_eq!((hi.x, hi.y, hi.z), (min_recess.1.x, min_recess.1.y, min_recess.1.z));
        assert_eq!((lo.x, lo.y), (min_recess.0.x, min_recess.0.y));
        assert!((lo.z - wall.0.z).abs() < 1.0e-12, "flush -Z mouth must reach host face: {lo:?}");
    }
    // Without world_rounding the centred bounds only allow 7.63 um and extend through both faces.
    let (lo, hi) =
        execution.extend_opening_along_direction(max_recess, wall, Vector3::z(), 0.0, &|| false);
    assert!(lo.z < wall.0.z && hi.z > wall.1.z);
    // A window 2 mm inside both faces still extends through even with tol_500m.
    let window = (Point3::new(-0.5, -0.5, -0.104), Point3::new(0.5, 0.5, 0.104));
    let (wlo, whi) =
        execution.extend_opening_along_direction(window, wall, Vector3::z(), tol_500m, &|| false);
    assert!(wlo.z < wall.0.z && whi.z > wall.1.z);
}

/// Direction-projected world rounding on a wall shifted 100 m perpendicular to
/// the cut normal must not turn the #7921 interior opening into a recess (#14570).
#[test]
fn perpendicular_shift_does_not_turn_interior_opening_into_recess_14570() {
    let wall = (Point3::new(0.0, 0.0, 0.0), Point3::new(10.0, 1.0, 3.0));
    let open = (Point3::new(0.0, 1.1e-5, 1.0), Point3::new(2.0, 0.5, 1.1));
    let execution = Execution::new(Default::default());
    // Projected world rounding along Y for wall at x = 100..110, y = 0..1: 1.0 * 2^-22.
    let projected_y = 1.0 * (1.0 / 4_194_304.0);
    for dir in [Vector3::y(), -Vector3::y()] {
        let (lo, hi) =
            execution.extend_opening_along_direction(open, wall, dir, projected_y, &|| false);
        assert!(lo.y < wall.0.y && hi.y > wall.1.y, "interior opening must extend: {lo:?}..{hi:?}");
    }
}

/// A locally unambiguous recess with a thin remaining skin (250 um) on the far
/// face must stay a recess even when a far-origin turned wall projects a wider
/// world rounding (~304 um at 900 m, 45 deg) (#14570).
#[test]
fn locally_unambiguous_thin_skin_recess_survives_large_world_rounding_14570() {
    let wall = (Point3::new(-2.0, -1.5, -0.106), Point3::new(2.0, 1.5, 0.106));
    let execution = Execution::new(Default::default());
    // Turned 45 deg wall at (900, 900) m projects sqrt(2) * 900 * 2^-22 ~= 303.5 um.
    let tol_900m_45deg = 304.0e-6;
    // Exactly flush mouth + 250 um remaining skin on the opposite face (< 304 um).
    let min_flush = (Point3::new(-0.5, -0.5, -0.106), Point3::new(0.5, 0.5, 0.10575));
    let max_flush = (Point3::new(-0.5, -0.5, -0.10575), Point3::new(0.5, 0.5, 0.106));
    // Mouth drifted 3 um inward (< 7.63 um local_tol) + 250 um remaining skin.
    let min_drifted = (Point3::new(-0.5, -0.5, -0.106 + 3.0e-6), Point3::new(0.5, 0.5, 0.10575));
    let max_drifted = (Point3::new(-0.5, -0.5, -0.10575), Point3::new(0.5, 0.5, 0.106 - 3.0e-6));
    let through = (Point3::new(-0.5, -0.5, -0.106), Point3::new(0.5, 0.5, 0.106));

    for dir in [Vector3::z(), -Vector3::z()] {
        assert_eq!(
            execution.extend_opening_along_direction(min_flush, wall, dir, tol_900m_45deg, &|| false),
            min_flush,
            "min-flush 250 um recess punched through for dir={dir:?}",
        );
        assert_eq!(
            execution.extend_opening_along_direction(max_flush, wall, dir, tol_900m_45deg, &|| false),
            max_flush,
            "max-flush 250 um recess punched through for dir={dir:?}",
        );

        let (lo, hi) =
            execution.extend_opening_along_direction(min_drifted, wall, dir, tol_900m_45deg, &|| false);
        assert_eq!((lo.x, lo.y), (min_drifted.0.x, min_drifted.0.y));
        assert!((lo.z - wall.0.z).abs() < 1.0e-12 && hi == min_drifted.1);

        let (lo, hi) =
            execution.extend_opening_along_direction(max_drifted, wall, dir, tol_900m_45deg, &|| false);
        assert_eq!((hi.x, hi.y), (max_drifted.1.x, max_drifted.1.y));
        assert!(lo == max_drifted.0 && (hi.z - wall.1.z).abs() < 1.0e-12);

        // Flush on both faces still extends through both faces.
        let (tlo, thi) =
            execution.extend_opening_along_direction(through, wall, dir, tol_900m_45deg, &|| false);
        assert!(tlo.z < wall.0.z && thi.z > wall.1.z);
    }
}
