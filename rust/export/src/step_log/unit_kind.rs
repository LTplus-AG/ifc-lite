// SPDX-License-Identifier: MPL-2.0
//! Which measure type and unit an edited property keeps from the one it
//! replaces (`property-unit-kind.ts`, `step-property-unit-compat.ts`; #14996).
//! What an edit does not name stays while the measure keeps its kind: 42 mm
//! set to 45 is 45 mm, but set to a mass, to text or to a plain number it has
//! no millimetres. Only a number takes over a unit, also from an empty value.
//! A property that is cleared stays in its unit.
//! A unit the edit names is written as named.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::{measure_unit, MeasureUnit};
use serde_json::Value;

use super::base::{pvt, PSet};
use super::effective::psets_for;
use super::jsval::JsVal;
use super::overlay::{Op, Overlay, PropMut};
use super::property_value::parse_property_value;

const RATIOS: [&str; 3] = ["RATIOMEASURE", "NORMALISEDRATIOMEASURE", "POSITIVERATIOMEASURE"];
/// Numbers beside the measures that have a unit.
const PLAIN_NUMBERS: [&str; 8] = [
    "REAL",
    "INTEGER",
    "COUNTMEASURE",
    "NUMERICMEASURE",
    "POSITIVEINTEGER",
    "NONNEGATIVEINTEGER",
    "PARAMETERVALUE",
    "CONTEXTDEPENDENTMEASURE",
];
const WHOLE_NUMBERS: [&str; 5] = ["INTEGER", "COUNTMEASURE", "POSITIVEINTEGER", "NONNEGATIVEINTEGER", "INTEGERCOUNTRATEMEASURE"];

/// The type token without its `IFC`; `None` when there is none.
fn key(data_type: Option<&str>) -> Option<String> {
    let up = data_type?.trim().to_ascii_uppercase();
    let key = up.strip_prefix("IFC").unwrap_or(&up);
    (!key.is_empty()).then(|| key.to_string())
}

/// `propertyMeasureKind`: types of one kind share their units.
fn kind(key: &str) -> &str {
    if key == "REAL" || key == "INTEGER" {
        return "NUMBER";
    }
    if RATIOS.contains(&key) {
        return "RATIO";
    }
    match measure_unit(key) {
        Some(MeasureUnit::Typed { unit_type, .. }) => unit_type,
        Some(MeasureUnit::Monetary) => "MONETARY",
        _ => key,
    }
}

fn is_numeric(key: &str) -> bool {
    RATIOS.contains(&key)
        || PLAIN_NUMBERS.contains(&key)
        || matches!(measure_unit(key), Some(MeasureUnit::Typed { .. } | MeasureUnit::Monetary))
}

/// `valueTypeFamily`: all texts are one family, and whole and real numbers another.
fn family(ty: u8) -> u8 {
    match ty {
        pvt::LABEL | pvt::IDENTIFIER | pvt::TEXT => pvt::STRING,
        pvt::INTEGER => pvt::REAL,
        other => other,
    }
}

/// The property an edit replaces, as far as its unit is concerned.
struct Before<'p> {
    ty: u8,
    data_type: Option<&'p str>,
    /// A `$` value: it says nothing about what its unit measures.
    unset: bool,
}

impl Before<'_> {
    /// `effectiveBaseFamily`: a list of lengths reads as text, but is numbers.
    fn family(&self) -> u8 {
        if key(self.data_type).is_some_and(|k| is_numeric(&k)) { pvt::REAL } else { family(self.ty) }
    }

    /// `keepsPropertyDataType`.
    fn keeps_data_type(&self, edit: &PropMut) -> bool {
        edit.data_type.is_none() && edit.value_type.is_none_or(|next| family(next) == self.family())
    }

    /// `keepsPropertyUnit`, for a unit the edit does not name.
    fn keeps_unit(&self, edit: &PropMut) -> bool {
        let next_family = edit.value_type.map_or_else(|| self.family(), family);
        // An empty number or text is written `$`: the property was cleared and is still in its unit, unless the
        // edit names a measure of another kind. A text type names none.
        let cleared = edit.value.is_null() && matches!(next_family, pvt::REAL | pvt::STRING);
        if next_family != pvt::REAL && !cleared {
            return false;
        }
        let next = key(edit.data_type.as_deref()).filter(|k| !cleared || is_numeric(k));
        if self.unset && self.data_type.is_none() && self.ty == pvt::STRING && next.as_deref().is_none_or(is_numeric) {
            return true;
        }
        let Some(next) = next else { return cleared || self.family() == pvt::REAL };
        key(self.data_type).is_some_and(|before| kind(&before) == kind(&next))
    }
}

/// `isRealValuedProperty` for a measure type.
fn is_real_measure(data_type: Option<&str>) -> bool {
    key(data_type).is_some_and(|k| is_numeric(&k) && !WHOLE_NUMBERS.contains(&k.as_str()))
}

/// `psets_for`, with the reading rule of `overlayProperty`: what an edit does
/// not name comes from the property it replaces only while the kind stays.
pub(crate) fn edited_psets(o: &Overlay, mut base_sets: Vec<PSet>, e: u32) -> Vec<PSet> {
    let edit_of = |set: &str, name: &str| o.props.get(&(e, set.to_string(), name.to_string())).filter(|m| m.op == Op::Set);
    // Of several sets with one name, an edit lands on the first that has the property.
    let mut claimed: HashMap<(String, String), usize> = HashMap::new();
    let mut real: HashSet<(String, String)> = HashSet::new();
    for (i, set) in base_sets.iter_mut().enumerate() {
        for prop in &mut set.properties {
            let Some(edit) = edit_of(&set.name, &prop.name) else { continue };
            let row = (set.name.clone(), prop.name.clone());
            if *claimed.entry(row.clone()).or_insert(i) != i {
                continue;
            }
            let before = Before { ty: prop.ty, data_type: prop.data_type.as_deref(), unset: prop.value == Value::Null };
            let (keeps_type, keeps_unit) = (before.keeps_data_type(edit), before.keeps_unit(edit));
            if keeps_type && (prop.ty == pvt::REAL || is_real_measure(prop.data_type.as_deref())) {
                real.insert(row);
            }
            if !keeps_type {
                prop.data_type = None;
            }
            if !keeps_unit {
                prop.unit = None;
            }
        }
    }
    let of_file: HashSet<String> = base_sets
        .iter()
        .filter(|s| !o.is_pset_deleted(e, &s.name, s.source))
        .map(|s| s.name.clone())
        .collect();
    let mut sets = psets_for(o, base_sets, e);
    // A whole number typed into a length is still a length: the caller only saw the value.
    let mut shown = HashSet::new();
    for set in sets.iter_mut().filter(|s| of_file.contains(&s.name)) {
        let mut here = Vec::new();
        for prop in &mut set.properties {
            let row = (set.name.clone(), prop.name.clone());
            let Some(edit) = edit_of(&row.0, &row.1) else { continue };
            if shown.contains(&row) || edit.value_type != Some(pvt::INTEGER) {
                continue;
            }
            if real.contains(&row) || is_real_measure(edit.data_type.as_deref()) {
                prop.ty = pvt::REAL;
            }
            here.push(row);
        }
        shown.extend(here);
    }
    sets
}

/// `sourceRecordKeepsUnit`: whether the property record (`ty`, `attrs`) still
/// gives the edited member its `Unit` reference.
pub(crate) fn record_keeps_unit(ty: &str, attrs: &[JsVal], edit: &PropMut) -> bool {
    let (base_type, value, data_type) = parse_property_value(ty, attrs);
    let unset = value == Value::Null && ty != "IFCPROPERTYLISTVALUE";
    Before { ty: base_type, data_type: data_type.as_deref(), unset }.keeps_unit(edit)
}
