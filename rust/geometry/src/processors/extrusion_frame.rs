// SPDX-License-Identifier: MPL-2.0
//! Moves a profile that `Position` brings back from a distance to its own
//! centre, before the extrusion rounds it to f32 (#15208).

use crate::profile::Profile2D;
use nalgebra::{Matrix4, Point3};

/// The extruders round vertices to f32 before `frame` (the solid's `Position`)
/// is applied. Recover precision only along profile axes where `frame` cancels a
/// coarse offset. Translation normal to the profile is independent.
///
/// `profiles` are all the areas of one solid: the regions of a composite, the
/// start and end of a taper. They share one shift, so they keep their relative
/// positions. A shift within the profile plane also commutes with the sweep's
/// shear, so the solid stays where it was drawn.
pub(crate) fn center_returned_profiles(mut profiles: Vec<&mut Profile2D>, frame: &mut Matrix4<f64>) {
    let translation = frame.fixed_view::<3, 1>(0, 3);
    if translation.iter().all(|&v| v == 0.0) {
        return;
    }
    let [x0, y0, x1, y1] = crate::math::v2::bbox(
        profiles.iter().flat_map(|profile| profile.outer.iter()).map(|p| [p.x, p.y]),
    );
    let span = (x1 - x0).max(y1 - y0);
    if !span.is_finite() || span <= 0.0 {
        return;
    }
    // Compare the first rounding step with the steps at the profile's
    // size and at its placed coordinates, in the same direction. Project
    // onto Position's unit axes so unrelated elevation cannot mask XY loss.
    let step = |magnitude: f64| {
        let v = magnitude as f32;
        f64::from(v.next_up() - v)
    };
    let shift = |axis: usize, lo: f64, hi: f64| {
        let delta = frame.fixed_view::<3, 1>(0, axis).dot(&translation);
        let placed = (lo + delta).abs().max((hi + delta).abs());
        let coarsest = step(lo.abs().max(hi.abs()));
        if !placed.is_finite() || coarsest <= step(span.max(placed)) {
            return 0.0;
        }
        // An even multiple of the coarsest step keeps every f32 corner on
        // its grid, so neighbours cannot meet on a rounding tie.
        let grid = 2.0 * coarsest;
        let shift = (lo.midpoint(hi) / grid).round() * grid;
        // One shift serves all profiles. An area near the origin next to a
        // distant one would be rounded more coarsely than where it was drawn.
        let finer = profiles
            .iter()
            .flat_map(|profile| profile.outer.iter().chain(profile.holes.iter().flatten()))
            .all(|p| step((p[axis] - shift).abs()) <= step(p[axis].abs()));
        if finer { shift } else { 0.0 }
    };
    let (x, y) = (shift(0, x0, x1), shift(1, y0, y1));
    if x == 0.0 && y == 0.0 {
        return;
    }
    let placed = frame.transform_point(&Point3::new(x, y, 0.0));
    for profile in &mut profiles {
        for p in profile.outer.iter_mut().chain(profile.holes.iter_mut().flatten()) {
            p.x -= x;
            p.y -= y;
        }
    }
    frame.fixed_view_mut::<3, 1>(0, 3).copy_from(&placed.coords);
}
