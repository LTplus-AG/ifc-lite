// SPDX-License-Identifier: MPL-2.0
//! The length units `georef_sets` states or converts to (the unit readers of
//! `step-georef-property-sets.ts`, #14603).

use ifc_lite_core::slot;

use super::jsval::JsVal;
use super::pass::Pass;
use super::units::normalize_map_unit_name;

pub(super) struct LengthUnit {
    /// The `MapUnit` label the readers take for exactly this unit, if there is one.
    pub(super) label: Option<String>,
    pub(super) metres: f64,
}

pub(super) fn written_unit(name: &str) -> Option<LengthUnit> {
    let label = normalize_map_unit_name(name);
    let metres = ifc_lite_core::infer_map_unit_scale(&label)?;
    Some(LengthUnit { label: Some(label), metres })
}

fn token(value: Option<&JsVal>) -> String {
    value.and_then(JsVal::as_str).map(|s| s.replace('.', "").to_uppercase()).unwrap_or_default()
}

fn si_unit(pass: &Pass<'_, '_>, id: u32) -> Option<LengthUnit> {
    let (ty, attrs) = pass.src.entity(id)?;
    let metre = ty == "IFCSIUNIT"
        && token(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())) == "LENGTHUNIT"
        && token(attrs.get(slot::IfcSIUnit::NAME.index())) == "METRE";
    metre.then(|| written_unit(&format!("{}METRE", token(attrs.get(slot::IfcSIUnit::PREFIX.index()))))).flatten()
}

/// `lengthUnit`: a source length unit in metres, and the `MapUnit` label that says exactly that to the readers, if one does.
pub(super) fn length_unit(pass: &Pass<'_, '_>, id: u32) -> Option<LengthUnit> {
    let (ty, attrs) = pass.src.entity(id)?;
    if ty != "IFCCONVERSIONBASEDUNIT" {
        return si_unit(pass, id);
    }
    let measure_id = attrs.get(slot::IfcConversionBasedUnit::CONVERSION_FACTOR.index())?.as_num()? as u32;
    let (_, measure) = pass.src.entity(measure_id)?;
    let base = si_unit(pass, measure.get(slot::IfcMeasureWithUnit::UNIT_COMPONENT.index())?.as_num()? as u32)?;
    let value = match measure.get(slot::IfcMeasureWithUnit::VALUE_COMPONENT.index())? {
        JsVal::Arr(typed) => typed.get(1)?.as_num()?,
        other => other.as_num()?,
    };
    if token(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())) != "LENGTHUNIT" || value.is_nan() || value <= 0.0 {
        return None;
    }
    let metres = value * base.metres;
    let name = attrs.get(slot::IfcConversionBasedUnit::NAME.index()).and_then(JsVal::as_str).unwrap_or_default();
    let label = ifc_lite_core::infer_map_unit_scale(name)
        .filter(|named| (named - metres).abs() <= 1e-9 * named)
        .map(|_| name.to_string());
    Some(LengthUnit { label, metres })
}

pub(super) fn project_length_unit(pass: &Pass<'_, '_>) -> Option<LengthUnit> {
    let project = pass.of_type("IFCPROJECT").into_iter().find(|&id| pass.src.has(id))?;
    let (_, attrs) = pass.src.entity(project)?;
    let assignment = attrs.get(slot::IfcProject::UNITS_IN_CONTEXT.index())?.as_num()? as u32;
    let (_, units) = pass.src.entity(assignment)?;
    units.first()?.as_arr()?.iter().filter_map(JsVal::as_num).find_map(|id| length_unit(pass, id as u32))
}
