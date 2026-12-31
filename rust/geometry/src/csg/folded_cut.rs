// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A second cut for an opening that stays open where the snap grid folded a thin
//! triangle (#14980).

use super::{opening_pairing::Pairing, ClippingProcessor};
use crate::kernel::mesh_bridge::{folds_on_grid, subtract_on_fine_grid, SNAP_GRID};
use crate::mesh::Mesh;
use crate::mesh_check::{
    directed_closed_exact, signed_volume_about, surface_area, volume_reference, Degenerate,
    EdgeLedger, VertexKey,
};

impl ClippingProcessor {
    /// The cut of `batch` made again on the finer grid, with its closure verdict.
    ///
    /// `None` unless `first` is open, a triangle of the operands folded, and the
    /// second cut is closed, of the right volume and refused by no check. A closed
    /// first cut therefore always stands. An open host is not tried: its cut is
    /// open anyway, and [`Self::recut_open_host`] is there for it.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn recut_folded(&self, first: &Mesh, batch: Pairing<'_>) -> Option<(Mesh, Option<bool>)> {
        let Pairing { host, cutters, .. } = batch;
        let folded = !cutters.is_empty()
            && !first.is_empty()
            && (folds_on_grid(host) || cutters.iter().any(|c| folds_on_grid(c)));
        if !folded || is_closed(first) || !directed_closed_exact(host) {
            return None;
        }
        // The kernel leaves out a broken triangle of a cutter. A volume cannot.
        let whole = |c: &Mesh| c.indices.len().is_multiple_of(3) && self.validate_mesh(c);
        if !cutters.iter().all(|c| whole(c)) {
            return None;
        }
        let raw = subtract_on_fine_grid(host, cutters)?;
        let failures = self.failure_count();
        let second = self.first_accepted(self.consolidate_cut(raw, true, batch, false));
        // About a mesh that is not the result yet.
        self.truncate_failures(failures);
        second.ok().filter(|(cut, _)| is_closed(cut) && fits(cut, first, host, cutters))
    }
}

/// Every edge has its counterpart, bit for bit. A negative zero is a zero.
fn is_closed(mesh: &Mesh) -> bool {
    let edges = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
    !edges.is_empty() && edges.directed_closed()
}

/// Whether `cut` holds what is left of `host`: no more than there was, no less than
/// without all of the `cutters`, and as much as the `first` cut, whose open seams are
/// too narrow to hide a missing piece. Each face may be one step of the grid off.
fn fits(cut: &Mesh, first: &Mesh, host: &Mesh, cutters: &[&Mesh]) -> bool {
    let Some(area) = surface_area(host) else { return false; };
    let about = volume_reference(host);
    let volume = |m: &Mesh| signed_volume_about(m, &about);
    let (left, whole) = (volume(cut), volume(host).abs());
    let removed: f64 = cutters.iter().map(|c| volume(c).abs()).sum();
    let slack = area * SNAP_GRID;
    left > 0.0
        && left <= whole + slack
        && left >= whole - removed - slack
        && (left - volume(first)).abs() <= slack
}

#[cfg(test)]
#[path = "folded_cut_tests.rs"]
mod tests;
