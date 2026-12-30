// SPDX-License-Identifier: MPL-2.0
//! Moves a profile that `Position` brings back from a distance to its own
//! centre, before the extrusion rounds it to f32 (#15208).

use crate::profile::Profile2D;
use nalgebra::{Matrix4, Point2};

#[cfg_attr(not(target_arch = "wasm32"), inline)]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn f32_step(magnitude: f64) -> f64 {
    let v = magnitude as f32;
    f64::from(v.next_up() - v)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn extend_bounds(groups: [&[Profile2D]; 2], min: &mut [f64; 2], max: &mut [f64; 2]) {
    let mut visit = |p: &Point2<f64>| {
        min[0] = min[0].min(p.x);
        min[1] = min[1].min(p.y);
        max[0] = max[0].max(p.x);
        max[1] = max[1].max(p.y);
    };
    for group in groups {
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
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn all_points_not_coarser(groups: [&[Profile2D]; 2], axis: usize, shift: f64) -> bool {
    for group in groups {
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
    }
    true
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn shift_profiles(groups: [&mut [Profile2D]; 2], x: f64, y: f64) {
    for group in groups {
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
}

/// Compose `Position` with any local shear in f64 on recentered solids so
/// intermediate f32 shear rounding cannot collapse a narrow far cap.
/// Returns `(extrude_transform, apply_position_after)`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn compose_extrusion_transform(
    recentered: bool,
    position: Option<&Matrix4<f64>>,
    local: Option<Matrix4<f64>>,
) -> (Option<Matrix4<f64>>, bool) {
    if !recentered {
        return (local, true);
    }
    let combined = match (position, local) {
        (Some(pos), Some(t)) => Some(crate::gpu_parametric_wire::mat4_mul(pos, &t)),
        (Some(pos), None) => Some(*pos),
        (None, t) => t,
    };
    (combined, false)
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
    let (tx, ty, tz) = (frame[(0, 3)], frame[(1, 3)], frame[(2, 3)]);
    if tx == 0.0 && ty == 0.0 && tz == 0.0 {
        return false;
    }

    let mut min = [f64::INFINITY; 2];
    let mut max = [f64::NEG_INFINITY; 2];
    extend_bounds([&*primary, &*secondary], &mut min, &mut max);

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
        let delta = frame[(0, axis)] * tx + frame[(1, axis)] * ty + frame[(2, axis)] * tz;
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
        let shift = (0.5 * (lo + hi) / grid).round() * grid;
        if !shift.is_finite() || shift == 0.0 {
            continue;
        }
        // One shift serves all profiles. An area near the origin next to a
        // distant one would be rounded more coarsely than where it was drawn.
        if all_points_not_coarser([&*primary, &*secondary], axis, shift) {
            shifts[axis] = shift;
        }
    }

    let [x, y] = shifts;
    if x == 0.0 && y == 0.0 {
        return false;
    }
    let px = frame[(0, 0)] * x + frame[(0, 1)] * y + tx;
    let py = frame[(1, 0)] * x + frame[(1, 1)] * y + ty;
    let pz = frame[(2, 0)] * x + frame[(2, 1)] * y + tz;
    if !px.is_finite() || !py.is_finite() || !pz.is_finite() {
        return false;
    }
    shift_profiles([primary, secondary], x, y);
    frame[(0, 3)] = px;
    frame[(1, 3)] = py;
    frame[(2, 3)] = pz;
    true
}
