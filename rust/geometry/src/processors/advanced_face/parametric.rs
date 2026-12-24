// SPDX-License-Identifier: MPL-2.0

use super::bounded::{placement, resolve};
use super::plan::FaceGeometry;
use super::swept_basis::SweptBasis;
use crate::math::tol::SURFACE_ANGLE_LIMIT_EPS;
use crate::{scale_segments, Error, Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Matrix4, Vector3};
use std::f64::consts::{FRAC_PI_2, TAU};

#[derive(Debug, Clone)]
pub(super) enum Elementary {
    Plane,
    Cylinder(f64),
    Sphere(f64),
    Torus(f64, f64),
    Cone(f64, f64),
}

impl Elementary {
    pub(super) fn point(&self, u: f64, v: f64) -> Point3<f64> {
        let (radius, z) = match *self {
            Self::Plane => return Point3::new(u, v, 0.0),
            Self::Cylinder(r) => (r, v),
            Self::Sphere(r) => (r * v.cos(), r * v.sin()),
            Self::Torus(major, minor) => (major + minor * v.cos(), minor * v.sin()),
            Self::Cone(r, a) => (r + v * a.sin(), v * a.cos()),
        };
        Point3::new(radius * u.cos(), radius * u.sin(), z)
    }

    /// The parameters of the point of the surface nearest to `p`, which is in
    /// the surface's own frame.
    pub(super) fn project(&self, p: Vector3<f64>) -> [f64; 2] {
        let radius = p.x.hypot(p.y);
        let v = match *self {
            Self::Plane => return [p.x, p.y],
            Self::Cylinder(_) => p.z,
            Self::Sphere(_) => p.z.atan2(radius),
            Self::Torus(major, _) => p.z.atan2(radius - major),
            Self::Cone(_, angle) => p.z / angle.cos(),
        };
        [p.y.atan2(p.x), v]
    }
}

#[derive(Debug, Clone)]
pub(super) enum Basis {
    Elementary(Elementary, Matrix4<f64>),
    Swept(Box<SweptBasis>),
}

impl Basis {
    pub(super) fn lower(surface: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Self> {
        let kind = match &surface.ifc_type {
            IfcType::IfcPlane => Elementary::Plane,
            IfcType::IfcCylindricalSurface => Elementary::Cylinder(positive(surface, 1)?),
            IfcType::IfcSphericalSurface => Elementary::Sphere(positive(surface, 1)?),
            IfcType::IfcToroidalSurface => {
                Elementary::Torus(positive(surface, 1)?, positive(surface, 2)?)
            }
            IfcType::IfcSurfaceOfLinearExtrusion | IfcType::IfcSurfaceOfRevolution => {
                return Ok(Self::Swept(Box::new(SweptBasis::lower(surface, decoder)?)));
            }
            kind if kind.as_str().eq_ignore_ascii_case("IFCCONICALSURFACE") => {
                let angle = positive(surface, 2)? * decoder.plane_angle_to_radians();
                if angle >= FRAC_PI_2 {
                    return Err(Error::geometry(
                        "Conical surface semi-angle must be below a right angle",
                    ));
                }
                Elementary::Cone(positive(surface, 1)?, angle)
            }
            _ => {
                return Err(Error::geometry(format!(
                    "Unsupported trim basis {}",
                    surface.ifc_type
                )))
            }
        };
        Ok(Self::Elementary(kind, placement(surface, decoder)?))
    }

    pub(super) fn angular_axes(&self) -> [bool; 2] {
        match self {
            Self::Elementary(Elementary::Plane, _) => [false, false],
            Self::Elementary(Elementary::Sphere(_) | Elementary::Torus(..), _) => [true, true],
            Self::Elementary(_, _) => [true, false],
            Self::Swept(swept) => swept.angular_axes(),
        }
    }

    pub(super) fn periodic_axes(&self) -> [bool; 2] {
        match self {
            Self::Elementary(Elementary::Plane, _) => [false, false],
            Self::Elementary(Elementary::Torus(..), _) => [true, true],
            Self::Elementary(_, _) => [true, false],
            Self::Swept(swept) => swept.angular_axes(),
        }
    }

    /// The parameter axis along which a polyline generator bends at each
    /// whole parameter value, if any.
    pub(super) fn crease_axis(&self) -> Option<usize> {
        match self {
            Self::Elementary(..) => None,
            Self::Swept(swept) => swept.crease_axis(),
        }
    }

    pub(super) fn angle_scales(&self, decoder: &mut EntityDecoder) -> [f64; 2] {
        self.angular_axes().map(|angular| {
            if angular {
                decoder.plane_angle_to_radians()
            } else {
                1.0
            }
        })
    }

    pub(super) fn point(&self, u: f64, v: f64) -> Result<Point3<f64>> {
        match self {
            Self::Elementary(kind, frame) => Ok(frame.transform_point(&kind.point(u, v))),
            Self::Swept(swept) => swept.point(u, v),
        }
    }

    pub(super) fn project(&self, world: Point3<f64>) -> Result<Point3<f64>> {
        let Self::Elementary(kind, frame) = self else {
            return Err(Error::geometry(
                "Loop projection needs an elementary basis",
            ));
        };
        let rotation = frame.fixed_view::<3, 3>(0, 0);
        let p = rotation.transpose() * (world.coords - frame.fixed_view::<3, 1>(0, 3));
        let [u, v] = kind.project(p);
        Ok(Point3::new(u, v, 0.0))
    }
}

pub(super) fn positive(entity: &DecodedEntity, index: usize) -> Result<f64> {
    entity
        .get_float(index)
        .filter(|n| n.is_finite() && *n > 0.0)
        .ok_or_else(|| {
            Error::geometry(format!(
                "{} #{} requires positive measure at slot {index}",
                entity.ifc_type, entity.id
            ))
        })
}

pub(super) type Range = [f64; 2];

#[derive(Debug, Clone)]
pub(super) struct Rectangle {
    pub(super) uv: [Range; 2],
    pub(super) basis: Basis,
    pub(super) quality: TessellationQuality,
    pub(super) rtc: (f64, f64, f64),
}

pub(super) fn rectangle_input(
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Result<(DecodedEntity, [Range; 2], [bool; 2])> {
    use slot::IfcRectangularTrimmedSurface as Slots;
    let basis = resolve(surface.attr(Slots::BASIS_SURFACE), decoder)?;
    let read = |index| {
        surface
            .get_float(index)
            .filter(|n| n.is_finite())
            .ok_or_else(|| Error::geometry("RectangularTrimmedSurface requires finite bounds"))
    };
    let sense = |index| {
        surface
            .get_bool(index)
            .ok_or_else(|| Error::geometry("RectangularTrimmedSurface requires Usense and Vsense"))
    };
    Ok((
        basis,
        [
            [read(Slots::U1.index())?, read(Slots::U2.index())?],
            [read(Slots::V1.index())?, read(Slots::V2.index())?],
        ],
        [sense(Slots::USENSE.index())?, sense(Slots::VSENSE.index())?],
    ))
}

pub(super) fn lower_rectangle(
    surface: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    rtc: (f64, f64, f64),
) -> Result<FaceGeometry> {
    let (basis, uv, senses) = rectangle_input(surface, decoder)?;
    match basis.ifc_type {
        IfcType::IfcBSplineSurfaceWithKnots | IfcType::IfcRationalBSplineSurfaceWithKnots => {
            let weights = if basis.ifc_type == IfcType::IfcRationalBSplineSurfaceWithKnots {
                Some(super::parse_rational_weights(&basis)?)
            } else {
                None
            };
            let plan = super::lower_bspline(&basis, decoder, weights, quality, rtc)?;
            let (u_min, u_max, v_min, v_max) = plan
                .domain()
                .ok_or_else(|| Error::geometry("Inconsistent B-spline trim basis knots"))?;
            let uv = [
                directed_range(uv[0], senses[0], false)?,
                directed_range(uv[1], senses[1], false)?,
            ];
            let within = |range: Range, min: f64, max: f64| range.iter().all(|t| (min..=max).contains(t));
            if !within(uv[0], u_min, u_max) || !within(uv[1], v_min, v_max) {
                return Err(Error::geometry("Rectangular trim outside B-spline knot domain"));
            }
            Ok(FaceGeometry::Patch(Box::new(Patch::BSpline(plan, uv))))
        }
        _ => Rectangle::lower(&basis, uv, senses, decoder, quality, rtc)
            .map(|rectangle| FaceGeometry::Patch(Box::new(Patch::Rectangle(rectangle)))),
    }
}

fn directed_range([start, end]: Range, forward: bool, periodic: bool) -> Result<Range> {
    let delta = end - start;
    let span = if forward { delta } else { -delta };
    if !span.is_finite() || span == 0.0 || (!periodic && span < 0.0) {
        return Err(Error::geometry(
            "Empty or inconsistent rectangular surface trim",
        ));
    }
    if !periodic || (span > 0.0 && span < TAU - SURFACE_ANGLE_LIMIT_EPS) {
        return Ok([start, end]);
    }
    // A circular parameter is cyclic, so 370 degrees is 10 degrees (IFC4.3
    // IfcRectangularTrimmedSurface): the trim runs from its start, the way
    // its sense gives, round to the end angle. Whole turns, to the rounding
    // of a written angle, are one turn, so a turn written a little long is
    // not cut down to a sliver.
    let span = span.rem_euclid(TAU);
    let span = if span <= SURFACE_ANGLE_LIMIT_EPS || TAU - span <= SURFACE_ANGLE_LIMIT_EPS {
        TAU
    } else {
        span
    };
    Ok([start, if forward { start + span } else { start - span }])
}

impl Rectangle {
    pub(super) fn lower(
        surface: &DecodedEntity,
        mut uv: [Range; 2],
        senses: [bool; 2],
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
        rtc: (f64, f64, f64),
    ) -> Result<Self> {
        let basis = Basis::lower(surface, decoder)?;
        let scale = basis.angle_scales(decoder);
        for (axis, periodic) in basis.periodic_axes().into_iter().enumerate() {
            let range = uv[axis].map(|v| v * scale[axis]);
            uv[axis] = directed_range(range, senses[axis], periodic)?;
        }
        if matches!(basis, Basis::Elementary(Elementary::Sphere(_), _)) {
            if uv[1].iter().any(|v| v.abs() > FRAC_PI_2 + SURFACE_ANGLE_LIMIT_EPS) {
                return Err(Error::geometry(
                    "Spherical trim latitude outside basis domain",
                ));
            }
            // A latitude rounded just past a pole is the pole.
            uv[1] = uv[1].map(|v| v.clamp(-FRAC_PI_2, FRAC_PI_2));
        }
        Ok(Self {
            uv,
            basis,
            quality,
            rtc,
        })
    }

    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        let [u, v] = self.uv;
        let sample = |[a, b]: Range, angular| {
            let steps = if angular {
                scale_segments(
                    ((b - a).abs() / (TAU / 96.0)).ceil() as usize,
                    4,
                    192,
                    self.quality,
                )
            } else {
                1
            };
            (0..=steps)
                .map(|i| a + (b - a) * i as f64 / steps as f64)
                .collect::<Vec<_>>()
        };
        let [u_angular, v_angular] = self.basis.angular_axes();
        let (mut us, mut vs) = (sample(u, u_angular), sample(v, v_angular));
        if let Basis::Swept(swept) = &self.basis {
            swept.insert_curve_samples(&mut us, &mut vs)?;
        }
        let points = us.iter().flat_map(|&u| vs.iter().map(move |&v| (u, v)));
        let points = points.map(|(u, v)| self.basis.point(u, v)).collect::<Result<Vec<_>>>()?;
        grid_mesh(&points, vs.len(), self.rtc)
    }
}

/// A B-spline surface between `uv`, on the plan's own grid density, sampled
/// with the span evaluator. The plan's control net is already rebased.
fn bspline_rectangle(plan: &super::BSplinePlan, [u, v]: [Range; 2]) -> Result<(Vec<f32>, Vec<u32>)> {
    let steps = |[a, b]: Range, n: usize| (0..=n).map(|i| a + (b - a) * i as f64 / n as f64).collect::<Vec<_>>();
    let (u_segments, v_segments) = plan.segments();
    let vs = steps(v, v_segments);
    let net = plan.net().ok_or_else(|| Error::geometry("Ragged or undersized B-spline trim basis control net"))?;
    grid_mesh(&net.grid(&steps(u, u_segments), &vs), vs.len(), (0.0, 0.0, 0.0))
}

/// Positions and triangles of a row-major grid of `columns` points per row,
/// wound along Su x Sv.
fn grid_mesh(points: &[Point3<f64>], columns: usize, rtc: (f64, f64, f64)) -> Result<(Vec<f32>, Vec<u32>)> {
    let rows = points.len() / columns;
    let stride = columns as u32;
    let mut positions = Vec::with_capacity(points.len() * 3);
    let mut indices = Vec::with_capacity(rows.saturating_sub(1) * (columns - 1) * 6);
    for (k, point) in points.iter().enumerate() {
        push(&mut positions, *point, rtc)?;
        let (i, j) = (k / columns, k % columns);
        if i + 1 < rows && j + 1 < columns {
            let a = k as u32;
            indices.extend([a, a + stride, a + stride + 1, a, a + stride + 1, a + 1]);
        }
    }
    Ok((positions, indices))
}

pub(super) fn push(
    positions: &mut Vec<f32>,
    point: Point3<f64>,
    rtc: (f64, f64, f64),
) -> Result<()> {
    let values = [point.x - rtc.0, point.y - rtc.1, point.z - rtc.2];
    crate::curve_source::admit_f32_range(values)?;
    positions.extend(values.map(|value| value as f32));
    Ok(())
}

#[derive(Debug, Clone)]
pub(super) enum Patch {
    Rectangle(Rectangle),
    BSpline(super::BSplinePlan, [Range; 2]),
    Bounded(super::pcurve_bounds::BoundedPatch),
}

impl Patch {
    pub(super) fn evaluate(self) -> Result<(Vec<f32>, Vec<u32>)> {
        match self {
            Self::Rectangle(rectangle) => rectangle.evaluate(),
            Self::BSpline(plan, uv) => bspline_rectangle(&plan, uv),
            Self::Bounded(patch) => patch.evaluate(),
        }
    }
}
