// SPDX-License-Identifier: MPL-2.0
//! Whether a model holds any value that is read in one of its project's units,
//! for `units.rs`. Twin of `packages/export/src/merged-unit-values.ts`.
//!
//! It errs towards "yes": a value with a unit of its own, a parameter on a spline
//! and a record that cannot be split all count.

use std::collections::HashSet;

use ifc_lite_core::{parser::StepRecord, slot, EntityScanner};

use super::guid::content_norm::scale::{dimensional_slots, is_rescale_excluded};
use super::units::ComparedUnit;
use crate::generated::step_log_tables::{DimSlotKind, ANGLE_SLOTS};
use crate::schema_convert::{canon, holds_value};
use crate::schema_detect::detect_schema;

/// The typed values of a SELECT slot or property in each unit. A trimmed arc's
/// parameters are angles.
fn typed_values(unit: ComparedUnit) -> &'static [&'static [u8]] {
    match unit {
        ComparedUnit::Length => &[],
        ComparedUnit::PlaneAngle => &[b"IFCPLANEANGLEMEASURE", b"IFCPOSITIVEPLANEANGLEMEASURE", b"IFCPARAMETERVALUE"],
        ComparedUnit::Area => &[b"IFCAREAMEASURE"],
        ComparedUnit::Volume => &[b"IFCVOLUMEMEASURE"],
    }
}

/// The attribute indices of `ty` that hold a bare value in `unit`.
fn bare_slots(ty: &str, unit: ComparedUnit, ifc2x3: bool) -> Vec<u8> {
    let of_kind = |wanted: DimSlotKind| {
        dimensional_slots(ty, ifc2x3).iter().filter(|(_, kind)| *kind == wanted).map(|&(slot, _)| slot).collect()
    };
    match unit {
        ComparedUnit::Length => Vec::new(),
        ComparedUnit::Area => of_kind(DimSlotKind::Area),
        ComparedUnit::Volume => of_kind(DimSlotKind::Volume),
        ComparedUnit::PlaneAngle => ANGLE_SLOTS
            .binary_search_by(|&(legacy, name, _)| (legacy, name).cmp(&(ifc2x3, ty)))
            .map_or_else(|_| Vec::new(), |row| ANGLE_SLOTS[row].2.to_vec()),
    }
}

fn contains(record: &[u8], token: &[u8]) -> bool {
    record.windows(token.len()).any(|window| window.eq_ignore_ascii_case(token))
}

/// Whether any record of the model holds a value in `unit`, apart from the
/// records that define units.
pub(super) fn holds_value_in(content: &[u8], unit: ComparedUnit) -> bool {
    let ifc2x3 = canon(&detect_schema(content)) == "IFC2X3";
    // The parameters or points of these curves are angles unless their basis is straight or flat.
    let (mut straight, mut bases) = (HashSet::new(), Vec::new());
    let mut scanner = EntityScanner::new(content);
    while let Some((id, keyword, start, end)) = scanner.next_entity() {
        let ty = keyword.to_ascii_uppercase();
        if is_rescale_excluded(&ty) {
            continue;
        }
        if ty == "IFCLINE" || ty == "IFCPLANE" {
            straight.insert(id);
        }
        let bytes = &content[start..end];
        // The points of a curve on a cylinder are pairs of an angle and a length, without a type.
        let on_surface = unit == ComparedUnit::PlaneAngle && ty == "IFCPCURVE";
        if on_surface || typed_values(unit).iter().any(|token| contains(bytes, token)) {
            let basis_slot = match ty.as_str() {
                "IFCTRIMMEDCURVE" => Some(slot::IfcTrimmedCurve::BASIS_CURVE.index()),
                "IFCPCURVE" => Some(slot::IfcPcurve::BASIS_SURFACE.index()),
                _ => None,
            };
            match basis_slot.and_then(|basis| StepRecord::parse(bytes)?.ref_at(basis)) {
                Some(basis) => bases.push(basis),
                None => return true,
            }
        }
        let slots = bare_slots(&ty, unit, ifc2x3);
        if slots.is_empty() {
            continue;
        }
        let Some(record) = StepRecord::parse(bytes) else { return true };
        if slots.iter().any(|&slot| record.attr(usize::from(slot)).is_some_and(|value| holds_value(&String::from_utf8_lossy(value)))) {
            return true;
        }
    }
    bases.iter().any(|basis| !straight.contains(basis))
}
