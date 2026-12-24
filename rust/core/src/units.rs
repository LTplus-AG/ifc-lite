// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit extraction and conversion for IFC files
//!
//! Handles parsing of IFCSIUNIT and IFCCONVERSIONBASEDUNIT (imperial units)
//! and applying appropriate multipliers to geometry coordinates.

use crate::decoder::EntityDecoder;
use crate::error::{Error, Result};
use crate::schema_gen::DecodedEntity;
use crate::slot;
use crate::unit_labels::si_prefix_ignore_ascii_case;

#[path = "units_length.rs"]
mod length;
pub use length::{resolve_length_unit, LengthUnit};

/// The unit-label tables live in [`crate::unit_labels`], shared with the
/// georeferencing MapUnit reader; re-exported here so the `units::` paths
/// callers already use keep working.
pub use crate::unit_labels::{
    get_conversion_based_unit_factor, get_si_prefix_multiplier, try_si_prefix_multiplier,
};

/// The units a project's `IFCUNITASSIGNMENT` lists, as entity ids, in file
/// order: the one walk `IFCPROJECT` (attr 8) → `IFCUNITASSIGNMENT` (attr 0)
/// every resolver here shares.
///
/// - `Ok(Some(ids))`: the assignment was read (ids that are not references
///   are dropped).
/// - `Ok(None)`: the project declares no units (not an `IFCPROJECT`, no
///   `UnitsInContext` reference, a wrong-typed or list-less assignment), so
///   each resolver's default applies.
/// - `Err`: the project or its assignment does not decode, which on a partial
///   index means "not indexed yet".
fn assigned_units(decoder: &mut EntityDecoder, project_id: u32) -> Result<Option<Vec<u32>>> {
    let project = decoder.decode_by_id(project_id)?;
    if project.ifc_type.as_str() != "IFCPROJECT" {
        return Ok(None); // Not a project.
    }
    // IFCPROJECT attribute 8: UnitsInContext (IFCUNITASSIGNMENT).
    let Some(units_ref) = project.ref_at(slot::IfcProject::UNITS_IN_CONTEXT) else {
        return Ok(None);
    };
    let assignment = decoder.decode_by_id(units_ref)?;
    if assignment.ifc_type.as_str() != "IFCUNITASSIGNMENT" {
        return Ok(None);
    }
    // IFCUNITASSIGNMENT has a single attribute: Units (list of IFCUNIT).
    Ok(assignment
        .attr(slot::IfcUnitAssignment::UNITS)
        .and_then(|attr| attr.as_list())
        .map(|list| list.iter().filter_map(|unit| unit.as_entity_ref()).collect()))
}

/// Whether a project's assignment lists a unit of this type, usable or not. The
/// resolvers here answer an absent unit with their default, so a caller with a
/// better default has to ask (#14634).
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn declares_unit(decoder: &mut EntityDecoder, project_id: u32, unit_type: &str) -> bool {
    let units = assigned_units(decoder, project_id).ok().flatten().unwrap_or_default();
    units.into_iter().any(|unit| decoder.decode_by_id(unit).is_ok_and(|unit| is_unit_type(&unit, unit_type)))
}

/// Is this unit declared for `unit_type` (`"LENGTHUNIT"`, `"PLANEANGLEUNIT"`)?
/// `IFCSIUNIT` and `IFCCONVERSIONBASEDUNIT` both carry `UnitType` at attr 1,
/// read in any case, like the TS twin.
fn is_unit_type(unit: &DecodedEntity, unit_type: &str) -> bool {
    unit.enum_at(slot::IfcNamedUnit::UNIT_TYPE)
        .is_some_and(|kind| kind.eq_ignore_ascii_case(unit_type))
}

/// The SI-prefix multiplier of an `IFCSIUNIT` (attr 2), in any case: absent,
/// `$` or unreadable means the base unit.
fn si_prefix_scale(unit: &DecodedEntity) -> f64 {
    unit.enum_at(slot::IfcSIUnit::PREFIX)
        .and_then(si_prefix_ignore_ascii_case)
        .map_or(1.0, |row| row.factor)
}

/// Extract length unit scale factor from IFC file
///
/// Follows the chain: IFCPROJECT → IFCUNITASSIGNMENT → IFCSIUNIT
/// Returns the multiplier to convert coordinates to base meters
///
/// # Arguments
/// * `decoder` - Entity decoder for the IFC file
/// * `project_id` - Entity ID of the IFCPROJECT
///
/// # Returns
/// Scale factor to apply to all coordinates (e.g., 0.001 for millimeters).
/// An error when the length unit is an `IFCCONVERSIONBASEDUNIT` whose
/// `ConversionFactor`, or that of a unit it is defined through, is not a
/// positive finite number (#7678): the declared unit is unknown, not metres.
///
/// A conversion-based unit resolves its NAME first (the exact ratios of
/// [`get_conversion_based_unit_factor`]) and only then its declared factor.
/// This is the precedence geometry meshes with; display ([`ProjectUnits`])
/// reads the factor first (see its docs).
pub fn extract_length_unit_scale(decoder: &mut EntityDecoder, project_id: u32) -> Result<f64> {
    let Some(units) = assigned_units(decoder, project_id)? else {
        return Ok(1.0); // No units defined, default to meters
    };
    // Search for length unit (IFCSIUNIT or IFCCONVERSIONBASEDUNIT)
    for unit_ref in units {
        let Ok(unit) = decoder.decode_by_id(unit_ref) else {
            continue; // Failed to decode, skip
        };
        match unit.ifc_type.as_str() {
            // IFCSIUNIT: [0] Dimensions, [1] UnitType, [2] Prefix, [3] Name
            "IFCSIUNIT" if is_unit_type(&unit, "LENGTHUNIT") => return Ok(si_prefix_scale(&unit)),
            // IFCCONVERSIONBASEDUNIT: [0] Dimensions, [1] UnitType, [2] Name
            // ('FOOT', 'INCH'), [3] ConversionFactor (IFCMEASUREWITHUNIT)
            "IFCCONVERSIONBASEDUNIT" if is_unit_type(&unit, "LENGTHUNIT") => {
                // Try to get the unit name first for known conversion factors
                if let Some(factor) = unit
                    .string_at(slot::IfcConversionBasedUnit::NAME)
                    .and_then(get_conversion_based_unit_factor)
                {
                    return Ok(factor);
                }
                // If name lookup fails, try to extract from ConversionFactor.
                let Some(conversion_factor_ref) = unit.ref_at(slot::IfcConversionBasedUnit::CONVERSION_FACTOR) else {
                    continue;
                };
                return conversion_factor_scale(decoder, conversion_factor_ref, "LENGTHUNIT");
            }
            _ => {}
        }
    }

    // No length unit found, default to meters
    Ok(1.0)
}

/// The SI scale (metres or radians) of the `ConversionFactor`
/// (`IFCMEASUREWITHUNIT`) of a conversion-based `unit_type`, `LENGTHUNIT` or
/// `PLANEANGLEUNIT`, or the refusal of an unusable one: its own
/// (see [`conversion_value`]), that of a unit its `UnitComponent` chain names,
/// or a product that overflows or rounds to zero. For a length
/// [`resolve_length_unit`] is the one home of what callers do next.
fn conversion_factor_scale(
    decoder: &mut EntityDecoder,
    factor_ref: u32,
    unit_type: &str,
) -> Result<f64> {
    let (value, component) = conversion_value(decoder, factor_ref)?;
    // ValueComponent is expressed in UnitComponent's units, so that unit's own
    // scale multiplies in. One of another kind is taken as the SI base unit.
    let component_scale = match component {
        Some(component) => component_scale(decoder, component, factor_ref, unit_type, 0)?,
        None => None,
    };
    let scale = value * component_scale.unwrap_or(1.0);
    if scale.is_finite() && scale > 0.0 {
        Ok(scale)
    } else {
        Err(Error::UnusableUnitFactor {
            factor: factor_ref,
            overflowed: scale.is_infinite(),
        })
    }
}

/// The `ValueComponent` and `UnitComponent` of an `IFCMEASUREWITHUNIT` that
/// holds a conversion factor.
///
/// A declared factor that is not a positive finite number is an error, never
/// a metre default: an unreadable one read FOOT-like custom units as metres
/// (3.28x), an overflowing `1.E400` as infinity (#7678, CORE-15).
/// `ProjectUnits` (#4690) refuses too.
fn conversion_value(decoder: &mut EntityDecoder, factor_ref: u32) -> Result<(f64, Option<u32>)> {
    let unusable = |overflowed| Error::UnusableUnitFactor { factor: factor_ref, overflowed };
    // IFCMEASUREWITHUNIT: [0] ValueComponent, [1] UnitComponent
    let measure = decoder
        .decode_by_id(factor_ref)
        .map_err(|_| unusable(false))?;
    // `real_at` unwraps typed values and reads integers too.
    let raw = measure.real_at(slot::IfcMeasureWithUnit::VALUE_COMPONENT);
    let value = raw
        .filter(|v| v.is_finite() && *v > 0.0)
        .ok_or_else(|| unusable(raw == Some(f64::INFINITY)))?;
    Ok((
        value,
        measure.ref_at(slot::IfcMeasureWithUnit::UNIT_COMPONENT),
    ))
}

/// How many conversion-based units a `UnitComponent` chain may name. Real
/// files nest one or two; the cap ends a chain that loops.
const MAX_COMPONENT_DEPTH: usize = 8;

/// The SI scale of the `UnitComponent` of the factor `outer_factor`: an
/// `IFCSIUNIT`, or an `IFCCONVERSIONBASEDUNIT` of the same `unit_type` (a
/// chain of 66 `FOOT`, a minute of 1/60 `DEGREE`), followed by its own factor.
/// A length is read by its name first; angles have no name table.
///
/// `Ok(None)` for anything else and for a chain past the cap. An error when a
/// unit of the chain has an unusable factor: the size of the whole is then
/// unknown, not SI. A unit with no `ConversionFactor` reference has no
/// factor to name, so the error names `outer_factor`.
/// Twin of `componentLengthScale` in packages/parser/src/unit-extractor.ts.
fn component_scale(
    decoder: &mut EntityDecoder,
    unit_ref: u32,
    outer_factor: u32,
    unit_type: &str,
    depth: usize,
) -> Result<Option<f64>> {
    let Ok(unit) = decoder.decode_by_id(unit_ref) else {
        return Ok(None);
    };
    let is_length = unit_type == "LENGTHUNIT";
    match unit.ifc_type.as_str() {
        // An angle in a prefixed SI unit of another kind keeps its value.
        "IFCSIUNIT" if is_length || is_unit_type(&unit, unit_type) => {
            Ok(Some(si_prefix_scale(&unit)))
        }
        "IFCCONVERSIONBASEDUNIT"
            if depth < MAX_COMPONENT_DEPTH && is_unit_type(&unit, unit_type) =>
        {
            let named = unit
                .string_at(slot::IfcConversionBasedUnit::NAME)
                .filter(|_| is_length)
                .and_then(get_conversion_based_unit_factor);
            if named.is_some() {
                return Ok(named);
            }
            let factor_ref = unit
                .ref_at(slot::IfcConversionBasedUnit::CONVERSION_FACTOR)
                .ok_or(Error::UnusableUnitFactor {
                    factor: outer_factor,
                    overflowed: false,
                })?;
            let (value, component) = conversion_value(decoder, factor_ref)?;
            let Some(component) = component else {
                return Ok(None);
            };
            let scale = component_scale(decoder, component, factor_ref, unit_type, depth + 1)?;
            Ok(scale.map(|scale| value * scale))
        }
        _ => Ok(None),
    }
}

/// Resolve the length-unit scale ONLY when the full unit chain
/// (IFCPROJECT → IFCUNITASSIGNMENT → IFCSIUNIT) is decodable from the
/// decoder's current index.
///
/// Returns:
/// - `Some(scale)` when resolution is definitive — either a length unit was
///   found, or every referenced unit decoded and none was a length unit
///   (genuine base-metres default).
/// - `None` when a referenced entity in the chain could not be decoded from
///   the current (possibly partial) index, OR a conversion-based length unit
///   was hit. The caller should retry against a *complete* index before
///   trusting a metres default.
///
/// This exists for the streaming pre-pass, which resolves units from a
/// partial entity index built mid-scan. Many real exports (e.g. Revit) place
/// the IFCPROJECT / IFCUNITASSIGNMENT *after* the bulk of geometry, so the
/// partial index does not yet contain the assigned IFCSIUNIT — and silently
/// defaulting to metres there renders a millimetre model 1000× oversized.
pub fn try_extract_length_unit_scale(decoder: &mut EntityDecoder, project_id: u32) -> Option<f64> {
    // Project and assignment must decode; the gate that calls us guarantees
    // the project is indexed, and an assignment missing from the index means
    // the chain is incomplete: signal the caller to retry with a full index.
    let Some(units) = assigned_units(decoder, project_id).ok()? else {
        return Some(1.0);
    };
    let mut saw_undecodable = false;
    for unit_ref in units {
        let Ok(unit) = decoder.decode_by_id(unit_ref) else {
            // A unit referenced by the assignment is missing from this index;
            // it might be the length unit, so we cannot resolve confidently.
            saw_undecodable = true;
            continue;
        };
        match unit.ifc_type.as_str() {
            "IFCSIUNIT" if is_unit_type(&unit, "LENGTHUNIT") => return Some(si_prefix_scale(&unit)),
            // Imperial/conversion length units need a deeper chain (name +
            // IFCMEASUREWITHUNIT). Defer to the full-index path rather than
            // reimplement that walk here.
            "IFCCONVERSIONBASEDUNIT" if is_unit_type(&unit, "LENGTHUNIT") => return None,
            _ => {}
        }
    }

    // No length unit found in the list. If everything decoded, the file
    // genuinely uses base metres; otherwise the length unit may be among the
    // entities we could not decode yet — ask the caller to retry.
    (!saw_undecodable).then_some(1.0)
}

/// Partial-index-safe sibling of [`extract_plane_angle_to_radians`].
///
/// The streaming meta gate resolves units against a PARTIAL entity index (only
/// the file head scanned so far). [`extract_plane_angle_to_radians`] returns
/// `Ok(1.0)` BOTH for a genuine radian/missing-unit file AND when a PLANEANGLEUNIT
/// is declared but its conversion chain (`IFCMEASUREWITHUNIT`) is not yet indexed
/// — the caller cannot tell "really radians" from "couldn't resolve yet". This
/// variant returns `None` for the latter so `UnitScales::resolve` can retry
/// against a full index, mirroring [`try_extract_length_unit_scale`]. Without it
/// a Revit/EDM export whose DEGREE unit is early but whose `IFCMEASUREWITHUNIT`
/// is at the file tail silently defaulted to radians → degree-trimmed arcs
/// rendered as full circles (issue #1367).
pub fn try_extract_plane_angle_to_radians(
    decoder: &mut EntityDecoder,
    project_id: u32,
) -> Option<f64> {
    // Assignment not in the index ⇒ incomplete chain; signal a full-index retry.
    let Some(units) = assigned_units(decoder, project_id).ok()? else {
        return Some(1.0);
    };
    let mut saw_undecodable = false;
    for unit_ref in units {
        let Ok(unit) = decoder.decode_by_id(unit_ref) else {
            // A unit referenced by the assignment is missing from this index;
            // it might be the plane-angle unit, so we cannot resolve confidently.
            saw_undecodable = true;
            continue;
        };
        match unit.ifc_type.as_str() {
            "IFCSIUNIT" if is_unit_type(&unit, "PLANEANGLEUNIT") => {
                // SI plane-angle unit is .RADIAN.; honour exotic SI prefixes.
                return Some(si_prefix_scale(&unit));
            }
            "IFCCONVERSIONBASEDUNIT" if is_unit_type(&unit, "PLANEANGLEUNIT") => {
                // A missing ref or one not yet indexed means we cannot
                // resolve confidently — `None` makes `UnitScales::resolve`
                // retry on a full index.
                let factor_ref = unit.ref_at(slot::IfcConversionBasedUnit::CONVERSION_FACTOR)?;
                if let Some(component) = conversion_value(decoder, factor_ref).ok()?.1 {
                    // A unit over another conversion-based one needs a deeper
                    // chain: defer it, as a length unit is deferred.
                    let component = decoder.decode_by_id(component).ok()?;
                    if component.ifc_type.as_str() == "IFCCONVERSIONBASEDUNIT" {
                        return None;
                    }
                }
                return conversion_factor_scale(decoder, factor_ref, "PLANEANGLEUNIT").ok();
            }
            _ => {}
        }
    }

    // No plane-angle unit found. If everything decoded, the file genuinely uses
    // the radian default; otherwise it may be among the undecodable refs — retry.
    (!saw_undecodable).then_some(1.0)
}

/// Extract the multiplier that converts file plane-angle units to radians.
///
/// Follows the chain: IFCPROJECT → IFCUNITASSIGNMENT → IFCSIUNIT / IFCCONVERSIONBASEDUNIT.
/// Returns the multiplier such that `value_in_file_units * multiplier = value_in_radians`.
///
/// - `IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.)` → `1.0`
/// - `IFCCONVERSIONBASEDUNIT(...,.PLANEANGLEUNIT.,'DEGREE',#m)` where `#m =
///   IFCMEASUREWITHUNIT(IFCRATIOMEASURE(0.01745...), <radian>)` → `0.01745...`
/// - The same over another conversion-based unit (a minute of 1/60 `DEGREE`)
///   → the product of the chain
/// - Missing PLANEANGLEUNIT → `1.0` (radians, per IFC2x3/IFC4 spec default).
///
/// Without this, trim parameters on `IfcCircle`/`IfcEllipse` were
/// unconditionally `.to_radians()`-converted in `profiles.rs`, which silently
/// shrank 240° arcs to ~4° on files that declare `PLANEANGLEUNIT=.RADIAN.`
/// (e.g. Renga, issue #820).
pub fn extract_plane_angle_to_radians(decoder: &mut EntityDecoder, project_id: u32) -> Result<f64> {
    let Some(units) = assigned_units(decoder, project_id)? else {
        return Ok(1.0);
    };
    for unit_ref in units {
        let Ok(unit) = decoder.decode_by_id(unit_ref) else {
            continue;
        };
        match unit.ifc_type.as_str() {
            // SI plane-angle unit is .RADIAN. by definition; SI prefixes
            // (.MILLI. etc.) are legal but exotic for angles. Honor them.
            "IFCSIUNIT" if is_unit_type(&unit, "PLANEANGLEUNIT") => return Ok(si_prefix_scale(&unit)),
            "IFCCONVERSIONBASEDUNIT" if is_unit_type(&unit, "PLANEANGLEUNIT") => {
                // An unusable factor leaves the unit unread, never refused:
                // the next one, or the radian default, answers.
                let factor_ref = unit.ref_at(slot::IfcConversionBasedUnit::CONVERSION_FACTOR);
                if let Some(scale) = factor_ref.and_then(|factor| {
                    conversion_factor_scale(decoder, factor, "PLANEANGLEUNIT").ok()
                }) {
                    return Ok(scale);
                }
            }
            _ => {}
        }
    }

    // No plane-angle unit declared — IFC spec default is radian.
    Ok(1.0)
}

#[cfg(test)]
#[path = "units_tests.rs"]
mod tests;
