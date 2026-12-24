// SPDX-License-Identifier: MPL-2.0
//! What a source set says about itself and the overlay does not carry: its
//! `Description` and, for a quantity set, its `MethodOfMeasurement`, which a
//! regenerated copy keeps (`step-property-set-source-text.ts`, #12371).

use ifc_lite_core::slot;

use super::cow::SourceSets;
use super::lines::read_slots;
use super::live_members::current_line;
use super::pass::Pass;
use super::values::Unwritable;

/// `sourceSetText`: the raw slots of source set `set` between its Name and its
/// members, as this export would write them (an edited or cleared text is the
/// one kept), or `None` when the record cannot be read.
pub(super) fn source_set_text(pass: &Pass<'_, '_>, set: u32, quantity: bool) -> Result<Option<String>, Unwritable> {
    let Some((_, slots)) = current_line(pass, set)?.and_then(|line| read_slots(&line)) else { return Ok(None) };
    let members = if quantity { slot::IfcElementQuantity::QUANTITIES } else { slot::IfcPropertySet::HAS_PROPERTIES };
    Ok(slots.get(slot::IfcPropertySet::DESCRIPTION.index()..members.index()).map(|texts| texts.join(",")))
}

impl<M> SourceSets<M> {
    /// Note what a source set for regenerated set `name` says. Two sets of one
    /// name keep it only when they agree (`sameSourceText`).
    pub(super) fn note_text(&mut self, name: &str, text: Option<String>) {
        match self.texts.get_mut(name) {
            None => {
                self.texts.insert(name.to_string(), text);
            }
            Some(known) if *known != text => *known = None,
            Some(_) => {}
        }
    }

    /// The slots regenerated set `name` keeps from its source sets.
    pub(super) fn text(&self, name: &str) -> Option<&str> {
        self.texts.get(name)?.as_deref()
    }
}
