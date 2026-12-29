// SPDX-License-Identifier: MPL-2.0
//! Unit-name normalisation (`step-map-unit.ts`), live unit-context helpers,
//! and property/quantity explicit-unit readers shared across `step_log`.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::project_units::measure::{measure_unit, MeasureUnit};
use ifc_lite_core::slot;

use super::base::{refs, BaseSets};
use super::extract::extract_entity;
use super::jsval::JsVal;
use super::lines::read_slots;
use super::live_members::current_line;
use super::named_units::{same_scale, standard_unit, SCALE_TOLERANCE};
use super::overlay::Overlay;
use super::pass::Pass;
use super::source::Source;
use super::unit_resolve::{clean_enum, find_file_unit, resolve_unit_record, slot_ref_id, unit_type_slot, FileUnit, FoundUnit};

pub(super) const UNIT_RECORDS: &[&str] = &[
    "IFCSIUNIT",
    "IFCCONVERSIONBASEDUNIT",
    "IFCCONVERSIONBASEDUNITWITHOFFSET",
    "IFCDERIVEDUNIT",
    "IFCMONETARYUNIT",
];
pub(super) const NAMED_UNIT_RECORDS: &[&str] = &[
    "IFCSIUNIT",
    "IFCCONVERSIONBASEDUNIT",
    "IFCCONVERSIONBASEDUNITWITHOFFSET",
];
const NO_DIMENSION: &str = "USERDEFINED";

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
        if let Some(singular) = key.strip_suffix(suffix).and_then(canonical) {
            return singular;
        }
    }
    normalized
}

/// Record `id` as the export writes it (`propertyRecord` with the view).
pub(super) fn live_record(pass: &Pass<'_, '_>, id: u32) -> Option<(String, Vec<JsVal>)> {
    if pass.is_deleted(id) {
        return None;
    }
    let line = current_line(pass, id).ok()??;
    extract_entity(&line).map(|(_, ty, attrs)| (ty, attrs))
}

/// `assignedUnits`: the units the project assigns now (first project in file order).
pub(super) fn assigned_units(pass: &Pass<'_, '_>) -> Option<Vec<u32>> {
    let place = |id: u32| (pass.src.span(id).map_or(usize::MAX, |(start, _)| start), id);
    let project = pass.of_type("IFCPROJECT").into_iter().min_by_key(|&id| place(id))?;
    Some(
        units_in_context(project, |id| live_record(pass, id))
            .into_iter()
            .filter(|&id| !pass.is_deleted(id))
            .collect(),
    )
}

/// The ids in the unit assignment of `project`, each record read by `record`.
pub(super) fn units_in_context(project: u32, record: impl Fn(u32) -> Option<(String, Vec<JsVal>)>) -> Vec<u32> {
    let listed = |id: u32, slot: usize| record(id).map(|(_, attrs)| refs(attrs.get(slot))).unwrap_or_default();
    let assignment = listed(project, slot::IfcProject::UNITS_IN_CONTEXT.index());
    assignment.first().map(|&id| listed(id, slot::IfcUnitAssignment::UNITS.index())).unwrap_or_default()
}

pub(super) fn measure_value(val: Option<&JsVal>) -> Option<f64> {
    let n = match val? {
        JsVal::Num(n) => *n,
        JsVal::Arr(items) if items.len() == 2 => items[1].as_num()?,
        _ => return None,
    };
    (n.is_finite() && n > 0.0).then_some(n)
}

/// `neededUnitType`: `None` = any, `Some(None)` = monetary, `Some(Some(ut))` = typed.
pub(super) fn needed_unit_type(measure: Option<&str>) -> Option<Option<&'static str>> {
    let kind = measure.and_then(measure_unit)?;
    Some(match kind {
        MeasureUnit::Typed { unit_type, .. } => Some(unit_type),
        MeasureUnit::Monetary => None,
        MeasureUnit::Dimensionless => Some(NO_DIMENSION),
    })
}

/// Whether live record `id` is a unit whose stated `UnitType` fits `unit_type`.
pub(super) fn fits(pass: &Pass<'_, '_>, id: u32, unit_type: Option<Option<&str>>, named_only: bool) -> bool {
    let Some((ty, attrs)) = live_record(pass, id) else { return false };
    let allowed = if named_only { NAMED_UNIT_RECORDS } else { UNIT_RECORDS };
    if ty != "IFCCONTEXTDEPENDENTUNIT" && !allowed.contains(&ty.as_str()) {
        return false;
    }
    let Some(expected) = unit_type else { return true };
    if ty == "IFCMONETARYUNIT" {
        return expected.is_none();
    }
    let Some(expected_ut) = expected else { return false };
    clean_enum(attrs.get(unit_type_slot(&ty))).as_deref() == Some(expected_ut)
}

fn is_length_unit_named_raw(pass: &Pass<'_, '_>, unit: u32, preferred: &str) -> bool {
    let Some((ty, attrs)) = live_record(pass, unit) else { return false };
    if clean_enum(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())).as_deref() != Some("LENGTHUNIT") {
        return false;
    }
    match ty.as_str() {
        "IFCSIUNIT" => {
            let prefix = clean_enum(attrs.get(slot::IfcSIUnit::PREFIX.index())).unwrap_or_default();
            let name = clean_enum(attrs.get(slot::IfcSIUnit::NAME.index())).unwrap_or_default();
            normalize_map_unit_name(&format!("{prefix}{name}")) == preferred
        }
        "IFCCONVERSIONBASEDUNIT" => attrs
            .get(slot::IfcConversionBasedUnit::NAME.index())
            .and_then(JsVal::as_str)
            .is_some_and(|name| normalize_map_unit_name(name) == preferred),
        _ => false,
    }
}

/// `unitChoices.assignedLength` (`unit-choice.ts`), also used by `enumerated.rs`.
pub(crate) fn assigned_length(
    pass: &Pass<'_, '_>,
    unit_name: &str,
    measure: Option<&str>,
    si_scale: Option<f64>,
) -> Option<u32> {
    let needed = needed_unit_type(measure);
    if !matches!(needed, None | Some(Some("LENGTHUNIT"))) {
        return None;
    }
    let name = normalize_map_unit_name(unit_name);
    let standard = standard_unit(unit_name, Some("LENGTHUNIT"));
    let collapsed = unit_name.trim().to_uppercase().split_whitespace().collect::<Vec<_>>().join(" ");
    if standard.is_none() && name != collapsed {
        return None;
    }
    let id = assigned_units(pass)?.into_iter().find(|&each| is_length_unit_named_raw(pass, each, &name))?;
    let own = resolve_unit_record(&|r| live_record(pass, r), id, false);
    if standard.is_some() || si_scale.is_some() {
        let one: Vec<FileUnit> = own.into_iter().collect();
        return matches!(find_file_unit(&one, unit_name, Some(Some("LENGTHUNIT")), si_scale), FoundUnit::One(_))
            .then_some(id);
    }
    let Some(own) = own else {
        return Some(id);
    };
    let all_same = UNIT_RECORDS
        .iter()
        .flat_map(|ty| pass.of_type(ty))
        .filter_map(|r| resolve_unit_record(&|x| live_record(pass, x), r, false))
        .filter(|u| u.unit_type.as_deref() == Some("LENGTHUNIT") && normalize_map_unit_name(&u.symbol) == name)
        .all(|u| same_scale(u.si_scale, own.si_scale, SCALE_TOLERANCE));
    all_same.then_some(id)
}

/// Explicit unit of a source quantity (`quantity-collect.ts`).
pub(super) fn quantity_explicit_unit(
    src: &Source<'_>,
    qty_ty: u8,
    slot_val: Option<&JsVal>,
    fallback_length_name: bool,
) -> (Option<String>, Option<f64>, bool) {
    let Some(val) = slot_val.filter(|v| !matches!(v, JsVal::Null)) else {
        return (None, None, false);
    };
    let Some(unit_ref) = slot_ref_id(Some(val)) else {
        return (None, None, true);
    };
    let expected = super::type_owned_quantities_units::expected_unit_type(qty_ty);
    match resolve_unit_record(&|id| src.entity(id), unit_ref, fallback_length_name) {
        Some(unit)
            if expected.is_none_or(|e| unit.unit_type.as_deref() == Some(e))
                && unit.si_scale.is_finite()
                && unit.si_scale > 0.0 =>
        {
            (Some(unit.symbol), Some(unit.si_scale), false)
        }
        _ => (None, None, true),
    }
}

/// Explicit `Unit` symbol and SI scale `resolvePropertyUnit` reports (#14673).
pub(super) fn explicit_property_unit(
    base: &BaseSets<'_, '_>,
    o: &Overlay,
    ty: &str,
    attrs: &[JsVal],
    data_type: Option<&str>,
) -> (Option<String>, Option<f64>) {
    let unit_ref = match ty {
        "IFCPROPERTYBOUNDEDVALUE" => slot_ref_id(attrs.get(slot::IfcPropertyBoundedValue::UNIT.index())),
        "IFCPROPERTYSINGLEVALUE" => slot_ref_id(attrs.get(slot::IfcPropertySingleValue::UNIT.index())),
        "IFCPROPERTYLISTVALUE" => slot_ref_id(attrs.get(slot::IfcPropertyListValue::UNIT.index())),
        "IFCPROPERTYENUMERATEDVALUE" => enumeration_unit_ref(base, o, attrs.get(slot::IfcPropertyEnumeratedValue::ENUMERATION_REFERENCE.index()), data_type),
        _ => None,
    };
    let Some(unit_ref) = unit_ref else { return (None, None) };
    let resolved = resolve_unit_record(&|id| base.live(o, id), unit_ref, false);
    let measure = data_type.and_then(measure_unit);
    let compatible = match (&resolved, measure) {
        (Some(u), Some(MeasureUnit::Typed { unit_type, .. })) => u.unit_type.as_deref() == Some(unit_type),
        (Some(u), Some(MeasureUnit::Monetary)) => u.unit_type.is_none(),
        (Some(_), _) => true,
        (None, _) => false,
    };
    match resolved.filter(|_| compatible) {
        Some(u) => (Some(u.symbol), Some(u.si_scale)),
        None => (Some(format!("#{unit_ref}")), None),
    }
}

fn enumeration_unit_ref(base: &BaseSets<'_, '_>, o: &Overlay, reference: Option<&JsVal>, data_type: Option<&str>) -> Option<u32> {
    let kind = data_type.and_then(measure_unit);
    if data_type.is_some_and(|dt| {
        kind.is_none() && !dt.eq_ignore_ascii_case("IFCREAL") && !dt.eq_ignore_ascii_case("IFCINTEGER")
    }) {
        return None;
    }
    let id = slot_ref_id(reference)?;
    if let Some((_, attrs)) = base.live(o, id).filter(|(ty, _)| ty == "IFCPROPERTYENUMERATION") {
        return slot_ref_id(attrs.get(slot::IfcPropertyEnumeration::UNIT.index()));
    }
    matches!(kind, Some(MeasureUnit::Typed { .. } | MeasureUnit::Monetary)).then_some(id)
}

fn source_pset_description(pass: &Pass<'_, '_>, set_id: u32) -> Option<String> {
    let line = current_line(pass, set_id).ok()??;
    let (_, slots) = read_slots(&line)?;
    Some(slots.get(slot::IfcPropertySet::DESCRIPTION.index()).cloned().unwrap_or_else(|| "$".to_string()))
}

/// Collect `Description` tokens of replaced source `IfcPropertySet`s (#14673 comment 1).
pub(crate) fn collect_pset_descriptions(
    pass: &Pass<'_, '_>,
    entity: u32,
    offers: &[(String, u32, Option<u32>)],
    regenerated: &HashSet<String>,
) -> HashMap<String, String> {
    let mut seen: HashMap<&str, (u32, Option<String>)> = HashMap::new();
    for (name, set_id, rel) in offers {
        // A deleted set gives its description only when it is attached again (#15365).
        let deleted = super::cow::is_deleted_self_set(pass, entity, name)
            && !pass.overlay.attachments.is_restored(entity, (*set_id, *rel));
        if deleted || !regenerated.contains(name) {
            continue;
        }
        match seen.get_mut(name.as_str()) {
            None => {
                seen.insert(name.as_str(), (*set_id, source_pset_description(pass, *set_id)));
            }
            Some((first_id, desc)) if *first_id != *set_id => {
                let other = source_pset_description(pass, *set_id);
                if desc.is_none() || *desc != other {
                    *desc = None;
                }
            }
            Some(_) => {}
        }
    }
    seen.into_iter().filter_map(|(k, (_, v))| v.map(|d| (k.to_string(), d))).collect()
}

pub(super) struct SourceQtyUnit {
    pub(super) types: HashSet<String>,
    pub(super) unit: Option<Option<u32>>,
}

pub(super) fn source_quantity_units(pass: &Pass<'_, '_>, set_id: u32) -> HashMap<String, SourceQtyUnit> {
    let mut out: HashMap<String, SourceQtyUnit> = HashMap::new();
    let Some((_, attrs)) = live_record(pass, set_id) else { return out };
    let Some(JsVal::Arr(members)) = attrs.get(slot::IfcElementQuantity::QUANTITIES.index()) else { return out };
    for member in members {
        let Some(member_id) = member.as_num().filter(|&n| n >= 1.0 && n.fract() == 0.0).map(|n| n as u32) else {
            continue;
        };
        let Some((ty, mattrs)) = live_record(pass, member_id) else { continue };
        let Some(name) = mattrs.first().and_then(JsVal::as_str) else { continue };
        let unit = match mattrs.get(slot::IfcPhysicalSimpleQuantity::UNIT.index()) {
            None | Some(JsVal::Null) => None,
            Some(JsVal::Num(n)) if n.is_finite() && *n >= 1.0 && n.fract() == 0.0 && *n <= u32::MAX as f64 => {
                Some(Some(*n as u32))
            }
            Some(_) => Some(None),
        };
        match out.get_mut(name) {
            Some(known) => {
                known.types.insert(ty);
                if known.unit.is_some() || unit.is_some() {
                    known.unit = Some(None);
                }
            }
            None => {
                out.insert(name.to_string(), SourceQtyUnit { types: HashSet::from([ty]), unit });
            }
        }
    }
    out
}

pub(super) fn describe_element(pass: &Pass<'_, '_>, entity_id: u32) -> String {
    let name = live_record(pass, entity_id)
        .and_then(|(_, attrs)| attrs.get(slot::IfcRoot::NAME.index()).and_then(JsVal::as_str).map(str::to_string))
        .filter(|s| !s.is_empty());
    let ty = pass.type_of(entity_id).map(|u| ifc_lite_core::IfcType::from_str(&u).name().to_string()).unwrap_or_default();
    let label = match name {
        Some(n) => format!("{ty} {}", serde_json::to_string(&n).unwrap_or_else(|_| format!("\"{n}\""))),
        None => ty,
    };
    format!("{label} (#{entity_id})").trim_start().to_string()
}
