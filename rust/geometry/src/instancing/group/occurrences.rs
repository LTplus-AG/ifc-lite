// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The placement frame and exact-tier occurrence verification, split out of
//! `group.rs` so `collate_refs_impl` stays within the function-length budget.
//! `group.rs` keeps the grouping policy and the flat-path fallback.
//!
//! The same-shape guard below reads the position count and the index buffer and
//! no per-vertex values; `crate::instancing`'s correctness contract says why
//! normals are not among them and where a normals-only difference is kept
//! apart instead (#8287).

use super::super::collate::{
    compose_world, mat4_to_row_major_f32, to_post_rtc, InstanceMeshRef, InstanceOccurrence,
};
use super::super::verify::verify_pairing;
use nalgebra::Matrix4;

/// The post-RTC placement frame, plus the optional baked basis that
/// occurrences are verified in. The compatibility entry point still emits
/// native transforms, including when a group falls back.
pub(super) struct Frame {
    rtc: [f64; 3],
    basis: Option<(Matrix4<f64>, Matrix4<f64>)>,
    emit_in_basis: bool,
}

impl Frame {
    pub(super) fn new(
        rtc: [f64; 3],
        baked_basis: Option<&Matrix4<f64>>,
        emit_in_basis: bool,
    ) -> Option<Self> {
        // A singular basis has no B · rel · B⁻¹. Reject the collation before
        // comparing native placements with vertices in another frame.
        let basis = match baked_basis {
            Some(b) => Some((*b, b.try_inverse()?)),
            None => None,
        };
        Some(Self {
            rtc,
            basis,
            emit_in_basis,
        })
    }

    pub(super) fn placement(&self, mesh: &InstanceMeshRef) -> Matrix4<f64> {
        // The grouping pass inserts an index only for Some(instanceable meta).
        let meta = mesh
            .instance_meta
            .expect("group members have placement metadata");
        to_post_rtc(compose_world(meta), self.rtc)
    }

    fn baked(&self, native: Matrix4<f64>) -> Matrix4<f64> {
        self.basis
            .as_ref()
            .map_or(native, |(b, inv)| b * native * inv)
    }

    /// A rejected group can still place its pose-only members.
    pub(super) fn emit(&self, native: Matrix4<f64>) -> Matrix4<f64> {
        if self.emit_in_basis {
            self.baked(native)
        } else {
            native
        }
    }

    /// An exact-tier mismatch rejects all tentative pairings (#3666).
    pub(super) fn verified_occurrences(
        &self,
        meshes: &[InstanceMeshRef],
        members: &[usize],
        template_index: usize,
        reference: Matrix4<f64>,
        inverse: Matrix4<f64>,
    ) -> Option<Vec<InstanceOccurrence>> {
        let template = &meshes[template_index];
        let mut occurrences = Vec::with_capacity(members.len());
        for &i in members {
            let mesh = &meshes[i];
            if i == template_index {
                // Preserve the original floating-point product even for the
                // template itself, which needs no second vertex walk.
                occurrences.push(InstanceOccurrence {
                    mesh_index: i,
                    transform: mat4_to_row_major_f32(&(reference * inverse)),
                });
                continue;
            }
            // A group can mix rigid and exact members. Only placeholders
            // and members with their own canonical transform are pose-only.
            let exact = !mesh.positions.is_empty()
                && mesh
                    .instance_meta
                    .and_then(|m| m.canonical_transform)
                    .is_none();
            // Baking moves positions but never changes topology.
            if exact
                && (mesh.positions.len() != template.positions.len()
                    || mesh.indices != template.indices)
            {
                return None;
            }
            let native = self.placement(mesh) * inverse;
            let baked = self.baked(native);
            // A measured rep_identity collision had the same counts. Check
            // the actual reconstruction with the very matrix we will emit.
            if exact
                && !verify_pairing(
                    template.origin,
                    template.positions,
                    mesh.origin,
                    mesh.positions,
                    &baked,
                )
            {
                return None;
            }
            occurrences.push(InstanceOccurrence {
                mesh_index: i,
                transform: mat4_to_row_major_f32(if self.emit_in_basis { &baked } else { &native }),
            });
        }
        Some(occurrences)
    }
}
