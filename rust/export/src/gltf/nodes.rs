// SPDX-License-Identifier: MPL-2.0
//! Scene-root coordinate restoration and unit quaternion math shared by all glTF assemblers.

use ifc_lite_processing::{MeshCoordinateSpace, MeshFrame, ProcessingResult};

/// The site placement to restore on a scene root, and the RTC offset that was
/// subtracted, read from a `ProcessingResult`.
pub(super) fn site_restore(
    result: &ProcessingResult,
) -> (MeshCoordinateSpace, [f64; 3], Option<Vec<f64>>) {
    frame_parts(result.frame)
}

/// [`site_restore`] for a frame that did not come off a `ProcessingResult`
/// (the from-meshes path, handed a restore matrix: #7734).
pub(crate) fn frame_parts(frame: MeshFrame) -> (MeshCoordinateSpace, [f64; 3], Option<Vec<f64>>) {
    let (x, y, z) = frame.rtc_offset();
    (frame.coordinate_space(), [x, y, z], frame.site_placement().map(|m| m.to_vec()))
}

/// Build the scene root: the model centre, plus the site placement the baker
/// removed, so the exported scene is in world coordinates.
pub(super) fn scene_root(
    scene_center: [f64; 3],
    space: MeshCoordinateSpace,
    rtc_zup: [f64; 3],
    site_zup: Option<&[f64]>,
) -> (Option<[f64; 3]>, Option<[f32; 4]>) {
    let world = crate::frame::yup_matrix4(
        &MeshFrame::from_parts(space, rtc_zup, site_zup).world_matrix(),
    );
    let rotated = !(0..3).all(|c| (0..3).all(|r| world[c * 4 + r] == if r == c { 1.0 } else { 0.0 }));
    let rotation = rotated.then(|| quaternion_from_column_major(&world));
    let c = scene_center;
    let out = [
        world[0] * c[0] + world[4] * c[1] + world[8] * c[2] + world[12],
        world[1] * c[0] + world[5] * c[1] + world[9] * c[2] + world[13],
        world[2] * c[0] + world[6] * c[1] + world[10] * c[2] + world[14],
    ];
    let center_nonzero = c.iter().any(|v| v.abs() > ifc_lite_geometry::math::tol::IDENTITY_EPS);
    let translation = (center_nonzero
        || out.iter().any(|v| v.abs() > ifc_lite_geometry::math::tol::IDENTITY_EPS))
    .then_some(out);
    (translation, rotation)
}

/// Unit quaternion (x, y, z, w) from the rotation part of a column-major 4x4 (Shepperd's method).
fn quaternion_from_column_major(m: &[f64; 16]) -> [f32; 4] {
    let at = |r: usize, c: usize| m[c * 4 + r];
    let (m00, m11, m22) = (at(0, 0), at(1, 1), at(2, 2));
    let trace = m00 + m11 + m22;
    let (x, y, z, w) = if trace > 0.0 {
        let s = (trace + 1.0).sqrt() * 2.0;
        ((at(2, 1) - at(1, 2)) / s, (at(0, 2) - at(2, 0)) / s, (at(1, 0) - at(0, 1)) / s, 0.25 * s)
    } else if m00 > m11 && m00 > m22 {
        let s = (1.0 + m00 - m11 - m22).sqrt() * 2.0;
        (0.25 * s, (at(0, 1) + at(1, 0)) / s, (at(0, 2) + at(2, 0)) / s, (at(2, 1) - at(1, 2)) / s)
    } else if m11 > m22 {
        let s = (1.0 + m11 - m00 - m22).sqrt() * 2.0;
        ((at(0, 1) + at(1, 0)) / s, 0.25 * s, (at(1, 2) + at(2, 1)) / s, (at(0, 2) - at(2, 0)) / s)
    } else {
        let s = (1.0 + m22 - m00 - m11).sqrt() * 2.0;
        ((at(0, 2) + at(2, 0)) / s, (at(1, 2) + at(2, 1)) / s, 0.25 * s, (at(1, 0) - at(0, 1)) / s)
    };
    let n = (x * x + y * y + z * z + w * w).sqrt();
    if n < 1e-12 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    [(x / n) as f32, (y / n) as f32, (z / n) as f32, (w / n) as f32]
}

pub(super) fn bounds_midpoint(min: [f64; 3], max: [f64; 3]) -> [f64; 3] {
    // Halve before adding: `(min + max) * 0.5` overflows to infinity once both
    // bounds pass `f64::MAX / 2`, and the root translation would serialize as
    // `null`. Halving is exact outside the subnormal range, so every real
    // coordinate gets the same bits as before.
    std::array::from_fn(|axis| min[axis] * 0.5 + max[axis] * 0.5)
}
