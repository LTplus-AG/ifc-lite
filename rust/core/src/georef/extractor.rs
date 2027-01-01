// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Model-level georeferencing candidate collection and extraction for
//! [`GeoRefExtractor`]: selects the winning coordinate operation (`IfcMapConversion`,
//! `IfcMapConversionScaled`, `IfcRigidOperation`), resolves its target CRS, and
//! falls back to `ePSet_*` or legacy `IfcSite` placement when absent.

use super::georef_operation::{
    parse_geographic_crs, parse_rigid_operation, plane_angle_unit_to_degrees,
    project_plane_angle_unit_to_degrees, typed_measure, well_known_text_for, RigidTarget,
};
use super::georef_owner::{context_project, plane_angle_project};
use super::georef_site::site_ref_location;
use super::projected_crs::parse_projected_crs;
use super::{CoordinateOperationKind, GeoRefExtractor, GeoRefSource, GeoReference, GeoReferenceDetails};
use crate::decoder::EntityDecoder;
use crate::error::Result;
use crate::generated::IfcType;
use crate::schema_gen::DecodedEntity;
use crate::slot;

/// The first candidate of each georeferencing entity kind, in file order.
#[derive(Default)]
struct GeoRefCandidates {
    map_conversion: Option<u32>,
    rigid_operation: Option<u32>,
    projected_crs: Option<u32>,
    geographic_crs: Option<u32>,
    project: Option<u32>,
    /// Every `IfcProject`, in file order (#14634).
    projects: Vec<u32>,
    well_known_texts: Vec<u32>,
}

impl GeoRefCandidates {
    fn collect(entity_types: &[(u32, IfcType)]) -> Self {
        let mut out = Self::default();
        for (id, ifc_type) in entity_types {
            let id = *id;
            let first = match ifc_type {
                // The Scaled subtype by its own type too: only the processing
                // scan relabels it as the supertype, and a caller typing it
                // with `IfcType::from_str` lost the whole conversion.
                IfcType::IfcMapConversion | IfcType::IfcMapConversionScaled => &mut out.map_conversion,
                IfcType::IfcRigidOperation => &mut out.rigid_operation,
                IfcType::IfcProjectedCRS => &mut out.projected_crs,
                IfcType::IfcGeographicCRS => &mut out.geographic_crs,
                IfcType::IfcWellKnownText => {
                    out.well_known_texts.push(id);
                    continue;
                }
                IfcType::IfcProject => {
                    out.projects.push(id);
                    &mut out.project
                }
                _ => continue,
            };
            first.get_or_insert(id);
        }
        out
    }
}

fn is_crs(entity: &DecodedEntity) -> bool {
    matches!(entity.ifc_type, IfcType::IfcProjectedCRS | IfcType::IfcGeographicCRS)
}

impl GeoRefExtractor {
    /// Extract georeferencing from decoder
    ///
    /// Precedence (identical to the TS parser): `IfcMapConversion` (else the
    /// IFC4X3 `IfcRigidOperation`) or a CRS with a non-blank Name or an
    /// `IfcWellKnownText` definition → `ePSet_MapConversion` (IFC2x3) →
    /// legacy `IfcSite` lat/long. A refused operation counts as no
    /// operation, and a CRS with neither Name nor WKT declares none, so
    /// neither holds back the fallbacks on its own.
    ///
    /// The CRS read is the operation's own TargetCRS when it is an
    /// `IfcProjectedCRS` or `IfcGeographicCRS`, else the first
    /// `IfcProjectedCRS`, else the first `IfcGeographicCRS`.
    pub fn extract(
        decoder: &mut EntityDecoder,
        entity_types: &[(u32, IfcType)],
    ) -> Result<Option<GeoReference>> {
        Self::extract_with_details(decoder, entity_types)
            .map(|result| result.map(|(georef, _)| georef))
    }

    /// Extract placement together with coordinate-operation provenance and WKT.
    ///
    /// Rigid operations use [`GeoRefSource::MapConversion`] in the compatible
    /// placement record, while `details.operation` identifies their actual kind.
    /// A CRS defined only by `IfcWellKnownText` (no Name) declares itself
    /// through a parsed coordinate operation: on its own it places nothing,
    /// and the fallbacks run, as they did before IFC4X3 WKT support.
    pub fn extract_with_details(
        decoder: &mut EntityDecoder,
        entity_types: &[(u32, IfcType)],
    ) -> Result<Option<(GeoReference, GeoReferenceDetails)>> {
        Self::extract_details(decoder, entity_types, true, &|_| None)
    }

    /// [`Self::extract_with_details`] for a file with several `IfcProject`s:
    /// `owner_of` names the project an object (a site, the host of a property
    /// set) belongs to, so `details.owner_project` can name the project the
    /// georeference belongs to, and a rigid operation is read in that
    /// project's plane-angle unit (#14634).
    pub fn extract_with_owners(
        decoder: &mut EntityDecoder,
        entity_types: &[(u32, IfcType)],
        owner_of: &dyn Fn(u32) -> Option<u32>,
    ) -> Result<Option<(GeoReference, GeoReferenceDetails)>> {
        Self::extract_details(decoder, entity_types, true, owner_of)
    }

    pub(super) fn extract_details(
        decoder: &mut EntityDecoder,
        entity_types: &[(u32, IfcType)],
        property_sets: bool,
        owner_of: &dyn Fn(u32) -> Option<u32>,
    ) -> Result<Option<(GeoReference, GeoReferenceDetails)>> {
        // FIRST of each kind wins (same pick as the TS parser, which reads
        // `mapConversionIds[0]`) — last-wins silently flipped the served
        // conversion on files with several authored conversions (alignment
        // audit).
        let candidates = GeoRefCandidates::collect(entity_types);
        let mut georef = GeoReference::new();
        let mut details = GeoReferenceDetails::default();

        // Parse IfcMapConversion
        // Attributes: SourceCRS, TargetCRS, Eastings, Northings, OrthogonalHeight,
        //             XAxisAbscissa, XAxisOrdinate, Scale
        // Lossless (#7678): an overflowing component must reach the
        // whole-conversion refusal in `parse_map_conversion`, not refuse the
        // record and with it the CRS fallbacks below.
        let mut operation = None;
        if let Some(id) = candidates.map_conversion {
            let conversion = decoder.decode_by_id_lossless(id)?;
            Self::parse_map_conversion(&conversion, &mut georef);
            operation = georef.has_map_conversion.then_some(conversion);
            details.operation = georef.has_map_conversion.then_some(CoordinateOperationKind::MapConversion);
        }
        // IFC4X3 IfcRigidOperation, when no map conversion was read. Its
        // plane-angle form needs the geographic target's angle unit, so the
        // target CRS is resolved before the operation is read.
        let rigid = match (&operation, candidates.rigid_operation) {
            (None, Some(id)) => decoder.decode_by_id_lossless(id).ok(),
            _ => None,
        };
        if rigid.is_some() {
            operation = rigid.clone();
        }

        let crs = Self::resolve_crs(decoder, operation.as_ref(), &candidates);
        let crs = match crs {
            Ok(crs) => crs,
            // Beside a parsed conversion the CRS's MapUnit scales every
            // coordinate, so an undecodable one stays an error. On its own
            // it declares nothing and the fallbacks still run.
            Err(error) if georef.has_map_conversion => return Err(error),
            Err(_) => None,
        };
        if let Some(entity) = &crs {
            if entity.ifc_type == IfcType::IfcGeographicCRS {
                parse_geographic_crs(entity, &mut georef);
            } else {
                parse_projected_crs(entity, decoder, &mut georef, &mut details);
            }
            details.well_known_text = well_known_text_for(decoder, entity.id, &candidates.well_known_texts);
        }

        // The project the operation belongs to, by its SourceCRS (#14634).
        let owner = operation.as_ref().and_then(|op| {
            context_project(decoder, &candidates.projects, op.ref_at(slot::IfcCoordinateOperation::SOURCE_CRS))
        });
        details.owner_project = owner.filter(|owner| Some(*owner) != candidates.project);
        if let Some(rigid) = &rigid {
            let project = plane_angle_project(decoder, candidates.project, owner);
            let target = Self::rigid_target(decoder, crs.as_ref(), project);
            if parse_rigid_operation(rigid, &target, &mut georef) {
                details.operation = Some(CoordinateOperationKind::RigidOperation);
            } else if project != candidates.project
                && target.geographic
                && target.angle_unit_to_degrees.is_none()
                && crs.as_ref().is_some_and(|crs| crs.ref_at(slot::IfcGeographicCRS::ANGLE_UNIT).is_none())
                && typed_measure(rigid.attr(slot::IfcRigidOperation::FIRST_COORDINATE)).is_some_and(|(ty, _)| ty.eq_ignore_ascii_case("IFCPLANEANGLEMEASURE"))
            {
                // The later project's plane-angle unit cannot be read: nothing is placed, and nothing else is taken.
                details.owner_angle_unit_refused = true;
                return Ok(Some((georef, details)));
            }
        }

        // Neither a parsed operation nor a declared CRS: try the IFC2X3
        // property set fallback, then the legacy IfcSite lat/long fallback
        // (TS parity, #4695). A refused operation left `georef` untouched, so
        // it counts as no operation here. A nameless native CRS's WKT stays
        // with the ePSet placement unless the set brings its own (#12421).
        if !georef.has_georef() {
            let pset = if property_sets {
                Self::extract_from_pset(decoder, entity_types, &mut details, &candidates.projects, owner_of)?
            } else {
                None
            };
            if let Some((georef, map_unit_resolved)) = pset {
                details.map_unit_resolved = map_unit_resolved;
                return Ok(Some((georef, details)));
            }
            // The site answers in its own `EPSG:4326` degrees, so a native
            // CRS's WKT or MapUnit reading would describe a CRS it is not in
            // (the TS twin's site fallback carries neither).
            return Self::extract_from_site(decoder, entity_types).map(|result| {
                result.map(|(georef, site)| {
                    let owner_project = owner_of(site).filter(|owner| Some(*owner) != candidates.project);
                    (georef, GeoReferenceDetails { owner_project, ..GeoReferenceDetails::default() })
                })
            });
        }

        georef.sanitize_transform();
        Ok(Some((georef, details)))
    }

    /// The operation's TargetCRS when it is a CRS this reader understands,
    /// else the first `IfcProjectedCRS`, else the first `IfcGeographicCRS`.
    /// An undecodable TargetCRS falls through to the candidates.
    fn resolve_crs(
        decoder: &mut EntityDecoder,
        operation: Option<&DecodedEntity>,
        candidates: &GeoRefCandidates,
    ) -> Result<Option<DecodedEntity>> {
        let target = operation
            .and_then(|op| op.ref_at(slot::IfcCoordinateOperation::TARGET_CRS))
            .and_then(|id| decoder.decode_by_id(id).ok())
            .filter(is_crs);
        if target.is_some() {
            return Ok(target);
        }
        match candidates.projected_crs.or(candidates.geographic_crs) {
            Some(id) => decoder.decode_by_id(id).map(Some),
            None => Ok(None),
        }
    }

    /// What a rigid operation is read against: a geographic target and its
    /// angle unit (`AngleUnit`, else the project's plane-angle unit when no
    /// AngleUnit is authored, else radians).
    fn rigid_target(
        decoder: &mut EntityDecoder,
        crs: Option<&DecodedEntity>,
        project: Option<u32>,
    ) -> RigidTarget {
        let Some(crs) = crs.filter(|crs| crs.ifc_type == IfcType::IfcGeographicCRS) else {
            return RigidTarget { geographic: false, angle_unit_to_degrees: None };
        };
        let angle_unit_to_degrees = match crs.ref_at(slot::IfcGeographicCRS::ANGLE_UNIT) {
            Some(unit) => plane_angle_unit_to_degrees(decoder, unit),
            None => project_plane_angle_unit_to_degrees(decoder, project),
        };
        RigidTarget { geographic: true, angle_unit_to_degrees }
    }

    /// Parse IfcMapConversion entity (and the IFC4X3 `IfcMapConversionScaled`
    /// subtype, whose first eight attributes have the same layout).
    ///
    /// Leaves `georef` untouched when Eastings through Scale (attributes
    /// 2..=7) hold a number the double range cannot represent: the whole
    /// conversion is refused rather than one component replaced by its
    /// default, the rule the TS twin (`extractMapConversion`) applies.
    fn parse_map_conversion(entity: &DecodedEntity, georef: &mut GeoReference) {
        if (2..=10).any(|index| entity.get_float(index).is_some_and(|v| !v.is_finite())) {
            return;
        }
        georef.has_map_conversion = true;
        georef.source = Some(GeoRefSource::MapConversion);
        // Index 2: Eastings
        if let Some(e) = entity.real_at(slot::IfcMapConversion::EASTINGS) {
            georef.eastings = e;
        }
        // Index 3: Northings
        if let Some(n) = entity.real_at(slot::IfcMapConversion::NORTHINGS) {
            georef.northings = n;
        }
        // Index 4: OrthogonalHeight
        if let Some(h) = entity.real_at(slot::IfcMapConversion::ORTHOGONAL_HEIGHT) {
            georef.orthogonal_height = h;
        }
        // Index 5..6: XAxisAbscissa/XAxisOrdinate (optional), a direction
        // only as a pair. One alone is no rotation, as in the TS twin
        // (`computeTransformMatrix`): defaulting the other turned a lone
        // abscissa of `-1.` into a 180° turn and a lone ordinate into a
        // rotation of `atan(ordinate)`.
        if let (Some(xa), Some(xo)) = (
            entity.real_at(slot::IfcMapConversion::X_AXIS_ABSCISSA),
            entity.real_at(slot::IfcMapConversion::X_AXIS_ORDINATE),
        ) {
            georef.x_axis_abscissa = xa;
            georef.x_axis_ordinate = xo;
        }
        // Index 7: Scale (optional, default 1.0)
        if let Some(s) = entity.real_at(slot::IfcMapConversion::SCALE) {
            georef.scale = s;
        }
        // Index 8..10: IfcMapConversionScaled.FactorX/Y/Z (absent on the
        // plain supertype). These are the only reason the subtype exists;
        // reading it "as its supertype" silently applied a feet-based scaled
        // conversion unscaled. `sanitize_transform` refuses a zero or
        // non-finite factor.
        for (index, factor) in [
            (8, &mut georef.factor_x),
            (9, &mut georef.factor_y),
            (10, &mut georef.factor_z),
        ] {
            if let Some(f) = entity.get_float(index) {
                *factor = f;
            }
        }
    }

    /// Legacy `IfcSite.RefLatitude`/`RefLongitude` fallback (TS parity).
    ///
    /// Mirrors the TS parser's `extractLegacySiteGeoreference`: WGS84
    /// degrees land in eastings (longitude) / northings (latitude) with the
    /// site `RefElevation` as orthogonal height, under an `EPSG:4326`
    /// pseudo-CRS — so `hasGeoreference`/`has_georef` agree between the
    /// browser and the server for site-only models.
    fn extract_from_site(
        decoder: &mut EntityDecoder,
        entity_types: &[(u32, IfcType)],
    ) -> Result<Option<(GeoReference, u32)>> {
        for (id, ifc_type) in entity_types {
            if *ifc_type != IfcType::IfcSite {
                continue;
            }
            let Some(site) = site_ref_location(decoder, *id)? else {
                continue;
            };
            let mut georef = GeoReference::new();
            georef.source = Some(GeoRefSource::SiteLocation);
            georef.crs_name = Some("EPSG:4326".to_string());
            georef.crs_description = Some("Legacy IfcSite geolocation".to_string());
            georef.geodetic_datum = Some("WGS84".to_string());
            georef.map_projection = Some("Geographic".to_string());
            georef.map_unit = Some("DEGREE".to_string());
            georef.eastings = site.longitude;
            georef.northings = site.latitude;
            georef.orthogonal_height = site.elevation;
            return Ok(Some((georef, *id)));
        }
        Ok(None)
    }
}
