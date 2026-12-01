// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Property-set georeferencing fallback for `georef.rs`'s
//! [`GeoRefExtractor`]: the IFC2x3 guide's `ePSet_MapConversion` /
//! `ePSet_ProjectedCRS`, and the IFC4X3 entities carried the same way —
//! `ePSet_MapConversionScaled`, `ePSet_RigidOperation`,
//! `ePSet_GeographicCRS` (Jaud, Max), with the entity attribute names as
//! property names. Twin of `packages/parser/src/georef-epset.ts`.
//!
//! Split out of `georef.rs` to keep that module inside its module-size
//! ratchet budget (the same split as `georef_parse.rs`): these functions are
//! the whole property-set path and are only ever reached from
//! `GeoRefExtractor::extract` when no `IfcMapConversion` is present.

use std::collections::HashMap;

use super::georef_operation::{
    apply_rigid_translation, project_plane_angle_unit_to_degrees, typed_measure, RigidTarget,
};
use super::{GeoRefExtractor, GeoRefSource, GeoReference, GeoReferenceDetails};
use crate::decoder::EntityDecoder;
use crate::error::Result;
use crate::generated::IfcType;
use crate::schema_gen::DecodedEntity;
use crate::slot;

/// Read an `IfcPropertySingleValue.NominalValue` (index 2) as a string,
/// seeing through the typed-value wrapper `IFCLABEL('…')` / `IFCIDENTIFIER('…')`.
/// Property values in the IFC2x3 ePSets are always typed, so without this the
/// CRS `Name`/`TargetCRS` labels came back empty.
fn pset_value_string(prop: &DecodedEntity) -> Option<String> {
    prop.string_at(slot::IfcPropertySingleValue::NOMINAL_VALUE).map(str::to_owned)
}

/// The members that place the model, mirroring the TS twin's
/// `EPSET_TRANSFORM_PROPERTIES` (`packages/parser/src/georef-epset.ts`).
const EPSET_PLACEMENT_FIELDS: [&str; 9] = [
    "Eastings", "Northings", "OrthogonalHeight", "XAxisAbscissa", "XAxisOrdinate", "Scale",
    "FactorX", "FactorY", "FactorZ",
];

/// The first property set of each georeferencing name, and the project.
#[derive(Default)]
struct GeorefPsets {
    map_conversion: Option<u32>,
    map_conversion_scaled: Option<u32>,
    rigid_operation: Option<u32>,
    projected_crs: Option<u32>,
    geographic_crs: Option<u32>,
    project: Option<u32>,
}

/// Degrees per unit of an `ePSet_GeographicCRS.AngleUnit` label (TS twin's
/// `PLANE_ANGLE_LABEL_DEGREES`), `None` for a label it does not know.
fn plane_angle_label_to_degrees(label: &str) -> Option<f64> {
    let folded: String = label.chars().filter(char::is_ascii_alphabetic).map(|c| c.to_ascii_uppercase()).collect();
    match folded.as_str() {
        "DEGREE" | "DEGREES" => Some(1.0),
        "RADIAN" | "RADIANS" => Some(180.0 / std::f64::consts::PI),
        "GRAD" | "GRADS" | "GON" => Some(0.9),
        _ => None,
    }
}

impl GeoRefExtractor {
    /// Extract from georeferencing property sets (fallback).
    pub(super) fn extract_from_pset(
        decoder: &mut EntityDecoder,
        entity_types: &[(u32, IfcType)],
        details: &mut GeoReferenceDetails,
    ) -> Result<Option<GeoReference>> {
        // The match is case-insensitive: the buildingSMART geo-referencing
        // guide spells these `ePSet_…` (capital S), but real authoring tools
        // (e.g. the `ifc-georeferencer` post-processor) write `ePset_…`
        // (lowercase), and an exact match silently dropped those models to
        // the legacy IfcSite/EPSG:4326 fallback so they displayed the wrong
        // CRS. IfcPropertySet.Name is attribute 2 (attribute 0 is GlobalId);
        // reading attribute 0 here never matched the ePSet at all (issue #900
        // review).
        let mut found = GeorefPsets::default();
        for (id, ifc_type) in entity_types {
            match ifc_type {
                IfcType::IfcProject => {
                    found.project.get_or_insert(*id);
                    continue;
                }
                IfcType::IfcPropertySet => {}
                _ => continue,
            }
            let Some(name) = decoder.decode_string_by_id_transient(*id, 2)? else {
                continue;
            };
            let first = if name.eq_ignore_ascii_case("ePSet_MapConversion") {
                &mut found.map_conversion
            } else if name.eq_ignore_ascii_case("ePSet_MapConversionScaled") {
                &mut found.map_conversion_scaled
            } else if name.eq_ignore_ascii_case("ePSet_RigidOperation") {
                &mut found.rigid_operation
            } else if name.eq_ignore_ascii_case("ePSet_ProjectedCRS") {
                &mut found.projected_crs
            } else if name.eq_ignore_ascii_case("ePSet_GeographicCRS") {
                &mut found.geographic_crs
            } else {
                continue;
            };
            first.get_or_insert(*id);
        }

        // ePSet_MapConversion and/or ePSet_MapConversionScaled, else
        // ePSet_RigidOperation. Scaled is read first so ePSet_MapConversion
        // wins where both name a property (TS parity).
        let (operation_psets, rigid) = match (found.map_conversion, found.map_conversion_scaled, found.rigid_operation) {
            (None, None, None) => return Ok(None),
            (None, None, Some(rigid)) => (vec![rigid], true),
            (conversion, scaled, _) => (scaled.into_iter().chain(conversion).collect(), false),
        };
        let mut props: HashMap<String, DecodedEntity> = HashMap::new();
        // A placement component the double range cannot hold
        // (`IFCLENGTHMEASURE(1.E400)`) refuses the placement whole, the rule
        // the IfcMapConversion path and the TS twin
        // (`extractEPSetMapConversion`, `EPSET_TRANSFORM_PROPERTIES`) apply;
        // it used to be assigned straight in as an infinite offset (#7678,
        // CORE-14). Checked per property, so a set naming a member twice is
        // refused when either is. Only the placement fields count, as in TS:
        // an unrepresentable `TargetCRS` or other member does not.
        let mut placement_refused = false;
        for pset_id in operation_psets {
            let pset = decoder.decode_by_id(pset_id)?;
            let Some(list) = pset.attr(slot::IfcPropertySet::HAS_PROPERTIES).and_then(|attr| attr.as_list()) else {
                continue;
            };
            for prop_id in list.iter().filter_map(|attr| attr.as_entity_ref()) {
                // Lossless, so the refusal below sees the component's name.
                let prop = decoder.decode_by_id_lossless(prop_id)?;
                if let Some(name) = prop.string_at(slot::IfcPropertySingleValue::NAME) {
                    placement_refused |= EPSET_PLACEMENT_FIELDS.contains(&name)
                        && prop.real_at(slot::IfcPropertySingleValue::NOMINAL_VALUE).is_some_and(|v| !v.is_finite());
                    props.insert(name.to_owned(), prop);
                }
            }
        }

        let mut georef = GeoReference::new();
        // `ePSet_ProjectedCRS`, else `ePSet_GeographicCRS` (TS parity).
        let geographic = found.projected_crs.is_none() && found.geographic_crs.is_some();
        let mut angle_unit = None;
        if let Some(crs_id) = found.projected_crs.or(found.geographic_crs) {
            let crs_entity = decoder.decode_by_id(crs_id)?;
            angle_unit = Self::parse_pset_crs(decoder, &crs_entity, geographic, &mut georef, details);
        }
        let target = RigidTarget {
            geographic,
            angle_unit_to_degrees: match (geographic, angle_unit) {
                (false, _) => None,
                (true, Some(label)) => plane_angle_label_to_degrees(&label),
                (true, None) => project_plane_angle_unit_to_degrees(decoder, found.project),
            },
        };
        Ok(Self::parse_pset_operation(&props, rigid, placement_refused, &target, georef))
    }

    /// Place `georef` from the operation's properties, plus the CRS name
    /// fallback to its own `TargetCRS` label. Without the CRS name the EPSG
    /// code authored in the file was never surfaced on the IFC2x3 path.
    fn parse_pset_operation(
        props: &HashMap<String, DecodedEntity>,
        rigid: bool,
        mut placement_refused: bool,
        target: &RigidTarget,
        mut georef: GeoReference,
    ) -> Option<GeoReference> {
        let nominal = slot::IfcPropertySingleValue::NOMINAL_VALUE;
        let real = |name: &str| props.get(name).and_then(|prop| prop.real_at(nominal));
        if rigid && !placement_refused {
            let measure = |name: &str| props.get(name).and_then(|prop| typed_measure(prop.attr(nominal)));
            placement_refused = !apply_rigid_translation(
                measure("FirstCoordinate"),
                measure("SecondCoordinate"),
                real("Height"),
                target,
                &mut georef,
            );
        } else if !placement_refused {
            for (name, field) in [
                ("Eastings", &mut georef.eastings),
                ("Northings", &mut georef.northings),
                ("OrthogonalHeight", &mut georef.orthogonal_height),
                ("XAxisAbscissa", &mut georef.x_axis_abscissa),
                ("XAxisOrdinate", &mut georef.x_axis_ordinate),
                ("Scale", &mut georef.scale),
                ("FactorX", &mut georef.factor_x),
                ("FactorY", &mut georef.factor_y),
                ("FactorZ", &mut georef.factor_z),
            ] {
                if let Some(v) = real(name) {
                    *field = v;
                }
            }
        }
        // Every property-set placement reports the ePSet source (TS parity):
        // its offsets are in the project length unit.
        georef.source = Some(GeoRefSource::EPSetMapConversion);

        // The CRS set's Name wins, but an empty/whitespace-only name must
        // not block the TargetCRS fallback — the viewer gate requires a truthy
        // CRS name, so leaving `crs_name = Some("")` would silently drop the
        // model to the IfcSite/EPSG:4326 fallback. Treat blank as missing.
        let crs_name_is_blank = georef
            .crs_name
            .as_ref()
            .is_none_or(|name| name.trim().is_empty());
        if crs_name_is_blank {
            georef.crs_name = props
                .get("TargetCRS")
                .and_then(pset_value_string)
                .filter(|name| !name.trim().is_empty());
        }

        if placement_refused {
            // Keep the CRS claim, drop the placement: TS answers
            // `{ hasGeoreference: true, projectedCRS }` with no map
            // conversion, or nothing when the file names no CRS (the IfcSite
            // fallback then runs).
            let unplaced = GeoReference::new();
            georef.source = None;
            georef.eastings = unplaced.eastings;
            georef.northings = unplaced.northings;
            georef.orthogonal_height = unplaced.orthogonal_height;
            georef.x_axis_abscissa = unplaced.x_axis_abscissa;
            georef.x_axis_ordinate = unplaced.x_axis_ordinate;
            georef.scale = unplaced.scale;
            georef.factor_x = unplaced.factor_x;
            georef.factor_y = unplaced.factor_y;
            georef.factor_z = unplaced.factor_z;
        }

        georef.sanitize_transform();
        georef.has_georef().then_some(georef)
    }

    /// Parse an `ePSet_ProjectedCRS` or `ePSet_GeographicCRS` property set
    /// into the georef's CRS fields. Returns the geographic set's
    /// `AngleUnit` label. A geographic CRS is lon/lat degrees, as
    /// `parse_geographic_crs` reads `IfcGeographicCRS`.
    fn parse_pset_crs(
        decoder: &mut EntityDecoder,
        pset: &DecodedEntity,
        geographic: bool,
        georef: &mut GeoReference,
        details: &mut GeoReferenceDetails,
    ) -> Option<String> {
        let mut angle_unit = None;
        if geographic {
            georef.map_unit = Some("DEGREE".to_string());
        }
        let props_list = pset.attr(slot::IfcPropertySet::HAS_PROPERTIES).and_then(|attr| attr.as_list())?;
        for prop_attr in props_list {
            let Some(prop_id) = prop_attr.as_entity_ref() else {
                continue;
            };
            let Ok(prop) = decoder.decode_by_id(prop_id) else {
                continue;
            };
            let Some(name) = prop.string_at(slot::IfcPropertySingleValue::NAME) else {
                continue;
            };
            let value = pset_value_string(&prop);
            match (name, geographic) {
                ("Name", _) => georef.crs_name = value,
                ("Description", _) => georef.crs_description = value,
                ("GeodeticDatum", _) => georef.geodetic_datum = value,
                ("AngleUnit", true) => angle_unit = value,
                ("VerticalDatum", false) => georef.vertical_datum = value,
                ("MapProjection", false) => georef.map_projection = value,
                ("MapZone", false) => georef.map_zone = value,
                ("MapUnit", false) => {
                    // Parity with the native IfcProjectedCRS path: derive the
                    // metre scale from the unit label so consumers don't default
                    // explicit non-metre ePSet offsets to metres. An ePSet
                    // MapUnit is a label: resolved when the label table knows it.
                    georef.map_unit_scale = value.as_deref().and_then(crate::unit_labels::infer_map_unit_scale);
                    details.map_unit_resolved = value.as_ref().map(|_| georef.map_unit_scale.is_some());
                    georef.map_unit = value;
                }
                _ => {}
            }
        }
        angle_unit
    }
}
