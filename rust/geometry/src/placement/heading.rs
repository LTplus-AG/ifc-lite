// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The heading of a resolved placement about the world vertical.

/// The building/site rotation about the world vertical (Z) axis, derived from a
/// resolved **column-major** 4×4 placement matrix (as returned by
/// [`crate::GeometryRouter::resolve_scaled_placement`]). The local X-axis (the
/// placement's RefDirection, composed through the full parent chain and
/// normalized) is column 0 — elements `[0]`, `[1]`, `[2]` — so its angle in the
/// world XY plane is `atan2(m[1], m[0])`.
///
/// This is the single source of truth for site rotation: the processor consumes
/// the full matrix (baking the inverse rotation into vertices for the
/// `site_local` frame) while the viewer takes this angle for its render-frame
/// rotation — both off the *same* resolved matrix, so they cannot drift on
/// nested, scaled, or tilted-axis placements (where `atan2` of the raw
/// top-level RefDirection is incomplete). Returns `None` for a non-finite
/// X-axis and for a degenerate one: zero-length, or projecting to under 1e-5
/// of its own length (a near-vertical X-axis has no stable heading). The test
/// is relative to the axis' length, so a uniformly scaled matrix has the same
/// heading at any scale.
pub fn rotation_angle_about_z(matrix: &[f64; 16]) -> Option<f64> {
    let [x, y, z] = [matrix[0], matrix[1], matrix[2]];
    if !(x.is_finite() && y.is_finite() && z.is_finite()) {
        return None;
    }
    // Compared on the axis divided by its largest component, so neither a
    // tiny scale (squares underflow) nor a huge one (the length overflows,
    // even through `hypot`) changes the answer. `atan2` reads the raw XY.
    let largest = x.abs().max(y.abs()).max(z.abs());
    if largest == 0.0 {
        return None;
    }
    let planar = (x / largest).hypot(y / largest);
    if planar == 0.0 || planar < 1e-5 * planar.hypot(z / largest) {
        return None;
    }
    Some(y.atan2(x))
}

#[cfg(test)]
#[path = "heading_tests.rs"]
mod tests;
