// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The f64 half of a profile solid's frame: what is folded into `Position`
//! before the profile is swept in f32.
//!
//! The sweep writes f32 vertices in the profile's frame and `Position` then
//! moves them, so a coordinate that is large in either place is rounded to the
//! f32 grid there (0.25 m at 2,600,000 m) and no later subtraction gets it
//! back. Both translations are therefore combined with the RTC offset here, in
//! f64: `Position * T(anchor) - rtc`, with the profile moved by `-anchor`.

use crate::profile::Profile2D;
use ifc_lite_core::EntityDecoder;
use nalgebra::{Matrix4, Vector2};

/// How far out (metres) a solid whose vertices are computed is rebased, where
/// the f32 grid reaches 1 mm.
///
/// Ten times [`crate::LARGE_COORD_THRESHOLD_METERS`] on purpose. The kinds that
/// list their vertices are held to 1 km. A swept solid between the two lines
/// is an ordinary one, such as a 2 km bridge deck drawn from the origin about a
/// profile centre at 1,012 m: rebasing it would move the frame of its whole
/// model to gain a tenth of a millimetre.
const SURVEY_COORD_THRESHOLD_METERS: f64 = 10_000.0;

/// Whether `point` (metres) is far enough out for a computed solid to be rebased.
pub(crate) fn is_survey_coordinate(point: (f64, f64, f64)) -> bool {
    [point.0, point.1, point.2].into_iter().any(|v| v.abs() > SURVEY_COORD_THRESHOLD_METERS)
}

/// Move a profile drawn at survey coordinates to its first outer point, and
/// return that point. `None` for every nearer profile, which is swept as
/// authored.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn anchor_far_profile(regions: &mut [Profile2D], decoder: &mut EntityDecoder) -> Option<Vector2<f64>> {
    let first = regions.first()?.outer.first()?.coords;
    // The unit is looked up only for a profile that could be that far out: no
    // length unit in use is longer than a metre.
    if first.x.abs().max(first.y.abs()) <= SURVEY_COORD_THRESHOLD_METERS {
        return None;
    }
    let scale = decoder.length_unit_scale();
    if !is_survey_coordinate((first.x * scale, first.y * scale, 0.0)) || !first.x.is_finite() || !first.y.is_finite() {
        return None;
    }
    shift_regions(regions, first);
    Some(first)
}

/// Move every ring of `regions` by `-anchor`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn shift_regions(regions: &mut [Profile2D], anchor: Vector2<f64>) {
    for region in regions {
        region.outer.iter_mut().chain(region.holes.iter_mut().flatten()).for_each(|point| *point -= anchor);
    }
}

/// `Position * T(anchor) - rtc`, or `position` itself when there is neither.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn rebase_position(
    position: Option<Matrix4<f64>>,
    anchor: Option<Vector2<f64>>,
    rtc_file_units: Option<(f64, f64, f64)>,
) -> Option<Matrix4<f64>> {
    if anchor.is_none() && rtc_file_units.is_none() {
        return position;
    }
    let mut position = position.unwrap_or_else(Matrix4::identity);
    let anchor = anchor.unwrap_or_else(Vector2::zeros);
    let (x, y, z) = rtc_file_units.unwrap_or((0.0, 0.0, 0.0));
    for (row, rtc) in [x, y, z].into_iter().enumerate() {
        position[(row, 3)] += position[(row, 0)] * anchor.x + position[(row, 1)] * anchor.y - rtc;
    }
    Some(position)
}
