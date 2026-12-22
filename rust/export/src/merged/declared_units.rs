// SPDX-License-Identifier: MPL-2.0
//! The units a model's project declares, as the merge compares them. Twin of
//! `packages/export/src/merged-declared-units.ts`.
//!
//! Not [`ifc_lite_core::ProjectUnits`]: that table reads an
//! `IfcContextDependentUnit` as undeclared, and does not say which unit it could
//! not resolve.

use std::collections::BTreeMap;

use ifc_lite_core::{resolve_unit_by_ref, slot, DecodedEntity, EntityDecoder};

const CURRENCY: &str = "MONETARYUNIT";

pub(super) struct DeclaredUnit {
    /// In SI, or NaN when the name is all there is to compare.
    pub(super) scale: f64,
    /// Uppercased; empty when the record has none.
    pub(super) name: String,
}

/// By `UnitType` token, and an `IfcMonetaryUnit` by [`CURRENCY`]. The first
/// declaration of a type counts.
pub(super) struct DeclaredUnits(BTreeMap<String, DeclaredUnit>);

impl DeclaredUnits {
    pub(super) fn get(&self, unit_type: &str) -> Option<&DeclaredUnit> {
        self.0.get(unit_type)
    }

    pub(super) fn unit_types(&self) -> impl Iterator<Item = &str> {
        self.0.keys().map(String::as_str)
    }

    pub(super) fn read(content: &[u8]) -> Self {
        let mut decoder = EntityDecoder::new(content);
        let mut declared = BTreeMap::new();
        for id in assigned_units(&mut decoder).unwrap_or_default() {
            let Ok(unit) = decoder.decode_by_id(id) else { continue };
            let Some((unit_type, name, has_scale)) = identify(&unit) else { continue };
            let resolved = if has_scale { resolve_unit_by_ref(&mut decoder, id) } else { None };
            let scale = resolved.map_or(f64::NAN, |(_, unit, _)| unit.si_scale);
            let scale = if scale.is_finite() && scale > 0.0 { scale } else { f64::NAN };
            declared.entry(unit_type).or_insert(DeclaredUnit { scale, name });
        }
        Self(declared)
    }
}

fn assigned_units(decoder: &mut EntityDecoder) -> Option<Vec<u32>> {
    let project = decoder.project_id()?;
    let assignment = decoder.decode_by_id(project).ok()?.ref_at(slot::IfcProject::UNITS_IN_CONTEXT)?;
    let assignment = decoder.decode_by_id(assignment).ok()?;
    if assignment.ifc_type.as_str() != "IFCUNITASSIGNMENT" {
        return None;
    }
    Some(assignment.attr(slot::IfcUnitAssignment::UNITS)?.as_list()?.iter().filter_map(|unit| unit.as_entity_ref()).collect())
}

/// A unit's type and name, and whether its record can give a scale.
fn identify(unit: &DecodedEntity) -> Option<(String, String, bool)> {
    let ty = unit.ifc_type.as_str();
    let (unit_type, name, has_scale) = match ty {
        "IFCMONETARYUNIT" => {
            let currency = unit.attr(slot::IfcMonetaryUnit::CURRENCY).and_then(|c| c.as_string().or_else(|| c.as_enum()));
            (Some(CURRENCY), currency, false)
        }
        "IFCSIUNIT" => {
            let name = unit.enum_at(slot::IfcSIUnit::NAME);
            // Kelvin and degrees Celsius share a scale but not a zero.
            (unit.enum_at(slot::IfcNamedUnit::UNIT_TYPE), name, name != Some("DEGREE_CELSIUS"))
        }
        "IFCCONVERSIONBASEDUNIT" | "IFCCONVERSIONBASEDUNITWITHOFFSET" => (
            unit.enum_at(slot::IfcNamedUnit::UNIT_TYPE),
            unit.string_at(slot::IfcConversionBasedUnit::NAME),
            ty == "IFCCONVERSIONBASEDUNIT",
        ),
        "IFCCONTEXTDEPENDENTUNIT" => {
            (unit.enum_at(slot::IfcNamedUnit::UNIT_TYPE), unit.string_at(slot::IfcContextDependentUnit::NAME), false)
        }
        "IFCDERIVEDUNIT" => (unit.enum_at(slot::IfcDerivedUnit::UNIT_TYPE), None, true),
        _ => return None,
    };
    let token = |text: &str| text.replace('.', "").trim().to_uppercase();
    Some((token(unit_type?), token(name.unwrap_or_default()), has_scale))
}
