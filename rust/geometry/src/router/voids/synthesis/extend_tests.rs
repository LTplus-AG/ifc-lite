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
        execution.extend_opening_along_direction(min, max, plate_min, plate_max, dir, || lies_flat);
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
