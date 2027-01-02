// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Keep the incidence limit alongside the generic `OperandTooLarge` failure
//! without changing the public failure type (#15111).

use super::{BoolFailure, ClippingProcessor};
use crate::kernel::budget::incidence_work::{self, Refusal};

/// An early cut may hit its own limit before later cuts exhaust the element.
/// Keep both causes attached to the corresponding failure records.
pub(crate) struct FailureBatch {
    pub(crate) failures: Vec<BoolFailure>,
    pub(crate) refusals: Vec<(usize, Refusal)>,
}

impl ClippingProcessor {
    /// Call before the failure of a tripped cut is recorded.
    #[cold]
    pub(super) fn note_work_refusal(&self) {
        let Some(refusal) = incidence_work::refusal() else { return };
        let mut notes = self.work_refusals.borrow_mut();
        // Once the element trips, all subsequent cuts see the same demand.
        if notes.last().is_none_or(|(_, last)| *last != refusal) {
            notes.push((self.failure_count(), refusal));
        }
    }

    /// The failures from `checkpoint` on were discarded.
    pub(super) fn truncate_work_refusals(&self, checkpoint: usize) {
        let mut notes = self.work_refusals.borrow_mut();
        while notes.last().is_some_and(|(index, _)| *index >= checkpoint) {
            notes.pop();
        }
    }

    pub(crate) fn take_failure_batch(&self) -> FailureBatch {
        FailureBatch {
            failures: self.failures.take(),
            refusals: self.work_refusals.take(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::csg::{GroupCut, GroupReject};
    use crate::kernel::mesh_bridge::opening_policy_witness_7024;

    #[test]
    fn issue_15111_a_discarded_failure_takes_its_named_limit_with_it() {
        let clipper = ClippingProcessor::new();
        let (plate, cutter) = opening_policy_witness_7024();
        let refuse = || {
            let cut = incidence_work::with_limit(0, || clipper.subtract_mesh(&plate, &cutter));
            assert!(matches!(cut, GroupCut::Rejected(GroupReject::BudgetTripped)));
        };
        refuse();
        refuse();
        clipper.truncate_failures(1);
        let batch = clipper.take_failure_batch();
        assert_eq!(batch.failures.len(), 1);
        let [(0, refusal)] = &batch.refusals[..] else { panic!("expected the first cut's refusal") };
        assert_eq!(refusal.budget, "incidence work per cut");
        assert_eq!(refusal.limit, 0);
        assert!(refusal.reached > 0);

        refuse();
        clipper.truncate_failures(0);
        assert!(clipper.take_failure_batch().refusals.is_empty());
        refuse();
        assert_eq!(clipper.take_failures().len(), 1);
        assert!(clipper.take_failure_batch().refusals.is_empty());
    }
}
