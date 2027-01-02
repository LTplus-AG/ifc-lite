// SPDX-License-Identifier: MPL-2.0

//! Point and heading at any distance along an `IfcCurveSegment`, from its
//! parent curve. The samples of [`try_sample_curve_segment`] only serve as
//! starting points, so a clothoid is integrated over one sample interval at
//! most and the segment spends the sampler's allowance once.

use super::{authored_segment_length, clothoid_interval, read_parent, try_sample_curve_segment, Parent,
    SegmentPlacement, INTEGRATION_STEP_M};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use nalgebra::{Point3, Vector2};

pub(crate) struct SegmentPath {
    parent: Parent,
    /// Parent arc length at the segment's start; `length` is negative where the
    /// segment walks the parent backwards.
    start: f64,
    length: f64,
    /// Turns the parent's frame into the plan.
    turn: f64,
    step: f64,
    samples: Vec<Point3<f64>>,
}

impl SegmentPath {
    /// `None` for a segment without an authored length or with a parent the
    /// sampler does not read, and for a zero-length closing marker.
    pub(crate) fn from_segment(
        segment: &DecodedEntity,
        decoder: &mut EntityDecoder,
    ) -> crate::Result<Option<Self>> {
        if !authored_segment_length(segment, decoder).is_some_and(|length| length > 0.0) {
            return Ok(None);
        }
        let Some(samples) = try_sample_curve_segment(segment, decoder).transpose()? else {
            return Ok(None);
        };
        Ok(Self::with_samples(segment, samples, decoder))
    }

    fn with_samples(segment: &DecodedEntity, samples: Vec<Point3<f64>>, decoder: &mut EntityDecoder) -> Option<Self> {
        let parent = decoder.decode_by_id(segment.ref_at(slot::IfcCurveSegment::PARENT_CURVE)?).ok()?;
        let parent = read_parent(&parent)?;
        let placement = decoder.decode_by_id(segment.ref_at(slot::IfcCurveSegment::PLACEMENT)?).ok()?;
        let (_, heading) = SegmentPlacement::read(&placement)?.origin_and_heading(decoder)?;
        let start = segment.real_at(slot::IfcCurveSegment::SEGMENT_START).unwrap_or(0.0);
        let length = segment.real_at(slot::IfcCurveSegment::SEGMENT_LENGTH)?;
        let turn = heading - travel_heading(&parent, start, length);
        let step = INTEGRATION_STEP_M / decoder.length_unit_scale();
        Some(Self { parent, start, length, turn, step, samples })
    }

    pub(crate) fn length(&self) -> f64 {
        self.length.abs()
    }

    /// Plan position and heading of travel at `distance` in `[0, length()]`.
    pub(crate) fn at(&self, distance: f64) -> (f64, f64, f64) {
        let share = distance / self.length();
        let last = self.samples.len() - 1;
        let nearest = ((share * last as f64).round() as usize).min(last);
        // The sampler's own stations, so its samples are met exactly.
        let from = self.start + self.length * (nearest as f64 / last as f64);
        let to = self.start + self.length * share;
        let d = self.parent.between(from, to, self.step);
        let (sin, cos) = self.turn.sin_cos();
        let base = self.samples[nearest];
        (
            base.x + cos * d.x - sin * d.y,
            base.y + sin * d.x + cos * d.y,
            self.turn + travel_heading(&self.parent, to, self.length),
        )
    }
}

/// Heading of travel in the parent's frame: reversed on a backward walk.
fn travel_heading(parent: &Parent, s: f64, length: f64) -> f64 {
    let along = match *parent {
        Parent::Line => 0.0,
        Parent::Circle { radius } => s / radius + std::f64::consts::FRAC_PI_2,
        Parent::Clothoid { a } => s * s / (2.0 * a * a.abs()),
    };
    if length < 0.0 { along + std::f64::consts::PI } else { along }
}

impl Parent {
    /// From the point at `from` to the one at `to`, in the parent's frame.
    fn between(&self, from: f64, to: f64, step: f64) -> Vector2<f64> {
        if from == to {
            return Vector2::zeros();
        }
        match *self {
            Parent::Clothoid { a } => clothoid_interval(from, to, 1.0 / (2.0 * a * a.abs()), step),
            _ => self.eval(to, step).0 - self.eval(from, step).0,
        }
    }
}
