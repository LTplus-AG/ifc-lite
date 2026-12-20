// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_processing::{MeshData, ProcessingSink};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;

/// Keep a fixed-size hash state per STEP id, even across batch boundaries.
/// Hash the payload as delivered, before any deferred colour updates. A digest
/// compares per-product mesh sequences, independent of inter-product order.
/// The inner mesh hash has the same scope and exclusions as perf_probe's FNV.
#[derive(Default)]
pub(super) struct Products {
    by_id: BTreeMap<u32, Sha256>,
    pub(super) array_bytes: usize,
    pub(super) capacity_bytes: usize,
    pub(super) largest_batch_bytes: usize,
    pub(super) batches: usize,
    pub(super) meshes: usize,
    pub(super) triangles: usize,
}

impl ProcessingSink for Products {
    fn on_batch(&mut self, meshes: &[MeshData], _: usize, _: usize) {
        let mut bytes = 0;
        for mesh in meshes {
            let fingerprint = super::fingerprint::mesh_fingerprint(std::slice::from_ref(mesh));
            self.by_id
                .entry(mesh.express_id)
                .or_default()
                .update(fingerprint);
            bytes += 4 * (mesh.positions.len() + mesh.normals.len() + mesh.indices.len());
            self.capacity_bytes +=
                4 * (mesh.positions.capacity() + mesh.normals.capacity() + mesh.indices.capacity());
            self.triangles += mesh.indices.len() / 3;
        }
        self.meshes += meshes.len();
        self.array_bytes += bytes;
        self.largest_batch_bytes = self.largest_batch_bytes.max(bytes);
        self.batches += 1;
    }
}

impl Products {
    pub(super) fn len(&self) -> usize {
        self.by_id.len()
    }

    pub(super) fn digest(&self) -> String {
        let mut hash = Sha256::new();
        for (id, meshes) in &self.by_id {
            hash.update(id.to_le_bytes());
            hash.update(meshes.clone().finalize());
        }
        hash.finalize()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect()
    }
}
