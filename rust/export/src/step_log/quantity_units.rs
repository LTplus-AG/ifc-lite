// SPDX-License-Identifier: MPL-2.0
//! The unit of an edited quantity (#14673): the one its record states, the one
//! an edit names, and what a log says about either (`quantity-explicit-unit.ts`,
//! `quantity-unit-size.ts`, `keptQuantityUnits`). An edit changes the number,
//! not the unit it is measured in, so a quantity keeps the unit of its record
//! until an edit removes it, names another one or gives it another kind.

use std::collections::HashMap;

use ifc_lite_core::project_units::named::{is_same_size, standard_unit};
use serde_json::Value;

use super::base::{qty, Quantity};
use super::generate_quantities::quantity_entity;
use super::jsval::{js_number_to_string, JsVal};
use super::overlay::{Op, QuantMut};
use super::unit_records::{declared_unit, Read, Record};
use super::wire::LogMutation;

/// `IfcPhysicalSimpleQuantity.Unit`.
const UNIT_SLOT: usize = 2;

/// The `Unit` a record states: symbol and size, or `None` for one that cannot be read.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct OwnUnit(pub(crate) Option<(String, f64)>);

/// The `UnitType` of the values of kind `ty`; a count and a number have none.
fn unit_type(ty: u8) -> Option<&'static str> {
    Some(match ty {
        qty::LENGTH => "LENGTHUNIT",
        qty::AREA => "AREAUNIT",
        qty::VOLUME => "VOLUMEUNIT",
        qty::WEIGHT => "MASSUNIT",
        qty::TIME => "TIMEUNIT",
        _ => return None,
    })
}

/// The unit record `attrs` of a quantity of kind `ty` states, read through `read`.
pub(crate) fn own_unit(read: Read<'_>, ty: u8, attrs: &[JsVal]) -> Option<OwnUnit> {
    let id = match attrs.get(UNIT_SLOT)? {
        JsVal::Null => return None,
        slot => slot.as_num(),
    };
    let expected = unit_type(ty).filter(|_| matches!(ty, qty::LENGTH | qty::AREA | qty::VOLUME));
    let unit = id.and_then(|id| declared_unit(read, id as u32, true)).filter(|unit| expected.is_none() || unit.unit_type.as_deref() == expected);
    let value = unit.and_then(|unit| unit.value).filter(|value| value.si_scale.is_finite() && value.si_scale > 0.0);
    Some(OwnUnit(value.map(|value| (value.symbol, value.si_scale))))
}

impl Quantity {
    /// Symbol and size of the unit its record states, when that can be read.
    pub(crate) fn own_value(&self) -> Option<(&str, f64)> {
        self.own.as_ref()?.0.as_ref().map(|(symbol, scale)| (symbol.as_str(), *scale))
    }

    fn own_symbol(&self) -> Option<&str> {
        self.own_value().map(|(symbol, _)| symbol)
    }

    /// The row with the edit `m` on top; its own unit goes when it no longer describes the value (`keptExplicitUnit`).
    pub(crate) fn edited(&self, m: &QuantMut) -> Quantity {
        let ty = m.quantity_type.unwrap_or(self.ty);
        let other = m.unit.is_some() && m.unit.as_deref() != self.own_symbol();
        Quantity {
            name: self.name.clone(),
            ty,
            value: m.value.unwrap_or(self.value),
            unit: if m.unit_removed { None } else { m.unit.clone().or_else(|| self.unit.clone()) },
            own: self.own.clone().filter(|_| !m.unit_removed && !other && ty == self.ty),
        }
    }

    /// `saysTheSame`: whether the row is what `record` says.
    pub(crate) fn is_record(&self, (class, attrs): &Record, value: Option<f64>) -> bool {
        class == quantity_entity(self.ty)
            && value == Some(self.value)
            && (self.unit.is_none() || self.unit.as_deref() == self.own_symbol())
            && (self.own.is_some() || matches!(attrs.get(UNIT_SLOT), None | Some(JsVal::Null)))
    }
}

/// What a regenerated quantity takes over from its source record.
#[derive(Clone, Copy, Default)]
pub(crate) enum KeptUnit {
    #[default]
    None,
    Keep(u32),
    /// It changed its kind and lost the unit, `None` for one that is no reference or cannot be told.
    Dropped(Option<u32>),
}

/// The members of a source set by name: their classes, and the `Unit` they state. An inner `None` is one that cannot
/// be told: it is no reference, or the name occurs twice and nothing says which of the two an edited row is.
pub(crate) struct SourceUnits<'r>(HashMap<&'r str, (Vec<&'r str>, Option<Option<u32>>)>);

impl<'r> SourceUnits<'r> {
    pub(crate) fn of(members: impl Iterator<Item = &'r Record>) -> Self {
        let mut units: HashMap<&str, (Vec<&str>, Option<Option<u32>>)> = HashMap::new();
        for (class, attrs) in members {
            let Some(name) = attrs.first().and_then(JsVal::as_str) else { continue };
            let unit = match attrs.get(UNIT_SLOT) {
                None | Some(JsVal::Null) => None,
                Some(slot) => Some(slot.as_num().map(|id| id as u32)),
            };
            match units.get_mut(name) {
                None => {
                    units.insert(name, (vec![class], unit));
                }
                Some((classes, known)) => {
                    classes.push(class);
                    if known.is_some() || unit.is_some() {
                        *known = Some(None);
                    }
                }
            }
        }
        Self(units)
    }

    /// `keptQuantityUnits`: an edit that repeats the symbol shown for the file's own unit means that unit.
    pub(crate) fn kept(&self, row: &Quantity, edit: Option<&QuantMut>) -> KeptUnit {
        if edit.is_some_and(|m| m.unit_removed || (m.unit.is_some() && m.unit.as_deref() != row.own_symbol())) {
            return KeptUnit::None;
        }
        match self.0.get(row.name.as_str()) {
            Some((classes, Some(unit))) if classes.contains(&quantity_entity(row.ty)) => unit.map_or(KeptUnit::None, KeptUnit::Keep),
            Some((_, Some(unit))) if edit.is_some() => KeptUnit::Dropped(*unit),
            _ => KeptUnit::None,
        }
    }
}

/// A unit as a record of the log states it (`RecordedUnit`).
pub(crate) struct Recorded<'m> {
    /// The kind of the quantity does not use the unit of its record.
    unused: bool,
    /// `None` when it cannot be read.
    symbol: Option<&'m str>,
    si_scale: Option<f64>,
    /// An edit named the unit, by the symbol of the file's own one.
    named: bool,
}

/// What an edit of a quantity says about its unit.
pub(crate) enum UnitRequest<'m> {
    /// Nothing, so it stays what it is.
    Same,
    Removed,
    Named(&'m str),
    Recorded(Recorded<'m>),
}

impl<'m> UnitRequest<'m> {
    /// `replayQuantityMutation`. An early log names no kind, and then the value keeps the unit it has.
    pub(crate) fn of(m: &'m LogMutation, current: Option<&'m Quantity>) -> Self {
        let from_file = m.unit_from_file.as_ref().filter(|v| !matches!(v, Value::Null | Value::Bool(false)));
        let unused = from_file.is_some_and(|v| v == "unused");
        if from_file.is_some() || (m.unit.is_some() && m.unit_si_scale.is_some()) {
            let symbol = m.unit.as_deref().filter(|_| !unused);
            return UnitRequest::Recorded(Recorded { unused, symbol, si_scale: m.unit_si_scale, named: from_file.is_none() });
        }
        if m.unit_removed == Some(true) {
            return UnitRequest::Removed;
        }
        let kept = current.filter(|_| m.quantity_type.is_none()).and_then(|q| q.unit.as_deref());
        m.unit.as_deref().or(kept).map_or(UnitRequest::Same, UnitRequest::Named)
    }

    /// `writeQuantityOverlay`: the unit the edit gives the quantity, and whether it takes the file's away. `own` is the
    /// quantity as the file states it, `before` what the edits said so far.
    pub(crate) fn settle(self, own: Option<&Quantity>, ty: u8, before: (Option<String>, bool), place: &dyn Fn() -> String) -> Result<(Option<String>, bool), String> {
        let recorded = match self {
            UnitRequest::Same => return Ok(before),
            UnitRequest::Removed => return Ok((None, true)),
            UnitRequest::Named(unit) => return Ok((Some(unit.to_string()), false)),
            UnitRequest::Recorded(recorded) => recorded,
        };
        if !recorded.named && own.is_some_and(|own| recorded.is_unit_of(own, ty)) {
            return Ok((None, false));
        }
        if recorded.unused {
            return Ok((None, true));
        }
        let Some(symbol) = recorded.symbol else {
            return Err(format!("Cannot restore the unit of quantity {}: the record has no symbol for it, and this file does not state such a unit there.", place()));
        };
        // In a file that states another unit there, or none, the symbol is written like one an edit names.
        if let Some(scale) = recorded.si_scale.filter(|&scale| !keeps_size(own, ty, symbol, scale)) {
            return Err(format!(
                "Cannot restore the unit of quantity {}: the recorded \"{symbol}\" is {} in SI units, and it would have another size in this file.",
                place(),
                js_number_to_string(scale)
            ));
        }
        Ok((Some(symbol.to_string()), false))
    }
}

impl Recorded<'_> {
    /// `isRecordedFileUnit`: a log can be replayed on another file, where a unit that only happens to be there, or has
    /// the symbol but another size, would change the size of the value.
    fn is_unit_of(&self, own: &Quantity, ty: u8) -> bool {
        let Some(OwnUnit(unit)) = &own.own else { return false };
        if (own.ty == ty) == self.unused {
            return false;
        }
        match (self.unused, self.symbol, unit) {
            (true, ..) | (_, None, None) => true,
            (_, Some(symbol), Some((known, scale))) => known == symbol && self.si_scale.is_none_or(|recorded| is_same_size(*scale, recorded)),
            _ => false,
        }
    }
}

/// `symbolKeepsSize`: where the file states a unit of that symbol, the symbol means that one; elsewhere it means the
/// unit everyone knows by it, and one nobody does is refused, never guessed.
fn keeps_size(own: Option<&Quantity>, ty: u8, symbol: &str, scale: f64) -> bool {
    let stated = own.filter(|own| own.ty == ty).and_then(Quantity::own_value).filter(|(known, _)| *known == symbol).map(|(_, size)| size);
    let known = || standard_unit(symbol, Some(unit_type(ty)?)).map(|unit| unit.si_scale);
    stated.or_else(known).is_some_and(|size| is_same_size(size, scale))
}

impl QuantMut {
    pub(crate) fn deleted() -> Self {
        QuantMut { op: Op::Delete, value: None, quantity_type: None, unit: None, unit_removed: false }
    }

    pub(crate) fn set(quantity: &Quantity, unit_removed: bool) -> Self {
        QuantMut { op: Op::Set, value: Some(quantity.value), quantity_type: Some(quantity.ty), unit: quantity.unit.clone(), unit_removed }
    }
}

#[cfg(test)]
#[path = "quantity_units_tests.rs"]
mod tests;
