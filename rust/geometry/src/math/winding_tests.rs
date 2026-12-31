// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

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
