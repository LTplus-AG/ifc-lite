// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Wire status for a unit the file names: a declared SI scale, an offset
//! unit that a scale cannot convert, or a unit whose scale is unreadable.

use super::symbols::conversion_unit_symbol;
use super::{resolve_unit_by_ref, ProjectUnits};
use crate::decoder::EntityDecoder;
use crate::slot;

/// How a unit is sent on the server wire.
#[derive(Clone, Debug, PartialEq)]
pub enum UnitWire {
    /// Convertible by `si_scale`; `symbol` is the display symbol.
    Declared { scale: f64, symbol: String },
    /// Offset unit (Celsius, Fahrenheit): send the symbol, never a scale.
    NotConvertible { symbol: String },
    /// Declared or referenced, but the scale cannot be resolved.
    Unreadable { symbol: Option<String> },
}

/// Resolve one unit entity for the wire, including offset units that
/// [`resolve_unit_by_ref`] reports as unresolved.
pub fn resolve_unit_wire(decoder: &mut EntityDecoder, unit_ref: u32) -> UnitWire {
    if let Ok(entity) = decoder.decode_by_id(unit_ref) {
        if entity.ifc_type.as_str() == "IFCCONVERSIONBASEDUNITWITHOFFSET" {
            let name = entity.string_at(slot::IfcConversionBasedUnitWithOffset::NAME).unwrap_or("");
            return UnitWire::NotConvertible { symbol: conversion_unit_symbol(name) };
        }
        if entity.ifc_type.as_str() == "IFCCONTEXTDEPENDENTUNIT" {
            let name = entity.string_at(slot::IfcContextDependentUnit::NAME).unwrap_or("");
            let symbol = if name.is_empty() { None } else { Some(name.to_string()) };
            return UnitWire::Unreadable { symbol };
        }
    }
    match resolve_unit_by_ref(decoder, unit_ref) {
        Some((_, resolved, _)) => UnitWire::Declared { scale: resolved.si_scale, symbol: resolved.symbol },
        None => UnitWire::Unreadable { symbol: None },
    }
}

/// Declaration of one unit-type on a project: absent, resolved, offset, or
/// unreadable. Does not invent the SI default.
pub fn project_unit_declaration(
    decoder: &mut EntityDecoder,
    project_id: u32,
    unit_type: &str,
) -> Option<UnitWire> {
    let units = ProjectUnits::resolve(decoder, project_id);
    if let Some(resolved) = units.resolved_for_unit_type(unit_type) {
        return Some(UnitWire::Declared { scale: resolved.si_scale, symbol: resolved.symbol.clone() });
    }
    if !units.declares_unit_type(unit_type) {
        return None;
    }
    // Declared but unresolved: recover offset vs unreadable from the assignment.
    declared_unresolved(decoder, project_id, unit_type)
}

impl ProjectUnits {
    /// True when the file's assignment names this unit-type, even if the
    /// scale could not be resolved.
    pub fn declares_unit_type(&self, unit_type: &str) -> bool {
        self.by_type.contains_key(unit_type)
    }
}

fn declared_unresolved(decoder: &mut EntityDecoder, project_id: u32, unit_type: &str) -> Option<UnitWire> {
    let Ok(project) = decoder.decode_by_id(project_id) else {
        return Some(UnitWire::Unreadable { symbol: None });
    };
    let Some(units_ref) = project.ref_at(slot::IfcProject::UNITS_IN_CONTEXT) else {
        return Some(UnitWire::Unreadable { symbol: None });
    };
    let Ok(assignment) = decoder.decode_by_id(units_ref) else {
        return Some(UnitWire::Unreadable { symbol: None });
    };
    let Some(list) = assignment.attr(slot::IfcUnitAssignment::UNITS).and_then(|a| a.as_list()) else {
        return Some(UnitWire::Unreadable { symbol: None });
    };
    let refs: Vec<u32> = list.iter().filter_map(|a| a.as_entity_ref()).collect();
    for unit_ref in refs {
        let wire = resolve_unit_wire(decoder, unit_ref);
        let Ok(entity) = decoder.decode_by_id(unit_ref) else { continue };
        let declared_type = entity.enum_at(slot::IfcNamedUnit::UNIT_TYPE).map(|s| {
            s.trim().trim_matches('.').to_ascii_uppercase()
        });
        if declared_type.as_deref() == Some(unit_type) {
            return Some(wire);
        }
    }
    Some(UnitWire::Unreadable { symbol: None })
}
