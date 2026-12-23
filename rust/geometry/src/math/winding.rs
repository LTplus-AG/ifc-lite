// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Triangle order under a mirroring transform.

use nalgebra::Matrix4;

/// Whether the linear part of `transform` mirrors (negative determinant). A
/// proper, singular or NaN transform does not.
#[inline]
pub(crate) fn mirrors(transform: &Matrix4<f64>) -> bool {
    transform.fixed_view::<3, 3>(0, 0).determinant() < 0.0
}

/// Reverse every triangle in `indices`: the second and third corners swap, as
/// in `mesh_orient`, so the first corner of each triangle stays put.
#[inline]
pub(crate) fn rewind(indices: &mut [u32]) {
    for triangle in indices.chunks_exact_mut(3) {
        triangle.swap(1, 2);
    }
}

/// [`rewind`] `indices` when `transform` [`mirrors`]. Transforming positions
/// alone then leaves the triangles wound against the transformed normals,
/// turning an outward solid inside out.
#[inline]
pub(crate) fn rewind_if_mirrored(indices: &mut [u32], transform: &Matrix4<f64>) {
    if mirrors(transform) {
        rewind(indices);
    }
}
