// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcSectionedSolidHorizontal` — IFC4x1+ infrastructure entity used
//! for roads, bridges, and alignments. A list of cross-sections at
//! authored stations is swept along an `IfcAlignmentCurve` directrix.
//!
//! ## Pipeline
//!
//! 1. Parse an [`crate::AlignmentCurve`] or sample the directrix with the same
//!    basis evaluator used for `IfcLinearPlacement`.
//! 2. Decode every cross-section via `ProfileProcessor` and every
//!    position — IFC4x1 `IfcDistanceExpression` or IFC4x3
//!    `IfcAxis2PlacementLinear` → `IfcPointByDistanceExpression` — into a
//!    structured position (station + lateral / vertical / longitudinal
//!    offsets + `AlongHorizontal`).
//! 3. **Adaptive subdivision** — between each pair of authored stations
//!    we walk the alignment and add intermediate sample stations until
//!    neither the turn nor the chord error of a piece is too large
//!    (`sectioned_pieces.rs`).
//!    This is what lets a sweep authored with only the two endpoints
//!    (e.g. a 134 m guardrail) follow the actual curve instead of being
//!    rendered as a straight chord.
//! 4. For each sample (authored or interpolated) build a placement
//!    frame from the alignment, apply the offsets, then place the
//!    profile vertices in 3D.
//! 5. Stitch the rings into a closed shell: side walls (one quad per
//!    profile edge per consecutive ring pair, split around its centre where
//!    it is twisted, with flat-shaded face normals) plus earcut start- and
//!    end-caps. Every ring of every region is stitched and capped, holes
//!    included (`sectioned_mesh.rs`).
//!
//! ## `FixedAxisVertical`
//!
//! When the flag is `true` (the common case for roads / bridges) the
//! cross-section is kept upright — local +X = horizontal-right of the
//! horizontal-tangent, local +Y = global +Z. When `false` the
//! cross-section follows the 3D tangent: +X is the horizontal
//! perpendicular to the 3D tangent and +Y is the projection of global
//! +Z onto the cross-section plane.
//!
//! ## Cant
//!
//! Roll about the 3D tangent. Read from any `IfcAlignment2DCant`
//! attached to the alignment (deferred — `AlignmentCurve::cant_angle`
//! is wired through but the parser doesn't traverse the off-axis
//! relationship yet; angle defaults to 0).
//!
//! ## IFC spec references
//!
//! - IfcSectionedSolidHorizontal: IFC4x1 §8.6.2.16
//! - IfcDistanceExpression: IFC4x1 §8.7.3.20 (Offset sign convention:
//!   positive `OffsetLateral` = right of travel)
//! - IfcAlignmentCurve: IFC4x1 §8.7.3.10

use crate::math::tol;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use nalgebra::Vector3;

#[path = "sectioned_mesh.rs"]
mod sectioned_mesh;
#[path = "sectioned_positions.rs"]
mod sectioned_positions;
use crate::alignment_arc_length::ArcLengthMap;
use sectioned_positions::PositionAlongDirectrix;
#[path = "sectioned_line_end.rs"]
mod sectioned_line_end;
pub(crate) use sectioned_line_end::{note_line_cuts, take_line_cuts, LineCut};
#[path = "sectioned_pieces.rs"]
mod sectioned_pieces;

#[path = "sectioned_plan.rs"]
pub(crate) mod plan;

use crate::{
    alignment::{station::{ellipse_arc_length, StationCurve}, AlignmentFrame},
    profiles::ProfileProcessor,
    router::GeometryProcessor,
    Error, Mesh, Result, TessellationQuality,
};

/// Loft-sweep processor for `IfcSectionedSolidHorizontal`.
pub struct SectionedSolidHorizontalProcessor {
    profile_processor: ProfileProcessor,
}

impl SectionedSolidHorizontalProcessor {
    pub fn new(schema: IfcSchema) -> Self {
        Self {
            profile_processor: ProfileProcessor::new(schema),
        }
    }

    pub(crate) fn lower(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        quality: TessellationQuality,
    ) -> Result<plan::SectionedPlan> {
        plan::lower(entity, decoder, quality, &self.profile_processor)
    }
}

impl Default for SectionedSolidHorizontalProcessor {
    fn default() -> Self {
        Self::new(IfcSchema::new())
    }
}

impl GeometryProcessor for SectionedSolidHorizontalProcessor {
    fn lower_owned(&self, entity: &DecodedEntity, decoder: &mut EntityDecoder,
        quality: crate::TessellationQuality, rtc_file_units: Option<(f64, f64, f64)>)
        -> Option<crate::Result<crate::program::OwnedConstructor>> {
        use crate::program::constructor::Constructor;
        if rtc_file_units.is_some() { return None; }
        Some(self.lower(entity, decoder, quality).map(|plan| crate::program::OwnedConstructor::new(Constructor::SectionedSolid(plan))))
    }

    fn process(
        &self,
        entity: &DecodedEntity,
        decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        quality: TessellationQuality,
    ) -> Result<Mesh> {
        self.lower(entity, decoder, quality)?.evaluate()
    }

    fn supported_types(&self) -> Vec<IfcType> {
        vec![IfcType::IfcSectionedSolidHorizontal]
    }
}

// --- Frame placement ---

/// The same evaluator supplies both subdivision tangents and final ring centres.
/// Direct bases use the converted distance in file units, including on circles.
struct Directrix<'a, 'src> {
    alignment: Option<&'a StationCurve>,
    entity: &'a DecodedEntity,
    projected: bool,
    decoder: &'a mut EntityDecoder<'src>,
}

impl Directrix<'_, '_> {
    fn evaluate_checked(&mut self, station: f64) -> Result<AlignmentFrame> {
        use crate::placement::linear::{sample_basis, BasisSample};
        if let Some(curve) = self.alignment {
            return curve.evaluate_checked(station);
        }
        let sample = sample_basis(self.entity, station, self.projected, self.decoder)?;
        let (origin, tangent) = match sample {
            BasisSample::Sample(pair) => pair,
            BasisSample::OutOfRange if self.entity.ifc_type == IfcType::IfcPolyline => {
                return Err(crate::alignment::station::range_error());
            }
            BasisSample::OutOfRange => return Err(Error::geometry("Station outside Directrix")),
            BasisSample::Unresolvable => return Err(Error::geometry("Cannot sample Directrix")),
        };
        let up = Vector3::z();
        let right = tangent
            .cross(&up)
            .try_normalize(tol::AXIS_MIN_LEN)
            .ok_or_else(|| Error::geometry("Vertical Directrix has no horizontal heading"))?;
        Ok(AlignmentFrame { origin, right, up, tangent })
    }

    /// Stations between which the curve bends smoothly, ascending. `None` for a
    /// chain of straight edges, where more pieces come closer to nothing but
    /// its corners.
    fn smooth_breaks(&self) -> Option<Vec<f64>> {
        match (self.alignment, &self.entity.ifc_type) {
            (Some(curve), _) => curve.smooth_breaks(),
            (None, IfcType::IfcCircle) => Some(Vec::new()),
            // An ellipse bends most at the ends of its long axis.
            (None, IfcType::IfcEllipse) => {
                let a = self.entity.real_at(slot::IfcEllipse::SEMI_AXIS1)?;
                let b = self.entity.real_at(slot::IfcEllipse::SEMI_AXIS2)?;
                let quarter = ellipse_arc_length(a, b, 0.0, std::f64::consts::FRAC_PI_2);
                Some(vec![quarter, 2.0 * quarter, 3.0 * quarter])
            }
            _ => None,
        }
    }

    /// End of an `IfcPolyline` line in the measure its stations use: the spatial
    /// length, or the horizontal one for `AlongHorizontal`. `None` for another
    /// curve, and for an alignment whose stations mix both measures.
    fn polyline_end(&mut self) -> Result<Option<f64>> {
        if self.entity.ifc_type != IfcType::IfcPolyline {
            return Ok(None);
        }
        match self.alignment {
            Some(curve) => Ok(self.projected.then(|| curve.domain_length())),
            None => Ok(crate::placement::linear::polyline_end(self.entity, self.decoder)?),
        }
    }
}

/// Build the 3D placement frame at `pos`, honouring offsets,
/// `FixedAxisVertical`, and cant (roll about the tangent).
fn compute_frame(
    directrix: &mut Directrix<'_, '_>,
    arc_map: Option<&ArcLengthMap>,
    pos: &PositionAlongDirectrix,
    fixed_axis_vertical: bool,
) -> Result<AlignmentFrame> {
    let station = pos.checked_horizontal_station(arc_map)?;
    let base = directrix.evaluate_checked(station)?;

    // Pick the axis pair used to embed the cross-section in 3D.
    let (mut right, mut up) = if fixed_axis_vertical {
        // Cross-section stays upright. Right is the horizontal
        // perpendicular to the horizontal tangent (already what
        // `AlignmentCurve::evaluate` returns); up is world +Z.
        (base.right, base.up)
    } else {
        // Cross-section plane is perpendicular to the 3D tangent.
        // right = (tangent × world-Z).normalize() — lies in the
        // horizontal plane, perpendicular to the 3D tangent.
        // up = right × tangent — points "up" inside the cross-section
        // plane (the projection of world-Z onto the perpendicular).
        let world_z = Vector3::new(0.0, 0.0, 1.0);
        let right_candidate = base.tangent.cross(&world_z);
        let right_3d = match right_candidate.try_normalize(tol::AXIS_MIN_LEN) {
            Some(r) => r,
            // Tangent nearly vertical — fall back to world +X.
            None => Vector3::new(1.0, 0.0, 0.0),
        };
        let up_3d = right_3d.cross(&base.tangent).normalize();
        (right_3d, up_3d)
    };

    // Cant — roll the (right, up) pair about the 3D tangent by the
    // authored cant angle. No-op for fixtures without cant.
    if let Some(a) = directrix.alignment {
        let roll = a.curve.cant_angle(station);
        if roll.abs() > 1e-9 {
            let (sin_r, cos_r) = roll.sin_cos();
            let new_right = right * cos_r + up * sin_r;
            let new_up = -right * sin_r + up * cos_r;
            right = new_right;
            up = new_up;
        }
    }

    // PointByDistanceExpression offsets use the basis curve's tangent
    // frame, independent of the cross-section orientation and cant.
    let vertical_normal = base.tangent.cross(&(-base.right)).normalize();
    let point_up = if pos.linear { vertical_normal } else { up };
    let point_right = if pos.linear { base.right } else { right };
    let origin = base.origin
        + base.tangent * pos.offset_longitudinal
        + point_right * pos.offset_lateral
        + point_up * pos.offset_vertical;

    if pos.linear && (pos.axis.is_some() || pos.ref_direction.is_some()) {
        // IFC4x3 placement directions are given in the curve frame:
        // X along tangent, Y left of travel, Z vertical normal.
        let [_, y, axis] = crate::axis_projection::linear_placement_axes(
            [base.tangent, -base.right, vertical_normal],
            pos.axis,
            pos.ref_direction,
        )
        .ok_or_else(|| {
            Error::geometry(
                "IfcAxis2PlacementLinear Axis is parallel to its RefDirection".to_string(),
            )
        })?;
        // Profile +X is the placement's local +Y = Axis × RefDirection.
        right = y;
        up = axis;
    } else if pos.linear {
        // IFC4x3 positions the profile in the placement's YZ plane: profile
        // +X is local +Y (left of travel), profile +Y is local +Z (#7584).
        right = -right;
    }

    Ok(AlignmentFrame {
        origin,
        right,
        up,
        tangent: if pos.linear && (pos.axis.is_some() || pos.ref_direction.is_some()) {
            right.cross(&up).normalize()
        } else { base.tangent },
    })
}

/// `true` when `(right, up, tangent)` is a proper rotation, i.e. the profile
/// is placed without mirroring. The IFC4x1 right-of-travel frame is mirrored,
/// so its rings need the opposite winding to face outward.
fn is_proper(frame: &AlignmentFrame) -> bool {
    frame.right.cross(&frame.up).dot(&frame.tangent) > 0.0
}

// --- Subdivision and interpolation ---

fn lerp_position(
    a: &PositionAlongDirectrix,
    b: &PositionAlongDirectrix,
    t: f64,
) -> PositionAlongDirectrix {
    PositionAlongDirectrix {
        distance_along: a.distance_along * (1.0 - t) + b.distance_along * t,
        offset_lateral: a.offset_lateral * (1.0 - t) + b.offset_lateral * t,
        offset_vertical: a.offset_vertical * (1.0 - t) + b.offset_vertical * t,
        offset_longitudinal: a.offset_longitudinal * (1.0 - t)
            + b.offset_longitudinal * t,
        // AlongHorizontal must agree on both endpoints; if they differ
        // we keep `a`'s convention. The IFC schema doesn't permit
        // mixing the two conventions within a single sweep.
        along_horizontal: a.along_horizontal,
        axis: lerp_direction(a.axis, b.axis, t),
        ref_direction: lerp_direction(a.ref_direction, b.ref_direction, t),
        linear: a.linear,
    }
}

fn lerp_direction(a: Option<Vector3<f64>>, b: Option<Vector3<f64>>, t: f64) -> Option<Vector3<f64>> {
    match (a, b) {
        (Some(a), Some(b)) => (a * (1.0 - t) + b * t).try_normalize(tol::DIRECTION_MIN_LEN).or(Some(a)),
        (Some(a), None) => Some(a),
        (None, Some(b)) => Some(b),
        (None, None) => None,
    }
}
