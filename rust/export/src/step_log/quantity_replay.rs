// SPDX-License-Identifier: MPL-2.0
//! Replay a quantity edit with its unit provenance for the type writer (#15104).
use super::base::{BaseSets, QSet, Quantity};
use super::overlay::{Op, Overlay};
use super::wire::{LogMutation, QuantUnitEdit};

#[derive(Debug, Clone)]
pub(crate) struct QuantMut {
    pub(crate) op: Op,
    pub(crate) value: Option<f64>,
    pub(crate) quantity_type: Option<u8>,
    /// Occurrences use the explicit unit flag on the current record (#14673).
    pub(crate) names_unit: bool,
    /// Unit symbol or IFC unit name supplied by the edit (or recorded for `unitFromFile`).
    pub(crate) unit: Option<String>,
    /// Explicitly cleared an inherited source unit (`unitRemoved: true`).
    pub(crate) unit_removed: bool,
    /// Log carried `unitFromFile: true` (must validate `unit` + `unit_si_scale` against target file).
    pub(crate) unit_from_file: bool,
    /// Log carried `unitFromFile: "unused"` (kind change left the source unit unused).
    pub(crate) unit_from_file_unused: bool,
    /// Recorded SI scale (`unitSiScale`), when present on the wire (#14755).
    pub(crate) unit_si_scale: Option<f64>,
}

impl QuantMut {
    pub(crate) fn deleted() -> Self {
        Self {
            op: Op::Delete,
            value: None,
            quantity_type: None,
            names_unit: false,
            unit: None,
            unit_removed: false,
            unit_from_file: false,
            unit_from_file_unused: false,
            unit_si_scale: None,
        }
    }

    pub(crate) fn set_resolved(value: f64, ty: u8, edit: QuantUnitEdit, prev: Option<&Self>, names_unit: bool) -> Self {
        let prev_set = prev.filter(|p| p.op == Op::Set);
        let (unit, unit_removed, unit_from_file, unit_from_file_unused, unit_si_scale) = match edit {
            QuantUnitEdit::FromFile { symbol, si_scale } => (symbol, false, true, false, si_scale),
            QuantUnitEdit::FromFileUnused => (None, false, false, true, None),
            QuantUnitEdit::Removed => (None, true, false, false, None),
            QuantUnitEdit::Named { symbol, si_scale } => (Some(symbol), false, false, false, si_scale),
            QuantUnitEdit::Inherit => match prev_set {
                Some(p) if p.unit_removed => (None, true, false, false, None),
                Some(p) if p.unit_from_file && p.quantity_type != Some(ty) => (None, false, false, true, None),
                Some(p) => (p.unit.clone(), false, p.unit_from_file, p.unit_from_file_unused, p.unit_si_scale),
                None => (None, false, false, false, None),
            },
        };
        Self {
            op: Op::Set,
            value: Some(value),
            quantity_type: Some(ty),
            names_unit,
            unit,
            unit_removed,
            unit_from_file,
            unit_from_file_unused,
            unit_si_scale,
        }
    }
}

impl Overlay {
    /// `setQuantity`.
    pub(crate) fn set_quantity(
        &mut self,
        base: &mut BaseSets<'_, '_>,
        e: u32,
        set: &str,
        quantity: Quantity,
        mutation: &LogMutation,
    ) {
        // A set masked by `deleteQuantitySet` is re-created, not edited in place (#14918).
        let in_base = self.base_has_qset(base, e, set);
        let in_new = self.new_qsets.get(&e).is_some_and(|s| s.iter().any(|q| q.name == set));
        if !in_base && !in_new {
            self.put_new_qset(e, QSet { name: set.to_string(), source: None, quantities: vec![quantity.clone()] });
        } else if in_new {
            let qset = self.new_qsets.get_mut(&e).and_then(|s| s.iter_mut().find(|q| q.name == set)).expect("checked");
            match qset.quantities.iter_mut().find(|q| q.name == quantity.name) {
                Some(slot) => *slot = quantity.clone(),
                None => qset.quantities.push(quantity.clone()),
            }
        }
        let entry = QuantMut::set_resolved(
            quantity.value,
            quantity.ty,
            mutation.quantity_unit_edit(),
            self.quants.get(&(e, set.to_string(), quantity.name.clone())),
            mutation.unit.is_some(),
        );
        self.set_quant(e, set, &quantity.name, entry);
        self.touch(e, set, true);
    }
}
