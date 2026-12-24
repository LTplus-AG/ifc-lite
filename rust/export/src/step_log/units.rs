// SPDX-License-Identifier: MPL-2.0
//! Unit-name normalisation and the project length-unit lookup
//! (`step-map-unit.ts`), plus `conversionUnitSymbol` (`project-units-symbols.ts`).
//!
//! A regenerated property resolves an explicit unit from its symbol only when
//! that names one of the project's length units, read with the session's edits
//! as `unitChoices` does (#15062); everything else is written `$` (#14673),
//! except that an edited member whose edit named no unit keeps its source
//! `Unit` reference (`edited_source_member_units`).

use ifc_lite_core::slot;

use super::base::refs;
use super::extract::extract_entity;
use super::jsval::JsVal;
use super::live_members::current_line;
use super::pass::Pass;

/// `conversionUnitSymbol`: the one implementation lives in core (EXPORT-STEP-20).
pub(crate) use ifc_lite_core::project_units::symbols::conversion_unit_symbol;

fn tokens(label: &str) -> Vec<String> {
    label
        .to_uppercase()
        .split(|c: char| !(c.is_ascii_uppercase() || c.is_ascii_digit()))
        .filter(|t| !t.is_empty())
        .map(str::to_string)
        .collect()
}

fn canonical(key: &str) -> Option<String> {
    for spelling in ["METRE", "METER"] {
        if key == spelling {
            return Some("METRE".to_string());
        }
        for prefix in ifc_lite_core::SI_PREFIXES {
            if key == format!("{}{spelling}", prefix.name) {
                return Some(format!("{}METRE", prefix.name));
            }
        }
    }
    match key {
        "FOOT" | "FEET" => Some("FOOT".to_string()),
        _ if ifc_lite_core::is_us_survey_foot_key(key) => Some("US SURVEY FOOT".to_string()),
        _ => None,
    }
}

/// `normalizeMapUnitName`.
pub(crate) fn normalize_map_unit_name(unit_name: &str) -> String {
    let normalized = unit_name.trim().to_uppercase().split_whitespace().collect::<Vec<_>>().join(" ");
    let toks = tokens(&normalized);
    if toks.is_empty() {
        return normalized;
    }
    if ifc_lite_core::is_us_survey_foot_tokens(&toks) {
        return "US SURVEY FOOT".to_string();
    }
    let key = toks.concat();
    if let Some(exact) = canonical(&key) {
        return exact;
    }
    for suffix in ["S", "ES"] {
        if let Some(stem) = key.strip_suffix(suffix) {
            if let Some(singular) = canonical(stem) {
                return singular;
            }
        }
    }
    normalized
}

/// Record `id` as the export writes it (`propertyRecord` with the view): with
/// the session's edits, or created by it (#15062). A deleted record, and one
/// that cannot be read or written, is no unit.
fn live_record(pass: &Pass<'_, '_>, id: u32) -> Option<(String, Vec<JsVal>)> {
    if pass.is_deleted(id) {
        return None;
    }
    let line = current_line(pass, id).ok()??;
    extract_entity(&line).map(|(_, ty, attrs)| (ty, attrs))
}

/// `assignedUnits`: the units the project assigns now. Of several projects the
/// first in the file counts, created ones last.
fn assigned_units(pass: &Pass<'_, '_>) -> Option<Vec<u32>> {
    let place = |id: u32| (pass.src.span(id).map_or(usize::MAX, |(start, _)| start), id);
    let project = pass.of_type("IFCPROJECT").into_iter().min_by_key(|&id| place(id))?;
    Some(units_in_context(project, |id| live_record(pass, id)))
}

/// The ids in the unit assignment of `project`, each record read by `record`.
fn units_in_context(project: u32, record: impl Fn(u32) -> Option<(String, Vec<JsVal>)>) -> Vec<u32> {
    let listed = |id: u32, slot: usize| record(id).map(|(_, attrs)| refs(attrs.get(slot))).unwrap_or_default();
    let assignment = listed(project, slot::IfcProject::UNITS_IN_CONTEXT.index());
    assignment.first().map(|&id| listed(id, slot::IfcUnitAssignment::UNITS.index())).unwrap_or_default()
}

/// `isLengthUnitNamed` over the live record of `unit`.
fn is_length_unit_named(pass: &Pass<'_, '_>, unit: u32, preferred: &str) -> bool {
    let Some((ty, attrs)) = live_record(pass, unit) else { return false };
    let token = |slot: usize| attrs.get(slot).and_then(JsVal::as_str).map(|s| s.replace('.', "").to_uppercase()).unwrap_or_default();
    if token(slot::IfcNamedUnit::UNIT_TYPE.index()) != "LENGTHUNIT" {
        return false;
    }
    match ty.as_str() {
        "IFCSIUNIT" => {
            let name = format!("{}{}", token(slot::IfcSIUnit::PREFIX.index()), token(slot::IfcSIUnit::NAME.index()));
            normalize_map_unit_name(&name) == preferred
        }
        "IFCCONVERSIONBASEDUNIT" => attrs
            .get(slot::IfcConversionBasedUnit::NAME.index())
            .and_then(JsVal::as_str)
            .is_some_and(|name| normalize_map_unit_name(name) == preferred),
        _ => false,
    }
}

/// `assignedLength`: the length unit the project assigns now whose name
/// normalises to `preferred`, if any. The project, its assignment and the units
/// are read with the session's edits (#15062). Without a project there is none.
pub(crate) fn find_length_unit_reference(preferred: &str, pass: &Pass<'_, '_>) -> Option<u32> {
    if preferred.is_empty() {
        return None;
    }
    assigned_units(pass)?.into_iter().find(|&unit| is_length_unit_named(pass, unit, preferred))
}

/// The unit a value that names `preferred` refers to: the project's, else one
/// the project assigned in the opened file. The session can take that one out
/// of the assignment, but the record stays and still is the unit named (#15062).
pub(crate) fn find_value_unit_reference(preferred: &str, pass: &Pass<'_, '_>) -> Option<u32> {
    if preferred.is_empty() {
        return None;
    }
    let former = || {
        let project = pass.src.of_type("IFCPROJECT").first();
        project.map(|&id| units_in_context(id, |record| pass.src.entity(record))).unwrap_or_default()
    };
    let units = assigned_units(pass)?;
    units.into_iter().chain(std::iter::once_with(former).flatten()).find(|&unit| is_length_unit_named(pass, unit, preferred))
}
