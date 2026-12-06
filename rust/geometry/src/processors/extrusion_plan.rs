// SPDX-License-Identifier: MPL-2.0
//! Owned production extrusion construction, independent of an IFC decoder.
//!
//! Profiles retain the regions admitted by the existing profile processor.
//! Circular/curved boundaries may already be sampled at the selected quality;
//! this plan does not claim an analytic retained surface representation.

use crate::{
    extrusion::{apply_transform, extrude_regions},
    profile::Profile2D,
    profiles::ProfileProcessor,
    Error, Mesh, Result, TessellationQuality, Vector3,
};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use nalgebra::Matrix4;

/// Raw file-unit regions and production-decoded parameters, before unit scale,
/// object/mapping placement or RTC publication. Source IDs retain attribution.
/// Empty profiles short-circuit before direction/depth/Position admission.
#[derive(Debug, Clone)]
pub(crate) enum ExtrusionPlan {
    Empty {
        // Retained for shared-DAG attribution; the mesh builder needs neither ID.
        #[allow(dead_code)]
        source_id: u32,
        #[allow(dead_code)]
        profile_id: u32,
    },
    Regions {
        // Retained for shared-DAG attribution; the mesh builder needs neither ID.
        #[allow(dead_code)]
        source_id: u32,
        #[allow(dead_code)]
        profile_id: u32,
        regions: Vec<Profile2D>,
        direction: Vector3<f64>,
        depth: f64,
        position: Option<Matrix4<f64>>,
        #[cfg(feature = "class_timings")]
        profile_kind: crate::class_timings::ProfileKind,
        #[cfg(feature = "gpu_parametric_capture")]
        parametric_spec: Option<crate::gpu_parametric::ParametricProfileSpec>,
        #[cfg(feature = "gpu_parametric_capture")]
        profile_type_name: String,
    },
}

pub(super) fn lower(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    profile_processor: &ProfileProcessor,
) -> Result<ExtrusionPlan> {
    let profile_attr = entity
        .attr(slot::IfcExtrudedAreaSolid::SWEPT_AREA)
        .ok_or_else(|| Error::geometry("ExtrudedAreaSolid missing SweptArea".to_string()))?;
    let profile = decoder
        .resolve_ref(profile_attr)?
        .ok_or_else(|| Error::geometry("Failed to resolve SweptArea".to_string()))?;
    // Preserve the original admission order and one per-solid profile budget.
    profile_processor.arm_solid_budget();
    #[cfg(feature = "class_timings")]
    let t_prof = std::time::Instant::now();
    let mut regions = profile_processor.process_regions(&profile, decoder, quality)?;
    #[cfg(feature = "class_timings")]
    let prof_ns = t_prof.elapsed().as_nanos() as u64;
    regions.retain(|region| !region.outer.is_empty());
    if regions.is_empty() {
        return Ok(ExtrusionPlan::Empty {
            source_id: entity.id,
            profile_id: profile.id,
        });
    }
    #[cfg(feature = "class_timings")]
    let t_params = std::time::Instant::now();
    let super::super::extrusion_params::ExtrusionParams {
        direction,
        depth,
        position,
    } = super::super::extrusion_params::ExtrusionParams::decode(
        entity,
        decoder,
        "ExtrudedAreaSolid",
    )?;
    #[cfg(feature = "class_timings")]
    let profile_kind = {
        let pk = crate::class_timings::ProfileKind::from_ifc_type(&profile.ifc_type);
        crate::class_timings::record_profile_lower(pk, prof_ns, t_params.elapsed().as_nanos() as u64);
        pk
    };
    #[cfg(feature = "gpu_parametric_capture")]
    let parametric_spec = crate::gpu_parametric::extract_parametric_spec(&profile, decoder, quality);
    #[cfg(feature = "gpu_parametric_capture")]
    let profile_type_name = profile.ifc_type.as_str().to_string();
    Ok(ExtrusionPlan::Regions {
        source_id: entity.id,
        profile_id: profile.id,
        regions,
        direction,
        depth,
        position,
        #[cfg(feature = "class_timings")]
        profile_kind,
        #[cfg(feature = "gpu_parametric_capture")]
        parametric_spec,
        #[cfg(feature = "gpu_parametric_capture")]
        profile_type_name,
    })
}

impl ExtrusionPlan {
    /// Replay through the existing mesh builder with identical transform order.
    /// No IFC bytes, decoder, profile processor or live router is required.
    pub(crate) fn evaluate(&self) -> Result<Mesh> {
        match self {
            Self::Empty { .. } => Ok(Mesh::new()),
            Self::Regions {
                regions,
                direction,
                depth,
                position,
                #[cfg(feature = "class_timings")]
                profile_kind,
                ..
            } => {
                #[cfg(feature = "class_timings")]
                let t_eval = std::time::Instant::now();
                let transform = super::extrusion_local_transform(direction, *depth);
                let mut mesh = extrude_regions(regions, *depth, transform)?;
                if let Some(position) = position {
                    apply_transform(&mut mesh, position);
                }
                #[cfg(feature = "class_timings")]
                crate::class_timings::record_profile_eval(
                    *profile_kind,
                    t_eval.elapsed().as_nanos() as u64,
                    (mesh.positions.len() / 3) as u64,
                    (mesh.indices.len() / 3) as u64,
                );
                Ok(mesh)
            }
        }
    }
}

#[cfg(test)]
#[path = "extrusion_plan_tests.rs"]
mod tests;
