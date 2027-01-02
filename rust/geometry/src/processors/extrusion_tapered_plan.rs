// SPDX-License-Identifier: MPL-2.0
//! Owned production tapered extrusion over admitted sampled profile regions.
//! Start/end correspondence and uniform-extrusion substitution retain current
//! production admission. Lengths and Position remain in IFC file units, with an
//! RTC frame folded into Position.

use crate::{
    extrusion::{apply_transform, extrude_profile_lofted, extrude_regions},
    processors::{
        extrusion::extrusion_local_transform,
        extrusion_frame::{center_returned_profiles, compose_extrusion_transform},
        swept_frame::rebase_position,
    },
    profile::Profile2D,
    profiles::{is_walk_refusal, ProfileProcessor},
    Error, Mesh, Result, TessellationQuality, Vector3,
};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use nalgebra::Matrix4;

#[derive(Debug, Clone)]
pub(crate) enum TaperedExtrusionPlan {
    Empty,
    Regions {
        start_regions: Vec<Profile2D>,
        end_regions: Option<Vec<Profile2D>>,
        direction: Vector3<f64>,
        depth: f64,
        position: Option<Matrix4<f64>>,
        /// `position` holds the RTC offset (`Mesh::rtc_applied`).
        rtc_applied: bool,
        recentered: bool,
    },
}

pub(super) fn lower(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
    profile_processor: &ProfileProcessor,
) -> Result<TaperedExtrusionPlan> {
    let start_attr = entity
        .get(slot::IfcExtrudedAreaSolidTapered::SWEPT_AREA.index())
        .ok_or_else(|| Error::geometry("ExtrudedAreaSolidTapered missing SweptArea".to_string()))?;
    let start_entity = decoder
        .resolve_ref(start_attr)?
        .ok_or_else(|| Error::geometry("Failed to resolve SweptArea".to_string()))?;
    // Start and end draw on one composite budget, armed once per solid.
    profile_processor.arm_solid_budget();
    let mut start_regions = profile_processor.process_regions(&start_entity, decoder, quality)?;
    start_regions.retain(|region| !region.outer.is_empty());
    if start_regions.is_empty() {
        return Ok(TaperedExtrusionPlan::Empty);
    }

    let crate::processors::extrusion_params::ExtrusionParams {
        direction,
        depth,
        position,
    } = crate::processors::extrusion_params::ExtrusionParams::decode(
        entity,
        decoder,
        "ExtrudedAreaSolidTapered",
    )?;
    // Resolve EndSweptArea (attr 4). If missing, unresolvable, its
    // profile fails to process, or its regions do not pair one-to-one
    // with the start's, fall back to a uniform extrusion so the element
    // still renders rather than dropping geometry entirely. A refusal of the
    // profile walk itself (the solid's composite budget, the nesting cap, a
    // program stop) is not an unreadable profile: it refuses the solid.
    let mut end_regions_opt =
        match entity.get(slot::IfcExtrudedAreaSolidTapered::END_SWEPT_AREA.index()) {
            Some(attr) if !attr.is_null() => match decoder.resolve_ref(attr)? {
                Some(end_entity) => {
                    match profile_processor.process_regions(&end_entity, decoder, quality) {
                        Ok(mut end) => {
                            end.retain(|region| !region.outer.is_empty());
                            (end.len() == start_regions.len()).then_some(end)
                        }
                        Err(error) if is_walk_refusal(&error) => return Err(error),
                        Err(_) => None,
                    }
                }
                None => None,
            },
            _ => None,
        };

    let mut position = rebase_position(position, None, rtc_file_units);
    let recentered = position.as_mut().is_some_and(|frame| {
        let ends = end_regions_opt.as_deref_mut().unwrap_or_default();
        center_returned_profiles(&mut start_regions, ends, frame)
    });
    Ok(TaperedExtrusionPlan::Regions {
        start_regions,
        end_regions: end_regions_opt,
        direction,
        depth,
        position,
        rtc_applied: rtc_file_units.is_some(),
        recentered,
    })
}

impl TaperedExtrusionPlan {
    pub(crate) fn evaluate(&self) -> Result<Mesh> {
        let Self::Regions {
            start_regions,
            end_regions,
            direction,
            depth,
            position,
            rtc_applied,
            recentered,
        } = self
        else {
            return Ok(Mesh::new());
        };
        // The uniform extrusion's local transform: +Z needs none, the other
        // directions get a positive-determinant map, so the mesher's outward
        // winding survives it. A downward one (Z-aligned or oblique) sweeps
        // the solid back from its far end to the profile plane, so the loft
        // runs from the END profile there back to the START profile at the
        // plane: the frustum keeps `SweptArea` at Z = 0 and `EndSweptArea`
        // at the far end, the right way up.
        let transform = extrusion_local_transform(direction, *depth);
        let downward = direction.z < 0.0;
        let (extrude_transform, apply_position) =
            compose_extrusion_transform(*recentered, position.as_ref(), transform);

        let mut mesh = match end_regions {
            Some(end_regions) => {
                let mut mesh = Mesh::new();
                for (start, end) in start_regions.iter().zip(end_regions) {
                    // The loft's Z = 0 profile, then its Z = depth one.
                    let (swept_from, swept_to) = if downward { (end, start) } else { (start, end) };
                    mesh.merge(&extrude_profile_lofted(
                        swept_from,
                        swept_to,
                        *depth,
                        extrude_transform,
                    )?);
                }
                mesh
            }
            None => extrude_regions(start_regions, *depth, extrude_transform)?,
        };

        if let Some(pos) = position.as_ref().filter(|_| apply_position) {
            apply_transform(&mut mesh, pos);
        }
        mesh.rtc_applied = *rtc_applied;

        Ok(mesh)
    }
}

#[cfg(test)]
#[path = "extrusion_tapered_plan_tests.rs"]
mod tests;
