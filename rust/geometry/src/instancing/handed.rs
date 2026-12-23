// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which side a mapped template is wound for (#14582).
//!
//! An instance is drawn, exported and expanded by applying its transform to the
//! template's vertices and nothing else: the triangle order is the template's.
//! A mirrored copy needs the reverse order, so it cannot share a template with
//! a plain copy of the same `IfcRepresentationMap`. The don't-bake
//! `rep_identity` therefore names the map AND the side: both sides group, pick a
//! template and count towards a threshold on their own, and no consumer ever has
//! to look at a determinant (or could reverse a second time).

use crate::math::winding;
use nalgebra::Matrix4;
use std::borrow::Cow;

/// Set in the `rep_identity` of a mirrored don't-bake occurrence. The map's
/// express id fills the 32 bits below; the direct-solid tag is the top bit.
const MIRRORED: u128 = 1 << 32;

/// The don't-bake `rep_identity` of an occurrence of the `IfcRepresentationMap`
/// `source_id` under its (scaled) mapping transform.
pub(crate) fn mapped_rep_identity(source_id: u32, mapping: Option<&Matrix4<f64>>) -> u128 {
    let side = if mapping.is_some_and(winding::mirrors) {
        MIRRORED
    } else {
        0
    };
    u128::from(source_id) | side
}

/// The `IfcRepresentationMap` id in a don't-bake `rep_identity`.
pub fn mapped_rep_source(rep_identity: u128) -> u32 {
    rep_identity as u32
}

/// The `rep_identity` of the same map's other side.
pub fn mirrored_twin(rep_identity: u128) -> u128 {
    rep_identity ^ MIRRORED
}

/// The triangle order of a map's SOURCE geometry as `rep_identity`'s side needs
/// it, for a consumer that instances the source itself instead of a baked copy.
pub fn mapped_source_indices(rep_identity: u128, source: &[u32]) -> Cow<'_, [u32]> {
    if rep_identity & MIRRORED == 0 {
        return Cow::Borrowed(source);
    }
    let mut indices = source.to_vec();
    winding::rewind(&mut indices);
    Cow::Owned(indices)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_two_sides_of_a_map_differ_in_key_and_order_only_14582() {
        let mirror = Matrix4::from_diagonal(&nalgebra::Vector4::new(1.0, -1.0, 1.0, 1.0));
        let plain = mapped_rep_identity(u32::MAX, None);
        let mirrored = mapped_rep_identity(u32::MAX, Some(&mirror));
        // Two mirrors are a rotation: on the plain side.
        let turned = mapped_rep_identity(u32::MAX, Some(&(mirror * mirror)));
        assert_eq!(plain, turned);
        assert_eq!(
            (mirrored_twin(plain), mirrored_twin(mirrored)),
            (mirrored, plain)
        );
        assert_eq!(
            [plain, mirrored].map(mapped_rep_source),
            [u32::MAX, u32::MAX]
        );
        assert_eq!(*mapped_source_indices(plain, &[0, 1, 2]), [0, 1, 2]);
        assert_eq!(*mapped_source_indices(mirrored, &[0, 1, 2]), [0, 2, 1]);
    }
}
