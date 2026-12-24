// SPDX-License-Identifier: MPL-2.0
//! The unit a record of the file states, as the viewer reads it
//! (`resolveUnitByRef`, `project-units.ts`): its symbol, its size, and an
//! offset where it has one. A record is read through a closure, so the same
//! rules serve the file alone and the file with the session's edits (#14673).

use std::collections::HashSet;

use ifc_lite_core::project_units::symbols::{compose_derived, conversion_unit_symbol, currency_symbol, si_unit_symbol_and_scale};
use ifc_lite_core::project_units::{measure_unit, MeasureUnit};
use ifc_lite_core::slot;

use super::base::refs;
use super::extract::extract_entity;
use super::jsval::JsVal;
use super::live_members::current_line;
use super::pass::Pass;

/// A record: UPPER class and attributes.
pub(crate) type Record = (String, Vec<JsVal>);
/// Reads a record, `None` when it is gone or cannot be read.
pub(crate) type Read<'r> = &'r dyn Fn(u32) -> Option<Record>;

/// Record `id` as this export writes it; `None` for a deleted one, and one that cannot be read or written.
pub(crate) fn live_record(pass: &Pass<'_, '_>, id: u32) -> Option<Record> {
    let line = if pass.is_deleted(id) { None } else { current_line(pass, id).ok()? };
    extract_entity(&line?).map(|(_, class, attrs)| (class, attrs))
}

#[derive(Debug, Clone, PartialEq)]
pub(crate) struct UnitValue {
    pub(crate) symbol: String,
    pub(crate) si_scale: f64,
    /// Additive offset of an `IfcConversionBasedUnitWithOffset`.
    pub(crate) si_offset: Option<f64>,
}

/// `DeclaredUnit`: `value` is `None` for a unit whose type can be read but not its size (#4690).
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct DeclaredUnit {
    pub(crate) unit_type: Option<String>,
    pub(crate) monetary: bool,
    pub(crate) value: Option<UnitValue>,
}

/// `cleanEnum`.
pub(crate) fn clean_enum(value: Option<&JsVal>) -> Option<String> {
    value.and_then(JsVal::as_str).map(|s| s.replace('.', "").trim().to_uppercase())
}

/// The bounds of core's `UnitWalk`: units on one path, and records read below a unit inside another derived one.
const MAX_DEPTH: usize = 16;
const MAX_NESTED_READS: u32 = 256;
/// Records one unit may read (`MAX_UNIT_RECORD_READS`).
const MAX_READS: u32 = 1 + 4 * 4096 + MAX_NESTED_READS;

struct Walk<'r> {
    read: Read<'r>,
    /// The file alone: a length unit without a readable factor means the usual one of its name.
    named_factors: bool,
    path: Vec<u32>,
    derived: u32,
    reads: u32,
    nested_reads: u32,
    refused: bool,
}

/// `declaredUnit`: unit `id`, `None` when it is no unit. A cycle or a chain past the bounds leaves its size unread.
pub(crate) fn declared_unit(read: Read<'_>, id: u32, named_factors: bool) -> Option<DeclaredUnit> {
    let mut walk = Walk { read, named_factors, path: Vec::new(), derived: 0, reads: 0, nested_reads: 0, refused: false };
    let mut unit = walk.unit(id)?;
    if walk.refused {
        unit.value = None;
    }
    Some(unit)
}

fn usable(scale: f64) -> Option<f64> {
    (scale.is_finite() && scale > 0.0).then_some(scale)
}

impl Walk<'_> {
    fn record(&mut self, id: u32) -> Option<Record> {
        self.reads += 1;
        self.nested_reads += u32::from(self.derived > 1);
        self.refused |= self.reads > MAX_READS || self.nested_reads > MAX_NESTED_READS;
        if self.refused { None } else { (self.read)(id) }
    }

    fn unit(&mut self, id: u32) -> Option<DeclaredUnit> {
        if self.path.contains(&id) || self.path.len() >= MAX_DEPTH {
            self.refused = true;
            return None;
        }
        self.path.push(id);
        let unit = self.entity(id);
        self.path.pop();
        unit
    }

    fn entity(&mut self, id: u32) -> Option<DeclaredUnit> {
        let (class, attrs) = self.record(id)?;
        let unit_type = clean_enum(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index()));
        let value = match class.as_str() {
            // Declared without a size.
            "IFCCONTEXTDEPENDENTUNIT" => None,
            "IFCSIUNIT" => Some(si_value(&attrs)?),
            "IFCCONVERSIONBASEDUNIT" => self.conversion(&attrs, unit_type.as_deref(), false),
            "IFCCONVERSIONBASEDUNITWITHOFFSET" => self.conversion(&attrs, unit_type.as_deref(), true),
            "IFCDERIVEDUNIT" => {
                self.derived += 1;
                let value = self.product(attrs.first());
                self.derived -= 1;
                if value.as_ref().is_some_and(|v| v.symbol.is_empty()) {
                    return None;
                }
                value
            }
            "IFCMONETARYUNIT" => {
                let code = attrs.first().and_then(JsVal::as_str).unwrap_or("");
                let value = UnitValue { symbol: currency_symbol(code), si_scale: 1.0, si_offset: None };
                return Some(DeclaredUnit { unit_type: None, monetary: true, value: Some(value) });
            }
            _ => return None,
        };
        Some(DeclaredUnit { unit_type, monetary: false, value })
    }

    fn conversion(&mut self, attrs: &[JsVal], unit_type: Option<&str>, with_offset: bool) -> Option<UnitValue> {
        let name = attrs.get(slot::IfcConversionBasedUnit::NAME.index()).and_then(JsVal::as_str).unwrap_or("");
        let factor = attrs.get(slot::IfcConversionBasedUnit::CONVERSION_FACTOR.index()).and_then(JsVal::as_num);
        let si_scale = factor.and_then(|id| self.factor(id as u32, with_offset)).or_else(|| {
            let by_name = self.named_factors && unit_type == Some("LENGTHUNIT");
            by_name.then(|| ifc_lite_core::unit_labels::get_conversion_based_unit_factor(name)).flatten()
        })?;
        let si_offset = if with_offset {
            // The value of this unit at the SI zero; without it nothing can be converted.
            let offset = attrs.get(4)?.as_num().filter(|offset| offset.is_finite())?;
            Some(if offset == 0.0 { 0.0 } else { -offset * si_scale })
        } else {
            None
        };
        Some(UnitValue { symbol: conversion_unit_symbol(name), si_scale, si_offset })
    }

    /// `conversionFactorScale`: the size an `IfcMeasureWithUnit` states.
    fn factor(&mut self, id: u32, with_offset: bool) -> Option<f64> {
        let (class, attrs) = self.record(id)?;
        if class != "IFCMEASUREWITHUNIT" {
            return None;
        }
        let value = match attrs.first()? {
            JsVal::Arr(typed) if typed.len() == 2 => typed[1].as_num(),
            plain => plain.as_num(),
        };
        let value = usable(value?)?;
        let component = attrs.get(slot::IfcMeasureWithUnit::UNIT_COMPONENT.index())?.as_num()? as u32;
        if with_offset {
            // One offset over another unit that has its own would need both.
            let (class, attrs) = self.record(component)?;
            let own = clean_enum(attrs.get(slot::IfcSIUnit::NAME.index())).is_some_and(|name| name == "DEGREE_CELSIUS");
            return if class == "IFCSIUNIT" && !own { usable(value * si_value(&attrs)?.si_scale) } else { None };
        }
        let unit = self.unit(component)?.value.filter(|unit| unit.si_offset.is_none_or(|offset| offset == 0.0))?;
        usable(value * unit.si_scale)
    }

    /// The product of the elements of a derived unit: an element that cannot be read leaves it unread (#4833).
    fn product(&mut self, elements: Option<&JsVal>) -> Option<UnitValue> {
        let mut parts = Vec::new();
        let mut si_scale = 1.0;
        for element in elements.and_then(JsVal::as_arr).unwrap_or(&[]) {
            let (class, attrs) = self.record(element.as_num()? as u32)?;
            if class != "IFCDERIVEDUNITELEMENT" {
                return None;
            }
            let exponent = attrs.get(slot::IfcDerivedUnitElement::EXPONENT.index()).and_then(JsVal::as_num).unwrap_or(1.0) as i32;
            let unit = self.unit(attrs.first()?.as_num()? as u32)?.value?;
            si_scale *= unit.si_scale.powi(exponent);
            parts.push((unit.symbol, exponent));
        }
        Some(UnitValue { symbol: compose_derived(&parts), si_scale, si_offset: None })
    }
}

fn si_value(attrs: &[JsVal]) -> Option<UnitValue> {
    let name = attrs.get(slot::IfcSIUnit::NAME.index())?.as_str()?;
    let prefix = attrs.get(slot::IfcSIUnit::PREFIX.index()).and_then(JsVal::as_str).filter(|prefix| *prefix != "$");
    let (symbol, si_scale) = si_unit_symbol_and_scale(name, prefix)?;
    Some(UnitValue { symbol, si_scale, si_offset: None })
}

/// `resolvePropertyUnit`: the symbol and size of the unit a property states. One that cannot be read, or is of
/// another dimension than the value, is shown as its own reference, without a size (#4833).
pub(crate) fn property_unit(read: Read<'_>, class: &str, attrs: &[JsVal], data_type: Option<&str>) -> (Option<String>, Option<f64>) {
    let slot = match class {
        "IFCPROPERTYBOUNDEDVALUE" => slot::IfcPropertyBoundedValue::UNIT.index(),
        "IFCPROPERTYSINGLEVALUE" => slot::IfcPropertySingleValue::UNIT.index(),
        "IFCPROPERTYLISTVALUE" => slot::IfcPropertyListValue::UNIT.index(),
        _ => return (None, None),
    };
    let Some(id) = attrs.get(slot).and_then(JsVal::as_num).map(|id| id as u32) else { return (None, None) };
    let fits = |unit: &DeclaredUnit| match data_type.and_then(measure_unit) {
        Some(MeasureUnit::Typed { unit_type, .. }) => unit.unit_type.as_deref() == Some(unit_type),
        Some(MeasureUnit::Monetary) => unit.monetary,
        _ => true,
    };
    match declared_unit(read, id, false).filter(fits).and_then(|unit| unit.value) {
        Some(value) => (Some(value.symbol), Some(value.si_scale)),
        None => (Some(format!("#{id}")), None),
    }
}

/// The unit a value of `measure` without a `Unit` is read in: what `project` declares, else the SI unit.
fn inherited(units: impl Iterator<Item = DeclaredUnit>, measure: MeasureUnit) -> Option<UnitValue> {
    let mut units = units;
    match measure {
        MeasureUnit::Dimensionless => None,
        MeasureUnit::Monetary => units.filter(|unit| unit.monetary).find_map(|unit| unit.value),
        MeasureUnit::Typed { unit_type, default_symbol } => match units.find(|unit| unit.unit_type.as_deref() == Some(unit_type)) {
            Some(unit) => unit.value,
            None => Some(UnitValue { symbol: default_symbol.to_string(), si_scale: 1.0, si_offset: None }),
        },
    }
}

/// `extractProjectUnits(…).unitForMeasure(measure)` of the file alone.
pub(crate) fn source_project_unit(pass: &Pass<'_, '_>, measure: &str) -> Option<UnitValue> {
    let read = |id: u32| pass.src.entity(id);
    let listed = |id: Option<&u32>, class: &str, slot: usize| {
        id.and_then(|&id| read(id)).filter(|(ty, _)| ty == class).map(|(_, attrs)| refs(attrs.get(slot))).unwrap_or_default()
    };
    let assignment = listed(pass.src.of_type("IFCPROJECT").first(), "IFCPROJECT", slot::IfcProject::UNITS_IN_CONTEXT.index());
    let units = listed(assignment.first(), "IFCUNITASSIGNMENT", slot::IfcUnitAssignment::UNITS.index());
    inherited(units.into_iter().filter_map(|id| declared_unit(&read, id, true)), measure_unit(measure)?)
}

/// The members of a unit assignment, and the projects, that are read at most.
const MAX_ASSIGNED: usize = 512;
const MAX_PROJECTS: usize = 256;

/// `readCurrentProjectUnits(…).unitForMeasure(measure)`: the project as the session leaves it, `None` also when
/// it cannot be told, as one member of the assignment that matters here is unreadable or states its type twice.
pub(crate) fn current_project_unit(pass: &Pass<'_, '_>, measure: &str) -> Option<UnitValue> {
    let measure = measure_unit(measure)?;
    let needed = match measure {
        MeasureUnit::Typed { unit_type, .. } => Some(unit_type),
        _ => None,
    };
    let projects = pass.of_type("IFCPROJECT");
    let project = *projects.first().filter(|_| projects.len() <= MAX_PROJECTS)?;
    let read = |id: u32| live_record(pass, id);
    let (_, attrs) = read(project)?;
    let at = slot::IfcProject::UNITS_IN_CONTEXT.index();
    let assignment = match attrs.get(at)? {
        // A saved `$` declares no units, one the session wrote leaves the context unset.
        JsVal::Null if super::cow::attribute_edit(pass, project, at, "UnitsInContext").is_none() => return inherited(std::iter::empty(), measure),
        slot => refs(Some(slot)).first().copied()?,
    };
    let (_, attrs) = read(assignment).filter(|(class, _)| class == "IFCUNITASSIGNMENT")?;
    let JsVal::Arr(listed) = attrs.get(slot::IfcUnitAssignment::UNITS.index())? else { return None };
    if listed.is_empty() || listed.len() > MAX_ASSIGNED {
        return None;
    }
    // A deleted unit has only the record of the file to say its type (#15039).
    let gone = |member: &JsVal| refs(Some(member)).first().is_some_and(|&id| {
        pass.is_deleted(id) && needed.is_some_and(|needed| is_other_unit(pass.src.entity(id).as_ref(), needed))
    });
    if listed.iter().all(gone) {
        return None;
    }
    let mut seen = HashSet::new();
    let mut units = Vec::new();
    for member in listed.iter().filter(|member| !gone(member)) {
        let id = refs(Some(member)).first().copied()?;
        if needed.is_some_and(|needed| is_other_unit(read(id).as_ref(), needed)) {
            continue;
        }
        let unit = declared_unit(&read, id, false)?;
        usable(unit.value.as_ref()?.si_scale)?;
        if unit.unit_type.as_ref().filter(|ty| !ty.is_empty()).is_some_and(|unit_type| !seen.insert(unit_type.clone())) {
            return None;
        }
        units.push(unit);
    }
    inherited(units.into_iter(), measure)
}

/// `isOtherUnit`: a unit record that says it is not of the type `needed`.
fn is_other_unit(record: Option<&Record>, needed: &str) -> bool {
    let Some((class, attrs)) = record else { return false };
    let typed = ["IFCSIUNIT", "IFCCONVERSIONBASEDUNIT", "IFCCONVERSIONBASEDUNITWITHOFFSET", "IFCCONTEXTDEPENDENTUNIT", "IFCDERIVEDUNIT"];
    let states = || clean_enum(attrs.get(slot::IfcNamedUnit::UNIT_TYPE.index())).is_some_and(|ty| !ty.is_empty() && ty != needed);
    class == "IFCMONETARYUNIT" || (typed.contains(&class.as_str()) && states())
}

#[cfg(test)]
#[path = "unit_records_tests.rs"]
mod tests;
