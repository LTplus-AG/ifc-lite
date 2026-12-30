// SPDX-License-Identifier: MPL-2.0
//! Effective units for legacy georeferencing property sets (#14603).

use ifc_lite_core::slot;

use super::extract::extract_entity;
use super::georef_set_members::final_line;
use super::jsval::JsVal;
use super::pass::Pass;

// Match the TypeScript reader's one-part-per-billion relative tolerance.
const UNIT_RELATIVE_TOLERANCE: f64 = 1e-9;

pub(super) struct LengthUnit {
    /// The label readers take for exactly this unit, if one is available.
    pub(super) label: Option<String>,
    pub(super) metres: f64,
}

fn record(pass: &Pass<'_, '_>, id: u32) -> Option<(String, Vec<JsVal>)> {
    let line = final_line(pass, id).ok()??;
    extract_entity(&line).map(|(_, ty, attrs)| (ty, attrs))
}

fn token(value: Option<&JsVal>) -> String {
    value.and_then(JsVal::as_str).map(|s| s.replace('.', "").to_uppercase()).unwrap_or_default()
}

fn si_unit(ty: &str, attrs: &[JsVal]) -> Option<LengthUnit> {
    if ty != "IFCSIUNIT"
        || token(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())) != "LENGTHUNIT"
        || token(attrs.get(slot::IfcSIUnit::NAME.index())) != "METRE"
    {
        return None;
    }
    let label = format!("{}METRE", token(attrs.get(slot::IfcSIUnit::PREFIX.index())));
    let metres = ifc_lite_core::infer_map_unit_scale(&label)?;
    Some(LengthUnit { label: Some(label), metres })
}

/// Length of the record that will be written, including authored and changed units.
pub(super) fn length_unit(pass: &Pass<'_, '_>, id: u32) -> Option<LengthUnit> {
    let (ty, attrs) = record(pass, id)?;
    if ty != "IFCCONVERSIONBASEDUNIT" {
        return si_unit(&ty, &attrs);
    }
    if token(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())) != "LENGTHUNIT" {
        return None;
    }
    let measure_id = attrs.get(slot::IfcConversionBasedUnit::CONVERSION_FACTOR.index())?.as_num()? as u32;
    let (measure_ty, measure) = record(pass, measure_id)?;
    if measure_ty != "IFCMEASUREWITHUNIT" {
        return None;
    }
    let (base_ty, base_attrs) = record(pass, measure.get(slot::IfcMeasureWithUnit::UNIT_COMPONENT.index())?.as_num()? as u32)?;
    let base = si_unit(&base_ty, &base_attrs)?;
    let value = match measure.get(slot::IfcMeasureWithUnit::VALUE_COMPONENT.index())? {
        JsVal::Arr(typed) => {
            let [_, value, ..] = typed.as_slice() else { return None };
            value.as_num()?
        }
        other => other.as_num()?,
    };
    let metres = value * base.metres;
    if !metres.is_finite() || metres <= 0.0 {
        return None;
    }
    let name = attrs.get(slot::IfcConversionBasedUnit::NAME.index()).and_then(JsVal::as_str).unwrap_or_default();
    let label = ifc_lite_core::infer_map_unit_scale(name)
        .filter(|named| (named - metres).abs() <= UNIT_RELATIVE_TOLERANCE * named)
        .map(|_| name.to_string());
    Some(LengthUnit { label, metres })
}

pub(super) fn project_length_unit(pass: &Pass<'_, '_>) -> Option<LengthUnit> {
    let project = pass.of_type("IFCPROJECT").first().copied()?;
    let (_, attrs) = record(pass, project)?;
    let assignment = attrs.get(slot::IfcProject::UNITS_IN_CONTEXT.index())?.as_num()? as u32;
    let (ty, units) = record(pass, assignment)?;
    if ty != "IFCUNITASSIGNMENT" {
        return None;
    }
    units
        .get(slot::IfcUnitAssignment::UNITS.index())?
        .as_arr()?
        .iter()
        .filter_map(JsVal::as_num)
        .find_map(|id| length_unit(pass, id as u32))
}
