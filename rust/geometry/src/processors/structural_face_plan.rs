// SPDX-License-Identifier: MPL-2.0
//! Standalone planar surface topology before triangle construction.
use super::advanced_face::{bounded::{is_bounded_surface, plane_basis}, lower_bounded_item, lower_face, lower_planar_regions, FacePlan};
use crate::{Error, Mesh, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

#[derive(Debug, Clone)]
pub(crate) struct StructuralFacePlan {
    /// One plan for an ordinary face; one per region for a member face.
    faces: smallvec::SmallVec<[FacePlan; 1]>,
    rtc_applied: bool,
    /// A surface member's `Thickness` in file units: each face becomes a slab.
    thickness: Option<f64>,
}

fn face_surface(entity: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<DecodedEntity> {
    let surface_attribute = entity
        .get(slot::IfcFaceSurface::FACE_SURFACE.index())
        .ok_or_else(|| Error::geometry("FaceSurface missing FaceSurface"))?;
    decoder
        .resolve_ref(surface_attribute)?
        .ok_or_else(|| Error::geometry("Failed to resolve FaceSurface"))
}

fn empty() -> StructuralFacePlan {
    StructuralFacePlan { faces: smallvec::SmallVec::new(), rtc_applied: false, thickness: None }
}

/// Standalone faces on a plane or bounded parametric surface.
pub(crate) fn lower(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
) -> Result<StructuralFacePlan> {
    let surface = face_surface(entity, decoder)?;
    let bounded = is_bounded_surface(&surface.ifc_type)
        && (surface.ifc_type != IfcType::IfcCurveBoundedPlane
            || surface.attr(slot::IfcCurveBoundedPlane::OUTER_BOUNDARY).and_then(|value| value.as_entity_ref()).is_some());
    if surface.ifc_type != IfcType::IfcPlane && !bounded {
        return Ok(empty());
    }
    // Loop winding already expresses the planar face normal, including when
    // SameSense is false. The generic face plan retains that production rule.
    Ok(StructuralFacePlan {
        faces: smallvec::smallvec![lower_face(entity, decoder, quality, rtc_file_units)?],
        rtc_applied: rtc_file_units.is_some(),
        thickness: None,
    })
}

/// A face in a structural member's topology (#9668). Beyond [`lower`], it
/// admits what analysis exporters write: a bare `IfcFace` (GeometryGym), a
/// face surface on an `IfcCurveBoundedPlane` over a plane, and several
/// `IfcFaceOuterBound`s as separate regions (AxisVM). Only the product walk
/// reaches it, for a structural member; every other product keeps [`lower`].
/// With a `thickness` each face becomes a slab of it, centred on the face.
pub(crate) fn lower_member_face(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
    thickness: Option<f64>,
) -> Result<StructuralFacePlan> {
    if entity.ifc_type != IfcType::IfcFace {
        let surface = face_surface(entity, decoder)?;
        let planar = match surface.ifc_type {
            IfcType::IfcPlane => true,
            IfcType::IfcCurveBoundedPlane => plane_basis(&surface, decoder)?.is_some(),
            _ => false,
        };
        if !planar {
            return Ok(empty());
        }
    }
    Ok(StructuralFacePlan {
        faces: lower_planar_regions(entity, decoder, quality, rtc_file_units)?.into(),
        rtc_applied: rtc_file_units.is_some(),
        thickness,
    })
}

pub(super) fn lower_bounded(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc_file_units: Option<(f64, f64, f64)>,
) -> Result<StructuralFacePlan> {
    Ok(StructuralFacePlan {
        faces: smallvec::smallvec![lower_bounded_item(
            entity, decoder, quality, rtc_file_units.unwrap_or_default()
        )?],
        rtc_applied: rtc_file_units.is_some(),
        thickness: None,
    })
}

impl StructuralFacePlan {
    pub(crate) fn evaluate(self) -> Result<Mesh> {
        let mut mesh = Mesh::new();
        for face in self.faces {
            if let Some(thickness) = self.thickness {
                mesh.merge(&face.evaluate_slab(thickness)?);
                continue;
            }
            let (positions, indices) = face.evaluate()?;
            let base = (mesh.positions.len() / 3) as u32;
            mesh.positions.extend(positions);
            mesh.indices.extend(indices.into_iter().map(|i| i + base));
        }
        mesh.rtc_applied = self.rtc_applied;
        Ok(mesh)
    }
}

#[cfg(test)]
#[path = "structural_face_plan_tests.rs"]
mod tests;
