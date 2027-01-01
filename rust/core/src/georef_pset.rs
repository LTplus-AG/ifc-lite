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

use rustc_hash::FxHashMap;

use super::georef_operation::{
    apply_rigid_translation, plane_angle_label_to_degrees, typed_measure,
    RigidTarget,
};
use super::georef_owner::{owner_plane_angle_to_degrees, property_set_project, sets_share_length_unit};
use super::{GeoRefExtractor, GeoRefSource, GeoReference, GeoReferenceDetails};
use crate::decoder::EntityDecoder;
use crate::error::Result;
use crate::generated::IfcType;
use crate::parser::step_numeric_literal_len;
use crate::schema_gen::DecodedEntity;
use crate::slot;

/// Read an `IfcPropertySingleValue.NominalValue` (index 2) as a string,
/// seeing through the typed-value wrapper `IFCLABEL('…')` / `IFCIDENTIFIER('…')`.
/// Property values in the IFC2x3 ePSets are always typed, so without this the
/// CRS `Name`/`TargetCRS` labels came back empty. An empty label reads as
/// absent, as the TS twin's `asString` reads it; a number reads as its text.
fn pset_value_string(prop: &DecodedEntity) -> Option<String> {
    let nominal = slot::IfcPropertySingleValue::NOMINAL_VALUE;
    match prop.string_at(nominal) {
        Some(value) => (!value.is_empty()).then(|| value.to_owned()),
        None => prop.real_at(nominal).map(|value| value.to_string()),
    }
}

/// Whether a property copy has a value that counts: a number or a non-empty
/// label, the copies the TS twin's `scalarValues` keeps.
fn pset_value_present(prop: &DecodedEntity) -> bool {
    let nominal = slot::IfcPropertySingleValue::NOMINAL_VALUE;
    match prop.string_at(nominal) {
        Some(value) => !value.is_empty(),
        None => prop.real_at(nominal).is_some(),
    }
}

/// A placement property's number: a numeric value, or a label holding one
/// (`IFCLABEL('160073.5')`), which some writers use and the TS twin's
/// `getNumber` reads. A label that starts like a number but is not one whole
/// finite STEP literal (`1.52.3`, `1.E400`) comes back non-finite, so the
/// placement is refused as the TS twin's `isUnrepresentableNumericValue`
/// refuses it. Any other label is `None`.
fn pset_number(prop: &DecodedEntity) -> Option<f64> {
    let nominal = slot::IfcPropertySingleValue::NOMINAL_VALUE;
    prop.real_at(nominal)
        .or_else(|| label_number(prop.string_at(nominal)?.trim()))
}

fn label_number(label: &str) -> Option<f64> {
    if step_numeric_literal_len(label.as_bytes()) == Some(label.len()) {
        return label.parse().ok();
    }
    let unsigned = label.strip_prefix(['+', '-']).unwrap_or(label);
    let numeric_start = unsigned
        .strip_prefix('.')
        .unwrap_or(unsigned)
        .starts_with(|c: char| c.is_ascii_digit());
    (numeric_start || unsigned.starts_with("Infinity")).then_some(f64::NAN)
}

/// The members that place the model, mirroring the TS twin's
/// `EPSET_TRANSFORM_PROPERTIES` (`packages/parser/src/georef-epset.ts`).
const EPSET_PLACEMENT_FIELDS: [&str; 9] = [
    "Eastings", "Northings", "OrthogonalHeight", "XAxisAbscissa", "XAxisOrdinate", "Scale",
    "FactorX", "FactorY", "FactorZ",
];

/// What a CRS property set says beyond the georef's CRS fields.
#[derive(Default)]
struct PsetCrs {
    /// `ePSet_GeographicCRS.AngleUnit`.
    angle_unit: Option<String>,
    map_unit_resolved: Option<bool>,
}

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

impl GeorefPsets {
    /// Find the sets by name, leaving out a scaled set in another unit than
    /// the plain one it would complete.
    fn find(
        decoder: &mut EntityDecoder,
        entity_types: &[(u32, IfcType)],
        projects: &[u32],
        owner_of: &dyn Fn(u32) -> Option<u32>,
    ) -> Result<Self> {
        // The match is case-insensitive: the buildingSMART geo-referencing
        // guide spells these `ePSet_…` (capital S), but real authoring tools
        // (e.g. the `ifc-georeferencer` post-processor) write `ePset_…`
        // (lowercase), and an exact match silently dropped those models to
        // the legacy IfcSite/EPSG:4326 fallback so they displayed the wrong
        // CRS. IfcPropertySet.Name is attribute 2 (attribute 0 is GlobalId);
        // reading attribute 0 here never matched the ePSet at all (issue #900
        // review).
        let mut found = Self::default();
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
            let first = match name.len() {
                18 if name.eq_ignore_ascii_case("epset_projectedcrs") => &mut found.projected_crs,
                19 if name.eq_ignore_ascii_case("epset_mapconversion") => &mut found.map_conversion,
                19 if name.eq_ignore_ascii_case("epset_geographiccrs") => {
                    &mut found.geographic_crs
                }
                20 if name.eq_ignore_ascii_case("epset_rigidoperation") => {
                    &mut found.rigid_operation
                }
                25 if name.eq_ignore_ascii_case("epset_mapconversionscaled") => {
                    &mut found.map_conversion_scaled
                }
                _ => continue,
            };
            first.get_or_insert(*id);
        }

        // The scaled set completes the plain one, unless it is in the length unit of another project (#14634).
        if let (Some(plain), Some(scaled)) = (found.map_conversion, found.map_conversion_scaled) {
            if !sets_share_length_unit(decoder, projects, [plain, scaled], owner_of) {
                found.map_conversion_scaled = None;
            }
        }
        Ok(found)
    }
}

impl GeoRefExtractor {
    /// Extract from georeferencing property sets (fallback). Returns the
    /// placement and whether an `ePSet_ProjectedCRS.MapUnit` label resolved
    /// (`None` when none is authored). Names in `details` the project the
    /// operation set is attached to, when it is a later one of `projects`
    /// (#14634).
    pub(super) fn extract_from_pset(
        decoder: &mut EntityDecoder,
        entity_types: &[(u32, IfcType)],
        details: &mut GeoReferenceDetails,
        projects: &[u32],
        owner_of: &dyn Fn(u32) -> Option<u32>,
    ) -> Result<Option<(GeoReference, Option<bool>)>> {
        let found = GeorefPsets::find(decoder, entity_types, projects, owner_of)?;

        // ePSet_MapConversion and/or ePSet_MapConversionScaled, else
        // ePSet_RigidOperation. Scaled is read first so ePSet_MapConversion
        // wins where both name a property (TS parity). With none, an
        // ePSet_ProjectedCRS still declares its CRS, placing nothing, as an
        // IfcProjectedCRS without an IfcMapConversion does (#12665).
        let (operation_psets, rigid) = match (found.map_conversion, found.map_conversion_scaled, found.rigid_operation) {
            (None, None, None) if found.projected_crs.is_none() => return Ok(None),
            (None, None, None) => (Vec::new(), false),
            (None, None, Some(rigid)) => (vec![rigid], true),
            (conversion, scaled, _) => (scaled.into_iter().chain(conversion).collect(), false),
        };
        let (props, placement_refused) = Self::read_operation_psets(decoder, &operation_psets)?;
        // The plain set when there are both, as in the TS twin.
        let owner = operation_psets.last().and_then(|&set| property_set_project(decoder, projects, set, owner_of));
        details.owner_project = owner.filter(|owner| Some(*owner) != found.project);
        let mut angle_refused = false;

        let mut georef = GeoReference::new();
        // `ePSet_ProjectedCRS`, else `ePSet_GeographicCRS` for a rigid operation only: a geographic set is
        // lon/lat and never places a conversion set (TS `georefPsetsInUse`).
        let geographic_crs = found.geographic_crs.filter(|_| rigid && found.projected_crs.is_none());
        let geographic = geographic_crs.is_some();
        let mut crs = PsetCrs::default();
        if let Some(crs_id) = found.projected_crs.or(geographic_crs) {
            let crs_entity = decoder.decode_by_id(crs_id)?;
            crs = Self::parse_pset_crs(decoder, &crs_entity, geographic, &mut georef);
        }

        let nominal = slot::IfcPropertySingleValue::NOMINAL_VALUE;
        let real = |name: &str| props.get(name).and_then(pset_number);
        let placed = !operation_psets.is_empty()
            && !placement_refused
            && if rigid {
                let measure = |name: &str| props.get(name).and_then(|prop| typed_measure(prop.attr(nominal)));
                let target = RigidTarget {
                    geographic,
                    angle_unit_to_degrees: match (geographic, crs.angle_unit) {
                        (false, _) => None,
                        (true, Some(label)) => plane_angle_label_to_degrees(&label),
                        (true, None) => {
                            let (degrees, refused) = owner_plane_angle_to_degrees(decoder, found.project, owner);
                            // Lengths need no angle unit: they are refused for themselves, and a fallback may place the file.
                            let angles = measure("FirstCoordinate").is_some_and(|(ty, _)| ty == "IFCPLANEANGLEMEASURE");
                            angle_refused = refused && angles;
                            degrees
                        }
                    },
                };
                apply_rigid_translation(
                    measure("FirstCoordinate"),
                    measure("SecondCoordinate"),
                    real("Height"),
                    &target,
                    &mut georef,
                )
            } else {
                for (name, field) in [
                    ("Eastings", &mut georef.eastings),
                    ("Northings", &mut georef.northings),
                    ("OrthogonalHeight", &mut georef.orthogonal_height),
                    ("Scale", &mut georef.scale),
                    ("FactorX", &mut georef.factor_x),
                    ("FactorY", &mut georef.factor_y),
                    ("FactorZ", &mut georef.factor_z),
                ] {
                    if let Some(v) = real(name) {
                        *field = v;
                    }
                }
                // A direction only as a pair, as on the IfcMapConversion path
                // and in the TS twin (`computeTransformMatrix`): one component
                // alone is no rotation, never a turn against a defaulted other
                // (#14048).
                if let (Some(xa), Some(xo)) = (real("XAxisAbscissa"), real("XAxisOrdinate")) {
                    (georef.x_axis_abscissa, georef.x_axis_ordinate) = (xa, xo);
                }
                true
            };
        // Every property-set placement reports the ePSet source (TS parity):
        // its offsets are in the project length unit. A refused placement
        // keeps the CRS claim with no source, as TS answers
        // `{ hasGeoreference: true, projectedCRS }`, or nothing when the file
        // names no CRS (the IfcSite fallback then runs).
        georef.source = placed.then_some(GeoRefSource::EPSetMapConversion);

        // Only the projected set's own Name opts into the WKT convention.
        match georef.crs_name.as_deref().map(str::trim) {
            Some("WKT") if !geographic => {
                if let Some(text) = georef.crs_description.as_deref().map(str::trim).filter(|text| !text.is_empty()) {
                    details.well_known_text = Some(text.to_owned());
                }
            }
            None | Some("") => {
                georef.crs_name = props.get("TargetCRS").and_then(pset_value_string)
                    .filter(|name| !name.trim().is_empty());
            }
            _ => {}
        }

        // A later project's plane-angle unit that cannot be read places nothing, and nothing else is taken (#14634).
        details.owner_angle_unit_refused = !placed && angle_refused;
        georef.sanitize_transform();
        Ok((georef.has_georef() || details.owner_angle_unit_refused).then_some((georef, crs.map_unit_resolved)))
    }

    /// The operation sets' members by name, a later copy winning (the TS twin's `scalarValues`), and whether the
    /// placement is refused: a placement component the double range cannot hold (`IFCLENGTHMEASURE(1.E400)`), or
    /// a label that only starts like a number ([`pset_number`]), refuses it whole, the rule the TS twin
    /// (`extractEPSetMapConversion`, `EPSET_TRANSFORM_PROPERTIES`) applies; an overflow used to be assigned
    /// straight in as an infinite offset (#7678, CORE-14). Checked per property, so a set naming a member twice is
    /// refused when either is. Only the placement fields count, as in TS: an unrepresentable `TargetCRS` or other
    /// member does not.
    fn read_operation_psets(
        decoder: &mut EntityDecoder,
        operation_psets: &[u32],
    ) -> Result<(FxHashMap<String, DecodedEntity>, bool)> {
        let mut props: FxHashMap<String, DecodedEntity> = FxHashMap::default();
        let mut placement_refused = false;
        for &pset_id in operation_psets {
            let pset = decoder.decode_by_id(pset_id)?;
            let Some(list) = pset.attr(slot::IfcPropertySet::HAS_PROPERTIES).and_then(|attr| attr.as_list()) else {
                continue;
            };
            for prop_id in list.iter().filter_map(|attr| attr.as_entity_ref()) {
                // Lossless, so the refusal sees the component's value.
                let prop = decoder.decode_by_id_lossless(prop_id)?;
                if let Some(name) = prop.string_at(slot::IfcPropertySingleValue::NAME) {
                    placement_refused |= EPSET_PLACEMENT_FIELDS.contains(&name)
                        && pset_number(&prop).is_some_and(|v| !v.is_finite());
                    // A copy with no value (nor an empty label) does not hide an earlier one: the
                    // copies that count are the TS twin's `scalarValues`, a number or a label.
                    if pset_value_present(&prop) {
                        props.insert(name.to_owned(), prop);
                    }
                }
            }
        }
        Ok((props, placement_refused))
    }

    /// Parse an `ePSet_ProjectedCRS` or `ePSet_GeographicCRS` property set
    /// into the georef's CRS fields. A geographic CRS is lon/lat degrees, as
    /// `parse_geographic_crs` reads `IfcGeographicCRS`.
    fn parse_pset_crs(
        decoder: &mut EntityDecoder,
        pset: &DecodedEntity,
        geographic: bool,
        georef: &mut GeoReference,
    ) -> PsetCrs {
        let mut out = PsetCrs::default();
        if geographic {
            georef.map_unit = Some("DEGREE".to_string());
        }
        let Some(props_list) = pset.attr(slot::IfcPropertySet::HAS_PROPERTIES).and_then(|attr| attr.as_list()) else {
            return out;
        };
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
            // A copy with no value (or an empty label) does not erase an earlier one (TS `scalarValues`).
            if value.is_none() {
                continue;
            }
            match (name, geographic) {
                ("Name", _) => georef.crs_name = value,
                ("Description", _) => georef.crs_description = value,
                ("GeodeticDatum", _) => georef.geodetic_datum = value,
                ("AngleUnit", true) => out.angle_unit = value,
                ("VerticalDatum", false) => georef.vertical_datum = value,
                ("MapProjection", false) => georef.map_projection = value,
                ("MapZone", false) => georef.map_zone = value,
                ("MapUnit", false) => {
                    // Parity with the native IfcProjectedCRS path: derive the
                    // metre scale from the unit label so consumers don't default
                    // explicit non-metre ePSet offsets to metres. An ePSet
                    // MapUnit is a label: resolved when the label table knows it.
                    georef.map_unit_scale = value.as_deref().and_then(crate::unit_labels::infer_map_unit_scale);
                    out.map_unit_resolved = value.as_ref().map(|_| georef.map_unit_scale.is_some());
                    georef.map_unit = value;
                }
                _ => {}
            }
        }
        out
    }
}
