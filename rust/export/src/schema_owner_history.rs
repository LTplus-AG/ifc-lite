// SPDX-License-Identifier: MPL-2.0
//! `IfcRoot.OwnerHistory` on a downgrade to IFC2X3 (#4686).
//!
//! OwnerHistory is OPTIONAL in IFC4 and IFC4X3 but MANDATORY in IFC2X3, so a
//! record the source wrote with `$` there is invalid once the header says
//! IFC2X3. The downgrade reuses an `IfcOwnerHistory` the export already
//! writes; it never invents one, because an owner history asserts who made
//! the model with which application and when, and the source did not say.
//! When the export keeps none, the slot stays `$` and the record is counted,
//! so the caller can report that the file is not valid IFC2X3.
//!
//! Twin of `packages/export/src/schema-converter-owner-history.ts`.

use ifc_lite_core::slot;

use crate::step_slot::slot_is;

/// The owner history a downgrade writes into `$` OwnerHistory slots, and how
/// many records it could not fill. One per export: the exporter resolves the
/// reference before the first record and reads [`Self::unfilled`] after the
/// last.
pub(crate) struct OwnerHistoryFill {
    reference: Option<u32>,
    unfilled: usize,
}

impl OwnerHistoryFill {
    /// `reference` is the express id, as written in the OUTPUT, of an
    /// `IfcOwnerHistory` the export writes, or `None` when it writes none.
    pub(crate) fn new(reference: Option<u32>) -> Self {
        Self { reference, unfilled: 0 }
    }

    /// Switch to `reference` when there is one; otherwise keep the current
    /// reference. A merged export calls this per model, so a model without an
    /// owner history of its own reuses one an earlier model wrote.
    pub(crate) fn prefer(&mut self, reference: Option<u32>) {
        if reference.is_some() {
            self.reference = reference;
        }
    }

    /// Records written with `$` in a mandatory OwnerHistory slot because
    /// there was no reference to write.
    pub(crate) fn unfilled(&self) -> usize {
        self.unfilled
    }

    /// The warning for [`Self::unfilled`], or `None` when every slot was
    /// filled. Same text as the TypeScript twin's.
    pub(crate) fn unfilled_warning(&self) -> Option<String> {
        (self.unfilled > 0).then(|| {
            format!(
                "{} record(s) keep $ in OwnerHistory, which IFC2X3 requires, because the \
                 export writes no IfcOwnerHistory to point them at; the file is not valid \
                 IFC2X3 (#4686).",
                self.unfilled
            )
        })
    }

    /// Fill the inherited slot of an IfcRoot record, reporting whether it changed.
    pub(crate) fn fill(&mut self, slots: &mut [String]) -> bool {
        let Some(owner) = slots.get_mut(slot::IfcRoot::OWNER_HISTORY.index()) else { return false };
        if !slot_is(owner, "$") {
            return false;
        }
        let Some(reference) = self.reference else {
            self.unfilled += 1;
            return false;
        };
        *owner = format!("#{reference}");
        true
    }
}
