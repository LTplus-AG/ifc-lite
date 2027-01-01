// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether a copy is larger than its template (#14824). What a template may be off in
//! metres or cubic metres grows with a larger copy, and with no other.

use crate::math::tol::SAME_SCALE_REL;
use nalgebra::{Matrix3, Matrix4};

/// The linear part of a placement (row-major).
fn linear(world: &[f64; 16]) -> Matrix3<f64> {
    Matrix4::from_row_slice(world).fixed_view::<3, 3>(0, 0).into_owned()
}

/// The size of a template, to compare copies with.
pub struct TemplateScale(Option<Matrix3<f64>>);

impl TemplateScale {
    /// `world`: the template's placement (row-major).
    pub fn new(world: &[f64; 16]) -> Self {
        Self(linear(world).try_inverse())
    }

    /// Whether a copy at `world` may be longer than the template in some direction. Says
    /// yes where it cannot tell.
    pub fn is_smaller_than(&self, world: &[f64; 16]) -> bool {
        let Some(inverse) = &self.0 else { return true };
        let rel = linear(world) * inverse;
        // No direction is stretched by more than the root of the largest row sum of this.
        let squared = rel.transpose() * rel;
        let fits = squared.row_iter().all(|row| row.iter().map(|x| x.abs()).sum::<f64>() <= 1.0 + SAME_SCALE_REL);
        !fits
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nalgebra::{Rotation3, Vector3};

    fn placed(m: Matrix3<f64>) -> [f64; 16] {
        let mut world = [0.0; 16];
        (0..9).for_each(|i| world[i / 3 * 4 + i % 3] = m[(i / 3, i % 3)]);
        world[15] = 1.0;
        world
    }

    #[test]
    fn only_a_copy_that_is_longer_somewhere_counts_as_larger_14824() {
        let turned = |a: f64| Rotation3::from_euler_angles(a, 2.0 * a, 3.0 * a).into_inner();
        let sized = |x: f64, y: f64, z: f64| Matrix3::from_diagonal(&Vector3::new(x, y, z));
        for a in 0..50 {
            let (t, c) = (turned(0.13 * f64::from(a)), turned(1.0 - 0.07 * f64::from(a)));
            let mirrored = sized(-1.0, 1.0, 1.0);
            for size in [0.001, 1.0, 1000.0] {
                let template = TemplateScale::new(&placed(t * size));
                assert!(!template.is_smaller_than(&placed(c * size)), "turned");
                assert!(!template.is_smaller_than(&placed(c * mirrored * size)), "mirrored");
                assert!(!template.is_smaller_than(&placed(c * size * 0.5)), "smaller");
                assert!(template.is_smaller_than(&placed(c * size * 1.00001)), "a little larger");
                assert!(template.is_smaller_than(&placed(c * size * sized(1.0, 1.0, 2.0))), "longer");
                assert!(template.is_smaller_than(&placed(c * size * sized(0.1, 0.1, 2.0))), "longer, less volume");
            }
        }
        assert!(TemplateScale::new(&placed(sized(1.0, 0.0, 1.0))).is_smaller_than(&placed(turned(0.0))), "a flat one");
        assert!(TemplateScale::new(&placed(turned(0.0))).is_smaller_than(&placed(turned(0.0) * f64::NAN)), "no number");
    }
}
