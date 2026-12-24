// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Triangle order under a mirroring transform.

use nalgebra::Matrix4;

/// Whether the linear part of `transform` mirrors (negative determinant). A
/// singular or NaN transform does not.
#[inline]
pub fn is_mirroring(transform: &Matrix4<f64>) -> bool {
    transform.fixed_view::<3, 3>(0, 0).determinant() < 0.0
}

/// What a reader of the finished `f32` matrix sees: whether its linear part
/// mirrors, or `None` when that is too close to call (flat, nearly flat, or not
/// finite). Row- or column-major alike.
///
/// The determinant is measured against the sum of its terms' sizes, which is
/// what rounding the entries can shift it by (about 2e-7 of that sum). The
/// margin leaves room for a reader that multiplies by a placement and rounds
/// again. Stretching along the axes does not bring a matrix closer to it.
pub fn is_mirroring_f32(transform: &[f32; 16]) -> Option<bool> {
    const MARGIN: f64 = 1e-5;
    let at = |r: usize, c: usize| f64::from(transform[r * 4 + c]);
    let (mut determinant, mut size) = (0.0, 0.0);
    for c in 0..3 {
        let (d, e) = ((c + 1) % 3, (c + 2) % 3);
        let (plus, minus) = (at(0, c) * at(1, d) * at(2, e), at(0, c) * at(1, e) * at(2, d));
        determinant += plus - minus;
        size += plus.abs() + minus.abs();
    }
    (determinant.abs() > MARGIN * size && size.is_finite()).then_some(determinant < 0.0)
}

/// Reverse every triangle in `indices` when the linear part of `transform`
/// mirrors (negative determinant). Transforming positions alone then leaves the
/// triangles wound against the transformed normals, turning an outward solid
/// inside out. A proper, singular or NaN transform changes nothing.
///
/// The second and third corners swap, as in `mesh_orient`, so the first corner
/// of each triangle stays put.
#[inline]
pub fn rewind_if_mirrored(indices: &mut [u32], transform: &Matrix4<f64>) {
    if is_mirroring(transform) {
        for triangle in indices.chunks_exact_mut(3) {
            triangle.swap(1, 2);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn linear(rows: [[f64; 3]; 3]) -> [f32; 16] {
        let mut m = [0.0f32; 16];
        for (r, row) in rows.iter().enumerate() {
            for (c, v) in row.iter().enumerate() {
                m[r * 4 + c] = *v as f32;
            }
        }
        m[15] = 1.0;
        m
    }

    /// A strong but honest stretch is as clear as a rotation, turned or not;
    /// a matrix that rounding has flattened, or could have, is not.
    #[test]
    fn a_stored_matrix_mirrors_clearly_or_not_at_all() {
        let (s, c) = 0.5f64.sin_cos();
        for (z, mirrors) in [(1.0, false), (-1.0, true), (1e-6, false), (-1e-6, true), (-1e6, true)] {
            assert_eq!(is_mirroring_f32(&linear([[3.0, 0.0, 0.0], [0.0, 0.2, 0.0], [0.0, 0.0, z]])), Some(mirrors));
            // Turned about x after the stretch.
            assert_eq!(is_mirroring_f32(&linear([[3.0, 0.0, 0.0], [0.0, 0.2 * c, -z * s], [0.0, 0.2 * s, z * c]])), Some(mirrors));
        }
        for e in [2f64.powi(-26), 1e-6, 0.0, -1e-6] {
            assert_eq!(is_mirroring_f32(&linear([[1.0, 1.0, 0.0], [1.0, 1.0 - e, 0.0], [0.0, 0.0, 1.0]])), None);
        }
        for v in [f64::NAN, f64::INFINITY] {
            assert_eq!(is_mirroring_f32(&linear([[v, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])), None);
        }
    }
}
