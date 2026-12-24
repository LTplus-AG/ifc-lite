// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A second cut for openings in a host whose surface has gaps (#14572).

use super::ClippingProcessor;
use crate::diagnostics::BoolOp;
use crate::kernel::{budget, mesh_bridge::subtract_from_capped};
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::Mesh;

impl ClippingProcessor {
    /// `cut` is `host` minus `cutters`. Closed, it comes back as it is. Open, the
    /// cut is made again with the gaps of the host capped, and the one with less
    /// open edge is returned. An open result is recorded, as
    /// [`Self::record_topology_tear`] does.
    pub(super) fn recut_open_host(&self, cut: Mesh, host: &Mesh, cutters: &[&Mesh]) -> Mesh {
        if cut.is_empty() || self.closed_or_hairline(&cut) {
            return cut;
        }
        // The first cut stands on its own, so the second must not use up the
        // work the element has left.
        let counters = budget::snapshot_counters();
        budget::begin();
        let capped = subtract_from_capped(host, cutters);
        budget::restore_counters(counters);
        let best = capped
            .map(|mesh| self.consolidate(mesh))
            .filter(|mesh| !mesh.is_empty() && self.validate_mesh(mesh))
            .filter(|mesh| open_length(mesh) < open_length(&cut))
            .unwrap_or(cut);
        self.record_topology_tear(BoolOp::Difference, &best);
        best
    }
}

/// The length of all open edges, in steps of the grid they are matched on. Unlike
/// their number it does not depend on where an edge is split.
fn open_length(mesh: &Mesh) -> f64 {
    EdgeLedger::build(mesh, VertexKey::GridDiv(1e-4), Degenerate::SkipTriangle)
        .unbalanced()
        .map(|(a, b, net)| {
            let square: f64 = (0..3).map(|k| (b[k] - a[k]) as f64).map(|d| d * d).sum();
            square.sqrt() * net.unsigned_abs() as f64
        })
        .sum()
}
