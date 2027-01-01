// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Georeferencing extraction for the HTTP server response.
//!
//! The browser parser (`@ifc-lite/parse`) exposes `IfcMapConversion` /
//! `IfcProjectedCRS` georeferencing via `extractGeoreferencing`. The server
//! previously surfaced only a coarse `is_geo_referenced` boolean, so consumers
//! couldn't recover the real-world CRS, false eastings/northings, or grid-north
//! rotation. This module reuses the shared `ifc_lite_core::GeoRefExtractor`
//! (the same extraction the desktop/native paths use) and maps it into a
//! serializable, server-friendly shape carried inline on every geometry
//! endpoint's `ModelMetadata` (issue #900 parity follow-up).

use std::sync::Arc;

use ifc_lite_core::{EntityDecoder, EntityIndex, GeoRefExtractor, IfcType, UnitScales};

use crate::project_units::{later_project_scales, ProjectOwners};
use serde::{Deserialize, Serialize};

/// Georeferencing metadata (`IfcMapConversion` + `IfcProjectedCRS`).
///
/// Mirrors `ifc_lite_core::GeoReference` with two derived conveniences
/// (`rotation_degrees`, `transform_matrix`) so consumers don't have to
/// recompute the rotation or the local→map matrix.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Georeferencing {
    /// Projected CRS name from `IfcProjectedCRS.Name` (e.g. `"EPSG:32632"`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub crs_name: Option<String>,
    /// Geodetic datum (e.g. `"WGS84"`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub geodetic_datum: Option<String>,
    /// Vertical datum (e.g. `"NAVD88"`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub vertical_datum: Option<String>,
    /// Map projection (e.g. `"UTM"`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub map_projection: Option<String>,
    /// False easting — X offset to the map CRS, in the project's length unit.
    pub eastings: f64,
    /// False northing — Y offset to the map CRS, in the project's length unit.
    pub northings: f64,
    /// Orthogonal height — Z offset to the map CRS.
    pub orthogonal_height: f64,
    /// X-axis abscissa: cosine of the rotation to grid north.
    pub x_axis_abscissa: f64,
    /// X-axis ordinate: sine of the rotation to grid north.
    pub x_axis_ordinate: f64,
    /// Scale factor applied during the local→map transform (default `1.0`).
    pub scale: f64,
    /// Per-axis factors from `IfcMapConversionScaled` (default `1.0`).
    #[serde(default = "default_axis_factor")]
    pub factor_x: f64,
    #[serde(default = "default_axis_factor")]
    pub factor_y: f64,
    #[serde(default = "default_axis_factor")]
    pub factor_z: f64,
    /// Rotation to grid north in degrees, derived from the X-axis direction.
    pub rotation_degrees: f64,
    /// Local→map transform as a column-major 4×4 matrix (16 values).
    pub transform_matrix: [f64; 16],
    /// CRS description from `IfcProjectedCRS.Description`.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub crs_description: Option<String>,
    /// Map zone (e.g. `"32N"`) from `IfcProjectedCRS.MapZone`.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub map_zone: Option<String>,
    /// Map unit name resolved from `IfcProjectedCRS.MapUnit` (e.g. `"METRE"`,
    /// `"MILLIMETRE"`); absent when no MapUnit is authored.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub map_unit: Option<String>,
    /// Scale factor converting MapConversion values to metres (0.001 for
    /// millimetres); absent when no MapUnit is authored.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub map_unit_scale: Option<f64>,
    /// Provenance: `"mapConversion"`, `"rigidOperation"`,
    /// `"ePSetMapConversion"`, or `"siteLocation"` — same labels as the TS
    /// parser's `GeoreferenceInfo.source`.
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub source: Option<String>,
}

/// The units of the later `IfcProject` a georeference belongs to (#14634).
/// Both fields are empty when it belongs to the first project, or to one in
/// the same length unit.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
#[non_exhaustive]
pub struct GeoreferencingUnits {
    /// Metres per length unit of that project, when it is not the file's
    /// `length_unit_scale`: the unit to read the map conversion with.
    pub length_unit_scale: Option<f64>,
    /// That project, with `length_unit_scale`: a map conversion written for
    /// this georeference converts from one of its contexts.
    pub project: Option<u32>,
    /// That project, when its units cannot be read: the coordinate operation
    /// is dropped and its CRS kept, or the site elevation is left out.
    pub refused: Option<u32>,
}

const fn default_axis_factor() -> f64 {
    1.0
}

impl Default for Georeferencing {
    fn default() -> Self {
        Self {
            crs_name: None,
            geodetic_datum: None,
            vertical_datum: None,
            map_projection: None,
            eastings: 0.0,
            northings: 0.0,
            orthogonal_height: 0.0,
            x_axis_abscissa: 0.0,
            x_axis_ordinate: 0.0,
            scale: 0.0,
            factor_x: 1.0,
            factor_y: 1.0,
            factor_z: 1.0,
            rotation_degrees: 0.0,
            transform_matrix: [0.0; 16],
            crs_description: None,
            map_zone: None,
            map_unit: None,
            map_unit_scale: None,
            source: None,
        }
    }
}

impl Georeferencing {
    /// True when this came from a coordinate operation (`IfcMapConversion`,
    /// a rigid operation, `ePSet_MapConversion`), not the legacy
    /// `IfcSite.RefLatitude`/`RefLongitude` fallback.
    pub fn is_map_conversion(&self) -> bool {
        self.source.as_deref().is_some_and(|s| s != ifc_lite_core::GeoRefSource::SiteLocation.label())
    }

    fn from_core(geo: &ifc_lite_core::GeoReference, details: &ifc_lite_core::GeoReferenceDetails) -> Self {
        Self {
            crs_name: geo.crs_name.clone(),
            geodetic_datum: geo.geodetic_datum.clone(),
            vertical_datum: geo.vertical_datum.clone(),
            map_projection: geo.map_projection.clone(),
            eastings: geo.eastings,
            northings: geo.northings,
            orthogonal_height: geo.orthogonal_height,
            x_axis_abscissa: geo.x_axis_abscissa,
            x_axis_ordinate: geo.x_axis_ordinate,
            scale: geo.scale,
            factor_x: geo.factor_x,
            factor_y: geo.factor_y,
            factor_z: geo.factor_z,
            rotation_degrees: geo.rotation().to_degrees(),
            transform_matrix: geo.to_matrix(),
            crs_description: geo.crs_description.clone(),
            map_zone: geo.map_zone.clone(),
            map_unit: geo.map_unit.clone(),
            map_unit_scale: geo.map_unit_scale,
            source: details.source_label(geo.source).map(str::to_string),
        }
    }

    /// [`Self::from_core`] in the units of the project the georeference
    /// belongs to (#14634): its length unit when it is not the first
    /// project's, and nothing guessed when its units cannot be read.
    fn from_core_owned(decoder: &mut EntityDecoder, first: Option<u32>, geo: &ifc_lite_core::GeoReference, details: &ifc_lite_core::GeoReferenceDetails) -> (Self, GeoreferencingUnits) {
        let mut units = GeoreferencingUnits::default();
        let Some(owner) = details.owner_project else { return (Self::from_core(geo, details), units) };
        let first = first.map(|id| UnitScales::resolve_complete(decoder, id)).unwrap_or_default();
        // The first project's unreadable unit is not this project's refusal: NaN marks an inherited one, which names
        // no scale. A unit this project declares itself is then named even when it equals the file's placeholder.
        let unread = first.length_unit_refused.is_some();
        let inherited = if unread { f64::NAN } else { first.length_unit_scale };
        let own = later_project_scales(decoder, owner, UnitScales { length_unit_scale: inherited, length_unit_refused: None, ..first });
        if !details.owner_angle_unit_refused && own.length_unit_refused.is_none() {
            let (scale, file) = (own.length_unit_scale, first.length_unit_scale);
            let named = !scale.is_nan() && (unread || (scale - file).abs() > 1e-9 * scale.max(file));
            units.length_unit_scale = named.then_some(scale);
            units.project = named.then_some(owner);
            return (Self::from_core(geo, details), units);
        }
        let mut kept = geo.clone();
        if geo.source == Some(ifc_lite_core::GeoRefSource::SiteLocation) {
            kept.orthogonal_height = 0.0;
        } else {
            kept = ifc_lite_core::GeoReference {
                crs_name: geo.crs_name.clone(),
                crs_description: geo.crs_description.clone(),
                geodetic_datum: geo.geodetic_datum.clone(),
                vertical_datum: geo.vertical_datum.clone(),
                map_projection: geo.map_projection.clone(),
                map_zone: geo.map_zone.clone(),
                map_unit: geo.map_unit.clone(),
                map_unit_scale: geo.map_unit_scale,
                ..ifc_lite_core::GeoReference::default()
            };
        }
        units.refused = Some(owner);
        (Self::from_core(&kept, &ifc_lite_core::GeoReferenceDetails::default()), units)
    }
}

/// Extract georeferencing from an IFC file, returning `None` when the model
/// carries no `IfcMapConversion`, `IfcRigidOperation`, declared CRS,
/// `ePSet_MapConversion` or `IfcSite` lat/long data.
///
/// Only the entity types the extractor needs (`IfcMapConversion`,
/// `IfcRigidOperation`, `IfcProjectedCRS`, `IfcGeographicCRS`,
/// `IfcWellKnownText`, `IfcProject` for the plane-angle unit, and
/// `IfcPropertySet` for the IFC2x3 `ePSet_MapConversion` fallback) are
/// collected from the scan; everything else the extractor reads (units,
/// referenced CRSs) it resolves by reference — their `IfcType` is known from the
/// entity name, so no decoding happens while building the candidate list.
///
/// In a file with several projects the georeference may belong to a later one
/// with another length unit: [`extract_georeferencing_with_units`] names it.
pub fn extract_georeferencing<T>(content: &T) -> Option<Georeferencing>
where
    T: AsRef<[u8]> + ?Sized,
{
    extract_georeferencing_with_units(content).map(|(georeferencing, _)| georeferencing)
}

/// [`extract_georeferencing`] with the units of the project the georeference
/// belongs to, where they are not the file's (#14634).
pub fn extract_georeferencing_with_units<T>(content: &T) -> Option<(Georeferencing, GeoreferencingUnits)>
where
    T: AsRef<[u8]> + ?Sized,
{
    let content = content.as_ref();
    // Parallel on native (byte-identical to `build_entity_index`), serial on wasm.
    let entity_index = Arc::new(crate::build_entity_index_parallel(content));
    extract_with_index(content, &entity_index)
}

/// [`extract_georeferencing`], reusing an index the caller already holds.
///
/// The extractor resolves its references by id, so this pass genuinely needs an
/// index; what it does not need is a second one. A caller that has already
/// scanned the file (the geometry pipeline holds one for its whole run) was
/// paying a full extra scan to build a map it had in hand.
///
/// `entity_index` must have been built from this same `content`. Given that, the
/// result is identical to the wrapper's.
pub fn extract_georeferencing_with_index(
    content: &[u8],
    entity_index: &Arc<EntityIndex>,
) -> Option<Georeferencing> {
    extract_with_index(content, entity_index).map(|(georeferencing, _)| georeferencing)
}

fn extract_with_index(content: &[u8], entity_index: &Arc<EntityIndex>) -> Option<(Georeferencing, GeoreferencingUnits)> {
    extract_georeferencing_from_candidates(
        content,
        &mut EntityDecoder::with_arc_index(content, entity_index.clone()),
        &GeoRefExtractor::scan_candidates(content),
    )
}

/// Reuse candidates from the geometry scan, avoiding the remaining whole-file
/// scan after index reuse. A fresh decoder preserves the standalone extractor's
/// lookup semantics, including duplicate ids, rather than inheriting scan caches.
pub(crate) fn extract_georeferencing_from_candidates(
    content: &[u8],
    decoder: &mut EntityDecoder<'_>,
    entity_types: &[(u32, IfcType)],
) -> Option<(Georeferencing, GeoreferencingUnits)> {
    if !entity_types.iter().any(|(_, ty)| *ty != IfcType::IfcProject) {
        return None;
    }

    // Which project a site or a property set's host belongs to, only for a
    // file with several projects (#14634).
    let projects: Vec<u32> = entity_types.iter().filter(|(_, ty)| *ty == IfcType::IfcProject).map(|(id, _)| *id).collect();
    let owners = (projects.len() > 1).then(|| ProjectOwners::resolve(content, decoder));
    let owner_of = |id: u32| owners.as_ref().and_then(|owners| owners.placed_in(id));
    match GeoRefExtractor::extract_with_owners(decoder, entity_types, &owner_of) {
        Ok(Some((geo, details))) => Some(Georeferencing::from_core_owned(decoder, projects.first().copied(), &geo, &details)),
        Ok(None) => None,
        Err(e) => {
            tracing::debug!(error = %e, "Georeferencing extraction failed");
            None
        }
    }
}

#[cfg(test)]
#[path = "georeferencing_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "georeferencing_owner_tests.rs"]
mod owner_tests;
