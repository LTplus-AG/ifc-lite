// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The CSG failures of one native geometry pass, folded job by job.

use super::csg_summary;
use ifc_lite_geometry::{BoolFailure, ItemFailureCounts, ItemFailures};
use rustc_hash::FxHashMap;
use std::collections::HashMap;

/// Every job's failures. Those of boolean items are only counted: products
/// share an item's records, so a pass must not hold a copy per product.
#[derive(Default)]
pub(super) struct CsgFailures {
    pub(super) records: FxHashMap<u32, Vec<BoolFailure>>,
    pub(super) items: ItemFailureCounts,
}

impl CsgFailures {
    /// Fold in what product `id` recorded and what its boolean items lost.
    pub(super) fn absorb(&mut self, id: u32, records: FxHashMap<u32, Vec<BoolFailure>>, items: &[ItemFailures]) {
        for (product_id, fails) in records {
            self.records.entry(product_id).or_default().extend(fails);
        }
        self.items.add(id, items);
    }

    pub(super) fn total(&self) -> usize {
        self.records.values().map(Vec::len).sum::<usize>() + self.items.total() as usize
    }

    pub(super) fn products(&self) -> u64 {
        self.items.products_with_failures(&self.records)
    }

    /// Report retained cuts separately from those that left the host uncut.
    pub(super) fn warn(&self) {
        let total_csg_failures = self.total();
        if total_csg_failures == 0 {
            return;
        }
        let mut by_reason: HashMap<&'static str, usize> =
            self.items.reasons().map(|(reason, count)| (reason, count as usize)).collect();
        for f in self.records.values().flatten() {
            *by_reason.entry(f.reason.label()).or_insert(0) += 1;
        }
        // Keep the existing #4067 accounting for the generic KernelError
        // label. The volume check has its own label even though it shares
        // that Rust variant. The suspect mesh was returned to the caller.
        let open_topology_accepted = *by_reason.get("KernelError").unwrap_or(&0);
        let opening_volume_accepted = *by_reason.get("OpeningVolumeOutOfRange").unwrap_or(&0);
        let dropped = total_csg_failures - open_topology_accepted - opening_volume_accepted;
        let mut breakdown: Vec<(&'static str, usize)> = by_reason.into_iter().collect();
        breakdown.sort_by(|a, b| b.1.cmp(&a.1));
        let breakdown = breakdown
            .iter()
            .map(|(reason, count)| format!("{reason}={count}"))
            .collect::<Vec<_>>()
            .join(" ");
        tracing::warn!(target: "ifc_lite_processing::processor",
            total_csg_failures,
            products_with_failures = self.products(),
            dropped,
            open_topology_accepted,
            opening_volume_accepted,
            %breakdown,
            "{}",
            csg_summary::warning(dropped, open_topology_accepted, opening_volume_accepted)
        );
    }
}
