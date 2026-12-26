// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcProjectedCRS` attribute extraction and `MapUnit` scale/name resolution.

use super::{GeoReference, GeoReferenceDetails};
use crate::decoder::EntityDecoder;
use crate::generated::IfcType;
use crate::schema_gen::DecodedEntity;
use crate::slot;

/// Parse IfcProjectedCRS entity.
pub(super) fn parse_projected_crs(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    georef: &mut GeoReference,
    details: &mut GeoReferenceDetails,
) {
    // Index 0: Name (e.g., "EPSG:32632"). Blank reads as unset, the rule
    // the ePSet path applies: the viewer gates on a non-empty CRS name,
    // so `Some("")` would claim a georeference nothing downstream shows.
    if let Some(name) = entity.string_at(slot::IfcProjectedCRS::NAME).filter(|name| !name.trim().is_empty()) {
        georef.crs_name = Some(name.to_string());
    }
    // Index 1: Description
    if let Some(desc) = entity.string_at(slot::IfcProjectedCRS::DESCRIPTION) {
        georef.crs_description = Some(desc.to_string());
    }
    // Index 2: GeodeticDatum
    if let Some(datum) = entity.string_at(slot::IfcProjectedCRS::GEODETIC_DATUM) {
        georef.geodetic_datum = Some(datum.to_string());
    }
    // Index 3: VerticalDatum
    if let Some(vdatum) = entity.string_at(slot::IfcProjectedCRS::VERTICAL_DATUM) {
        georef.vertical_datum = Some(vdatum.to_string());
    }
    // Index 4: MapProjection
    if let Some(proj) = entity.string_at(slot::IfcProjectedCRS::MAP_PROJECTION) {
        georef.map_projection = Some(proj.to_string());
    }
    // Index 5: MapZone
    if let Some(zone) = entity.string_at(slot::IfcProjectedCRS::MAP_ZONE) {
        georef.map_zone = Some(zone.to_string());
    }
    // Index 6: MapUnit (IfcNamedUnit ref). Mirrors the TS parser
    // (packages/parser/src/georef-extractor.ts): when a MapUnit IS
    // authored, default to METRE/1.0 and refine from the unit entity — a
    // millimetre-based or foot-based conversion must scale the same way on
    // the server as in the browser. When absent, the project length unit
    // applies (spec default) and both stay `None`.
    if let Some(unit_ref) = entity.ref_at(slot::IfcProjectedCRS::MAP_UNIT) {
        let (unit_name, unit_scale, resolved) = resolve_map_unit(decoder, unit_ref);
        georef.map_unit = Some(unit_name);
        georef.map_unit_scale = Some(unit_scale);
        details.map_unit_resolved = Some(resolved);
    }
}

/// Resolve an `IfcProjectedCRS.MapUnit` reference into `(unit_name, scale_to_metres, resolved)`.
///
/// `IfcNamedUnit` is `IfcSIUnit` OR `IfcConversionBasedUnit` (or its `…WithOffset` subtype),
/// and attribute 2 means something different in each: `Prefix` on `IfcSIUnit`, `Name` on
/// `IfcConversionBasedUnit`. Reading slot 2 as a prefix unconditionally meant a foot-based
/// `MapUnit` — the exact form ifc-lite's own exporter writes (`packages/export/src/step-georeferencing.ts`)
/// — matched no prefix and fell through to `METRE` at scale `1.0`, a silent 3.28x error on
/// every coordinate.
fn resolve_map_unit(decoder: &mut EntityDecoder, unit_ref: u32) -> (String, f64, bool) {
    let mut unit_name = "METRE".to_string();
    let mut unit_scale = 1.0_f64;
    let mut resolved = false;
    if let Ok(unit_entity) = decoder.decode_by_id(unit_ref) {
        match unit_entity.ifc_type {
            IfcType::IfcSIUnit => {
                // IFCSIUNIT: [0] Dimensions, [1] UnitType, [2] Prefix, [3] Name.
                // Resolved only for a METRE (a prefixed non-length unit is read as the default, unresolved).
                let metre = unit_entity
                    .attr(slot::IfcSIUnit::NAME)
                    .and_then(|n| n.as_enum())
                    .is_some_and(|n| n.eq_ignore_ascii_case("METRE"));
                let prefix = unit_entity
                    .attr(slot::IfcSIUnit::PREFIX)
                    .filter(|p| !p.is_null())
                    .and_then(|p| p.as_enum());
                match prefix {
                    None => resolved = metre,
                    Some(prefix) => {
                        // Folded before the lookup, as the name below and the
                        // TS twin fold it: `.milli.` read as no prefix at all.
                        let prefix_upper = prefix.to_ascii_uppercase();
                        let multiplier = crate::units::get_si_prefix_multiplier(&prefix_upper);
                        if (multiplier - 1.0).abs() > f64::EPSILON {
                            unit_scale = multiplier;
                            unit_name = if prefix_upper == "MILLI" {
                                "MILLIMETRE".to_string()
                            } else {
                                format!("{prefix_upper}METRE")
                            };
                            resolved = metre;
                        }
                    }
                }
            }
            IfcType::IfcConversionBasedUnit | IfcType::IfcConversionBasedUnitWithOffset => {
                // IFCCONVERSIONBASEDUNIT: [0] Dimensions, [1] UnitType,
                // [2] Name, [3] ConversionFactor (IfcMeasureWithUnit);
                // the …WITHOFFSET subtype adds [4] ConversionOffset.
                // Only a zero offset is a ratio scale; any other stays
                // at the METRE default (TS parity:
                // packages/parser/src/georef-projected-crs.ts).
                let zero_offset = unit_entity.ifc_type != IfcType::IfcConversionBasedUnitWithOffset
                    || unit_entity.real_at(slot::IfcConversionBasedUnitWithOffset::CONVERSION_OFFSET) == Some(0.0);
                // A blank Name names nothing (TS: `if (name)`): it stays at
                // the METRE label, unresolved, rather than an empty label
                // reported as a reading.
                let name = unit_entity
                    .string_at(slot::IfcConversionBasedUnit::NAME)
                    .map(|n| n.trim_matches('\'').trim().to_ascii_uppercase())
                    .filter(|n| !n.is_empty());
                let declared = resolve_measure_with_unit(decoder, &unit_entity);
                // The name table first (it carries the exact defined
                // ratios of FOOT, INCH, YARD and MILE; the US survey
                // foot is NOT in it, so a conversion-based 'US SURVEY
                // FOOT' reads its authored factor, CORE-27), then the
                // file's own declared factor for an unknown name.
                let scale = name
                    .as_deref()
                    .and_then(crate::units::get_conversion_based_unit_factor)
                    .or(declared);
                if let Some(scale) = scale.filter(|_| zero_offset) {
                    if scale.is_finite() && scale > 0.0 {
                        unit_scale = scale;
                        if let Some(name) = name {
                            // The name only identifies the unit when the factor the file declares is the one that
                            // name means (the label table, else the conversion table): a survey foot named FOOT, a
                            // metre declared as 0.3048, or a missing, zero or negative factor is not a reading.
                            let expected = crate::unit_labels::infer_map_unit_scale(&name)
                                .or_else(|| crate::units::get_conversion_based_unit_factor(&name));
                            resolved = declared.is_some_and(|d| {
                                d.is_finite() && d > 0.0 && expected.is_none_or(|e| (d - e).abs() / e <= 1e-7)
                            });
                            unit_name = name;
                        }
                    }
                }
            }
            _ => {}
        }
    }
    (unit_name, unit_scale, resolved)
}

/// Resolve an `IfcConversionBasedUnit`'s `ConversionFactor` to metres.
///
/// `IFCMEASUREWITHUNIT: [0] ValueComponent, [1] UnitComponent` — the value is
/// expressed IN the unit component, so a prefixed SI component multiplies it
/// (0.3048 expressed in millimetres is not 0.3048 metres). Twin of
/// `resolveMeasureWithUnit` in packages/parser/src/georef-extractor.ts.
fn resolve_measure_with_unit(
    decoder: &mut EntityDecoder,
    conversion_unit: &DecodedEntity,
) -> Option<f64> {
    let measure_ref = conversion_unit.ref_at(slot::IfcConversionBasedUnit::CONVERSION_FACTOR)?;
    let measure = decoder.decode_by_id(measure_ref).ok()?;

    let value_attr = measure.attr(slot::IfcMeasureWithUnit::VALUE_COMPONENT)?;
    let value = value_attr
        .as_float()
        .or_else(|| value_attr.as_int().map(|v| v as f64))?;
    if !value.is_finite() || value <= 0.0 {
        return None;
    }

    // The factor is a multiple of its component unit: it must name an SI LENGTH unit (whose prefix is applied). An
    // absent component, one that cannot be decoded, a non-length unit, or a conversion-based one (a chain of 66 feet)
    // leaves the factor unstated.
    let component_ref = measure.ref_at(slot::IfcMeasureWithUnit::UNIT_COMPONENT)?;
    let component = decoder.decode_by_id(component_ref).ok()?;
    if component.ifc_type != IfcType::IfcSIUnit
        || !component
            .enum_at(slot::IfcSIUnit::UNIT_TYPE)
            .is_some_and(|t| t.eq_ignore_ascii_case("LENGTHUNIT"))
    {
        return None;
    }
    let component_scale = match component.attr(slot::IfcSIUnit::PREFIX).filter(|a| !a.is_null()) {
        // An unknown prefix leaves the factor unstated too.
        Some(prefix) => crate::units::try_si_prefix_multiplier(&prefix.as_enum()?.to_ascii_uppercase())?,
        None => 1.0,
    };

    Some(value * component_scale)
}
