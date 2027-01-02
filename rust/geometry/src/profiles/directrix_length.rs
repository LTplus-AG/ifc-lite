// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcLengthMeasure` bounds of a swept area solid (#15565). IFC4x3 measures
//! them along the directrix in file length units, while every sampler trims by
//! the curve's own parameter. Curves whose parameter is known get the bound
//! converted; the others are cut along their samples.

use super::CurveMeasure;
use crate::curve_source::mesh_line_basis;
use crate::placement::note_substitution;
use crate::profiles::outline::trim_polyline;
use crate::profiles::ProfileProcessor;
use crate::tessellation::TessellationQuality;
use crate::trimmed_curve::{decode_trimmed_primitive, TrimRecovery, TrimmedPrimitive};
use crate::{Error, Point3, Result, Vector3};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use std::f64::consts::TAU;

/// Simpson intervals per turn of an ellipse, and halvings within the interval
/// that holds a bound: together far below the sampler's chord tolerance.
const ELLIPSE_STEPS: usize = 256;
const ELLIPSE_HALVINGS: usize = 48;

/// How the parameter of a curve follows the length travelled along it.
enum LengthScale {
    /// Length per unit of parameter: a line or a circle.
    Uniform(f64),
    /// `(parameter span, length)` of consecutive pieces, each travelled at a
    /// constant rate: a polyline's edges, a composite curve's lines and arcs.
    Pieces(Vec<(f64, f64)>),
    /// Semi-axes, and radians per plane-angle unit.
    Ellipse(f64, f64, f64),
}

impl LengthScale {
    fn parameter(&self, length: f64) -> f64 {
        match self {
            Self::Uniform(per_unit) => length / per_unit,
            Self::Pieces(pieces) => {
                let (mut parameter, mut travelled) = (0.0, 0.0);
                for (span, piece) in pieces {
                    let left = length - travelled;
                    if left <= 0.0 {
                        break;
                    }
                    if left < *piece {
                        return parameter + span * (left / piece);
                    }
                    parameter += span;
                    travelled += piece;
                }
                parameter
            }
            Self::Ellipse(a, b, unit) => ellipse_angle(*a, *b, length) / unit,
        }
    }
}

impl ProfileProcessor {
    /// Sample `directrix` over bounds of which at least one is a length. A
    /// parameter beside it keeps the meaning it has without one. The caller
    /// has set the tessellation quality.
    pub(super) fn get_length_trimmed_points(
        &self,
        directrix: &DecodedEntity,
        decoder: &mut EntityDecoder,
        start: Option<CurveMeasure>,
        end: Option<CurveMeasure>,
        quality: TessellationQuality,
    ) -> Result<Vec<Point3<f64>>> {
        if let Some(scale) = self.length_scale(directrix, decoder)? {
            let parameter = |bound: CurveMeasure| match bound {
                CurveMeasure::Parameter(value) => value,
                CurveMeasure::Length(length) => scale.parameter(length),
            };
            let (start, end) = (start.map(parameter), end.map(parameter));
            return self.get_plain_directrix_points(directrix, decoder, start, end, quality);
        }

        // Without a parameter this reader knows, a parameter bound means the
        // whole curve, as it does when both bounds are parameters.
        let mixed = [start, end].iter().any(|bound| matches!(bound, Some(CurveMeasure::Parameter(_))));
        let (points, steps) = self.measured_samples(directrix, decoder, mixed, quality)?;
        if points.len() < 2 {
            return Ok(points);
        }
        let last = steps.len() as f64;
        let scale = LengthScale::Pieces(steps.into_iter().map(|step| (1.0, step)).collect());
        let index = |bound: Option<CurveMeasure>, whole: f64| match bound {
            Some(CurveMeasure::Length(length)) => scale.parameter(length),
            _ => whole,
        };
        Ok(trim_polyline(&points, index(start, 0.0) / last, index(end, last) / last))
    }

    /// `None` when the curve has no parameter the samplers trim by.
    fn length_scale(
        &self,
        directrix: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Option<LengthScale>> {
        if directrix.ifc_type.is_subtype_of(IfcType::IfcCompositeCurve) {
            return Ok(self.composite_pieces(directrix, decoder)?.map(LengthScale::Pieces));
        }
        let radius = |slot: usize| {
            let value = directrix.real_at(slot);
            value.map(f64::abs).ok_or_else(|| Error::geometry("Conic missing radius".to_string()))
        };
        Ok(Some(match directrix.ifc_type {
            IfcType::IfcPolyline => LengthScale::Pieces(self.polyline_pieces(directrix, decoder)?),
            IfcType::IfcLine => {
                let magnitude = Vector3::from(mesh_line_basis(directrix, decoder)?.1).norm();
                // A line without extent stays one point at any parameter.
                LengthScale::Uniform(if magnitude > 0.0 { magnitude } else { 1.0 })
            }
            IfcType::IfcCircle => LengthScale::Uniform(
                radius(slot::IfcCircle::RADIUS.index())? * decoder.plane_angle_to_radians(),
            ),
            IfcType::IfcEllipse => {
                let a = radius(slot::IfcEllipse::SEMI_AXIS1.index())?;
                let b = radius(slot::IfcEllipse::SEMI_AXIS2.index()).unwrap_or_else(|_| {
                    note_substitution();
                    a
                });
                LengthScale::Ellipse(a, b, decoder.plane_angle_to_radians())
            }
            _ => return Ok(None),
        }))
    }

    /// One parameter unit per edge.
    fn polyline_pieces(
        &self,
        polyline: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Vec<(f64, f64)>> {
        let points = self.process_polyline_3d(polyline, decoder)?;
        Ok(points.windows(2).map(|edge| (1.0, (edge[1] - edge[0]).norm())).collect())
    }

    /// The pieces of a composite curve in travel order, over the same parameter
    /// spans as [`Self::get_composite_curve_points_trimmed`]. `None` where that
    /// reader does not know a segment's span either.
    fn composite_pieces(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Option<Vec<(f64, f64)>>> {
        let Some(segments) = curve.attr(slot::IfcCompositeCurve::SEGMENTS.index()) else {
            return Ok(None);
        };
        let mut pieces = Vec::new();
        for segment in decoder.resolve_ref_list(segments)? {
            if segment.ifc_type != IfcType::IfcCompositeCurveSegment {
                return Ok(None);
            }
            let Some(parent) =
                decoder.resolve_optional(&segment, slot::IfcCompositeCurveSegment::PARENT_CURVE.index())?
            else {
                return Ok(None);
            };
            let span = crate::analytic::composite_parent_parameter_span(&parent, decoder);
            let Some(span) = span.ok().flatten() else {
                return Ok(None);
            };
            let mut part = if parent.ifc_type == IfcType::IfcPolyline {
                self.polyline_pieces(&parent, decoder)?
            } else {
                // The span above is read under the same recovery.
                match trimmed_length(&parent, decoder, TrimRecovery::RequireBoth) {
                    Some(length) => vec![(span, length)],
                    None => return Ok(None),
                }
            };
            let same_sense = segment.logical_at(slot::IfcCompositeCurveSegment::SAME_SENSE.index());
            if same_sense == Some(false) {
                part.reverse();
            }
            pieces.append(&mut part);
        }
        Ok(Some(pieces))
    }

    /// The whole directrix, with the length along the curve of each step
    /// between samples. Exact on straight and circular steps; the steps of
    /// other curves (an ellipse arc, an `IfcCurveSegment`) are their chords.
    fn measured_samples(
        &self,
        directrix: &DecodedEntity,
        decoder: &mut EntityDecoder,
        mixed: bool,
        quality: TessellationQuality,
    ) -> Result<(Vec<Point3<f64>>, Vec<f64>)> {
        let chords = |points: &[Point3<f64>]| -> Vec<f64> {
            points.windows(2).map(|step| (step[1] - step[0]).norm()).collect()
        };
        let composite = directrix.ifc_type.is_subtype_of(IfcType::IfcCompositeCurve);
        match directrix.ifc_type {
            IfcType::IfcIndexedPolyCurve => {
                let samples = self.sample_indexed_directrix(directrix, decoder, quality)?;
                let mut steps = chords(&samples.points);
                for (step, ends) in steps.iter_mut().zip(samples.arcs.windows(2)) {
                    if let (Some(from), Some(to)) = (ends[0].outgoing, ends[1].incoming) {
                        // The sine of half the angle the arc turns by here.
                        let sine = (0.5 * (to - from).norm()).min(1.0);
                        if sine > 0.0 {
                            *step *= sine.asin() / sine;
                        }
                    }
                }
                Ok((samples.points, steps))
            }
            IfcType::IfcTrimmedCurve => {
                let points = self.get_curve_points(directrix, decoder, quality)?;
                let mut steps = chords(&points);
                let drawn: f64 = steps.iter().sum();
                // A circle is sampled in equal angles, so its chords fall short
                // of the arc by one common factor.
                let recovery = TrimRecovery::BasisDefaultsStrictPoints;
                if let Some(length) = trimmed_length(directrix, decoder, recovery).filter(|_| drawn > 0.0) {
                    steps.iter_mut().for_each(|step| *step *= length / drawn);
                }
                Ok((points, steps))
            }
            _ => {
                // The trimming reader refuses a composite of `IfcCurveSegment`s,
                // so a parameter bound on one is refused, not dropped.
                let points = if composite && (mixed || directrix.ifc_type != IfcType::IfcCompositeCurve) {
                    self.get_composite_curve_points_trimmed(directrix, decoder, None, None)?
                } else {
                    self.get_curve_points(directrix, decoder, quality)?
                };
                let steps = chords(&points);
                Ok((points, steps))
            }
        }
    }
}

/// The length of an `IfcTrimmedCurve` over a line or a circle.
fn trimmed_length(
    trimmed: &DecodedEntity,
    decoder: &mut EntityDecoder,
    recovery: TrimRecovery,
) -> Option<f64> {
    if trimmed.ifc_type != IfcType::IfcTrimmedCurve {
        return None;
    }
    let basis = decoder.resolve_optional(trimmed, slot::IfcTrimmedCurve::BASIS_CURVE.index()).ok()??;
    let length = match decode_trimmed_primitive(trimmed, &basis, decoder, recovery).ok()?? {
        TrimmedPrimitive::Line { start, end } => (Vector3::from(end) - Vector3::from(start)).norm(),
        TrimmedPrimitive::Circle { radius, sweep_angle, .. } => (radius * sweep_angle).abs(),
    };
    length.is_finite().then_some(length)
}

/// The angle (radians) reached after `length` along an ellipse with semi-axes
/// `a` and `b`, from its first axis. Whole turns count on either side of 0.
fn ellipse_angle(a: f64, b: f64, length: f64) -> f64 {
    let speed = |angle: f64| (a * angle.sin()).hypot(b * angle.cos());
    let arc = |from: f64, to: f64| {
        (to - from) / 6.0 * (speed(from) + 4.0 * speed(0.5 * (from + to)) + speed(to))
    };
    let at = |step: usize| TAU * step as f64 / ELLIPSE_STEPS as f64;
    let steps: Vec<f64> = (0..ELLIPSE_STEPS).map(|step| arc(at(step), at(step + 1))).collect();
    let perimeter: f64 = steps.iter().sum();
    let turns = (length / perimeter).floor();
    let mut left = length - turns * perimeter;
    for (step, piece) in steps.iter().enumerate() {
        if left < *piece {
            let from = at(step);
            let (mut low, mut high) = (from, at(step + 1));
            for _ in 0..ELLIPSE_HALVINGS {
                let middle = 0.5 * (low + high);
                if arc(from, middle) < left {
                    low = middle;
                } else {
                    high = middle;
                }
            }
            return turns * TAU + 0.5 * (low + high);
        }
        left -= piece;
    }
    (turns + 1.0) * TAU
}

/// #15367. Sampling also reads SemiAxis2, so isolate the earlier length
/// conversion to ensure the sampler cannot hide a missed substitution.
#[cfg(test)]
#[test]
fn ellipse_length_marks_only_a_substituted_minor_axis_15367() {
    use crate::BooleanClippingProcessor;
    use ifc_lite_core::IfcSchema;

    let processor = ProfileProcessor::new(IfcSchema::new());
    let data = "#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCELLIPSE(#2,2.,1.);
#4=IFCELLIPSE(#2,2.,$);
#5=IFCELLIPSE(#2,2.,2.);";
    let mut decoder = EntityDecoder::new(data);
    for (id, minor, replaced) in [(3, 1.0, false), (4, 2.0, true), (5, 2.0, false)] {
        let ellipse = decoder.decode_by_id(id).unwrap();
        let recorder = BooleanClippingProcessor::new();
        let scale = recorder
            .reading(|| processor.length_scale(&ellipse, &mut decoder))
            .unwrap();
        let Some(LengthScale::Ellipse(a, b, _)) = scale else {
            panic!("expected ellipse length conversion for #{id}");
        };
        assert_eq!((a, b), (2.0, minor), "axes for #{id}");
        assert_eq!(recorder.doubts(), usize::from(replaced), "certainty for #{id}");
    }
}
