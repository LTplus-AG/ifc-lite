// SPDX-License-Identifier: MPL-2.0

use super::bounded::resolve;
use super::parametric::positive;
use crate::curve_source::{circle_basis, line_basis};
use crate::placement::{Axis1Placement, Axis2Placement};
use crate::profiles::ProfileProcessor;
use crate::{Error, Point3, Result, TessellationQuality, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use nalgebra::{Matrix4, Rotation3, Unit};

#[derive(Debug, Clone)]
enum Generator {
    Line(Point3<f64>, Vector3<f64>),
    Circle(Point3<f64>, Vector3<f64>, Vector3<f64>),
    Polyline(Vec<Point3<f64>>),
}

impl Generator {
    fn lower(curve: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Self> {
        match curve.ifc_type {
            IfcType::IfcLine => {
                let (origin, direction) = line_basis(curve, decoder)?;
                Ok(Self::Line(origin.into(), direction.into()))
            }
            IfcType::IfcCircle => {
                let (center, _, x, y, radius) = circle_basis(curve, decoder)?;
                Ok(Self::Circle(
                    center.into(),
                    Vector3::from(x) * radius,
                    Vector3::from(y) * radius,
                ))
            }
            IfcType::IfcPolyline => {
                let sampler = ProfileProcessor::new(IfcSchema::new());
                let points =
                    sampler.get_curve_points(curve, decoder, TessellationQuality::Medium)?;
                if points.len() < 2 {
                    return Err(Error::geometry(
                        "Swept surface generator requires at least two points",
                    ));
                }
                Ok(Self::Polyline(points))
            }
            _ => Err(Error::geometry(format!(
                "Unsupported swept surface trim generator {}",
                curve.ifc_type
            ))),
        }
    }

    fn angular(&self) -> bool {
        matches!(self, Self::Circle(..))
    }

    fn point(&self, parameter: f64) -> Result<Point3<f64>> {
        match self {
            Self::Line(origin, vector) => Ok(origin + vector * parameter),
            Self::Circle(center, x, y) => Ok(center + x * parameter.cos() + y * parameter.sin()),
            Self::Polyline(points) => {
                // A polyline is a sequence of line segments, each with unit
                // parameter length, including when segment lengths differ.
                if parameter < 0.0 || parameter > (points.len() - 1) as f64 {
                    return Err(Error::geometry(
                        "Swept surface trim outside polyline domain",
                    ));
                }
                let start = (parameter as usize).min(points.len() - 2);
                Ok(points[start].lerp(&points[start + 1], parameter - start as f64))
            }
        }
    }

    fn insert_samples(&self, samples: &mut Vec<f64>) -> Result<()> {
        if matches!(self, Self::Polyline(_)) {
            // The caller passes the trim ends, so there are at least two samples.
            let start = samples[0];
            let end = *samples.last().unwrap();
            self.point(start)?;
            self.point(end)?;
            let (low, high) = (start.min(end), start.max(end));
            let first = low.floor() as usize + 1;
            let stop = high.ceil() as usize;
            if stop.saturating_sub(first) > 4096 {
                return Err(Error::geometry(
                    "Swept surface trim crosses too many profile segments",
                ));
            }
            samples.extend((first..stop).map(|i| i as f64));
            samples.sort_by(f64::total_cmp);
            if start > end {
                samples.reverse();
            }
        }
        Ok(())
    }
}

#[derive(Debug, Clone)]
enum Sweep {
    Extrusion(Vector3<f64>),
    Revolution(Point3<f64>, Unit<Vector3<f64>>),
}

#[derive(Debug, Clone)]
pub(super) struct SweptBasis {
    generator: Generator,
    frame: Matrix4<f64>,
    sweep: Sweep,
}

impl SweptBasis {
    pub(super) fn lower(surface: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Self> {
        let profile = resolve(
            surface.get(slot::IfcSweptSurface::SWEPT_CURVE.index()),
            decoder,
        )?;
        let curve = match profile.ifc_type {
            IfcType::IfcArbitraryOpenProfileDef | IfcType::IfcArbitraryClosedProfileDef => resolve(
                profile.get(slot::IfcArbitraryOpenProfileDef::CURVE.index()),
                decoder,
            )?,
            _ => {
                return Err(Error::geometry(format!(
                    "Unsupported swept surface trim profile {}",
                    profile.ifc_type
                )))
            }
        };
        let generator = Generator::lower(&curve, decoder)?;
        let frame = match surface.get(slot::IfcSweptSurface::POSITION.index()) {
            Some(attr) if !attr.is_null() => {
                Axis2Placement::read_3d(&resolve(Some(attr), decoder)?, decoder)?.matrix()
            }
            _ => Matrix4::identity(),
        };
        let sweep = if surface.ifc_type == IfcType::IfcSurfaceOfRevolution {
            let axis = resolve(
                surface.attr(slot::IfcSurfaceOfRevolution::AXIS_POSITION),
                decoder,
            )?;
            let axis = Axis1Placement::read(&axis, decoder)?;
            let direction =
                Vector3::from(crate::math::v3::unoverflowed(axis.axis_or_ifc_default()));
            let direction = Unit::try_new(direction, crate::math::tol::DIRECTION_MIN_LEN)
                .ok_or_else(|| Error::geometry("Degenerate surface of revolution AxisPosition"))?;
            Sweep::Revolution(axis.location.into(), direction)
        } else {
            use slot::IfcSurfaceOfLinearExtrusion as Slots;
            let direction = decoder
                .direction3_at(surface, Slots::EXTRUDED_DIRECTION.index())?
                .and_then(|ratios| {
                    Vector3::from(crate::math::v3::unoverflowed(ratios))
                        .try_normalize(crate::math::tol::DIRECTION_MIN_LEN)
                })
                .ok_or_else(|| Error::geometry("Missing or degenerate ExtrudedDirection"))?;
            // ExtrusionAxis in the IFC parameterization is an IfcVector
            // with Depth as Magnitude. It displaces the curve by v * axis.
            Sweep::Extrusion(direction * positive(surface, Slots::DEPTH.index())?)
        };
        Ok(Self {
            generator,
            frame,
            sweep,
        })
    }

    pub(super) fn angular_axes(&self) -> [bool; 2] {
        match self.sweep {
            Sweep::Extrusion(_) => [self.generator.angular(), false],
            Sweep::Revolution(..) => [true, self.generator.angular()],
        }
    }

    pub(super) fn crease_axis(&self) -> Option<usize> {
        matches!(self.generator, Generator::Polyline(_)).then_some(match self.sweep {
            Sweep::Extrusion(_) => 0,
            Sweep::Revolution(..) => 1,
        })
    }

    pub(super) fn point(&self, u: f64, v: f64) -> Result<Point3<f64>> {
        let point = match &self.sweep {
            Sweep::Extrusion(axis) => self.generator.point(u)? + axis * v,
            Sweep::Revolution(origin, axis) => {
                origin + Rotation3::from_axis_angle(axis, u) * (self.generator.point(v)? - origin)
            }
        };
        Ok(self.frame.transform_point(&point))
    }

    pub(super) fn insert_curve_samples(&self, us: &mut Vec<f64>, vs: &mut Vec<f64>) -> Result<()> {
        self.generator.insert_samples(match self.sweep {
            Sweep::Extrusion(_) => us,
            Sweep::Revolution(..) => vs,
        })
    }
}
