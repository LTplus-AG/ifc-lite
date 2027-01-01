// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The identity of a shape whose corners were joined (#14824). Joining changes a mesh by a
//! distance, which would grow in a larger copy, so only copies of one size may share it.

use nalgebra::Matrix4;

/// The identity of shape `rep` with its corners joined where it is placed at `world`
/// (row-major). Turned and mirrored copies of one size have the same, no others, nor has
/// `rep` as it was cut. Sizes count to the precision of `f32`, far coarser than what turning
/// leaves of rounding. `None` if the placement has no size in some direction.
pub fn joined_identity(rep: u128, world: &[f64; 16]) -> Option<u128> {
    let linear = Matrix4::from_row_slice(world).fixed_view::<3, 3>(0, 0).into_owned();
    // The lengths of the axes and the angles between them: all that turning leaves as it is.
    let squared = linear.transpose() * linear;
    let length = [0, 1, 2].map(|k| squared[(k, k)].sqrt());
    let angle = |i: usize, j: usize| squared[(i, j)] / (length[i] * length[j]);
    // Seen from 2, an angle has one precision whatever it is, a right one (0) as well.
    let size = [length[0], length[1], length[2], 2.0 + angle(0, 1), 2.0 + angle(0, 2), 2.0 + angle(1, 2)];
    let size = size.map(|x| x as f32);
    if !size.iter().all(|x| x.is_normal()) {
        return None;
    }
    let mut hash = ifc_lite_core::hash::ContentHash::new();
    hash.write(b"joined").write(&rep.to_le_bytes());
    for x in size {
        hash.write(&x.to_le_bytes());
    }
    Some(hash.finish() | crate::router::item_cache_program::DIRECT_SOLID_TAG)
}

#[cfg(test)]
mod tests {
    use super::*;
    use nalgebra::{Matrix3, Rotation3, Vector3};

    fn at(m: Matrix3<f64>) -> Option<u128> {
        let mut world = [0.0; 16];
        (0..9).for_each(|i| world[i / 3 * 4 + i % 3] = m[(i / 3, i % 3)]);
        world[15] = 1.0;
        joined_identity(7, &world)
    }

    #[test]
    fn copies_of_one_size_and_no_others_have_the_same_identity_14824() {
        let turned = |a: f64| Rotation3::from_euler_angles(a, 2.0 * a, 3.0 * a).into_inner();
        let sized = |x: f64, y: f64, z: f64| Matrix3::from_diagonal(&Vector3::new(x, y, z));
        for size in [0.001, 0.3, 1.0, 2.0, 1000.0] {
            let own = at(sized(size, size, size));
            assert!(own.is_some());
            for a in 0..50 {
                let t = turned(0.13 * f64::from(a)) * size;
                assert_eq!(at(t), own, "turned");
                assert_eq!(at(t * sized(-1.0, 1.0, 1.0)), own, "mirrored");
                assert_ne!(at(t * 1.00001), own, "a little larger");
                assert_ne!(at(t * 0.5), own, "smaller");
                assert_ne!(at(t * sized(1.0, 1.0, 2.0)), own, "longer");
                let mut sheared = sized(1.0, 1.0, 1.0);
                sheared[(0, 1)] = 0.01;
                assert_ne!(at(t * sheared), own, "sheared");
            }
        }
        let one = sized(1.0, 1.0, 1.0);
        assert_ne!(at(one), Some(7), "the shape as it was cut");
        let world = Matrix4::identity();
        assert_ne!(joined_identity(8, world.as_slice().try_into().unwrap()), at(one), "another shape");
        assert_eq!(at(sized(1.0, 0.0, 1.0)), None, "flat");
        assert_eq!(at(one * f64::NAN), None, "no number");
    }
}
