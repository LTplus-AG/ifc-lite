// SPDX-License-Identifier: MPL-2.0

use super::structural_face_plan::lower_bounded;
use crate::placement::Axis2Placement;
use crate::program::{constructor::Constructor, OwnedConstructor};
use crate::router::GeometryProcessor;
use crate::{Mesh, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType};

pub(crate) struct BoundedSurfaceProcessor;

impl BoundedSurfaceProcessor {
    pub(crate) fn precision_probe(
        item: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Option<(f64, f64, f64)> {
        let basis_id = match item.ifc_type {
            IfcType::IfcCurveBoundedPlane => item.ref_at(slot::IfcCurveBoundedPlane::BASIS_SURFACE),
            IfcType::IfcCurveBoundedSurface => {
                item.ref_at(slot::IfcCurveBoundedSurface::BASIS_SURFACE)
            }
            IfcType::IfcRectangularTrimmedSurface => {
                item.ref_at(slot::IfcRectangularTrimmedSurface::BASIS_SURFACE)
            }
            _ => None,
        }?;
        let mut basis = decoder.decode_by_id(basis_id).ok()?;
        // Implicit outer boundary on a rectangle. Limit this to the
        // same single level of wrapping supported by the processor.
        if item.ifc_type == IfcType::IfcCurveBoundedSurface
            && basis.ifc_type == IfcType::IfcRectangularTrimmedSurface
        {
            basis = decoder
                .decode_by_id(basis.ref_at(slot::IfcRectangularTrimmedSurface::BASIS_SURFACE)?)
                .ok()?;
        }
        let position = match &basis.ifc_type {
            IfcType::IfcBSplineSurfaceWithKnots | IfcType::IfcRationalBSplineSurfaceWithKnots => {
                let point = basis
                    .attr(slot::IfcBSplineSurface::CONTROL_POINTS_LIST)?
                    .as_list()?
                    .first()?
                    .as_list()?
                    .first()?
                    .as_entity_ref()?;
                return decoder.get_cartesian_point_fast(point);
            }
            // The generator's first point, placed: on the surface at zero
            // sweep, wherever the axis or the extrusion runs from there.
            // The point the trimmed-surface mesher evaluates at (0, 0), so any
            // generator it can mesh (line, circle, polyline) is probed; the
            // vertex sampler, then the surface placement, for anything else.
            IfcType::IfcSurfaceOfLinearExtrusion | IfcType::IfcSurfaceOfRevolution => {
                if let Some(point) = super::advanced_face::swept_surface_probe(&basis, decoder)
                    .or_else(|| super::SurfaceOfLinearExtrusionProcessor::first_vertex(&basis, decoder))
                {
                    return Some(point);
                }
                basis.ref_at(slot::IfcSweptSurface::POSITION)
            }
            kind if kind.is_subtype_of(IfcType::IfcElementarySurface)
                || kind.as_str().eq_ignore_ascii_case("IFCCONICALSURFACE") =>
            {
                basis.ref_at(slot::IfcElementarySurface::POSITION)
            }
            _ => None,
        }?;
        let [x, y, z] = Axis2Placement::read_id(position, decoder).ok()?.location;
        Some((x, y, z))
    }
}

impl GeometryProcessor for BoundedSurfaceProcessor {
    fn lower_owned(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
        rtc: Option<(f64, f64, f64)>,
    ) -> Option<Result<OwnedConstructor>> {
        Some(
            lower_bounded(entity, decoder, quality, rtc)
                .map(|plan| OwnedConstructor::new(Constructor::FaceSurface(plan))),
        )
    }

    fn process(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        quality: TessellationQuality,
    ) -> Result<Mesh> {
        lower_bounded(entity, decoder, quality, None)?.evaluate()
    }

    fn process_in_rtc_frame(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        quality: TessellationQuality,
        rtc: (f64, f64, f64),
    ) -> Option<Result<Mesh>> {
        Some(lower_bounded(entity, decoder, quality, Some(rtc)).and_then(|plan| plan.evaluate()))
    }

    fn supported_types(&self) -> Vec<IfcType> {
        vec![
            IfcType::IfcCurveBoundedPlane,
            IfcType::IfcRectangularTrimmedSurface,
            IfcType::IfcCurveBoundedSurface,
        ]
    }
}
