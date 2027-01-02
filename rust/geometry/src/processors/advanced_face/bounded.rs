// SPDX-License-Identifier: MPL-2.0

use super::analytic_plan::PlanarPlan;
use super::parametric::{rectangle_input, Basis, Patch, Range, Rectangle};
use super::plan::FaceGeometry;
use crate::math::tol::{FACE_MAX_LOOP_POINTS, SURFACE_BOUNDARY_JOIN_EPS};
use crate::math::v2::{point_in_polygon, point_segment_distance, polygon_area};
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
    let mut curves = vec![resolve(surface.attr(Slots::OUTER_BOUNDARY), decoder)?];
    for attribute in surface
        .attr(Slots::INNER_BOUNDARIES)
        .and_then(AttributeValue::as_list)
        .ok_or_else(|| Error::geometry("CurveBoundedPlane missing InnerBoundaries"))?
    {
        curves.push(resolve(Some(attribute), decoder)?);
    }
    let mut rings = plane_rings(&curves, decoder, quality)?.into_iter();
    let outer = rings.next().unwrap_or_default();
    let holes: Vec<_> = rings.collect();
    if holes.iter().any(|hole| leaves(hole, &outer)) {
        return Err(Error::geometry(
            "CurveBoundedPlane inner boundary lies outside its outer boundary",
        ));
    }
    // The plane's normal faces the sheet: the outer boundary runs
    // counter-clockwise in the plane's frame and each hole the other way.
    let place = |mut ring: Vec<[f64; 2]>, ccw: bool| {
        if (polygon_area(&ring) > 0.0) != ccw {
            ring.reverse();
        }
        ring.into_iter()
            .map(|[x, y]| frame.transform_point(&Point3::new(x, y, 0.0)))
            .collect()
    };
    Ok(PlanarPlan {
        outer: place(outer, true),
        hole_points: holes.into_iter().map(|hole| place(hole, false)).collect(),
        rtc,
        triangles: None,
    })
}

/// The boundaries in the plane's parameters, sampled under one point budget
/// shared by every ring. Past it all curves are sampled again one quality
/// coarser. Past it at the coarsest, every ring keeps one point in the same
/// stride, and at least three, so a dense authored boundary is thinned
/// rather than dropped.
fn plane_rings(
    curves: &[DecodedEntity],
    decoder: &mut EntityDecoder,
    mut quality: TessellationQuality,
) -> Result<Vec<Vec<[f64; 2]>>> {
    use TessellationQuality::*;
    let sampler = ProfileProcessor::new(IfcSchema::new());
    loop {
        let coarser = match quality {
            Highest => Some(High),
            High => Some(Medium),
            Medium => Some(Low),
            Low => Some(Lowest),
            Lowest => None,
        };
        let mut rings: Vec<Vec<[f64; 2]>> = Vec::with_capacity(curves.len());
        let mut total = 0_usize;
        for curve in curves {
            let mut points = sampler.get_curve_points(curve, decoder, quality)?;
            close_ring(&mut points)?;
            // Written so a NaN coordinate fails the test rather than passing it.
            if points.iter().any(|p| !(p.z.abs() <= SURFACE_BOUNDARY_JOIN_EPS)) {
                return Err(Error::geometry(
                    "CurveBoundedPlane boundary leaves the basis plane",
                ));
            }
            total += points.len();
            if total > FACE_MAX_LOOP_POINTS && coarser.is_some() {
                break;
            }
            rings.push(points.into_iter().map(|p| [p.x, p.y]).collect());
        }
        match coarser {
            Some(next) if total > FACE_MAX_LOOP_POINTS => quality = next,
            _ => return thin(rings, total),
        }
    }
}

fn thin(mut rings: Vec<Vec<[f64; 2]>>, total: usize) -> Result<Vec<Vec<[f64; 2]>>> {
    if total <= FACE_MAX_LOOP_POINTS {
        return Ok(rings);
    }
    let stride = total.div_ceil(FACE_MAX_LOOP_POINTS);
    for ring in &mut rings {
        let stride = stride.min(ring.len() / 3).max(1);
        *ring = ring.iter().copied().step_by(stride).collect();
    }
    if rings.iter().map(Vec::len).sum::<usize>() > FACE_MAX_LOOP_POINTS {
        return Err(Error::geometry(format!(
            "CurveBoundedPlane boundaries exceed {FACE_MAX_LOOP_POINTS} points"
        )));
    }
    Ok(rings)
}

fn edges(ring: &[[f64; 2]]) -> impl Iterator<Item = ([f64; 2], [f64; 2])> + '_ {
    ring.iter().copied().zip(ring.iter().copied().cycle().skip(1))
}

fn on_ring(p: [f64; 2], ring: &[[f64; 2]]) -> bool {
    edges(ring).any(|(a, b)| point_segment_distance(p, a, b) <= SURFACE_BOUNDARY_JOIN_EPS)
}

/// Where the segment `a-b` meets the boundary of `ring`, as parameters along it: its ends, each vertex of `ring`
/// within the join tolerance of it, and each crossing of an edge of `ring`, sorted. Between two consecutive ones the
/// segment keeps to one side of `ring`'s boundary.
fn meets(a: [f64; 2], b: [f64; 2], ring: &[[f64; 2]]) -> Vec<f64> {
    let cross = |p: [f64; 2], q: [f64; 2]| p[0] * q[1] - p[1] * q[0];
    let e = [b[0] - a[0], b[1] - a[1]];
    let length2 = e[0] * e[0] + e[1] * e[1];
    let mut at = vec![0.0, 1.0];
    for (c, d) in edges(ring) {
        let (f, g) = ([d[0] - c[0], d[1] - c[1]], [c[0] - a[0], c[1] - a[1]]);
        if length2 > 0.0 && point_segment_distance(c, a, b) <= SURFACE_BOUNDARY_JOIN_EPS {
            at.push(((g[0] * e[0] + g[1] * e[1]) / length2).clamp(0.0, 1.0));
        }
        let turn = cross(e, f);
        let (t, u) = (cross(g, f) / turn, cross(g, e) / turn);
        if turn != 0.0 && (0.0..=1.0).contains(&t) && (0.0..=1.0).contains(&u) {
            at.push(t);
        }
    }
    at.sort_by(f64::total_cmp);
    at.dedup();
    at
}

/// Whether a vertex of `ring`, or the middle of a stretch of one of its edges between two places it meets `other`'s
/// boundary ([`meets`]), is `off`. Each stretch lies wholly on one side of `other`, so this does not depend on how
/// either ring's edges are subdivided.
fn some_stretch(ring: &[[f64; 2]], other: &[[f64; 2]], off: impl Fn([f64; 2]) -> bool) -> bool {
    edges(ring).any(|(a, b)| {
        let along = |t: f64| [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
        off(a) || meets(a, b, other).windows(2).any(|w| off(along((w[0] + w[1]) / 2.0)))
    })
}

/// Whether `hole` leaves `outer`: some stretch of its edges lies outside `outer` by more than the join tolerance, or
/// some stretch of `outer`'s edges strictly inside it. Sampling only vertices and edge midpoints let a hole cross a
/// notch of a concave outer boundary wherever its edges met the notch's walls at vertices (#14048), as
/// `bounds::outer_clear_of` reads face regions (#9945).
fn leaves(hole: &[[f64; 2]], outer: &[[f64; 2]]) -> bool {
    some_stretch(hole, outer, |p| !point_in_polygon(p, outer) && !on_ring(p, outer))
        || some_stretch(outer, hole, |p| point_in_polygon(p, hole) && !on_ring(p, hole))
}

pub(super) fn close_ring(points: &mut Vec<Point3<f64>>) -> Result<()> {
    // Written so a NaN gap fails the test rather than passing it.
    if points.len() < 4 || !((points[0] - points[points.len() - 1]).norm() <= SURFACE_BOUNDARY_JOIN_EPS) {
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
