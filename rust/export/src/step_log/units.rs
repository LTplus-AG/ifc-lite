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
        "INCH" | "YARD" | "MILE" => Some(key.to_string()),
        _ if ifc_lite_core::is_us_survey_foot_key(key) => Some("US SURVEY FOOT".to_string()),
        _ => ifc_lite_core::survey_length_unit(key).map(|(name, _)| name.to_string()),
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

/// `ROUNDED_FACTOR` (`named-units.ts`): files round factors to about seven
/// digits, while the US survey foot is 2e-6 off the international foot and is
/// not one.
const ROUNDED_FACTOR: f64 = 1e-7;

fn same_scale(a: f64, b: f64) -> bool {
    (a - b).abs() <= ROUNDED_FACTOR * a.abs().max(b.abs())
}

/// `nameKey` (`named-units.ts`): plain ASCII words, normalized for standard
/// unit name lookup (`METER` -> `METRE`, separators collapsed to single spaces).
fn standard_name_key(raw: &str) -> Option<String> {
    let upper = raw.trim().to_ascii_uppercase();
    let first = upper.as_bytes().first().copied()?;
    if !first.is_ascii_alphabetic()
        || !upper
            .bytes()
            .all(|b| b.is_ascii_uppercase() || matches!(b, b' ' | b'_' | b'.' | b'-'))
    {
        return None;
    }
    let mut collapsed = String::with_capacity(upper.len());
    let mut prev_space = false;
    for b in upper.bytes() {
        if matches!(b, b' ' | b'_' | b'.' | b'-') {
            if !prev_space {
                collapsed.push(' ');
                prev_space = true;
            }
        } else {
            collapsed.push(b as char);
            prev_space = false;
        }
    }
    let trimmed = collapsed.trim().replace("METER", "METRE");
    (!trimmed.is_empty()).then_some(trimmed)
}

/// Expected SI scale in metres when raw `unit_name` names a standard length
/// unit by case-sensitive symbol (`mm`, `ft`, `m`, `µm`, `in`, `yd`, `mi`, ...)
/// or by name (`FOOT`, `MILLIMETRE`, `US SURVEY FOOT`, ...) as `standardUnit`
/// (`named-units.ts`) does; `None` for custom or non-standard names.
fn standard_length_si_scale(raw: &str) -> Option<f64> {
    // 1. Case-sensitive symbols (`symbolKey` + `bySymbol` in `named-units.ts`).
    let sym = raw.trim().replace('\u{03BC}', "\u{00B5}");
    match sym.as_str() {
        "m" => return Some(1.0),
        "in" => return Some(0.0254),
        "ft" => return Some(0.3048),
        "yd" => return Some(0.9144),
        "mi" => return Some(1609.344),
        _ => {}
    }
    if let Some(prefix_sym) = sym.strip_suffix('m') {
        if let Some(row) = ifc_lite_core::SI_PREFIXES.iter().find(|p| p.symbol == prefix_sym) {
            return Some(row.factor);
        }
    }
    // 2. Re-ordered US survey foot spellings (`foot (US survey)`).
    let trimmed = raw.trim();
    if !trimmed.is_empty()
        && trimmed
            .bytes()
            .all(|b| b.is_ascii_alphabetic() || matches!(b, b' ' | b'_' | b'.' | b',' | b'(' | b')' | b'-'))
        && normalize_map_unit_name(trimmed) == "US SURVEY FOOT"
    {
        return Some(ifc_lite_core::US_SURVEY_FOOT_M);
    }
    // 3. Standard names (`nameKey` + `byName` in `named-units.ts`, plus `/[A-Z]{3}S$/` plural S).
    let key = standard_name_key(trimmed)?;
    let match_name = |candidate: &str| -> Option<f64> {
        if candidate == "METRE" {
            return Some(1.0);
        }
        if let Some(prefix) = candidate.strip_suffix("METRE") {
            let prefix = prefix.strip_suffix(' ').unwrap_or(prefix);
            if !prefix.is_empty() {
                if let Some(mult) = ifc_lite_core::units::try_si_prefix_multiplier(prefix) {
                    return Some(mult);
                }
            }
        }
        match candidate {
            "INCH" | "INCHES" => Some(0.0254),
            "FOOT" | "FEET" => Some(0.3048),
            "US SURVEY FOOT" | "USSURVEYFOOT" => Some(ifc_lite_core::US_SURVEY_FOOT_M),
            "YARD" => Some(0.9144),
            "MILE" => Some(1609.344),
            _ => None,
        }
    };
    if let Some(scale) = match_name(&key) {
        return Some(scale);
    }
    let bytes = key.as_bytes();
    if bytes.len() >= 4
        && bytes[bytes.len() - 1] == b'S'
        && bytes[bytes.len() - 4..bytes.len() - 1].iter().all(u8::is_ascii_uppercase)
    {
        return match_name(&key[..key.len() - 1]);
    }
    None
}

fn measure_value(val: Option<&JsVal>) -> Option<f64> {
    let n = match val? {
        JsVal::Num(n) => *n,
        JsVal::Arr(items) if items.len() == 2 => items[1].as_num()?,
        _ => return None,
    };
    (n.is_finite() && n > 0.0).then_some(n)
}

/// Live SI scale in metres of a length unit record (with session edits applied),
/// bounded iteratively against cycles and deep conversion chains.
fn live_length_unit_si_scale(pass: &Pass<'_, '_>, start: u32) -> Option<f64> {
    const MAX_DEPTH: usize = 16;
    let mut factor = 1.0_f64;
    let mut current = start;
    let mut seen = Vec::with_capacity(MAX_DEPTH);
    while seen.len() < MAX_DEPTH {
        if seen.contains(&current) {
            return None;
        }
        seen.push(current);
        let (ty, attrs) = live_record(pass, current)?;
        let token = |s: usize| attrs.get(s).and_then(JsVal::as_str).map(|v| v.replace('.', "").to_uppercase()).unwrap_or_default();
        match ty.as_str() {
            "IFCSIUNIT" => {
                if token(slot::IfcNamedUnit::UNIT_TYPE.index()) != "LENGTHUNIT"
                    || token(slot::IfcSIUnit::NAME.index()) != "METRE"
                {
                    return None;
                }
                let prefix = token(slot::IfcSIUnit::PREFIX.index());
                let mult = if prefix.is_empty() {
                    1.0
                } else {
                    ifc_lite_core::units::try_si_prefix_multiplier(&prefix)?
                };
                let scale = factor * mult;
                return (scale.is_finite() && scale > 0.0).then_some(scale);
            }
            "IFCCONVERSIONBASEDUNIT" => {
                if token(slot::IfcNamedUnit::UNIT_TYPE.index()) != "LENGTHUNIT" {
                    return None;
                }
                let mwu_id = *refs(attrs.get(slot::IfcConversionBasedUnit::CONVERSION_FACTOR.index())).first()?;
                let (mwu_ty, mwu_attrs) = live_record(pass, mwu_id)?;
                if mwu_ty != "IFCMEASUREWITHUNIT" {
                    return None;
                }
                let step_val = measure_value(mwu_attrs.get(slot::IfcMeasureWithUnit::VALUE_COMPONENT.index()))?;
                factor *= step_val;
                if !factor.is_finite() || factor <= 0.0 {
                    return None;
                }
                current = *refs(mwu_attrs.get(slot::IfcMeasureWithUnit::UNIT_COMPONENT.index())).first()?;
            }
            _ => return None,
        }
    }
    None
}

/// `isLengthUnitNamed` over the live record of `unit`, plus the standard-unit
/// scale check (`assignedLength` / `findFileUnit` in `unit-choice.ts`) so a
/// record renamed to a standard unit name or symbol with a different size is
/// rejected.
fn is_length_unit_named(pass: &Pass<'_, '_>, unit: u32, preferred: &str, expected_scale: Option<f64>) -> bool {
    let Some((ty, attrs)) = live_record(pass, unit) else { return false };
    let token = |slot: usize| attrs.get(slot).and_then(JsVal::as_str).map(|s| s.replace('.', "").to_uppercase()).unwrap_or_default();
    if token(slot::IfcNamedUnit::UNIT_TYPE.index()) != "LENGTHUNIT" {
        return false;
    }
    let name_matches = match ty.as_str() {
        "IFCSIUNIT" => {
            let name = format!("{}{}", token(slot::IfcSIUnit::PREFIX.index()), token(slot::IfcSIUnit::NAME.index()));
            normalize_map_unit_name(&name) == preferred
        }
        "IFCCONVERSIONBASEDUNIT" => attrs
            .get(slot::IfcConversionBasedUnit::NAME.index())
            .and_then(JsVal::as_str)
            .is_some_and(|name| normalize_map_unit_name(name) == preferred),
        _ => false,
    };
    if !name_matches {
        return false;
    }
    match expected_scale {
        Some(expected) => live_length_unit_si_scale(pass, unit).is_some_and(|actual| same_scale(actual, expected)),
        None => true,
    }
}

/// Normalised lookup key and optional standard SI scale for raw `unit_name`,
/// enforcing the `unit-choice.ts` guard that non-standard inputs rewritten by
/// `normalize_map_unit_name` (such as `metre/s` -> `METRE`) are rejected.
fn unit_lookup_key(unit_name: &str) -> Option<(String, Option<f64>)> {
    let preferred = normalize_map_unit_name(unit_name);
    if preferred.is_empty() {
        return None;
    }
    let expected = standard_length_si_scale(unit_name);
    if expected.is_none() {
        let collapsed = unit_name.trim().to_uppercase().split_whitespace().collect::<Vec<_>>().join(" ");
        if preferred != collapsed {
            return None;
        }
    }
    Some((preferred, expected))
}

/// `assignedLength`: the length unit the project assigns now whose name
/// normalises to `unit_name` (matching scale when `unit_name` is a standard
/// length unit name or symbol), if any. The project, its assignment and the
/// units are read with the session's edits (#15062). Without a project there is
/// none.
pub(crate) fn find_length_unit_reference(unit_name: &str, pass: &Pass<'_, '_>) -> Option<u32> {
    let (preferred, expected) = unit_lookup_key(unit_name)?;
    assigned_units(pass)?.into_iter().find(|&unit| is_length_unit_named(pass, unit, &preferred, expected))
}

/// The unit a value that names `unit_name` refers to: the project's, else one
/// the project assigned in the opened file. The session can take that one out
/// of the assignment, but the record stays and still is the unit named (#15062).
pub(crate) fn find_value_unit_reference(unit_name: &str, pass: &Pass<'_, '_>) -> Option<u32> {
    let (preferred, expected) = unit_lookup_key(unit_name)?;
    let former = || {
        let project = pass.src.of_type("IFCPROJECT").first();
        project.map(|&id| units_in_context(id, |record| pass.src.entity(record))).unwrap_or_default()
    };
    let units = assigned_units(pass)?;
    units
        .into_iter()
        .chain(std::iter::once_with(former).flatten())
        .find(|&unit| is_length_unit_named(pass, unit, &preferred, expected))
}
