// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcAlignmentCurve` evaluation — horizontal + vertical alignment
//! curves used as the directrix of `IfcSectionedSolidHorizontal`.
//!
//! Output frame at station `s` has +X right of travel, +Z up (global
//! vertical), +Y along travel. Used by `SectionedSolidHorizontalProcessor`
//! to place each cross-section in 3D space.

use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use nalgebra::{Point3, Vector3};

use crate::gradient::GradientProfile;
use crate::profiles::PlanJoins;
use crate::{Error, Result};

mod authored_length;
mod parse;
mod segments;
pub(crate) mod station;
mod station_map;

use parse::{parse_horizontal, parse_vertical, t_alignment_curve};
use segments::{h_cum_start, h_eval, h_length, v_eval, v_length, v_start, HSeg, TransitionKind, VSeg};
use station::StationCurve;

/// Cross-section placement frame at a station.
#[derive(Debug, Clone, Copy)]
pub struct AlignmentFrame {
    /// Origin of the cross-section's local 2D coords (px=0, py=0).
    pub origin: Point3<f64>,
    /// Right of travel in the horizontal plane. Profile's local +X
    /// when `FixedAxisVertical = true`. Always lies in the world XY
    /// plane: `(sin h, −cos h, 0)`.
    pub right: Vector3<f64>,
    /// Up (global +Z). Profile's local +Y when `FixedAxisVertical = true`.
    pub up: Vector3<f64>,
    /// Unit tangent of the 3D directrix at this station. Includes the
    /// longitudinal slope from the vertical alignment.
    pub tangent: Vector3<f64>,
}

/// Parsed alignment curve. Holds horizontal and vertical segments in
/// authored order with cumulative-start stations precomputed.
pub struct AlignmentCurve {
    horizontal: Vec<HSeg>,
    vertical: Vec<VSeg>,
    /// IFC4x3 `IfcGradientCurve` vertical profile; when present it
    /// replaces `vertical` (see [`Self::from_gradient_curve`]).
    gradient: Option<GradientProfile>,
}

impl AlignmentCurve {
    /// Parse an alignment, gradient, composite or polyline. Each polyline
    /// edge supplies a horizontal line and a vertical grade. A gradient
    /// uses its horizontal base and a separate vertical profile.
    /// `Ok(None)` means the caller must resolve the directrix separately.
    pub fn parse(directrix: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Option<Self>> {
        // Standalone readers (including the viewer overlay) have no item
        // router to drain the report. Count the affected directrix on the
        // decoder, keeping the chord visible and the next item isolated.
        let (parsed, reports) = crate::processors::diagnostic_capture::capture(|| {
            StationCurve::parse(directrix, decoder)
        });
        if !reports.face_refused.is_empty() {
            let _counted = decoder.refuse_malformed(directrix.id);
        }
        Ok(parsed?.map(|parsed| parsed.curve))
    }

    pub(crate) fn parse_for_sampling(
        directrix: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Option<StationCurve>> {
        Self::parse_with_policy(directrix, decoder, true)
    }

    fn parse_with_policy(
        directrix: &DecodedEntity,
        decoder: &mut EntityDecoder,
        strict: bool,
    ) -> Result<Option<StationCurve>> {
        if directrix.ifc_type == IfcType::IfcPolyline {
            return Self::from_polyline(directrix, decoder, strict).map(|curve| Some(curve.into()));
        }
        if directrix.ifc_type == IfcType::IfcGradientCurve {
            if strict {
                crate::alignment_sampling_curve::validate_composite(directrix, decoder)?;
                let segs = directrix
                    .attr(slot::IfcGradientCurve::SEGMENTS)
                    .and_then(|v| v.as_list())
                    .ok_or_else(|| Error::geometry("GradientCurve missing Segments"))?;
                for attr in segs {
                    let id = attr
                        .as_entity_ref()
                        .ok_or_else(|| Error::geometry("Gradient segment must be a reference"))?;
                    let segment = decoder.decode_by_id(id)?;
                    crate::alignment_sampling_curve::validate_segment_placement(&segment, decoder)?;
                }
            }
            return Self::from_gradient_curve(directrix, decoder);
        }
        if directrix.ifc_type == IfcType::IfcCompositeCurve {
            if strict {
                crate::alignment_sampling_curve::validate_composite(directrix, decoder)?;
            }
            return Self::from_sampled_curve(directrix, decoder);
        }
        if directrix.ifc_type != t_alignment_curve() {
            return Ok(None);
        }

        let angle_scale = decoder.plane_angle_to_radians();

        let h_id = directrix
            .ref_at(slot::IfcAlignmentCurve::HORIZONTAL)
            .ok_or_else(|| Error::geometry("IfcAlignmentCurve missing Horizontal".to_string()))?;
        let (horizontal, horizontal_base) = parse_horizontal(h_id, decoder, angle_scale, strict)?;

        let vertical = match directrix.attr(slot::IfcAlignmentCurve::VERTICAL) {
            Some(v) if !v.is_null() => match v.as_entity_ref() {
                Some(v_id) => parse_vertical(v_id, decoder, horizontal_base, strict)?,
                None if strict => return Err(Error::geometry("Vertical must be a reference")),
                None => Vec::new(),
            },
            _ => Vec::new(),
        };

        Ok(Some(Self { horizontal, vertical, gradient: None }.into()))
    }

    pub(crate) fn uses_approximation(&self) -> bool {
        self.gradient.is_some()
            || self.vertical.iter().any(segments::v_approximated)
            || self.horizontal.iter().any(|segment| {
                matches!(
                    segment,
                    HSeg::Transition {
                        kind: TransitionKind::CubicParabola | TransitionKind::BiquadraticParabola,
                        ..
                    }
                )
            })
    }

    /// Total length of the horizontal alignment (sum of segment lengths).
    pub fn horizontal_length(&self) -> f64 {
        self.horizontal
            .last()
            .map(|s| h_cum_start(s) + h_length(s))
            .unwrap_or(0.0)
    }

    /// Chord starts and lengths in the same distance domain as `evaluate`.
    pub(crate) fn horizontal_chords(&self) -> impl Iterator<Item = (f64, f64)> + '_ {
        self.horizontal.iter().map(|seg| (h_cum_start(seg), h_length(seg)))
    }

    /// Stations where the elevation derivative may change abruptly. Arc
    /// length integration must split here, including polyline corners.
    pub(crate) fn station_breaks(&self) -> Vec<f64> {
        self.breaks_until(self.horizontal_length(), None)
    }

    /// Build an alignment from an `IfcPolyline` directrix.
    fn from_polyline(curve: &DecodedEntity, decoder: &mut EntityDecoder, strict: bool) -> Result<Self> {
        let points_attr = curve
            .attr(slot::IfcPolyline::POINTS)
            .ok_or_else(|| Error::geometry("IfcPolyline missing Points".to_string()))?;
        let point_refs = points_attr
            .as_list()
            .ok_or_else(|| Error::geometry("IfcPolyline Points is not a list".to_string()))?;
        if point_refs.len() < 2 {
            return Err(Error::geometry(
                "IfcPolyline directrix needs ≥ 2 points".to_string(),
            ));
        }
        let mut pts: Vec<(f64, f64, f64)> = Vec::with_capacity(point_refs.len());
        for r in point_refs {
            let pid = r
                .as_entity_ref()
                .ok_or_else(|| Error::geometry("Polyline point is not an entity ref".to_string()))?;
            let [x, y, z] = decoder.point3(pid)?;
            pts.push((x, y, z));
        }
        if strict
            && pts
                .windows(2)
                .any(|p| (p[1].0 - p[0].0).hypot(p[1].1 - p[0].1) < 1e-12 && (p[1].2 - p[0].2).abs() > 1e-12)
        {
            return Err(Error::geometry(
                "A vertical polyline edge cannot use horizontal-distance stationing",
            ));
        }
        Self::from_points(&pts)
    }

    /// IFC4x3 `IfcGradientCurve` directrix.
    fn from_gradient_curve(
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Option<StationCurve>> {
        let Some(profile) = GradientProfile::from_curve(curve, decoder) else {
            return Ok(None);
        };
        let Some(base_id) = curve.ref_at(slot::IfcGradientCurve::BASE_CURVE) else {
            return Ok(None);
        };
        let base = decoder.decode_by_id(base_id)?;
        let (samples, mut joins) = PlanJoins::sample(&base, decoder)?;
        if samples.len() < 2 {
            return Ok(None);
        }
        let pts: Vec<(f64, f64, f64)> = samples.iter().map(|p| (p.x, p.y, 0.0)).collect();
        let mut alignment = Self::from_marked_points(&pts, &mut joins.edges)?;
        alignment.vertical.clear();
        alignment.gradient = Some(profile);
        // A varying-Z base's spatial length is not a horizontal station.
        let horizontal = station::authored_sampled_lengths(&base, &samples, decoder)?.horizontal;
        let authored = station::AuthoredLengths { horizontal, arc_3d: None };
        Ok(Some(StationCurve { curve: alignment, authored, joins }))
    }

    /// Any other curve the shared sampler understands (e.g. IFC4x3 `IfcCompositeCurve`).
    fn from_sampled_curve(
        curve: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> Result<Option<StationCurve>> {
        let (samples, mut joins) = PlanJoins::sample(curve, decoder)?;
        if samples.len() < 2 {
            return Ok(None);
        }
        let pts: Vec<(f64, f64, f64)> = samples.iter().map(|p| (p.x, p.y, p.z)).collect();
        Ok(Some(StationCurve {
            curve: Self::from_marked_points(&pts, &mut joins.edges)?,
            authored: station::authored_sampled_lengths(curve, &samples, decoder)?,
            joins,
        }))
    }

    /// One horizontal + one vertical Line segment per edge of a 3D point chain.
    fn from_points(pts: &[(f64, f64, f64)]) -> Result<Self> {
        Self::from_marked_points(pts, &mut Vec::new())
    }

    fn from_marked_points(pts: &[(f64, f64, f64)], joins: &mut Vec<usize>) -> Result<Self> {
        let mut horizontal: Vec<HSeg> = Vec::with_capacity(pts.len() - 1);
        let mut vertical: Vec<VSeg> = Vec::with_capacity(pts.len() - 1);
        let mut cum_xy = 0.0;
        // A vertical or duplicate edge has no horizontal chord to mark.
        let mut edges = std::mem::take(joins).into_iter().peekable();
        for (i, w) in pts.windows(2).enumerate() {
            let connector = edges.next_if_eq(&i).is_some();
            let (x0, y0, z0) = w[0];
            let (x1, y1, z1) = w[1];
            let dx = x1 - x0;
            let dy = y1 - y0;
            let dz = z1 - z0;
            let len_xy = (dx * dx + dy * dy).sqrt();
            if len_xy < 1e-12 {
                continue;
            }
            if connector {
                joins.push(horizontal.len());
            }
            let heading = dy.atan2(dx);
            horizontal.push(HSeg::Line {
                sx: x0,
                sy: y0,
                heading,
                length: len_xy,
                cum_start: cum_xy,
            });
            let gradient = dz / len_xy;
            vertical.push(VSeg::Line {
                start: cum_xy,
                length: len_xy,
                h0: z0,
                g0: gradient,
            });
            cum_xy += len_xy;
        }
        if horizontal.is_empty() {
            return Err(Error::geometry(
                "IfcPolyline directrix degenerated to zero horizontal length".to_string(),
            ));
        }
        Ok(Self { horizontal, vertical, gradient: None })
    }

    /// Evaluate the placement frame at the given station (cumulative
    /// distance along the horizontal alignment, in file length units).
    /// Extrapolates linearly past either end.
    pub fn evaluate(&self, station: f64) -> AlignmentFrame {
        self.frame_at(station, station)
    }

    fn frame_at(&self, horizontal: f64, vertical: f64) -> AlignmentFrame {
        let (x, y, heading) = self.evaluate_horizontal(horizontal);
        let (z, slope) = self.evaluate_vertical_frame(vertical);
        let cos_h = heading.cos();
        let sin_h = heading.sin();
        let right = Vector3::new(sin_h, -cos_h, 0.0);
        let up = Vector3::new(0.0, 0.0, 1.0);
        let n = (1.0 + slope * slope).sqrt();
        let (n, dz) = if n.is_finite() {
            (n, slope / n)
        } else {
            (slope.abs(), slope.signum())
        };
        let tangent = Vector3::new(cos_h / n, sin_h / n, dz);
        AlignmentFrame {
            origin: Point3::new(x, y, z),
            right,
            up,
            tangent,
        }
    }

    /// Cant (roll about the 3D tangent) at the given station, in
    /// radians. Stable stub that always returns 0: the parser does not
    /// traverse the off-axis `IfcAlignment2DCant` relationship, so no
    /// cant is ever authored on the curve. Kept as the seam the
    /// `SectionedSolidHorizontalProcessor` reads (its cross-section roll
    /// step is a no-op while this returns 0) so cant can be wired later
    /// without touching the processor.
    pub fn cant_angle(&self, _station: f64) -> f64 {
        0.0
    }

    /// `(height, slope)` at `station` on the vertical profile, or `(0, 0)`.
    pub(crate) fn evaluate_vertical_frame(&self, station: f64) -> (f64, f64) {
        if let Some(profile) = &self.gradient {
            return profile.evaluate(station + profile.first_station());
        }
        let Some(first) = self.vertical.first() else {
            return (0.0, 0.0);
        };
        let mut before: Option<&VSeg> = None;
        for seg in &self.vertical {
            let start = v_start(seg);
            let length = v_length(seg);
            if station >= start && station <= start + length {
                let local = (station - start).max(0.0).min(length);
                return v_eval(seg, local);
            }
            if start + length < station {
                before = Some(seg);
            }
        }
        let after = self.vertical.iter().find(|seg| v_start(seg) > station);
        let seg = match (before, after) {
            (Some(b), Some(a)) => {
                let gap_before = station - (v_start(b) + v_length(b));
                let gap_after = v_start(a) - station;
                if gap_after < gap_before { a } else { b }
            }
            (Some(b), None) => b,
            (None, Some(a)) => a,
            (None, None) => first,
        };
        if v_start(seg) > station {
            let (z0, g0) = v_eval(seg, 0.0);
            (z0 + g0 * (station - v_start(seg)), g0)
        } else {
            let length = v_length(seg);
            let (z_end, slope) = v_eval(seg, length);
            (z_end + slope * (station - (v_start(seg) + length)), slope)
        }
    }

    fn evaluate_horizontal(&self, station: f64) -> (f64, f64, f64) {
        if self.horizontal.is_empty() {
            return (0.0, 0.0, 0.0);
        }
        // Match the basis sampler: the incoming edge owns the exact knot only.
        let index = self
            .horizontal
            .partition_point(|seg| !(station <= h_cum_start(seg) + h_length(seg)));
        if let Some(seg) = self.horizontal.get(index) {
            let len = h_length(seg);
            let local = (station - h_cum_start(seg)).max(0.0).min(len);
            return h_eval(seg, local);
        }
        // Not empty: that case returned at the top.
        let last = self.horizontal.last().unwrap();
        let len = h_length(last);
        let (x, y, h) = h_eval(last, len);
        let extra = station - (h_cum_start(last) + len);
        (x + extra * h.cos(), y + extra * h.sin(), h)
    }
}

#[cfg(test)]
#[path = "alignment_tests.rs"]
mod tests;
