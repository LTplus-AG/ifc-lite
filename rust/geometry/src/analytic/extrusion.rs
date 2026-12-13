// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Authored `IfcExtrudedAreaSolid` parameters before occurrence placement.

use super::walk_error::WalkError;
use super::{AnalyticProfile, AnalyticStatus};
use crate::placement::Axis2Placement;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use serde::Serialize;
use slot::IfcExtrudedAreaSolid as Solid;

/// One source extrusion in IFC file-length units and IFC Z-up. `Position`
/// maps the profile's coordinates into the solid's local frame; a product or
/// mapping transform is separate. No CSG or external void is applied here.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct AnalyticExtrusion {
    pub solid_id: u32,
    /// Original solid attributes and Position/ExtrudedDirection coefficient graph.
    /// SweptArea traversal is retained separately in each profile boundary source.
    /// `None` unless extracted inside [`super::with_source_capture`]. Not
    /// serialized: export output stays unchanged until a consumer opts in.
    #[serde(skip)]
    pub source: Option<super::AnalyticBoundarySource>,
    #[serde(rename = "SweptArea")]
    pub swept_area_id: Option<u32>,
    pub profile: Option<AnalyticProfile>,
    #[serde(rename = "Position")]
    pub position_id: Option<u32>,
    /// Matrix derived from `Position`, in raw IFC file-length units.
    pub position_matrix: Option<[f64; 16]>,
    #[serde(rename = "ExtrudedDirection")]
    pub extruded_direction_id: Option<u32>,
    /// Authored `IfcDirection.DirectionRatios`, before unit-vector normalization.
    #[serde(rename = "DirectionRatios")]
    pub direction_ratios: Option<[f64; 3]>,
    /// Unit vector derived from `DirectionRatios` for geometric interpretation.
    pub axis_unit_vector: Option<[f64; 3]>,
    #[serde(rename = "Depth")]
    pub depth: Option<f64>,
    pub status: AnalyticStatus,
}

/// Return a complete exact source or an explicit unsupported reason. Even a
/// malformed required attribute keeps its solid STEP ID in the result.
pub fn extract_analytic_extrusion(
    solid: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> AnalyticExtrusion {
    let (mut result, parsed) = extract_extrusion(solid, decoder);
    if let Err(reason) = parsed {
        result.status = AnalyticStatus::Unsupported(reason.to_string());
    }
    result
}

#[cfg(feature = "retained-runtime")]
pub(crate) fn try_extract_analytic_extrusion(
    solid: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> crate::Result<AnalyticExtrusion> {
    let (mut result, parsed) = super::profile_retrace::admitting(|| extract_extrusion(solid, decoder));
    match parsed {
        Ok(()) => {}
        Err(WalkError::Unsupported(reason)) => {
            result.status = AnalyticStatus::Unsupported(reason);
        }
        #[cfg(feature = "retained-runtime")]
        Err(stop @ WalkError::Stopped(_)) => return Err(stop.into()),
    }
    Ok(result)
}

fn extract_extrusion(
    solid: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> (AnalyticExtrusion, Result<(), WalkError>) {
    // Preserve available source IDs even for unsupported records. Only
    // parse_extrusion can assume the input owns the extrusion slots.
    let mut result = AnalyticExtrusion {
        solid_id: solid.id,
        source: None,
        swept_area_id: solid.get_ref(Solid::SWEPT_AREA.index()),
        profile: None,
        position_id: solid.get_ref(Solid::POSITION.index()),
        position_matrix: None,
        extruded_direction_id: solid.get_ref(Solid::EXTRUDED_DIRECTION.index()),
        direction_ratios: None,
        axis_unit_vector: None,
        depth: None,
        status: AnalyticStatus::Complete,
    };
    let parsed = parse_extrusion(solid, decoder, &mut result);
    (result, parsed)
}

fn parse_extrusion(
    solid: &DecodedEntity,
    decoder: &mut EntityDecoder,
    result: &mut AnalyticExtrusion,
) -> Result<(), WalkError> {
    if super::source::requested() {
        let mut capture = super::source::SourceCapture::enabled();
        capture.record(solid, decoder)?;
        result.source = Some(capture.finish(solid.id, decoder.plane_angle_to_radians()));
    }
    match solid.ifc_type {
        IfcType::IfcExtrudedAreaSolid => {}
        IfcType::IfcExtrudedAreaSolidTapered => {
            return Err("tapered extrusion has distinct start and end profiles".into())
        }
        _ => return Err(format!("{} is not IfcExtrudedAreaSolid", solid.ifc_type.name()).into()),
    }
    let area_id = result.swept_area_id.ok_or("missing SweptArea")?;
    let area = decoder
        .decode_by_id(area_id)
        .map_err(|error| format!("SweptArea #{area_id}: {error}"))?;
    if !area.ifc_type.is_subtype_of(IfcType::IfcProfileDef) {
        return Err(format!("SweptArea #{area_id} is not IfcProfileDef").into());
    }
    let profile = super::profile::try_extract_analytic_profile(&area, decoder)?;
    if profile.profile_type.as_deref() != Some("AREA") {
        let profile_type = profile
            .profile_type
            .clone()
            .unwrap_or_else(|| "missing".into());
        result.profile = Some(profile);
        return Err(
            format!("SweptArea #{area_id} has ProfileType {profile_type}, expected AREA").into(),
        );
    }
    if let AnalyticStatus::Unsupported(reason) = &profile.status {
        let reason = format!("SweptArea #{area_id}: {reason}");
        result.profile = Some(profile);
        return Err(reason.into());
    }
    result.profile = Some(profile);

    if let Some(position_attr) = solid.attr(Solid::POSITION).filter(|value| !value.is_null()) {
        let id = position_attr
            .as_entity_ref()
            .ok_or("invalid Position reference")?;
        result.position_id = Some(id);
        let position = decoder
            .decode_by_id(id)
            .map_err(|error| format!("Position #{id}: {error}"))?;
        if position.ifc_type != IfcType::IfcAxis2Placement3D {
            return Err(format!("Position #{id} is not IfcAxis2Placement3D").into());
        }
        let matrix = Axis2Placement::read_3d(&position, decoder)
            .map(|placement| placement.matrix())
            .map_err(|error| format!("Position #{id}: {error}"))?;
        if matrix.iter().any(|value| !value.is_finite()) {
            return Err(format!("Position #{id} has non-finite coordinates").into());
        }
        result.position_matrix = Some(crate::math::mat4::col_major_array(&matrix));
    }

    let direction_id = result
        .extruded_direction_id
        .ok_or("missing ExtrudedDirection")?;
    let direction = decoder
        .decode_by_id(direction_id)
        .map_err(|error| format!("ExtrudedDirection #{direction_id}: {error}"))?;
    if direction.ifc_type != IfcType::IfcDirection {
        return Err(format!("ExtrudedDirection #{direction_id} is not IfcDirection").into());
    }
    let ratios = direction
        .list_at(slot::IfcDirection::DIRECTION_RATIOS)
        .ok_or("ExtrudedDirection has no DirectionRatios")?;
    if ratios.len() < 2 || ratios.len() > 3 {
        return Err("ExtrudedDirection has invalid coordinate count".into());
    }
    let mut vector = [0.0; 3];
    for (index, ratio) in ratios.iter().enumerate() {
        vector[index] = ratio
            .as_float()
            .ok_or("ExtrudedDirection has invalid ratio")?;
    }
    result.direction_ratios = Some(vector);
    // Finite ratios whose length overflows (`(1.7E308,0.,1.7E308)`) are
    // rescaled first, as `ExtrusionParams::decode` does for the mesh, so the
    // two agree; a finite norm is kept bit for bit.
    let length = |v: [f64; 3]| v[0].hypot(v[1]).hypot(v[2]);
    let mut axis = vector;
    if length(axis) == f64::INFINITY {
        axis = crate::math::v3::unoverflowed(axis);
    }
    let norm = length(axis);
    if !norm.is_finite() || norm <= 0.0 {
        return Err("ExtrudedDirection is non-finite or zero".into());
    }
    let unit_axis = axis.map(|value| value / norm);
    // IFC ValidExtrusionDirection: the sweep must not be perpendicular to the
    // local Z axis of IfcSweptAreaSolid.Position.
    if unit_axis[2] == 0.0 {
        return Err("ExtrudedDirection is perpendicular to local Z".into());
    }
    result.axis_unit_vector = Some(unit_axis);

    let depth = solid.real_at(Solid::DEPTH).ok_or("missing Depth")?;
    if !depth.is_finite() || depth <= 0.0 {
        return Err("invalid Depth".into());
    }
    result.depth = Some(depth);
    Ok(())
}

#[cfg(test)]
#[path = "extrusion_tests.rs"]
mod tests;
