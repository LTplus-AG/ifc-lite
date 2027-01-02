// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Canonical resolution of a file's declared units for **display**.
//!
//! Where [`crate::units`] resolves only the LENGTH and PLANEANGLE *scale
//! factors* needed to normalise geometry, this module resolves the file's whole
//! `IfcUnitAssignment` into a per-unit-type table of display symbols + SI scale
//! factors, covering `IfcSIUnit` (with prefixes), `IfcDerivedUnit` (composed,
//! e.g. `m\u{00B3}/s`), `IfcConversionBasedUnit` (\u{00B0}, ft, ...) and
//! `IfcMonetaryUnit`. It also maps a property's IFC measure value type (e.g.
//! `IfcVolumetricFlowRateMeasure`) onto the unit it is shown in.
//!
//! This is the source of truth for unit *display*; the viewer mirrors it in
//! `packages/parser/src/project-units.ts`, pinned by the shared parity vectors
//! in `rust/core/tests/fixtures/unit_symbol_vectors.json`.

pub mod measure;
pub mod scales;
pub mod symbols;

mod factors;
mod walk;
use factors::conversion_factor_scale;
use walk::{UnitWalk, MAX_UNIT_RESOLVE_DEPTH};

use std::collections::BTreeMap;

use crate::decoder::EntityDecoder;
use crate::slot;
pub use measure::{measure_unit, MeasureUnit};
pub use scales::UnitScales;
use symbols::{compose_derived, conversion_unit_symbol, derived_length_power_unit, si_unit_symbol_and_scale};

/// A resolved display unit: the symbol to render plus the factor that converts a
/// value expressed in this unit to its canonical SI base (`mm` -> `1e-3`,
/// `m\u{00B3}/h` -> `1/3600`, `\u{00B0}` -> `0.01745...`). `si_scale` is `1.0`
/// for units already at the SI base and for monetary units.
#[derive(Clone, Debug, PartialEq)]
pub struct ResolvedUnit {
    pub symbol: String,
    pub si_scale: f64,
}

impl ResolvedUnit {
    fn new(symbol: impl Into<String>, si_scale: f64) -> Self {
        Self { symbol: symbol.into(), si_scale }
    }
}

/// The set of units a file declares in its `IfcUnitAssignment`, keyed by
/// unit-type token (`"LENGTHUNIT"`, `"VOLUMETRICFLOWRATEUNIT"`, ...). Only the
/// unit-types the file actually declares are present; anything else falls back
/// to the IFC-canonical SI default in [`ProjectUnits::unit_for_measure`].
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ProjectUnits {
    /// `None` for a declared unit whose scale could not be resolved (#4690):
    /// it shows no unit rather than the SI default, which would mislabel it.
    by_type: BTreeMap<String, Option<ResolvedUnit>>,
    monetary: Option<ResolvedUnit>,
    /// The length / plane-angle scalars of the same project (see [`scales`]).
    scales: UnitScales,
    has_geometry_length: bool,
}

impl ProjectUnits {
    /// Resolve the full unit assignment reachable from `project_id`. Never
    /// fails: an absent / malformed assignment yields an empty table (all
    /// measures then fall back to their SI default symbols). The length and
    /// plane-angle scalars come with it ([`Self::scales`]).
    pub fn resolve(decoder: &mut EntityDecoder, project_id: u32) -> Self {
        let (scales, has_geometry_length) = UnitScales::resolve_with_length_source(decoder, project_id);
        let mut units = ProjectUnits { scales, has_geometry_length, ..Self::default() };
        let Ok(project) = decoder.decode_by_id(project_id) else {
            return units;
        };
        if project.ifc_type.as_str() != "IFCPROJECT" {
            return units;
        }
        // IFCPROJECT attribute 8 = UnitsInContext (IFCUNITASSIGNMENT).
        let Some(units_ref) = project.ref_at(slot::IfcProject::UNITS_IN_CONTEXT) else {
            return units;
        };
        let Ok(assignment) = decoder.decode_by_id(units_ref) else {
            return units;
        };
        if assignment.ifc_type.as_str() != "IFCUNITASSIGNMENT" {
            return units;
        }
        // IFCUNITASSIGNMENT.Units (attribute 0) is a list of unit refs. Collect
        // the ids first so we release the borrow on `assignment` before the
        // decoder is borrowed mutably again inside the resolve loop.
        let refs: Vec<u32> = match assignment.attr(slot::IfcUnitAssignment::UNITS).and_then(|a| a.as_list()) {
            Some(list) => list.iter().filter_map(|a| a.as_entity_ref()).collect(),
            None => return units,
        };
        for unit_ref in refs {
            if let Some((unit_type, resolved, monetary)) = resolve_declared_unit(decoder, unit_ref) {
                if monetary {
                    units.monetary = units.monetary.take().or(resolved);
                } else if let Some(t) = unit_type {
                    // First declaration of a unit-type wins (IFC allows only one
                    // per type anyway); don't let a later duplicate clobber it.
                    units.by_type.entry(t).or_insert(resolved);
                }
            }
        }
        units
    }

    /// The display unit for `measure_type`: prefers the declared unit, derives
    /// an omitted area/volume unit from the length unit (#14995), else SI.
    pub fn unit_for_measure(&self, measure_type: &str) -> Option<ResolvedUnit> {
        match measure_unit(measure_type)? {
            MeasureUnit::Typed { unit_type, default_symbol } => {
                if let Some(declared) = self.by_type.get(unit_type) { return declared.clone(); }
                let power = match unit_type { "AREAUNIT" => Some(2), "VOLUMEUNIT" => Some(3), _ => None };
                if let (Some(p), Some(length)) = (power, self.by_type.get("LENGTHUNIT")) {
                    let len = length.as_ref()?;
                    let (sym, scale) = derived_length_power_unit(&len.symbol, len.si_scale, p, default_symbol)?;
                    return Some(ResolvedUnit::new(sym, scale));
                }
                Some(ResolvedUnit::new(default_symbol, 1.0))
            }
            MeasureUnit::Monetary => self.monetary.clone(),
            MeasureUnit::Dimensionless => None,
        }
    }

    /// The resolved unit the file declares for a raw unit-type token, if any.
    pub fn resolved_for_unit_type(&self, unit_type: &str) -> Option<&ResolvedUnit> { self.by_type.get(unit_type)?.as_ref() }

    /// The resolved monetary (currency) unit, if the file declares one.
    pub fn monetary(&self) -> Option<&ResolvedUnit> { self.monetary.as_ref() }

    /// Number of declared unit-types (excluding monetary). Test/telemetry aid.
    pub fn declared_len(&self) -> usize { self.by_type.len() }
}

/// Resolve a single unit entity (referenced from a `IfcUnitAssignment`, or from
/// a per-property / per-quantity `Unit` override). Returns
/// `(unit_type_token, resolved, is_monetary)`.
///
/// Exposed so the per-property `IfcPropertySingleValue.Unit` and per-quantity
/// `IfcPhysicalSimpleQuantity.Unit` overrides can be resolved against the same
/// canonical logic.
pub fn resolve_unit_by_ref(
    decoder: &mut EntityDecoder,
    unit_ref: u32,
) -> Option<(Option<String>, ResolvedUnit, bool)> {
    let (unit_type, resolved, monetary) = resolve_declared_unit(decoder, unit_ref)?;
    Some((unit_type, resolved?, monetary))
}

/// `(unit_type_token, resolved, is_monetary)` where `resolved` is `None` for a
/// unit whose type is readable but whose scale is not (#4690).
type DeclaredUnit = (Option<String>, Option<ResolvedUnit>, bool);

/// A temperature in a derived element measures a difference. Standalone
/// values and conversion factors still need an absolute reference.
#[derive(Clone, Copy, PartialEq, Eq)]
enum UnitUse {
    Measure,
    DerivedElement,
}

/// [`resolve_unit_by_ref`], keeping a declared unit whose scale is unresolved.
fn resolve_declared_unit(decoder: &mut EntityDecoder, unit_ref: u32) -> Option<DeclaredUnit> {
    resolve_declared_unit_with_walk(decoder, unit_ref, UnitWalk::default())
}

fn resolve_declared_unit_with_walk(
    decoder: &mut EntityDecoder,
    unit_ref: u32,
    mut walk: UnitWalk,
) -> Option<DeclaredUnit> {
    let out = resolve_unit_by_ref_walk(decoder, unit_ref, &mut walk, UnitUse::Measure);
    // A refused walk stopped part-way, so whatever it composed depends on
    // where. The unit stays declared but unresolved: never a truncated
    // symbol, nor the SI default of a unit the file omits.
    if walk.was_refused() {
        return out.map(|(unit_type, _, monetary)| (unit_type, None, monetary));
    }
    out
}

fn resolve_unit_by_ref_walk(
    decoder: &mut EntityDecoder,
    unit_ref: u32,
    walk: &mut UnitWalk,
    use_case: UnitUse,
) -> Option<DeclaredUnit> {
    if walk.path.len() >= MAX_UNIT_RESOLVE_DEPTH || walk.path.contains(&unit_ref) {
        walk.refused = true;
        return None;
    }
    if !walk.charge() {
        return None;
    }
    walk.path.push(unit_ref);
    let out = resolve_unit_entity(decoder, unit_ref, walk, use_case);
    walk.path.pop();
    out
}

fn resolve_unit_entity(
    decoder: &mut EntityDecoder,
    unit_ref: u32,
    walk: &mut UnitWalk,
    use_case: UnitUse,
) -> Option<DeclaredUnit> {
    let entity = decoder.decode_by_id(unit_ref).ok()?;
    match entity.ifc_type.as_str() {
        "IFCSIUNIT" => {
            // [1]=UnitType, [2]=Prefix, [3]=Name
            let unit_type = entity.enum_at(slot::IfcNamedUnit::UNIT_TYPE).map(str_token);
            if walk.wire {
                let (name, prefix) = wire::read_si_unit(&entity)?;
                if use_case == UnitUse::Measure && wire::is_celsius(name) {
                    return Some((unit_type, None, false));
                }
                let (symbol, scale) = si_unit_symbol_and_scale(name, prefix)?;
                return Some((unit_type, Some(ResolvedUnit::new(symbol, scale)), false));
            }
            let prefix = entity.attr(slot::IfcSIUnit::PREFIX).filter(|a| !a.is_null());
            // An unknown name or prefix: declared, but nobody knows the size of it.
            let resolved = entity
                .enum_at(slot::IfcSIUnit::NAME)
                .and_then(|name| si_unit_symbol_and_scale(name, prefix.map(|p| p.as_enum().unwrap_or(""))))
                .map(|(symbol, scale)| ResolvedUnit::new(symbol, scale));
            Some((unit_type, resolved, false))
        }
        "IFCCONVERSIONBASEDUNIT" | "IFCCONVERSIONBASEDUNITWITHOFFSET" => {
            // [0]=Dimensions, [1]=UnitType, [2]=Name, [3]=ConversionFactor (IFCMEASUREWITHUNIT)
            let unit_type = entity.enum_at(slot::IfcNamedUnit::UNIT_TYPE).map(str_token);
            if walk.wire {
                let kind = unit_type.as_deref()?;
                let Some(dims) = dimensions::read_dimensional_exponents(decoder, &entity) else {
                    return Some((unit_type, None, false));
                };
                if !dimensions::dimensions_match_kind(kind, dims) {
                    return Some((unit_type, None, false));
                }
            }
            let name = entity.string_at(slot::IfcConversionBasedUnit::NAME).unwrap_or("");
            if walk.wire && name.trim().is_empty() {
                return Some((unit_type, None, false));
            }
            if entity.ifc_type.as_str() == "IFCCONVERSIONBASEDUNITWITHOFFSET"
                && !(walk.wire
                    && use_case == UnitUse::DerivedElement
                    && unit_type.as_deref() == Some("THERMODYNAMICTEMPERATUREUNIT"))
            {
                return Some((unit_type, None, false));
            }
            if walk.wire && use_case == UnitUse::Measure
                && unit_type.as_deref().is_some_and(|kind| wire::temperature_needs_offset(kind, name))
            {
                return Some((unit_type, None, false));
            }
            // A factor the file does not resolve falls back to the name's known
            // factor, from the linear table the geometry length scale reads, so
            // only for a LENGTHUNIT; anything else is left unresolved rather
            // than guessed at 1.0 (#4690).
            let scale = entity
                .ref_at(slot::IfcConversionBasedUnit::CONVERSION_FACTOR)
                .and_then(|r| conversion_factor_scale(decoder, r, walk, unit_type.as_deref()))
                .or_else(|| {
                    (!walk.wire && unit_type.as_deref() == Some("LENGTHUNIT"))
                        .then(|| crate::unit_labels::get_conversion_based_unit_factor(name))
                        .flatten()
                });
            let resolved = scale.map(|scale| ResolvedUnit::new(conversion_unit_symbol(name), scale));
            Some((unit_type, resolved, false))
        }
        "IFCDERIVEDUNIT" => {
            // [0]=Elements (list of IFCDERIVEDUNITELEMENT), [1]=UnitType
            let unit_type = entity.enum_at(slot::IfcDerivedUnit::UNIT_TYPE).map(str_token);
            if walk.wire && unit_type.is_none() {
                return None;
            }
            let elem_refs: Vec<Option<u32>> = entity
                .attr(slot::IfcDerivedUnit::ELEMENTS)
                .and_then(|a| a.as_list())
                .map(|l| l.iter().map(|a| a.as_entity_ref()).collect())
                .unwrap_or_default();
            let mut parts: Vec<(String, i32)> = Vec::new();
            let mut scale = 1.0f64;
            let mut dims = [0i32; 7];
            for er in elem_refs {
                // Without a factor we cannot read, the product of the rest is
                // not this unit's symbol or scale (#4833 in the TS twin).
                let Some((sym, unit_scale, exponent, elem_dims)) =
                    er.and_then(|er| resolve_derived_element(decoder, er, walk))
                else {
                    return Some((unit_type, None, false));
                };
                scale *= unit_scale.powi(exponent);
                if walk.wire {
                    if !(scale.is_finite() && scale > 0.0) {
                        return Some((unit_type, None, false));
                    }
                    let Some(elem_dims) = elem_dims else {
                        return Some((unit_type, None, false));
                    };
                    if dimensions::add_scaled_dims(&mut dims, elem_dims, exponent).is_none() {
                        return Some((unit_type, None, false));
                    }
                }
                parts.push((sym, exponent));
            }
            if walk.wire && unit_type.as_deref().is_none_or(|kind| !dimensions::dimensions_match_kind(kind, dims)) {
                return Some((unit_type, None, false));
            }
            let symbol = compose_derived(&parts);
            if symbol.is_empty() {
                return None;
            }
            Some((unit_type, Some(ResolvedUnit::new(symbol, scale)), false))
        }
        // No SI conversion.
        "IFCCONTEXTDEPENDENTUNIT" => {
            let unit_type = entity.enum_at(slot::IfcNamedUnit::UNIT_TYPE).map(str_token);
            Some((unit_type, None, false))
        }
        "IFCMONETARYUNIT" => {
            // [0]=Currency (IfcLabel string in IFC4+, IfcCurrencyEnum in IFC2x3).
            let currency = entity
                .attr(slot::IfcMonetaryUnit::CURRENCY)
                .and_then(|a| a.as_string().or_else(|| a.as_enum()))
                .unwrap_or("");
            Some((None, Some(ResolvedUnit::new(currency_symbol(currency), 1.0)), true))
        }
        _ => None,
    }
}

/// Resolve one `IFCDERIVEDUNITELEMENT` into `(base_symbol, unit_si_scale, exponent, dims)`.
fn resolve_derived_element(
    decoder: &mut EntityDecoder,
    elem_ref: u32,
    walk: &mut UnitWalk,
) -> Option<(String, f64, i32, Option<dimensions::Dim>)> {
    if !walk.charge() {
        return None;
    }
    let elem = decoder.decode_by_id(elem_ref).ok()?;
    if elem.ifc_type.as_str() != "IFCDERIVEDUNITELEMENT" {
        return None;
    }
    // [0]=Unit (IfcNamedUnit), [1]=Exponent
    let unit_ref = elem.ref_at(slot::IfcDerivedUnitElement::UNIT)?;
    // The file's exponent is an `i64`; saturate into `i32` rather than
    // truncate, so an out-of-range value cannot wrap to an unrelated small
    // exponent (or, at exactly 2^31, to `i32::MIN`).
    let exponent = elem.int_at(slot::IfcDerivedUnitElement::EXPONENT);
    let exponent = if walk.wire {
        i32::try_from(exponent?).ok()?
    } else {
        exponent.unwrap_or(1).clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32
    };
    let resolved = resolve_unit_by_ref_walk(decoder, unit_ref, walk, UnitUse::DerivedElement)?.1?;
    let dims = walk.wire.then(|| dimensions::named_unit_dimensions(decoder, unit_ref)).flatten();
    Some((resolved.symbol, resolved.si_scale, exponent, dims))
}

/// Normalise a STEP enum token (`.LENGTHUNIT.`) to a bare uppercase token.
fn str_token(s: &str) -> String {
    s.trim().trim_matches('.').to_ascii_uppercase()
}

fn currency_symbol(code: &str) -> String {
    let c = code.trim().trim_matches('\'').trim_matches('.').trim();
    match c.to_ascii_uppercase().as_str() {
        "EUR" => "\u{20AC}".to_string(),
        "USD" => "$".to_string(),
        "GBP" => "\u{00A3}".to_string(),
        "JPY" | "CNY" | "RMB" => "\u{00A5}".to_string(),
        "" => "".to_string(),
        _ => c.to_string(),
    }
}
mod dimensions;
mod wire;
pub use wire::{project_unit_declaration, resolve_unit_wire, UnitWire};
#[cfg(test)]
mod tests;
