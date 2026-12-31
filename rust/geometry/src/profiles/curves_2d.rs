// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

mod indexed;

use super::{ProfileProcessor, TrimSelect};
use crate::placement::note_substitution;
use crate::{Error, Point2, Result, TessellationQuality};
use ifc_lite_core::{slot, AttributeValue, DecodedEntity, EntityDecoder, IfcType};
use std::f64::consts::PI;

impl ProfileProcessor {
    /// Extract a single bound of an `IfcTrimmingSelect` list.
    ///
    /// Per the schema each `Trim1`/`Trim2` is a SET of 1..2 of
    /// `IfcParameterValue` and/or `IfcCartesianPoint`. We gather both flavours
    /// when present and let `prefer_cartesian` (derived from the curve's
    /// MasterRepresentation) pick the winner, falling back to whichever one is
    /// actually authored. Cartesian bounds are returned as raw points; the
    /// caller converts them to an angle once it knows the conic's centre,
    /// rotation, and radii — a point bound cannot be turned into a parameter
    /// without that placement.
    pub(super) fn extract_trim_select(
        &self,
        attr: &ifc_lite_core::AttributeValue,
        prefer_cartesian: bool,
        decoder: &mut EntityDecoder,
    ) -> Result<Option<TrimSelect>> {
        let Some(list) = attr.as_list() else {
            return Ok(None);
        };
        let mut param: Option<f64> = None;
        let mut point: Option<Point2<f64>> = None;

        for item in list {
            if let Some(value) = item.typed_value("IFCPARAMETERVALUE") {
                param = value.as_float();
                continue;
            }
            // A reference to an IfcCartesianPoint.
            if let Some(id) = item.as_entity_ref() {
                let [x, y, _] = decoder.point3(id)?;
                point = Some(Point2::new(x, y));
                continue;
            }
            // Bare numeric fallback: a parameter authored without the
            // IFCPARAMETERVALUE wrapper.
            if let Some(f) = item.as_float() {
                param = Some(f);
            }
        }

        Ok(match (prefer_cartesian, point, param) {
            (true, Some(p), _) => Some(TrimSelect::Cartesian(p)),
            (_, _, Some(f)) => Some(TrimSelect::Parameter(f)),
            (_, Some(p), None) => Some(TrimSelect::Cartesian(p)),
            _ => None,
        })
    }

    /// An untrimmed `IfcBSplineCurveWithKnots` /
    /// `IfcRationalBSplineCurveWithKnots` segment of an area profile, such as
    /// an arc authored as a NURBS inside an `IfcCompositeCurve` (#14115).
    /// Like every profile arc it gets no finer above `Medium` (#976).
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn process_bspline_curve(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Vec<Point2<f64>>> {
        let quality = match self.quality() {
            TessellationQuality::High | TessellationQuality::Highest => TessellationQuality::Medium,
            coarser => coarser,
        };
        Ok(crate::processors::sample_bspline_profile_curve(curve, decoder, quality, |visits| self.spend_curve_nodes(visits))?
            .into_iter()
            .map(|p| Point2::new(p.x, p.y))
            .collect())
    }

    /// Process trimmed conic (circle or ellipse arc)
    pub(super) fn process_trimmed_conic(
        &self,
        basis: &DecodedEntity,
        trim1: Option<TrimSelect>,
        trim2: Option<TrimSelect>,
        sense: bool,
        decoder: &mut EntityDecoder,
    ) -> Result<Vec<Point2<f64>>> {
        let (radius, radius2) = if basis.ifc_type == IfcType::IfcEllipse {
            let major = basis
                .real_at(slot::IfcEllipse::SEMI_AXIS1)
                .unwrap_or_else(|| {
                    note_substitution();
                    1.0
                });
            let minor = basis
                .real_at(slot::IfcEllipse::SEMI_AXIS2)
                .unwrap_or_else(|| {
                    note_substitution();
                    major
                });
            (major, minor)
        } else {
            let radius = basis.real_at(slot::IfcCircle::RADIUS).unwrap_or_else(|| {
                note_substitution();
                1.0
            });
            (radius, radius)
        };

        let (center, rotation, y_sign) = self.get_placement_2d(basis, decoder)?;

        // Convert each trim bound to an angle in the conic's local frame.
        // IfcParameterValue bounds are angles in the project's PLANEANGLEUNIT
        // (defaulting to `.to_radians()` collapsed 240° arcs to ~4° on
        // RADIAN-declared files — issue #820, Renga export). IfcCartesianPoint
        // bounds (MasterRepresentation `.CARTESIAN.`, issue #953) are inverted
        // through the placement: un-rotate about the centre, then read the
        // parametric angle off the radii. Without this the cartesian-trimmed
        // semicircle wall profiles in Roof-01_BCAD lost their arc entirely.
        let angle_scale = decoder.plane_angle_to_radians();
        let to_angle = |trim: &TrimSelect| -> f64 {
            match trim {
                TrimSelect::Parameter(v) => v * angle_scale,
                TrimSelect::Cartesian(p) => {
                    let dx = p.x - center.x;
                    let dy = p.y - center.y;
                    let lx = dx * rotation.cos() + dy * rotation.sin();
                    let ly = (-dx * rotation.sin() + dy * rotation.cos()) * y_sign;
                    // Normalise by the radii so ellipse bounds map to the
                    // parametric angle (for a circle radius == radius2, so this
                    // is plain atan2(ly, lx)).
                    (ly / radius2).atan2(lx / radius)
                }
            }
        };
        let start_angle = trim1.as_ref().map(&to_angle).unwrap_or_else(|| {
            note_substitution();
            0.0
        });
        let mut end_angle = trim2.as_ref().map(&to_angle).unwrap_or_else(|| {
            note_substitution();
            2.0 * std::f64::consts::PI
        });

        // Handle angle wrapping for arcs that cross the 0°/360° boundary.
        // Example: start=359.98°, end=0° with sense=T should be a tiny arc (~0.02°),
        // not a near-full circle (~359.98°).
        if sense && end_angle < start_angle {
            end_angle += 2.0 * std::f64::consts::PI;
        } else if !sense && end_angle > start_angle {
            end_angle -= 2.0 * std::f64::consts::PI;
        }

        // Adaptive segment count.
        //
        // Angular floor: ~8 segments per 90° (quarter circle), minimum 2 —
        // preserves the previous density for small arcs so nothing regresses.
        //
        // Chord-deviation budget: the angular floor is radius-INDEPENDENT, so a
        // large-radius arc collapses to a coarse polyline (a 12.5 m-radius, 17°
        // arc got only 2 segments → 35 mm chord deviation on a 500 mm wall,
        // ISSUE_129). Cap the sagitta to an absolute ~0.5 mm by adding segments
        // for large physical radii. The budget is expressed in metres and
        // converted through the file's length-unit scale, so it is the same
        // 0.5 mm whether the model is authored in mm or m. The sagitta/radius
        // ratio is `1 - cos(step/2)`; solve for the max step that keeps it
        // within budget. Bounded so a mis-resolved unit can't explode the count.
        let arc_angle = (end_angle - start_angle).abs();
        let by_angle = (arc_angle / std::f64::consts::FRAC_PI_2 * 8.0).ceil() as usize;
        let by_chord = {
            use crate::math::tol::CHORD_TOL_M;
            let r_eff = radius.abs().max(radius2.abs());
            let radius_m = r_eff * decoder.length_unit_scale();
            if radius_m > CHORD_TOL_M {
                let rel = (CHORD_TOL_M / radius_m).clamp(1e-9, 0.5);
                let max_step = 2.0 * (1.0 - rel).acos();
                if max_step > 1e-9 {
                    (arc_angle / max_step).ceil() as usize
                } else {
                    0
                }
            } else {
                0
            }
        };
        // Profile arc: historical chord-adaptive density at Medium+ (never finer
        // — denser caps only add earcut bridge slivers), coarser below Medium so
        // large channel/angle fillets don't dominate on preview levels.
        let num_segments = self
            .quality()
            .profile_arc_segments(by_angle.max(by_chord), 2)
            .min(128);
        let mut points = Vec::with_capacity(num_segments + 1);

        let angle_range = if sense {
            end_angle - start_angle
        } else {
            start_angle - end_angle
        };

        for i in 0..=num_segments {
            let t = i as f64 / num_segments as f64;
            let angle = if sense {
                start_angle + t * angle_range
            } else {
                start_angle - t * angle_range.abs()
            };

            let x = radius * angle.cos();
            let y = radius2 * angle.sin() * y_sign;

            let rx = x * rotation.cos() - y * rotation.sin() + center.x;
            let ry = x * rotation.sin() + y * rotation.cos() + center.y;

            points.push(Point2::new(rx, ry));
        }

        Ok(points)
    }

    /// Process circle curve (full circle)
    pub(super) fn process_circle_curve(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Vec<Point2<f64>>> {
        let radius = curve.real_at(slot::IfcCircle::RADIUS).unwrap_or_else(|| {
            note_substitution();
            1.0
        });
        let (center, rotation, _) = self.get_placement_2d(curve, decoder)?;

        let segments = self.quality().circle_profile_segments(36);
        let mut points = Vec::with_capacity(segments);

        for i in 0..segments {
            let angle = (i as f64) * 2.0 * PI / (segments as f64);
            let x = radius * angle.cos();
            let y = radius * angle.sin();

            let rx = x * rotation.cos() - y * rotation.sin() + center.x;
            let ry = x * rotation.sin() + y * rotation.cos() + center.y;

            points.push(Point2::new(rx, ry));
        }

        Ok(points)
    }

    /// Process ellipse curve (full ellipse)
    pub(super) fn process_ellipse_curve(
        &self,
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Vec<Point2<f64>>> {
        let semi_axis1 = curve
            .real_at(slot::IfcEllipse::SEMI_AXIS1)
            .unwrap_or_else(|| {
                note_substitution();
                1.0
            });
        let semi_axis2 = curve
            .real_at(slot::IfcEllipse::SEMI_AXIS2)
            .unwrap_or_else(|| {
                note_substitution();
                1.0
            });
        let (center, rotation, _) = self.get_placement_2d(curve, decoder)?;

        let segments = self.quality().circle_profile_segments(36);
        let mut points = Vec::with_capacity(segments);

        for i in 0..segments {
            let angle = (i as f64) * 2.0 * PI / (segments as f64);
            let x = semi_axis1 * angle.cos();
            let y = semi_axis2 * angle.sin();

            let rx = x * rotation.cos() - y * rotation.sin() + center.x;
            let ry = x * rotation.sin() + y * rotation.cos() + center.y;

            points.push(Point2::new(rx, ry));
        }

        Ok(points)
    }

    /// Process polyline into 2D points
    /// IfcPolyline: Points (list of IfcCartesianPoint)
    #[inline]
    pub(super) fn process_polyline(
        &self,
        polyline: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Vec<Point2<f64>>> {
        let points_attr = polyline
            .attr(slot::IfcPolyline::POINTS)
            .ok_or_else(|| Error::geometry("Polyline missing Points".to_string()))?;

        let point_entities = decoder.resolve_ref_list(points_attr)?;

        let mut points = Vec::with_capacity(point_entities.len());
        for point_entity in point_entities {
            let [x, y, _] = decoder.point3_decoded(&point_entity)?;

            points.push(Point2::new(x, y));
        }

        Ok(points)
    }
}

/// One `IfcIndexedPolyCurve` segment, `IFCLINEINDEX((i1,i2,...))` or
/// `IFCARCINDEX((i1,i2,i3))`: whether it is an arc and its index list. A bare
/// index list reads as a line; anything else has no indices.
pub(crate) fn indexed_segment(segment: &AttributeValue) -> (bool, Option<&[AttributeValue]>) {
    match segment {
        AttributeValue::Typed { name, value } => match &**value {
            AttributeValue::List(indices) => (name.contains("ARC"), Some(indices)),
            other => (false, Some(std::slice::from_ref(other))),
        },
        AttributeValue::List(indices) => (false, Some(indices)),
        _ => (false, None),
    }
}
