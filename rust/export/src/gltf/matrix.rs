// SPDX-License-Identifier: MPL-2.0
//! The two factors of a shared shape's placement (row-major f64 4x4).
//!
//! A shape whose vertex `v` is given in its own Z-up coordinates stands, in the
//! frame the vertices are baked in, at
//!
//!   B · M · v,   M = transform · local · canonical,   B = S · Rᵀ · T(-rtc)
//!
//! `M` is the world placement (Z-up, before the model offset), `T(-rtc)` the
//! offset the baker subtracts, `Rᵀ` the site rotation the `site_local` tier takes
//! out as well, and `S: (x,y,z) → (x, z, -y)` the turn to Y-up. Without
//! `T(-rtc)` a copy lands kilometres off at national-grid coordinates; without
//! `Rᵀ` it lands `(I - Rᵀ)·d` off, metres at building scale (#4118). All in f64:
//! the large terms cancel before anything is rounded.

use ifc_lite_geometry::math::{frame, mat4};
use ifc_lite_geometry::InstanceMeta;
use ifc_lite_processing::MeshCoordinateSpace;

/// `B` above: `S_YUP · native_to_baked(tier)`.
///
/// What the BAKER did belongs to `ifc_lite_processing::native_to_baked`; the turn
/// to Y-up is this crate's. `space` is the tag the pipeline stamped on the
/// result, and it decides whether a site rotation was removed. Whether a site
/// placement is at hand says nothing about that (#4611).
pub(super) fn baked_basis_yup(
    space: MeshCoordinateSpace,
    rtc_zup: [f64; 3],
    site_zup: Option<&[f64]>,
) -> [f64; 16] {
    mat4::mul(
        &frame::ZUP_TO_YUP,
        &ifc_lite_processing::native_to_baked(space, site_zup, rtc_zup),
    )
}

/// Compose an `InstanceMeta`'s world placement `transform · local · canonical`
/// (row-major f64), the same product the collator's `compose_world` builds.
pub(super) fn compose_world_meta(meta: &InstanceMeta) -> [f64; 16] {
    let local = meta.local_transform.unwrap_or(mat4::IDENTITY);
    let canonical = meta.canonical_transform.unwrap_or(mat4::IDENTITY);
    mat4::mul(&meta.transform, &mat4::mul(&local, &canonical))
}

#[cfg(test)]
#[path = "matrix_tests.rs"]
mod tests;
