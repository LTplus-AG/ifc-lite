// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Wire status for a unit the file names: a declared SI scale, an offset
//! unit that a scale cannot convert, or a unit whose scale is unreadable.

use super::symbols::{conversion_unit_symbol, si_unit_kind, si_unit_symbol_and_scale};
use super::{resolve_declared_unit_with_walk, str_token, UnitWalk};
use crate::decoder::EntityDecoder;
use crate::slot;
use crate::unit_labels::{si_prefix_ignore_ascii_case, SI_PREFIXES};
use crate::{AttributeValue, DecodedEntity, IfcType};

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

const UNREADABLE: UnitWire = UnitWire::Unreadable { symbol: None };

/// Resolve an override from the file. Reject a known kind that disagrees
/// with the property or quantity's IFC measure.
pub fn resolve_unit_wire(
    decoder: &mut EntityDecoder,
    unit_ref: u32,
    expected_kind: Option<&str>,
) -> UnitWire {
    let Ok(entity) = decoder.decode_by_id(unit_ref) else {
        return UNREADABLE;
    };
    let Some(kind) = declared_kind(&entity) else { return UNREADABLE };
    if expected_kind.is_some_and(|expected| kinds_conflict(&kind, expected)) {
        return UNREADABLE;
    }
    resolve_decoded_unit_wire(decoder, unit_ref, &entity)
}

fn resolve_decoded_unit_wire(
    decoder: &mut EntityDecoder,
    unit_ref: u32,
    entity: &DecodedEntity,
) -> UnitWire {
    match entity.ifc_type {
        IfcType::IfcSIUnit if entity.enum_at(slot::IfcSIUnit::NAME).is_some_and(is_celsius) => {
            return read_si_unit(entity)
                .and_then(|(name, prefix)| si_unit_symbol_and_scale(name, prefix))
                .map_or(UNREADABLE, |(symbol, _)| UnitWire::NotConvertible { symbol });
        }
        IfcType::IfcConversionBasedUnit => {
            let name = entity.string_at(slot::IfcConversionBasedUnit::NAME).unwrap_or("");
            if entity.enum_at(slot::IfcNamedUnit::UNIT_TYPE).is_some_and(|kind| {
                temperature_needs_offset(kind, name)
            }) {
                if !conversion_dimensions_valid(decoder, entity) {
                    return UNREADABLE;
                }
                let symbol = conversion_unit_symbol(name);
                return if symbol.is_empty() {
                    UNREADABLE
                } else {
                    UnitWire::NotConvertible { symbol }
                };
            }
        }
        IfcType::IfcConversionBasedUnitWithOffset => {
            if !conversion_dimensions_valid(decoder, entity) {
                return UNREADABLE;
            }
            let name = entity.string_at(slot::IfcConversionBasedUnitWithOffset::NAME).unwrap_or("");
            let symbol = conversion_unit_symbol(name);
            return if symbol.is_empty() {
                UNREADABLE
            } else {
                UnitWire::NotConvertible { symbol }
            };
        }
        IfcType::IfcContextDependentUnit => {
            let name = entity.string_at(slot::IfcContextDependentUnit::NAME).unwrap_or("");
            let symbol = (!name.is_empty()).then(|| name.to_owned());
            return UnitWire::Unreadable { symbol };
        }
        _ => {}
    }
    match resolve_declared_unit_with_walk(decoder, unit_ref, UnitWalk::for_wire()) {
        Some((_, Some(unit), _)) if unit.si_scale.is_finite() && unit.si_scale > 0.0 => {
            UnitWire::Declared { scale: unit.si_scale, symbol: unit.symbol }
        }
        _ => UNREADABLE,
    }
}

fn conversion_dimensions_valid(decoder: &mut EntityDecoder, entity: &DecodedEntity) -> bool {
    let Some(kind) = entity.enum_at(slot::IfcNamedUnit::UNIT_TYPE).map(str_token) else {
        return false;
    };
    let Some(dims) = super::dimensions::read_dimensional_exponents(decoder, entity) else {
        return false;
    };
    super::dimensions::dimensions_match_kind(&kind, dims)
}

pub(super) fn is_celsius(name: &str) -> bool {
    name.trim().trim_matches('.').eq_ignore_ascii_case("DEGREE_CELSIUS")
}

/// The SI unit's named dimension must agree with the declared unit kind.
/// Only the omitted prefix ($) represents the unprefixed unit.
pub(super) fn read_si_unit(entity: &DecodedEntity) -> Option<(&str, Option<&str>)> {
    let name = entity.enum_at(slot::IfcSIUnit::NAME)?;
    let kind = entity.enum_at(slot::IfcNamedUnit::UNIT_TYPE)?.trim().trim_matches('.');
    if !kind.eq_ignore_ascii_case(si_unit_kind(name)?) {
        return None;
    }
    match entity.attr(slot::IfcSIUnit::PREFIX)? {
        AttributeValue::Null => Some((name, None)),
        value => {
            let prefix = value.as_enum()?;
            si_prefix_ignore_ascii_case(prefix.trim().trim_matches('.'))?;
            Some((name, Some(prefix)))
        }
    }
}

/// A plain conversion factor gives no zero point. Only a Kelvin symbol,
/// optionally with a valid SI prefix, identifies a scale-only temperature.
pub(super) fn temperature_needs_offset(kind: &str, name: &str) -> bool {
    kind.trim().trim_matches('.').eq_ignore_ascii_case("THERMODYNAMICTEMPERATUREUNIT")
        && !name.trim().strip_suffix('K').is_some_and(|prefix| {
            prefix.is_empty() || SI_PREFIXES.iter().any(|row| row.symbol == prefix)
        })
}

pub(super) fn kinds_conflict(actual: &str, expected: &str) -> bool {
    compatible_kind(actual) != compatible_kind(expected)
}

fn compatible_kind(kind: &str) -> &str {
    // These measures can use the corresponding named SI unit with the same dimension.
    match kind {
        "MODULUSOFELASTICITYUNIT" | "SHEARMODULUSUNIT" | "SOUNDPRESSUREUNIT"
        | "PLANARFORCEUNIT" | "MODULUSOFLINEARSUBGRADEREACTIONUNIT" => "PRESSUREUNIT",
        "TORQUEUNIT" => "ENERGYUNIT",
        "SOUNDPOWERUNIT" => "POWERUNIT",
        "ROTATIONALFREQUENCYUNIT" => "FREQUENCYUNIT",
        "SECTIONMODULUSUNIT" => "VOLUMEUNIT",
        _ => kind,
    }
}

fn declared_kind(entity: &DecodedEntity) -> Option<String> {
    let kind = match entity.ifc_type {
        IfcType::IfcSIUnit | IfcType::IfcConversionBasedUnit | IfcType::IfcConversionBasedUnitWithOffset
        | IfcType::IfcContextDependentUnit => entity.enum_at(slot::IfcNamedUnit::UNIT_TYPE)?,
        IfcType::IfcDerivedUnit => entity.enum_at(slot::IfcDerivedUnit::UNIT_TYPE)?,
        IfcType::IfcMonetaryUnit => return Some("MONETARYUNIT".into()),
        _ => return None,
    };
    Some(str_token(kind))
}

/// Declaration of one unit-type on a project. An absent kind and a broken
/// assignment have different wire statuses: only an absent kind may default.
pub fn project_unit_declaration(
    decoder: &mut EntityDecoder,
    project_id: u32,
    unit_type: &str,
) -> Option<UnitWire> {
    let Ok(project) = decoder.decode_by_id(project_id) else { return Some(UNREADABLE) };
    if project.ifc_type != IfcType::IfcProject && project.ifc_type != IfcType::IfcProjectLibrary {
        return Some(UNREADABLE);
    }
    let Some(attribute) = project.attr(slot::IfcContext::UNITS_IN_CONTEXT) else { return Some(UNREADABLE) };
    if matches!(attribute, AttributeValue::Null) {
        return None;
    }
    let Some(assignment) = attribute.as_entity_ref().and_then(|id| decoder.decode_by_id(id).ok()) else {
        return Some(UNREADABLE);
    };
    if assignment.ifc_type != IfcType::IfcUnitAssignment {
        return Some(UNREADABLE);
    }
    let Some(list) = assignment.attr(slot::IfcUnitAssignment::UNITS).and_then(|a| a.as_list()) else {
        return Some(UNREADABLE);
    };
    let mut unreadable = false;
    for reference in list {
        let Some(id) = reference.as_entity_ref() else {
            unreadable = true;
            continue;
        };
        let Ok(unit) = decoder.decode_by_id(id) else {
            unreadable = true;
            continue;
        };
        match declared_kind(&unit) {
            Some(kind) if kind == unit_type => return Some(resolve_decoded_unit_wire(decoder, id, &unit)),
            Some(_) if unit.ifc_type == IfcType::IfcSIUnit
                && unit.enum_at(slot::IfcSIUnit::NAME).and_then(si_unit_kind) == Some(unit_type) =>
            {
                // UnitType and Name disagree. Neither meaning should fall back to an SI default.
                unreadable = true;
            }
            None => unreadable = true,
            Some(_) => {}
        }
    }
    unreadable.then_some(UNREADABLE)
}
