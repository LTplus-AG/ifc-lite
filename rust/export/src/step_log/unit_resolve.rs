// SPDX-License-Identifier: MPL-2.0
//! Resolving file unit records (`resolveUnitByRef` / `readFileUnits` / `findFileUnit`)
//! over either live session records or the raw source file.

use std::collections::HashMap;

use ifc_lite_core::project_units::measure::{measure_unit, MeasureUnit};
use ifc_lite_core::project_units::symbols::{compose_derived, conversion_unit_symbol, si_unit_symbol_and_scale};
use ifc_lite_core::{slot, US_SURVEY_FOOT_M};

use super::jsval::JsVal;
use super::named_units::{
    currency_symbol, derived_length_power, same_scale, standard_unit, symbol_key, ROUNDED_FACTOR, SCALE_TOLERANCE,
};
use super::source::Source;
use super::units::{measure_value, units_in_context};

const MAX_UNIT_RECORD_READS: usize = 64;
const MAX_UNIT_RESOLVE_DEPTH: usize = 16;
const MAX_DERIVED_SYMBOL_LEN: usize = 256;

/// A resolved unit record of a file (`FileUnit` in `named-units.ts`).
#[derive(Clone, Debug)]
pub(crate) struct FileUnit {
    pub(crate) id: u32,
    /// `None` for a monetary unit, which has no `UnitType`.
    pub(crate) unit_type: Option<String>,
    pub(crate) symbol: String,
    pub(crate) si_scale: f64,
    pub(crate) si_offset: Option<f64>,
}

/// Outcome of `find_file_unit`.
pub(crate) enum FoundUnit {
    One(u32),
    Ambiguous,
    None,
}

pub(crate) fn clean_enum(val: Option<&JsVal>) -> Option<String> {
    let raw = val?.as_str()?;
    let cleaned = raw.replace('.', "");
    let trimmed = cleaned.trim();
    (!trimmed.is_empty() && trimmed != "$" && trimmed != "*").then(|| trimmed.to_ascii_uppercase())
}

fn ref_id(val: &JsVal) -> Option<u32> {
    let n = val.as_num()?;
    (n.is_finite() && n >= 1.0 && n.fract() == 0.0 && n <= u32::MAX as f64).then_some(n as u32)
}

fn si_prefix_attr(val: Option<&JsVal>) -> Option<Option<&str>> {
    match val {
        None | Some(JsVal::Null) => Some(None),
        Some(JsVal::Str(s)) if matches!(s.trim(), "$" | "*") => Some(None),
        Some(JsVal::Str(s)) => Some(Some(s.as_str())),
        _ => None,
    }
}

fn length_unit_name_factor(name: &str) -> Option<f64> {
    match name.trim().to_ascii_uppercase().as_str() {
        "INCH" | "INCHES" => Some(0.0254),
        "FOOT" | "FEET" => Some(0.3048),
        "US SURVEY FOOT" => Some(US_SURVEY_FOOT_M),
        "YARD" | "YARDS" => Some(0.9144),
        "MILE" | "MILES" => Some(1609.344),
        _ => None,
    }
}

struct Walk {
    path: Vec<u32>,
    reads: usize,
    refused: bool,
}

impl Walk {
    fn new() -> Self {
        Walk { path: Vec::new(), reads: 0, refused: false }
    }

    fn charge(&mut self) -> bool {
        self.reads += 1;
        if self.reads > MAX_UNIT_RECORD_READS {
            self.refused = true;
            return false;
        }
        true
    }
}

/// Resolve one unit record (`resolveUnitByRef` in `project-units.ts`).
/// Returns `None` for context-dependent units, cycles, over-budget graphs, or
/// non-monetary units lacking a readable `UnitType`.
pub(crate) fn resolve_unit_record(
    read: &impl Fn(u32) -> Option<(String, Vec<JsVal>)>,
    id: u32,
    fallback_length_name: bool,
) -> Option<FileUnit> {
    let mut walk = Walk::new();
    let unit = resolve_walk(read, id, fallback_length_name, &mut walk)?;
    (!walk.refused).then_some(unit)
}

fn resolve_walk(
    read: &impl Fn(u32) -> Option<(String, Vec<JsVal>)>,
    id: u32,
    fallback_length_name: bool,
    walk: &mut Walk,
) -> Option<FileUnit> {
    if walk.path.contains(&id) || walk.path.len() >= MAX_UNIT_RESOLVE_DEPTH {
        walk.refused = true;
        return None;
    }
    if !walk.charge() {
        return None;
    }
    walk.path.push(id);
    let result = resolve_inner(read, id, fallback_length_name, walk);
    walk.path.pop();
    result
}

fn resolve_inner(
    read: &impl Fn(u32) -> Option<(String, Vec<JsVal>)>,
    id: u32,
    fallback_length_name: bool,
    walk: &mut Walk,
) -> Option<FileUnit> {
    let (ty, attrs) = read(id)?;
    match ty.as_str() {
        "IFCSIUNIT" => {
            let unit_type = clean_enum(attrs.get(slot::IfcSIUnit::UNIT_TYPE.index()))?;
            let prefix = si_prefix_attr(attrs.get(slot::IfcSIUnit::PREFIX.index()))?;
            let name = attrs.get(slot::IfcSIUnit::NAME.index())?.as_str()?;
            let (symbol, si_scale) = si_unit_symbol_and_scale(name, prefix)?;
            Some(FileUnit { id, unit_type: Some(unit_type), symbol, si_scale, si_offset: None })
        }
        "IFCCONVERSIONBASEDUNIT" | "IFCCONVERSIONBASEDUNITWITHOFFSET" => {
            let with_offset = ty == "IFCCONVERSIONBASEDUNITWITHOFFSET";
            let unit_type = clean_enum(attrs.get(slot::IfcConversionBasedUnit::UNIT_TYPE.index()))?;
            let name = attrs.get(slot::IfcConversionBasedUnit::NAME.index()).and_then(JsVal::as_str).unwrap_or("");
            let factor_scale = attrs
                .get(slot::IfcConversionBasedUnit::CONVERSION_FACTOR.index())
                .and_then(ref_id)
                .and_then(|mwu| conversion_factor_scale(read, mwu, with_offset, fallback_length_name, walk));
            let scale = factor_scale.or_else(|| {
                (fallback_length_name && unit_type == "LENGTHUNIT")
                    .then(|| length_unit_name_factor(name))
                    .flatten()
            })?;
            let symbol = conversion_unit_symbol(name);
            if !with_offset {
                return Some(FileUnit { id, unit_type: Some(unit_type), symbol, si_scale: scale, si_offset: None });
            }
            let offset = attrs.get(slot::IfcConversionBasedUnitWithOffset::CONVERSION_OFFSET.index())?.as_num()?;
            if !offset.is_finite() {
                return None;
            }
            let si_offset = if offset == 0.0 { 0.0 } else { -offset * scale };
            if !si_offset.is_finite() {
                return None;
            }
            Some(FileUnit { id, unit_type: Some(unit_type), symbol, si_scale: scale, si_offset: Some(si_offset) })
        }
        "IFCDERIVEDUNIT" => {
            let unit_type = clean_enum(attrs.get(slot::IfcDerivedUnit::UNIT_TYPE.index()))?;
            let elems = attrs.first()?.as_arr()?;
            let mut parts: Vec<(String, i32)> = Vec::new();
            let mut scale = 1.0_f64;
            for item in elems {
                let elem_id = ref_id(item)?;
                let (sym, unit_scale, exp) = resolve_derived_element(read, elem_id, fallback_length_name, walk)?;
                scale *= unit_scale.powi(exp);
                if !scale.is_finite() || scale <= 0.0 {
                    return None;
                }
                parts.push((sym, exp));
            }
            let symbol = compose_derived(&parts);
            if symbol.is_empty() || symbol.len() > MAX_DERIVED_SYMBOL_LEN {
                return None;
            }
            Some(FileUnit { id, unit_type: Some(unit_type), symbol, si_scale: scale, si_offset: None })
        }
        "IFCMONETARYUNIT" => {
            let currency = attrs.first().and_then(JsVal::as_str).unwrap_or("");
            Some(FileUnit { id, unit_type: None, symbol: currency_symbol(currency), si_scale: 1.0, si_offset: None })
        }
        _ => None,
    }
}

fn resolve_derived_element(
    read: &impl Fn(u32) -> Option<(String, Vec<JsVal>)>,
    elem_id: u32,
    fallback_length_name: bool,
    walk: &mut Walk,
) -> Option<(String, f64, i32)> {
    if !walk.charge() {
        return None;
    }
    let (ty, attrs) = read(elem_id)?;
    if ty != "IFCDERIVEDUNITELEMENT" {
        return None;
    }
    let unit_ref = ref_id(attrs.first()?)?;
    let exp = attrs.get(slot::IfcDerivedUnitElement::EXPONENT.index()).and_then(JsVal::as_num).map_or(1, |n| n.trunc() as i32);
    let unit = resolve_walk(read, unit_ref, fallback_length_name, walk)?;
    Some((unit.symbol, unit.si_scale, exp))
}

fn conversion_factor_scale(
    read: &impl Fn(u32) -> Option<(String, Vec<JsVal>)>,
    measure_ref: u32,
    with_offset: bool,
    fallback_length_name: bool,
    walk: &mut Walk,
) -> Option<f64> {
    if !walk.charge() {
        return None;
    }
    let (ty, attrs) = read(measure_ref)?;
    if ty != "IFCMEASUREWITHUNIT" {
        return None;
    }
    let value = measure_value(attrs.first())?;
    let comp_ref = ref_id(attrs.get(slot::IfcMeasureWithUnit::UNIT_COMPONENT.index())?)?;
    let (comp_ty, comp_attrs) = read(comp_ref)?;
    let comp_scale = if comp_ty == "IFCSIUNIT" {
        if !walk.charge() {
            return None;
        }
        let prefix = si_prefix_attr(comp_attrs.get(slot::IfcSIUnit::PREFIX.index()))?;
        let name = comp_attrs.get(slot::IfcSIUnit::NAME.index())?.as_str()?;
        si_unit_symbol_and_scale(name, prefix)?.1
    } else if with_offset {
        return None;
    } else {
        let unit = resolve_walk(read, comp_ref, fallback_length_name, walk)?;
        if unit.si_offset.is_some() {
            return None;
        }
        unit.si_scale
    };
    let product = value * comp_scale;
    (product.is_finite() && product > 0.0).then_some(product)
}

/// `findFileUnit` (`named-units.ts`): match `name` against resolved `units`.
/// `unit_type`: `None` = any, `Some(None)` = monetary, `Some(Some(ut))` = typed.
pub(crate) fn find_file_unit(
    units: &[FileUnit],
    name: &str,
    unit_type: Option<Option<&str>>,
    si_scale: Option<f64>,
) -> FoundUnit {
    let wanted = symbol_key(name);
    if wanted.is_empty() {
        return FoundUnit::None;
    }
    let eligible: Vec<&FileUnit> = units
        .iter()
        .filter(|u| {
            unit_type.is_none_or(|ut| u.unit_type.as_deref() == ut)
                && si_scale.is_none_or(|s| same_scale(u.si_scale, s, SCALE_TOLERANCE))
        })
        .collect();
    let standard = match unit_type {
        Some(None) => None,
        Some(Some(ut)) => standard_unit(name, Some(ut)),
        None => standard_unit(name, None),
    };
    let mut found: Vec<&FileUnit> = if standard.is_some() && si_scale.is_none() {
        Vec::new()
    } else {
        eligible.iter().copied().filter(|u| symbol_key(&u.symbol) == wanted).collect()
    };
    if let Some(std_unit) = standard.as_ref().filter(|_| found.is_empty()) {
        let std_sym = symbol_key(&std_unit.symbol);
        found = eligible
            .iter()
            .copied()
            .filter(|u| {
                u.unit_type.as_deref() == Some(std_unit.unit_type)
                    && u.si_offset.is_none()
                    && same_scale(u.si_scale, std_unit.si_scale, ROUNDED_FACTOR)
                    && (std_unit.unit_type != "THERMODYNAMICTEMPERATUREUNIT"
                        || symbol_key(&u.symbol) == std_sym)
            })
            .collect();
    }
    let Some(first) = found.first().copied() else { return FoundUnit::None };
    let agree = found.iter().all(|u| {
        u.unit_type == first.unit_type
            && same_scale(u.si_scale, first.si_scale, SCALE_TOLERANCE)
            && u.si_offset == first.si_offset
    }) && (first.unit_type.is_some() || found.len() == 1);
    if agree { FoundUnit::One(first.id) } else { FoundUnit::Ambiguous }
}

// IfcDerivedUnit and IfcNamedUnit declare UnitType independently.
pub(super) fn unit_type_slot(ty: &str) -> usize {
    if ty == "IFCDERIVEDUNIT" {
        slot::IfcDerivedUnit::UNIT_TYPE.index()
    } else {
        slot::IfcNamedUnit::UNIT_TYPE.index()
    }
}

/// The project unit the raw source file declared for `measure`
/// (`extractProjectUnits(store.source, store.entityIndex).unitForMeasure(measure)`).
pub(crate) fn former_project_unit(src: &Source<'_>, measure: &str) -> Option<(String, f64)> {
    let kind = measure_unit(measure)?;
    let mut by_type: HashMap<String, Option<(String, f64)>> = HashMap::new();
    let mut monetary: Option<(String, f64)> = None;
    if let Some(&project) = src.of_type("IFCPROJECT").first() {
        for id in units_in_context(project, |r| src.entity(r)) {
            let Some((ty, attrs)) = src.entity(id) else { continue };
            match ty.as_str() {
                "IFCCONTEXTDEPENDENTUNIT" => {
                    if let Some(ut) = clean_enum(attrs.get(slot::IfcContextDependentUnit::UNIT_TYPE.index())) {
                        by_type.entry(ut).or_insert(None);
                    }
                }
                "IFCMONETARYUNIT" => {
                    if monetary.is_none() {
                        monetary = resolve_unit_record(&|r| src.entity(r), id, true).map(|u| (u.symbol, u.si_scale));
                    }
                }
                "IFCSIUNIT" | "IFCCONVERSIONBASEDUNIT" | "IFCCONVERSIONBASEDUNITWITHOFFSET" | "IFCDERIVEDUNIT" => {
                    let Some(ut) = clean_enum(attrs.get(unit_type_slot(&ty))) else { continue };
                    let resolved = resolve_unit_record(&|r| src.entity(r), id, true).map(|u| (u.symbol, u.si_scale));
                    by_type.entry(ut).or_insert(resolved);
                }
                _ => {}
            }
        }
    }
    match kind {
        MeasureUnit::Typed { unit_type, default_symbol } => {
            if let Some(declared) = by_type.get(unit_type) {
                return declared.clone();
            }
            let power = match unit_type {
                "AREAUNIT" => Some(2),
                "VOLUMEUNIT" => Some(3),
                _ => None,
            };
            if let (Some(p), Some(length)) = (power, by_type.get("LENGTHUNIT")) {
                let (sym, scale) = length.as_ref()?;
                return derived_length_power(sym, *scale, p, default_symbol);
            }
            Some((default_symbol.to_string(), 1.0))
        }
        MeasureUnit::Monetary => monetary,
        MeasureUnit::Dimensionless => None,
    }
}

/// Helper for `base.rs`: extract a unit reference id from a property or quantity slot.
pub(crate) fn slot_ref_id(val: Option<&JsVal>) -> Option<u32> {
    ref_id(val?)
}
