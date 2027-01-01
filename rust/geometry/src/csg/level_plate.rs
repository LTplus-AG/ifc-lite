// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which hosts have pockets with a floor (#14980).

use crate::mesh::Mesh;

/// Whether `host` lies flat: more of its surface faces up and down than sideways.
///
/// Only there is an opening that ends inside the host's height a pocket. A door
/// opening in a wall ends inside the height too, but goes through the wall. Its
/// seams are closed further on, and keeping them here moved whole wall faces by
/// a step of the snap grid.
///
/// The host must stand upright in its frame. In the frame of a wall turned in
/// plan, Z is the wall's thickness and every wall would pass. Ask before the
/// first cut: each pocket adds upright faces. `HostPose::lies_flat` is stricter:
/// it takes no slope above 3 degrees, and pitched slabs have pockets too.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn is_level_plate(host: &Mesh) -> bool {
    let (points, loose) = host.positions.as_chunks::<3>();
    let (triangles, rest) = host.indices.as_chunks::<3>();
    if !loose.is_empty() || !rest.is_empty() {
        return false;
    }
    let (mut level, mut upright) = (0.0, 0.0);
    for t in triangles {
        let corner = |i: u32| points.get(i as usize).map(|p| p.map(f64::from));
        let (Some(a), Some(b), Some(c)) = (corner(t[0]), corner(t[1]), corner(t[2])) else {
            return false;
        };
        let (u, v) = (crate::math::v3::sub(b, a), crate::math::v3::sub(c, a));
        let n = crate::math::v3::cross(u, v);
        level += n[2].abs();
        upright += (n[0] * n[0] + n[1] * n[1]).sqrt();
    }
    level.is_finite() && level > upright
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

    #[test]
    fn a_slab_lies_flat_and_a_wall_does_not_14980() {
        let plate = |size: [f64; 3]| is_level_plate(&tris_to_mesh(&box_mesh([0.0; 3], size)));
        assert!(plate([2.5, 2.5, 0.4]), "the reported slab");
        assert!(plate([35.0, 3.0, 2.0]), "a thick one");
        assert!(!plate([20.3, 0.55, 3.3]), "a thick wall, also where its footprint is large");
        assert!(!plate([1.0, 1.0, 1.0]), "a cube");
        assert!(!is_level_plate(&Mesh::new()));
        let damage: [fn(&mut Mesh); 4] = [
            |m| m.indices[0] = u32::MAX,
            |m| m.positions[0] = f32::NAN,
            |m| m.positions[0] = f32::INFINITY,
            |m| m.indices.truncate(35),
        ];
        for (k, break_it) in damage.into_iter().enumerate() {
            let mut bad = tris_to_mesh(&box_mesh([0.0; 3], [2.5, 2.5, 0.4]));
            break_it(&mut bad);
            assert!(!is_level_plate(&bad), "damage {k}: no evidence from a damaged mesh");
        }
    }
}
