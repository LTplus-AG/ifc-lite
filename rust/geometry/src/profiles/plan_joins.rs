// SPDX-License-Identifier: MPL-2.0
//! Edge indices in the sampled point chain, before projecting onto the plan.
//! Only a connector between two segments can borrow a heading. A chord
//! internal to an authored segment keeps its own heading even at 1 mm.
use super::ProfileProcessor;
use crate::{math::tol, Point3, Result, TessellationQuality};
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType};

#[derive(Default)]
pub(crate) struct PlanJoins {
    pub(crate) transition: bool,
    pub(crate) edges: Vec<usize>,
}

impl PlanJoins {
    pub(crate) fn sample(
        curve: &DecodedEntity, decoder: &mut EntityDecoder,
    ) -> Result<(Vec<Point3<f64>>, Self)> {
        let processor = ProfileProcessor::new(IfcSchema::new());
        processor.set_tessellation_quality(TessellationQuality::Medium);
        let _budget = crate::curve_segment::budget::scope();
        let mut joins = Self::default();
        let points = processor.get_curve_points_with_depth(curve, decoder, 0, Some(&mut joins))?;
        Ok((points, joins))
    }

    pub(super) fn continues(segment: &DecodedEntity) -> bool {
        let transition = match segment.ifc_type {
            IfcType::IfcCurveSegment => slot::IfcCurveSegment::TRANSITION,
            IfcType::IfcCompositeCurveSegment => slot::IfcCompositeCurveSegment::TRANSITION,
            _ => return false,
        };
        matches!(segment.enum_at(transition),
            Some("CONTINUOUS" | "CONTSAMEGRADIENT" | "CONTSAMEGRADIENTSAMECURVATURE"))
    }

    pub(super) fn segment(&mut self, segment: &DecodedEntity, decoder: &mut EntityDecoder) {
        if !self.transition {
            self.transition = segment.ref_at(slot::IfcCurveSegment::PARENT_CURVE)
                .and_then(|id| decoder.decode_by_id(id).ok())
                .is_some_and(|p| matches!(p.ifc_type,
                    IfcType::IfcSecondOrderPolynomialSpiral | IfcType::IfcThirdOrderPolynomialSpiral
                    | IfcType::IfcSeventhOrderPolynomialSpiral | IfcType::IfcSineSpiral
                    | IfcType::IfcCosineSpiral | IfcType::IfcPolynomialCurve));
        }
    }

    /// A nested composite contributes all but its first point after a
    /// preceding segment. If that changes the first edge, its origin is
    /// ambiguous. Leave it unmarked. Reversal maps edge i to n - 2 - i.
    pub(super) fn append(
        &mut self, mut child: Self, prefix: &[Point3<f64>], points: &[Point3<f64>], forward: bool,
    ) {
        self.transition |= child.transition;
        if !forward {
            child.edges.reverse();
            for edge in &mut child.edges {
                *edge = points.len() - 2 - *edge;
            }
        }
        let replaced = prefix.last().zip(points.first())
            .is_some_and(|(a, b)| (a - b).norm() > tol::POINT_COINCIDENT_EPS);
        let offset = prefix.len().saturating_sub(1);
        self.edges.extend(child.edges.into_iter()
            .filter(|&i| i != 0 || !replaced).map(|i| offset + i));
    }
}
