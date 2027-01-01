// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A template that copies are placed against.

use crate::types::mesh::MeshData;

/// Cached placement, reach, and inherited error of an active template anchor.
pub(super) struct Anchor {
    pub express_id: u32,
    pub rep_identity: u128,
    pub placement: ifc_lite_geometry::RelAnchor,
    pub scale: ifc_lite_geometry::TemplateScale,
    /// Joining changed it at its own size, so a larger copy may not share it (#14824).
    pub joined: bool,
}

/// True when `mesh` carries non-empty, finite positions, normals, indices, and origin.
pub(super) fn mesh_is_valid_template(m: &MeshData) -> bool {
    !m.positions.is_empty()
        && !m.indices.is_empty()
        && m.origin.iter().all(|v| v.is_finite())
        && m.positions.iter().all(|v| v.is_finite())
        && m.normals.iter().all(|v| v.is_finite())
}

impl Anchor {
    pub fn from_mesh(mesh: &MeshData, rtc: [f64; 3], inherited_error: [f64; 3], joined: bool) -> Option<Self> {
        let meta = mesh.instance.as_ref()?;
        if !mesh_is_valid_template(mesh) || !inherited_error.iter().all(|v| v.is_finite()) {
            return None;
        }
        let m_ref = ifc_lite_geometry::compose_instance_world_row_major(meta);
        let (mut world_reach, mut local_reach) = ([0.0f64; 3], [0.0f64; 3]);
        for p in mesh.positions.chunks_exact(3) {
            for k in 0..3 {
                let local = f64::from(p[k]);
                let world = mesh.origin[k] + local;
                if !world.is_finite() {
                    return None;
                }
                local_reach[k] = local_reach[k].max(local.abs());
                world_reach[k] = world_reach[k].max(world.abs());
            }
        }
        Some(Self {
            express_id: mesh.express_id,
            rep_identity: meta.rep_identity,
            scale: ifc_lite_geometry::TemplateScale::new(&m_ref),
            joined,
            placement: ifc_lite_geometry::RelAnchor::new(
                m_ref, rtc, world_reach, local_reach, inherited_error,
            ),
        })
    }
}
