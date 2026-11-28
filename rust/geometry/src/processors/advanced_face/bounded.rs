// SPDX-License-Identifier: MPL-2.0

use super::analytic_plan::PlanarPlan;
use super::parametric::{rectangle_input, Basis, Patch, Range, Rectangle};
use super::plan::FaceGeometry;
use crate::math::tol::SURFACE_BOUNDARY_JOIN_EPS;
use crate::placement::Axis2Placement;
use crate::profiles::ProfileProcessor;
use crate::{Error, Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use nalgebra::Matrix4;

pub(super) fn resolve(
    value: Option<&AttributeValue>,
    decoder: &mut EntityDecoder,
) -> Result<DecodedEntity> {
    let id = value
        .and_then(AttributeValue::as_entity_ref)
        .ok_or_else(|| Error::geometry("Missing bounded surface reference"))?;
    Ok(decoder.decode_by_id(id)?)
}

pub(in crate::processors) fn plane_basis(
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<Option<DecodedEntity>> {
    let basis = surface
        .get(slot::IfcCurveBoundedPlane::BASIS_SURFACE.index())
        .map(|attribute| decoder.resolve_ref(attribute))
        .transpose()?
        .flatten();
    Ok(basis.filter(|basis| basis.ifc_type == IfcType::IfcPlane))
}

pub(super) fn placement(
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<Matrix4<f64>> {
    // Elementary surfaces inherit Position in slot zero, including the
    // legacy cone entity, which has no generated IFC4 slot.
    let position = resolve(surface.attr(slot::IfcElementarySurface::POSITION), decoder)?;
    Ok(Axis2Placement::read_3d(&position, decoder)?.matrix())
}

pub(super) fn lower_item_geometry(
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<FaceGeometry> {
    match surface.ifc_type {
        IfcType::IfcCurveBoundedPlane => {
            lower_plane(surface, decoder, quality, rtc).map(FaceGeometry::Planar)
        }
        IfcType::IfcRectangularTrimmedSurface => {
            super::parametric::lower_rectangle(surface, decoder, quality, rtc)
        }
        IfcType::IfcCurveBoundedSurface => {
            super::pcurve_bounds::lower(surface, decoder, quality, rtc)
                .map(|patch| FaceGeometry::Patch(Box::new(Patch::Bounded(patch))))
        }
        _ => Err(Error::geometry("Unsupported bounded surface")),
    }
}

fn lower_plane(
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<PlanarPlan> {
    use slot::IfcCurveBoundedPlane as Slots;
    let basis = plane_basis(surface, decoder)?
        .ok_or_else(|| Error::geometry("CurveBoundedPlane requires an IfcPlane basis"))?;
    let frame = placement(&basis, decoder)?;
    let sampler = ProfileProcessor::new(IfcSchema::new());
    let mut ring = |attr| -> Result<Vec<_>> {
        let curve = resolve(attr, decoder)?;
        let mut points = sampler.get_curve_points(&curve, decoder, quality)?;
        close_ring(&mut points)?;
        Ok(points
            .into_iter()
            .map(|p| frame.transform_point(&Point3::new(p.x, p.y, 0.0)))
            .collect())
    };
    let outer = ring(surface.attr(Slots::OUTER_BOUNDARY))?;
    let hole_points = surface
        .attr(Slots::INNER_BOUNDARIES)
        .and_then(AttributeValue::as_list)
        .ok_or_else(|| Error::geometry("CurveBoundedPlane missing InnerBoundaries"))?
        .iter()
        .map(|attribute| ring(Some(attribute)))
        .collect::<Result<_>>()?;
    Ok(PlanarPlan {
        outer,
        hole_points,
        rtc,
    })
}

pub(super) fn close_ring(points: &mut Vec<Point3<f64>>) -> Result<()> {
    if points.len() < 4 || (points[0] - points[points.len() - 1]).norm() > SURFACE_BOUNDARY_JOIN_EPS
    {
        return Err(Error::geometry("Bounded surface requires a closed curve"));
    }
    points.pop();
    Ok(())
}

pub(in crate::processors) fn is_bounded_surface(kind: &IfcType) -> bool {
    matches!(
        kind,
        IfcType::IfcCurveBoundedPlane
            | IfcType::IfcCurveBoundedSurface
            | IfcType::IfcRectangularTrimmedSurface
    )
}

/// The surface a face on a bounded surface lies on. The face's own loops
/// supply its extent, so only a rectangular trim's parameter ranges and
/// senses are kept, to place the loops and orient the face.
pub(super) struct FaceBasis {
    pub(super) surface: DecodedEntity,
    trim: Option<([Range; 2], [bool; 2])>,
}

impl FaceBasis {
    /// Whether the bounded surface's normal opposes the basis normal: a
    /// rectangular trim that runs against exactly one basis parameter.
    pub(super) fn flipped(&self) -> bool {
        self.trim.is_some_and(|(_, [u, v])| u != v)
    }
}

/// `None` for a curve-bounded plane whose basis is not a plane, or a basis
/// that is itself still bounded.
pub(super) fn face_basis(
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<Option<FaceBasis>> {
    let surface = match surface.ifc_type {
        IfcType::IfcCurveBoundedPlane => {
            return Ok(plane_basis(surface, decoder)?.map(|surface| FaceBasis { surface, trim: None }));
        }
        IfcType::IfcCurveBoundedSurface => resolve(
            surface.attr(slot::IfcCurveBoundedSurface::BASIS_SURFACE),
            decoder,
        )?,
        _ => surface.clone(),
    };
    let basis = if surface.ifc_type == IfcType::IfcRectangularTrimmedSurface {
        let (surface, uv, senses) = rectangle_input(&surface, decoder)?;
        FaceBasis { surface, trim: Some((uv, senses)) }
    } else {
        FaceBasis { surface, trim: None }
    };
    Ok((!is_bounded_surface(&basis.surface.ifc_type)).then_some(basis))
}

/// A face on a cylindrical, spherical, toroidal or conical basis: its loops
/// are projected into the basis parameters and the sheet between them is
/// sampled on the surface. `None` for any other basis, which meshes as a face
/// directly on that surface does.
pub(super) fn lower_elementary_face(
    face: &DecodedEntity,
    basis: &FaceBasis,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<Option<FaceGeometry>> {
    let kind = &basis.surface.ifc_type;
    let elementary = matches!(
        kind,
        IfcType::IfcCylindricalSurface | IfcType::IfcSphericalSurface | IfcType::IfcToroidalSurface
    ) || kind.as_str().eq_ignore_ascii_case("IFCCONICALSURFACE");
    if !elementary {
        return Ok(None);
    }
    let (parametric, uv) = match basis.trim {
        Some((uv, senses)) => {
            let rectangle = Rectangle::lower(&basis.surface, uv, senses, decoder, quality, rtc)?;
            (rectangle.basis, Some(rectangle.uv))
        }
        None => (Basis::lower(&basis.surface, decoder)?, None),
    };
    let patch = super::pcurve_bounds::lower_topological(face, parametric, uv, decoder, quality, rtc)?;
    Ok(Some(patch.map_or(FaceGeometry::Empty, |patch| {
        FaceGeometry::Patch(Box::new(Patch::Bounded(patch)))
    })))
}
