// SPDX-License-Identifier: MPL-2.0
//! Moves a profile that `Position` brings back from a distance to its own
//! centre, before the extrusion rounds it to f32 (#15208).

use crate::profile::Profile2D;
use nalgebra::{Matrix4, Point2, Point3};

#[inline]
fn f32_step(magnitude: f64) -> f64 {
    let v = magnitude as f32;
    f64::from(v.next_up() - v)
}

fn extend_bounds(group: &[Profile2D], min: &mut [f64; 2], max: &mut [f64; 2]) {
    let mut visit = |p: &Point2<f64>| {
        min[0] = min[0].min(p.x);
        min[1] = min[1].min(p.y);
        max[0] = max[0].max(p.x);
        max[1] = max[1].max(p.y);
    };
    for profile in group {
        for p in &profile.outer {
            visit(p);
        }
        for hole in &profile.holes {
            for p in hole {
                visit(p);
            }
        }
    }
}

fn all_points_not_coarser(group: &[Profile2D], axis: usize, shift: f64) -> bool {
    for profile in group {
        for p in &profile.outer {
            if f32_step((p[axis] - shift).abs()) <= f32_step(p[axis].abs()) {
                continue;
            }
            return false;
        }
        for hole in &profile.holes {
            for p in hole {
                if f32_step((p[axis] - shift).abs()) <= f32_step(p[axis].abs()) {
                    continue;
                }
                return false;
            }
        }
    }
    true
}

fn shift_profiles(group: &mut [Profile2D], x: f64, y: f64) {
    for profile in group {
        for p in &mut profile.outer {
            p.x -= x;
            p.y -= y;
        }
        for hole in &mut profile.holes {
            for p in hole {
                p.x -= x;
                p.y -= y;
            }
        }
    }
}

/// The extruders round vertices to f32 before `frame` (the solid's `Position`)
/// is applied. Recover precision only along profile axes where `frame` cancels a
/// coarse offset. Translation normal to the profile is independent.
///
/// `primary` and `secondary` hold all areas of one solid: the regions of a
/// composite, or the start and end of a taper. They share one shift, so they
/// keep their relative positions. A shift within the profile plane also commutes
/// with the sweep's shear, so the solid stays where it was drawn.
///
/// Returns `true` when any profile axis was shifted and `frame` was updated.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn center_returned_profiles(
    primary: &mut [Profile2D],
    secondary: &mut [Profile2D],
    frame: &mut Matrix4<f64>,
) -> bool {
    let translation = frame.fixed_view::<3, 1>(0, 3);
    if translation.iter().all(|&v| v == 0.0) {
        return false;
    }

    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    extend_bounds(primary, &mut min, &mut max);
    extend_bounds(secondary, &mut min, &mut max);

    // Compare the first rounding step with the steps at the profile's span
    // along that axis and at its placed coordinates, in the same direction.
    // Project onto Position's unit axes so unrelated elevation cannot mask XY
    // loss, and evaluate each axis with its own span so a long orthogonal span
    // cannot suppress recovery on a narrow cancelled axis.
    let mut shifts = [0.0; 2];
    for axis in 0..2 {
        let (lo, hi) = (min[axis], max[axis]);
        let axis_span = hi - lo;
        if !lo.is_finite() || !hi.is_finite() || !axis_span.is_finite() {
            continue;
        }
        let delta = frame.fixed_view::<3, 1>(0, axis).dot(&translation);
        let placed = (lo + delta).abs().max((hi + delta).abs());
        let coarsest = f32_step(lo.abs().max(hi.abs()));
        if !placed.is_finite()
            || !coarsest.is_finite()
            || coarsest <= f32_step(axis_span.max(placed))
        {
            continue;
        }
        // An even multiple of the coarsest step keeps every f32 corner on
        // its grid, so neighbours cannot meet on a rounding tie.
        let grid = 2.0 * coarsest;
        let shift = (lo.midpoint(hi) / grid).round() * grid;
        if !shift.is_finite() || shift == 0.0 {
            continue;
        }
        // One shift serves all profiles. An area near the origin next to a
        // distant one would be rounded more coarsely than where it was drawn.
        if all_points_not_coarser(primary, axis, shift)
            && all_points_not_coarser(secondary, axis, shift)
        {
            shifts[axis] = shift;
        }
    }

    let [x, y] = shifts;
    if x == 0.0 && y == 0.0 {
        return false;
    }
    let placed = frame.transform_point(&Point3::new(x, y, 0.0));
    if !placed.x.is_finite() || !placed.y.is_finite() || !placed.z.is_finite() {
        return false;
    }
    shift_profiles(primary, x, y);
    shift_profiles(secondary, x, y);
    frame.fixed_view_mut::<3, 1>(0, 3).copy_from(&placed.coords);
    true
}
