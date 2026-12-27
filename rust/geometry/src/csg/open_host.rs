// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A second cut for openings in a host whose surface has gaps (#14572).

use super::ClippingProcessor;
use crate::diagnostics::BoolOp;
use crate::kernel::mesh_bridge::subtract_from_capped;
use crate::mesh_check::{closure_grid_in_units, Degenerate, EdgeLedger};
use crate::Mesh;

impl ClippingProcessor {
    /// The cut of `cutters` from `host`, made again with the gaps of the host
    /// capped. `first` is the open cut to improve on, `None` where the accept gates
    /// refused it. `None` where the second one is refused or has no less open edge.
    pub(super) fn recut_open_host(&self, first: Option<&Mesh>, host: &Mesh, cutters: &[&Mesh]) -> Option<Mesh> {
        // The kernel leaves out a triangle that names no vertex; the edge walk over
        // the host's gaps cannot.
        if !self.validate_mesh(host) {
            return None;
        }
        let capped = self.consolidate(subtract_from_capped(host, cutters)?);
        let usable = !capped.is_empty() && self.validate_mesh(&capped) && !self.is_refused(&capped);
        (usable && first.is_none_or(|first| is_less_open(&capped, first, self.length_unit_scale))).then_some(capped)
    }

    /// Whether the accept gates refuse `mesh`, without a record of it: it is not
    /// the result yet.
    fn is_refused(&self, mesh: &Mesh) -> bool {
        let failures = self.failure_count();
        let refused = self.accept_gates_reject(BoolOp::Difference, mesh);
        self.truncate_failures(failures);
        refused
    }
}

/// Whether the open edges of `mesh` are surely shorter than those of `other`. Both
/// ends of an edge lie up to 0.87 steps from where they were, and a part of a step is
/// left off, so the length of each is known to 3 steps.
fn is_less_open(mesh: &Mesh, other: &Mesh, length_unit_scale: f64) -> bool {
    let ((length, edges), (most, others)) = (
        open_edges(mesh, length_unit_scale),
        open_edges(other, length_unit_scale),
    );
    length.saturating_add(edges.saturating_add(others).saturating_mul(3)) < most
}

/// The length of all open edges, in steps of the 0.1 mm closure grid measured in
/// the processor's length unit (`length_unit_scale`), and their number. Unlike
/// the number, the length hardly depends on where an edge is split. The edges
/// come in no fixed order, so whole numbers are added: their sum has none either.
fn open_edges(mesh: &Mesh, length_unit_scale: f64) -> (u64, u64) {
    let (mut length, mut edges) = (0u64, 0u64);
    let ledger = EdgeLedger::build(
        mesh,
        closure_grid_in_units(length_unit_scale),
        Degenerate::SkipTriangle,
    );
    for (a, b, net) in ledger.unbalanced() {
        let [x, y, z] = [0, 1, 2].map(|k| b[k].abs_diff(a[k]) as f64);
        let net = net.unsigned_abs();
        length = length.saturating_add(((x * x + y * y + z * z).sqrt() as u64).saturating_mul(net));
        edges = edges.saturating_add(net);
    }
    (length, edges)
}

#[cfg(test)]
#[path = "open_host_tests.rs"]
mod tests;
