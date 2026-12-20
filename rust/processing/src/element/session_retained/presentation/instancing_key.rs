// SPDX-License-Identifier: MPL-2.0
//! Stable, length-delimited little-endian bytes; no geometric tolerance.
use super::ShapePart;
use sha2::{Digest, Sha256};

pub(super) fn instance_key(representation_map: u32, part: &ShapePart) -> [u8; 32] {
    let mut hash = Sha256::new();
    // Keep ordinary mapped products byte-compatible. Version 2 identifies
    // both optional fields before their fixed-width payloads (#14170).
    let fields = u8::from(part.layer.is_some()) | (u8::from(part.capped_volume_m3.is_some()) << 1);
    if fields == 0 {
        hash.update(b"ifc-lite.retained-instance/1");
    } else {
        hash.update(b"ifc-lite.retained-instance/2");
        hash.update([fields]);
    }
    hash.update(representation_map.to_le_bytes());
    if let Some(layer) = part.layer {
        hash.update(layer.index.to_le_bytes());
        hash.update(layer.material_id.to_le_bytes());
    }
    if let Some(volume) = part.capped_volume_m3 {
        hash.update(volume.to_le_bytes());
    }
    hash.update((part.positions.len() as u64).to_le_bytes());
    for value in &part.positions { hash.update(value.to_le_bytes()); }
    hash.update((part.indices.len() as u64).to_le_bytes());
    for value in &part.indices { hash.update(value.to_le_bytes()); }
    match &part.normals {
        None => hash.update([0]),
        Some(values) => {
            hash.update([1]);
            hash.update((values.len() as u64).to_le_bytes());
            // M11-N publishes world-axis normals. Candidates are proper rigid
            // frames, so their transpose maps these back to object axes. Reading
            // the column-major frame with the canonical row-major vector helper
            // performs that transpose without recomposing placement (#7955).
            for normal in values.chunks_exact(3) {
                let local = ifc_lite_geometry::math::mat4::transform_vector(
                    &part.world_from_object, [normal[0], normal[1], normal[2]]);
                // `+ 0.` maps -0.0 to +0.0: a sign-only zero is the same normal and
                // must not split the key between two placements of one map.
                for value in local { hash.update((value + 0.).to_le_bytes()); }
            }
        }
    }
    match &part.faces {
        None => hash.update([0]),
        Some(faces) => {
            hash.update([1]);
            hash.update((faces.table.len() as u64).to_le_bytes());
            for key in &faces.table {
                hash.update(key.item.to_le_bytes());
                hash.update(key.via.to_le_bytes());
                hash.update((key.role.len() as u64).to_le_bytes());
                hash.update(key.role.as_bytes());
            }
            hash.update((faces.triangles.len() as u64).to_le_bytes());
            for index in &faces.triangles { hash.update(index.to_le_bytes()); }
        }
    }
    hash.finalize().into()
}

#[cfg(test)]
mod tests {
    use super::{instance_key, ShapePart};

    fn part(normal: [f64; 3]) -> ShapePart {
        ShapePart { layer: None, capped_volume_m3: None, positions: vec![0., 0., 0., 1., 0., 0., 0., 1., 0.],
            indices: vec![0, 1, 2], revision_local_faces: vec![0],
            world_from_object: [1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1., 0., 0., 0., 0., 1.],
            curved: false, halfspace_clipped: false, normals: Some(normal.repeat(3)), appearance: None, faces: None,
            instance_key: None, source_exact: false, surface: None }
    }

    // #14048: -0.0 and +0.0 hashed as different bytes, splitting one instance into two keys.
    #[test]
    fn signed_zero_normals_share_one_instance_key() {
        // Every term of each tangential component is then -0.0, so the transform keeps the sign.
        assert_eq!(instance_key(7, &part([-0., -0., -1.])), instance_key(7, &part([0., 0., -1.])));
        assert_ne!(instance_key(7, &part([0., 0., -1.])), instance_key(7, &part([0., 0., 1.])));
    }
}
