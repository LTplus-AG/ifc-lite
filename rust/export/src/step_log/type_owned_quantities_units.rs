// SPDX-License-Identifier: MPL-2.0
//! Match explicit quantity unit edits against the current file (#15104).
use ifc_lite_core::slot;

use super::base::{qty, Quantity};
use super::jsval::JsVal;
use super::overlay::QuantMut;
use super::pass::Pass;
use super::quantity_unit_replay::{fixed_size, same_unit_size};
use super::type_owned_quantities_base::BaseUnitInfo;
use super::values::Unwritable;

/// Overlay edit metadata for one quantity claimed by a type-owned set instance.
#[derive(Debug, Clone)]
pub(super) struct TypeQuantityEdit {
    pub(super) unit: Option<String>,
    pub(super) unit_removed: bool,
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum UnitDecision<'a> {
    Kept,
    Removed,
    Dropped,
    Named(&'a str),
}

/// `editedQuantityUnit` (`unit-choice.ts`): keep the source unit while the
/// quantity keeps its kind (and an edit that repeats its symbol means that
/// unit); clear on `unitRemoved`; drop on kind change without a named unit.
pub(super) fn edited_quantity_unit<'a>(
    edit: Option<&'a TypeQuantityEdit>,
    same_kind: bool,
    symbol: Option<&str>,
) -> UnitDecision<'a> {
    if edit.is_some_and(|e| e.unit_removed) {
        return UnitDecision::Removed;
    }
    if let Some(named) = edit.and_then(|e| e.unit.as_deref()).filter(|&n| !(same_kind && symbol == Some(n))) {
        return UnitDecision::Named(named);
    }
    if same_kind {
        UnitDecision::Kept
    } else {
        UnitDecision::Dropped
    }
}

/// The record a simple quantity names as its `Unit`, when the log deleted it.
/// A copy must not name it, as in `members_of` (`quantity_sources.rs`).
pub(super) fn deleted_unit(pass: &Pass<'_, '_>, attrs: &[JsVal]) -> Option<u32> {
    attrs
        .get(slot::IfcPhysicalSimpleQuantity::UNIT.index())
        .and_then(JsVal::as_num)
        .filter(|n| n.is_finite() && n.fract() == 0.0 && (1.0..=u32::MAX as f64).contains(n))
        .map(|n| n as u32)
        .filter(|&id| pass.is_deleted(id))
}

/// A quantity of a native type definition as the projection reads it. Its unit
/// is in the definition's `base_units`.
pub(super) fn native_quantity(name: &str, ty: u8, value: f64) -> Quantity {
    Quantity {
        name: name.to_string(),
        ty,
        value,
        unit: None,
        unit_si_scale: None,
        explicit_unit: None,
        explicit_unit_si_scale: None,
        explicit_unit_unresolved: false,
    }
}

/// Whether two sets hold the same quantities in the same order. Units are left
/// to [`edit_changes_unit`]: an edit may repeat the unit of the file.
pub(super) fn same_quantities(a: &[Quantity], b: &[Quantity]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.name == y.name && x.ty == y.ty && x.value == y.value)
}

/// Whether `edit` alters the native `Unit` slot of a source quantity.
pub(super) fn edit_changes_unit(edit: &TypeQuantityEdit, base_unit: Option<&BaseUnitInfo>, same_kind: bool) -> bool {
    let has_base = base_unit.is_some_and(|u| u.symbol.is_some() || u.unresolved);
    if edit.unit_removed {
        return has_base;
    }
    match edit.unit.as_deref() {
        Some(named) => !(same_kind && base_unit.and_then(|u| u.symbol.as_deref()) == Some(named)),
        None => !same_kind && has_base,
    }
}

fn check_symbol_size(
    entity: u32,
    subject: &str,
    target_ty: u8,
    sym: &str,
    recorded_scale: Option<f64>,
    base: Option<(u8, Option<&BaseUnitInfo>)>,
) -> Result<(), Unwritable> {
    let Some(rs) = recorded_scale else {
        return Ok(());
    };
    let size = match base {
        Some((base_ty, Some(bu))) if base_ty == target_ty && bu.symbol.as_deref() == Some(sym) => bu.si_scale,
        _ => fixed_size(sym, target_ty),
    };
    if size.is_some_and(|s| same_unit_size(s, rs)) {
        return Ok(());
    }
    Err(Unwritable(format!(
        "Cannot restore the unit of quantity \"{subject}\" on #{entity}: the recorded \"{sym}\" is {rs} in SI units, and it would have another size in this file."
    )))
}

/// The unit edit of one projected quantity. Replay has already matched a
/// recorded file unit against the source (`quantity_unit_replay.rs`); a scale
/// it kept must also fit the unit as it stands in the session (#14755).
pub(super) fn resolve_unit_edit(
    entity: u32,
    set_name: &str,
    qty_name: &str,
    target_ty: u8,
    m: &QuantMut,
    base: Option<(u8, Option<&BaseUnitInfo>)>,
) -> Result<TypeQuantityEdit, Unwritable> {
    let unit = m.unit.clone().filter(|_| !m.unit_removed);
    if let Some(sym) = unit.as_deref() {
        check_symbol_size(entity, &format!("{set_name}.{qty_name}"), target_ty, sym, m.unit_si_scale, base)?;
    }
    Ok(TypeQuantityEdit { unit, unit_removed: m.unit_removed })
}

/// `QUANTITY_UNIT_TYPE` (`quantity-scale.ts`): expected `UnitType` for a quantity kind (`None` for count/number).
pub(super) fn expected_unit_type(ty: u8) -> Option<&'static str> {
    match ty {
        qty::LENGTH => Some("LENGTHUNIT"),
        qty::AREA => Some("AREAUNIT"),
        qty::VOLUME => Some("VOLUMEUNIT"),
        qty::WEIGHT => Some("MASSUNIT"),
        qty::TIME => Some("TIMEUNIT"),
        _ => None,
    }
}
