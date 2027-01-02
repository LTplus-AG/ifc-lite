// SPDX-License-Identifier: MPL-2.0

//! The horizontal line of an `IfcGradientCurve` read from its own segments
//! (line, arc, clothoid) instead of the chords it is sampled to. A chord is
//! off by its sagitta in position and, what matters more for a cross-section,
//! by up to half its turn in heading.

use crate::curve_segment::path::SegmentPath;
use crate::Result;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

pub(crate) struct PlanLine {
    pieces: Vec<SegmentPath>,
    /// Station at the end of each piece.
    ends: Vec<f64>,
}

impl PlanLine {
    /// `None` unless every segment with a length is one [`SegmentPath`] reads.
    pub(super) fn from_base(base: &DecodedEntity, decoder: &mut EntityDecoder) -> Result<Option<Self>> {
        if base.ifc_type != IfcType::IfcCompositeCurve {
            return Ok(None);
        }
        let Some(segments) = base.ref_list_at(slot::IfcCompositeCurve::SEGMENTS) else {
            return Ok(None);
        };
        let (mut pieces, mut ends, mut end) = (Vec::new(), Vec::new(), 0.0);
        for id in segments {
            let segment = decoder.decode_by_id(id)?;
            if crate::curve_segment::authored_segment_length(&segment, decoder) == Some(0.0) {
                continue; // closing marker
            }
            let Some(piece) = SegmentPath::from_segment(&segment, decoder)? else {
                return Ok(None);
            };
            end += piece.length();
            ends.push(end);
            pieces.push(piece);
        }
        Ok((!pieces.is_empty()).then_some(Self { pieces, ends }))
    }

    /// Station at the end of each piece.
    pub(super) fn ends(&self) -> &[f64] {
        &self.ends
    }

    pub(super) fn length(&self) -> f64 {
        self.ends.last().copied().unwrap_or(0.0)
    }

    /// Plan position and heading at `station`, held at both ends. The incoming
    /// piece owns a joint, as in `AlignmentCurve::evaluate_horizontal`.
    pub(super) fn at(&self, station: f64) -> (f64, f64, f64) {
        let i = self.ends.partition_point(|end| *end < station).min(self.pieces.len() - 1);
        let piece = &self.pieces[i];
        let start = if i == 0 { 0.0 } else { self.ends[i - 1] };
        piece.at((station - start).clamp(0.0, piece.length()))
    }
}

#[cfg(test)]
#[path = "plan_line_tests.rs"]
mod tests;
