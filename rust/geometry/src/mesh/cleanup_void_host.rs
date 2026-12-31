// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Pre-cut degenerate-triangle cleanup for void hosts (#14763).

use crate::mesh::Mesh;
use crate::mesh_check::{
    signed_volume_about, surface_area, volume_reference, Degenerate, EdgeLedger, VertexKey,
};

/// Maximum relative volume or surface-area drift allowed when escalating a
/// void host from index-only cleanup to watertight T-junction repair (#14763).
const MAX_VOID_HOST_RELATIVE_CHANGE: f64 = 1.0e-6;

impl Mesh {
    /// Pre-cut cleanup for a void host (#14763).
    ///
    /// Runs [`Self::clean_degenerate_exact_indexed`] first so meshes already
    /// closed under index-only repair stay bit-identical. If the host was
    /// closed before cleanup and index-only cleanup left it open (for example,
    /// a non-exact-collinear sub-grid sliver or a flat-shaded
    /// `IfcPolygonalFaceSet` whose neighbours do not share vertex indices),
    /// retries from the pre-cleanup mesh with
    /// [`Self::clean_degenerate_watertight_deep`] and adopts that result only when
    /// it drops all sub-grid slivers, stays closed without degrading edge
    /// pairing, and preserves signed volume and surface area.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(crate) fn clean_degenerate_void_host(&mut self) {
        if !self.needs_degenerate_cleanup() {
            return;
        }
        let before_ledger = closed_edge_ledger(self);
        let before = before_ledger.as_ref().map(|_| self.clone());
        self.clean_degenerate_exact_indexed();
        let (Some(before_ledger), Some(mut repaired)) = (before_ledger, before) else {
            return;
        };
        if keeps_closure(self, before_ledger.strictly_paired()) {
            return;
        }
        let Some(metrics) = HostMetrics::measure(&repaired, &before_ledger) else {
            return;
        };
        repaired.clean_degenerate_watertight_deep();
        if metrics.adopts(&repaired) {
            *self = repaired;
        }
    }
}

struct HostMetrics {
    strictly_paired: bool,
    origin: [f64; 3],
    volume: f64,
    area: f64,
}

impl HostMetrics {
    fn measure(mesh: &Mesh, ledger: &EdgeLedger) -> Option<Self> {
        let area = surface_area(mesh)?;
        if area <= 0.0 {
            return None;
        }
        let origin = volume_reference(mesh);
        let volume = signed_volume_about(mesh, &origin);
        if !volume.is_finite() {
            return None;
        }
        Some(Self {
            strictly_paired: ledger.strictly_paired(),
            origin,
            volume,
            area,
        })
    }

    fn adopts(&self, after: &Mesh) -> bool {
        if !finite_valid_mesh(after) || after.needs_degenerate_cleanup() {
            return false;
        }
        let Some(after_area) = surface_area(after) else {
            return false;
        };
        if (after_area - self.area).abs() > MAX_VOID_HOST_RELATIVE_CHANGE * self.area {
            return false;
        }
        let after_volume = signed_volume_about(after, &self.origin);
        if !after_volume.is_finite()
            || (after_volume - self.volume).abs()
                > MAX_VOID_HOST_RELATIVE_CHANGE * self.volume.abs()
        {
            return false;
        }
        keeps_closure(after, self.strictly_paired)
    }
}

fn finite_valid_mesh(mesh: &Mesh) -> bool {
    if !mesh.positions.len().is_multiple_of(3)
        || !mesh.indices.len().is_multiple_of(3)
        || mesh.indices.is_empty()
    {
        return false;
    }
    let vertex_count = mesh.positions.len() / 3;
    mesh.indices.iter().all(|&i| {
        let idx = i as usize;
        if idx >= vertex_count {
            return false;
        }
        let base = idx * 3;
        mesh.positions[base].is_finite()
            && mesh.positions[base + 1].is_finite()
            && mesh.positions[base + 2].is_finite()
    })
}

fn closed_edge_ledger(mesh: &Mesh) -> Option<EdgeLedger> {
    if !finite_valid_mesh(mesh) {
        return None;
    }
    let ledger = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    (!ledger.is_empty() && ledger.directed_closed()).then_some(ledger)
}

fn keeps_closure(mesh: &Mesh, strictly_paired: bool) -> bool {
    if !finite_valid_mesh(mesh) {
        return false;
    }
    let ledger = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
    if ledger.is_empty() {
        return false;
    }
    if strictly_paired {
        ledger.strictly_paired()
    } else {
        ledger.directed_closed()
    }
}
