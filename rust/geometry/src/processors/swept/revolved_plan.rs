// SPDX-License-Identifier: MPL-2.0
//! Owned production revolution of admitted sampled profile regions.
//! Lengths remain in file units; the source plane-angle unit is resolved to
//! radians during lowering. No product/mapping placement or unit scaling is
//! applied here; an RTC frame and the anchor of a profile drawn far out are
//! folded into the Position transform in f64. An empty profile keeps the original axis-data short circuit.

use super::Revolution;
use crate::placement::{Axis1Placement, Axis2Placement};
use crate::processors::swept_frame::{anchor_far_profile, rebase_position};
use crate::processors::tessellated::PolygonalFaceSetProcessor;
use crate::{
    extrusion::apply_transform, profile::Profile2D, profiles::ProfileProcessor, scale_segments,
    Error, Mesh, Point3, Result, TessellationQuality, Vector3,
};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use nalgebra::Matrix4;

#[derive(Debug, Clone)]
pub(crate) enum RevolvedPlan {
    Empty,
    Regions {
        regions: Vec<Profile2D>,
        position_transform: Matrix4<f64>,
        sweep: Revolution,
        /// `position_transform` holds the RTC offset (`Mesh::rtc_applied`).
        rtc_applied: bool,
    },
}

pub(super) fn lower(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
    profile_processor: &ProfileProcessor,
) -> Result<RevolvedPlan> {
    let profile_attr = entity
        .get(slot::IfcRevolvedAreaSolid::SWEPT_AREA.index())
        .ok_or_else(|| Error::geometry("RevolvedAreaSolid missing SweptArea".to_string()))?;
    let profile = decoder
        .resolve_ref(profile_attr)?
        .ok_or_else(|| Error::geometry("Failed to resolve SweptArea".to_string()))?;

    // Position transform: maps Position-local coords -> object coords.
    // Optional in some files; default to identity.
    let position_transform =
        if let Some(pos_attr) = entity.get(slot::IfcRevolvedAreaSolid::POSITION.index()) {
            if !pos_attr.is_null() {
                if let Some(pos_entity) = decoder.resolve_ref(pos_attr)? {
                    Axis2Placement::read_3d(&pos_entity, decoder)?.matrix()
                } else {
                    Matrix4::identity()
                }
            } else {
                Matrix4::identity()
            }
        } else {
            Matrix4::identity()
        };

    let axis_attr = entity
        .get(slot::IfcRevolvedAreaSolid::AXIS.index())
        .ok_or_else(|| Error::geometry("RevolvedAreaSolid missing Axis".to_string()))?;
    let axis_placement = decoder
        .resolve_ref(axis_attr)?
        .ok_or_else(|| Error::geometry("Failed to resolve Axis".to_string()))?;

    let authored_angle = entity
        .get_float(slot::IfcRevolvedAreaSolid::ANGLE.index())
        .ok_or_else(|| Error::geometry("RevolvedAreaSolid missing Angle".to_string()))?;
    let radians_per_unit = decoder.plane_angle_to_radians();
    let angle = authored_angle * radians_per_unit;

    // One solid per disjoint admitted profile area.
    profile_processor.arm_solid_budget();
    let mut regions = profile_processor.process_regions(&profile, decoder, quality)?;
    regions.retain(|region| region.outer.len() >= 3);
    if regions.is_empty() {
        return Ok(RevolvedPlan::Empty);
    }

    // IfcAxis1Placement: 0=Location (IfcCartesianPoint), 1=Axis (IfcDirection,
    // optional). The IFC derived default for a missing Axis is +Z, which
    // the rule `AxisDirectionInXY` rules out for a revolved solid, so a
    // missing Axis is refused instead of revolving about an invented +Y
    // (D25). A missing y ratio is no longer 1.0 either: the direction is
    // read under the leaf rule.
    // Each WR refusal of readable input is counted on the solid, like an
    // unreadable leaf (D3, D29). `AxisStartInXY` is deliberately not
    // enforced: it rules out no default or promoted value, so a Location
    // off the profile plane revolves as authored, as on base (D25).
    let refused = |decoder: &EntityDecoder, why: &str| {
        let _counted = decoder.refuse_malformed(entity.id);
        Error::geometry(format!("RevolvedAreaSolid Axis {why}"))
    };
    let axis1 = Axis1Placement::read(&axis_placement, decoder)?;
    let mut axis_location = Point3::from(axis1.location);
    // The XY test runs on a normalisable vector: ratios whose squared length
    // overflows are rescaled first, so `(1e308, 0, 1e308)` is refused as off
    // the plane instead of normalising to a zero axis that passes it. Every
    // finite length reads as before, bit for bit.
    let raw_axis = Vector3::from(crate::math::v3::unoverflowed(
        axis1.axis.ok_or_else(|| refused(decoder, "has no Direction (AxisDirectionInXY)"))?,
    ));
    let axis_direction = raw_axis
        .try_normalize(1e-12)
        .ok_or_else(|| refused(decoder, "Direction has zero length"))?;
    if axis_direction.z.abs() > 1e-9 {
        return Err(refused(decoder, "Direction does not lie in the XY plane (AxisDirectionInXY)"));
    }

    let full_circle = is_full_turn(authored_angle, radians_per_unit);
    // 24 segments for a full revolve at Medium; ~12 per 180° (min 8) for a
    // partial arc. Both scaled by quality; the high upper bound preserves
    // the original uncapped partial-arc count at Medium.
    let segments = if full_circle {
        scale_segments(24, 8, 96, quality)
    } else {
        let base = (angle.abs() / std::f64::consts::PI * 12.0).ceil() as usize;
        scale_segments(base, 8, 4096, quality)
    };

    // Every ring point is placed once per step: refuse a revolution of
    // rings base did not sweep (areas, holes) above the output cap,
    // before building it.
    let ring_count = if full_circle { segments } else { segments + 1 };
    let placed = regions
        .iter()
        .map(crate::profiles::region_points)
        .sum::<usize>()
        * ring_count;
    crate::profiles::check_sweep_vertices(
        placed,
        crate::profiles::sweeps_new_rings(&regions),
        entity.id,
    )?;

    // Profile and axis move together: the sweep only sees their offset.
    let anchor = anchor_far_profile(&mut regions, decoder);
    if let Some(anchor) = anchor {
        axis_location -= Vector3::new(anchor.x, anchor.y, 0.0);
    }
    Ok(RevolvedPlan::Regions {
        regions,
        position_transform: rebase_position(Some(position_transform), anchor, rtc_file_units)
            .unwrap_or(position_transform),
        rtc_applied: rtc_file_units.is_some(),
        sweep: Revolution {
            axis_location,
            axis_direction,
            angle,
            full_circle,
            segments,
        },
    })
}

/// A rounded degree factor can turn 360° into 6.282 radians. Decide closure
/// in the authored unit so 360° wraps while 359° keeps both caps (#15566).
/// Partial sweeps still use the file's exact factor for their last station.
fn is_full_turn(authored_angle: f64, radians_per_unit: f64) -> bool {
    use crate::math::tol;
    use std::f64::consts::{PI, TAU};

    let matches_scale =
        |scale: f64| (radians_per_unit - scale).abs() <= scale * tol::PLANE_ANGLE_SCALE_REL;
    let turn = if matches_scale(PI / 180.0) {
        360.0
    } else if matches_scale(PI / 200.0) {
        400.0
    } else {
        TAU / radians_per_unit
    };
    authored_angle.abs() >= turn * (1.0 - tol::FULL_TURN_REL)
}

impl RevolvedPlan {
    pub(crate) fn gpu_fields(
        self,
    ) -> Option<(Vec<Profile2D>, Matrix4<f64>, Point3<f64>, Vector3<f64>, f64, bool, usize)> {
        match self {
            Self::Empty => None,
            Self::Regions {
                regions,
                position_transform,
                sweep,
                ..
            } => Some((
                regions,
                position_transform,
                sweep.axis_location,
                sweep.axis_direction,
                sweep.angle,
                sweep.full_circle,
                sweep.segments,
            )),
        }
    }

    pub(crate) fn evaluate(&self) -> Result<Mesh> {
        let Self::Regions {
            regions,
            position_transform,
            sweep,
            rtc_applied,
        } = self
        else {
            return Ok(Mesh::new());
        };
        let mut positions = Vec::new();
        let mut indices = Vec::new();
        for region in regions {
            sweep.emit_region(region, &mut positions, &mut indices)?;
        }

        let mut mesh = Mesh {
            positions,
            normals: Vec::new(),
            indices,
            rtc_applied: *rtc_applied,
            welded_in_object_frame: false,
            plane_tags: None,
            restored_needles: Vec::new(),
            origin: [0.0; 3],
            instance_meta: None,
            local_bounds: None,
            local_to_world: None,
        };

        // Apply Position to lift Position-local coords into object coords.
        apply_transform(&mut mesh, position_transform);

        // Profile-boundary creases (e.g. flange-to-web on an I-beam) are
        // all sharp 90° edges, but the swept mesh shares vertices between
        // adjacent side quads — so per-vertex normal averaging smooths the
        // shading across every crease and the cross-section reads as a
        // smooth blob. Flat-shade the whole revolved solid (each triangle
        // gets its own three vertices with the face normal) so the
        // shading matches the actual geometry.
        let flat =
            PolygonalFaceSetProcessor::build_flat_shaded_mesh(&mesh.positions, &mesh.indices);
        mesh.positions = flat.positions;
        mesh.normals = flat.normals;
        mesh.indices = flat.indices;

        Ok(mesh)
    }
}

#[cfg(test)]
#[path = "revolved_plan_tests.rs"]
mod tests;
