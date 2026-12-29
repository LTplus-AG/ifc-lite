// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! IFC4x1 horizontal and vertical alignment segment parsers using typed
//! [`ifc_lite_core::slot`] attribute accessors.

use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use std::sync::OnceLock;

use super::segments::{HSeg, TransitionKind, VSeg};
use crate::{Error, Result};

macro_rules! ifc_type_fn {
    ($name:ident, $literal:expr) => {
        pub(super) fn $name() -> IfcType {
            static T: OnceLock<IfcType> = OnceLock::new();
            T.get_or_init(|| IfcType::from_str($literal)).clone()
        }
    };
}

ifc_type_fn!(t_alignment_curve, "IFCALIGNMENTCURVE");
ifc_type_fn!(t_alignment_2d_horizontal, "IFCALIGNMENT2DHORIZONTAL");
ifc_type_fn!(t_alignment_2d_horizontal_segment, "IFCALIGNMENT2DHORIZONTALSEGMENT");
ifc_type_fn!(t_alignment_2d_vertical, "IFCALIGNMENT2DVERTICAL");
ifc_type_fn!(t_line_segment_2d, "IFCLINESEGMENT2D");
ifc_type_fn!(t_circular_arc_segment_2d, "IFCCIRCULARARCSEGMENT2D");
ifc_type_fn!(t_transition_curve_segment_2d, "IFCTRANSITIONCURVESEGMENT2D");
ifc_type_fn!(t_ver_seg_line, "IFCALIGNMENT2DVERSEGLINE");
ifc_type_fn!(t_ver_seg_parabolic, "IFCALIGNMENT2DVERSEGPARABOLICARC");
ifc_type_fn!(t_ver_seg_circular, "IFCALIGNMENT2DVERSEGCIRCULARARC");

/// Returns the parsed horizontal segments plus the alignment's `StartDistAlong`
/// (the base chainage at the physical start).
pub(super) fn parse_horizontal(
    h_id: u32,
    decoder: &mut EntityDecoder,
    angle_scale: f64,
    strict: bool,
) -> Result<(Vec<HSeg>, f64)> {
    let h_entity = decoder.decode_by_id(h_id)?;
    if h_entity.ifc_type != t_alignment_2d_horizontal() {
        return Err(Error::geometry_fmt(format_args!(
            "AlignmentCurve.Horizontal #{} is not IfcAlignment2DHorizontal",
            h_id,
        )));
    }
    let start_dist_along = h_entity
        .real_at(slot::IfcAlignment2DHorizontal::START_DIST_ALONG)
        .unwrap_or(0.0);
    if strict
        && h_entity
            .attr(slot::IfcAlignment2DHorizontal::START_DIST_ALONG)
            .is_some_and(|a| !a.is_null() && a.as_float().is_none_or(|v| !v.is_finite()))
    {
        return Err(Error::geometry("Invalid horizontal StartDistAlong"));
    }
    let segs_attr = h_entity
        .attr(slot::IfcAlignment2DHorizontal::SEGMENTS)
        .ok_or_else(|| Error::geometry("IfcAlignment2DHorizontal missing Segments".to_string()))?;
    let seg_refs = segs_attr
        .as_list()
        .ok_or_else(|| Error::geometry("Horizontal Segments must be a list".to_string()))?;

    let mut segments = Vec::with_capacity(seg_refs.len());
    let mut cumulative = 0.0;
    for seg_ref in seg_refs {
        let seg_id = seg_ref.as_entity_ref().ok_or_else(|| {
            Error::geometry("Horizontal segment ref is not an entity reference".to_string())
        })?;
        let (hseg, length) =
            parse_horizontal_segment(seg_id, decoder, angle_scale, strict, cumulative)?;
        cumulative += length;
        segments.push(hseg);
    }
    Ok((segments, start_dist_along))
}

fn parse_horizontal_segment(
    seg_id: u32,
    decoder: &mut EntityDecoder,
    angle_scale: f64,
    strict: bool,
    cumulative: f64,
) -> Result<(HSeg, f64)> {
    let seg = decoder.decode_by_id(seg_id)?;
    if seg.ifc_type != t_alignment_2d_horizontal_segment() {
        return Err(Error::geometry_fmt(format_args!(
            "#{} is not IfcAlignment2DHorizontalSegment",
            seg_id,
        )));
    }
    let curve_id = seg
        .ref_at(slot::IfcAlignment2DHorizontalSegment::CURVE_GEOMETRY)
        .ok_or_else(|| {
            Error::geometry_fmt(format_args!(
                "IfcAlignment2DHorizontalSegment #{} missing CurveGeometry",
                seg_id,
            ))
        })?;
    let curve = decoder.decode_by_id(curve_id)?;
    if curve.ifc_type != t_line_segment_2d()
        && curve.ifc_type != t_circular_arc_segment_2d()
        && curve.ifc_type != t_transition_curve_segment_2d()
    {
        return Err(Error::geometry_fmt(format_args!(
            "Unsupported horizontal curve geometry at #{}: {}",
            curve_id, curve.ifc_type,
        )));
    }

    let sp_id = curve
        .ref_at(slot::IfcCurveSegment2D::START_POINT)
        .ok_or_else(|| Error::geometry_fmt(format_args!("CurveSegment #{} missing StartPoint", curve_id)))?;
    let [sx, sy, _] = decoder.point3(sp_id)?;
    // Canonical admission counts malformed leaves before the stricter 2D policy.
    let start = decoder.decode_by_id(sp_id)?;
    if strict
        && start
            .list_at(slot::IfcCartesianPoint::COORDINATES)
            .is_some_and(|coords| coords.len() != 2)
    {
        return Err(Error::geometry(
            "Horizontal StartPoint must contain two CartesianPoint coordinates",
        ));
    }
    let heading_raw = curve
        .real_at(slot::IfcCurveSegment2D::START_DIRECTION)
        .ok_or_else(|| {
            Error::geometry_fmt(format_args!(
                "CurveSegment #{} missing StartDirection",
                curve_id,
            ))
        })?;
    let heading = heading_raw * angle_scale;
    if strict && !heading.is_finite() {
        return Err(Error::geometry("Nonfinite horizontal heading"));
    }
    let length = curve
        .real_at(slot::IfcCurveSegment2D::SEGMENT_LENGTH)
        .ok_or_else(|| {
            Error::geometry_fmt(format_args!("CurveSegment #{} missing SegmentLength", curve_id))
        })?;
    if !length.is_finite() || length < 0.0 {
        return Err(Error::geometry_fmt(format_args!(
            "CurveSegment #{} has negative/non-finite SegmentLength {}",
            curve_id, length
        )));
    }

    let hseg = if curve.ifc_type == t_line_segment_2d() {
        HSeg::Line {
            sx,
            sy,
            heading,
            length,
            cum_start: cumulative,
        }
    } else if curve.ifc_type == t_circular_arc_segment_2d() {
        parse_circular_arc_segment(&curve, curve_id, sx, sy, heading, length, cumulative)?
    } else {
        parse_transition_segment(&curve, sx, sy, heading, length, cumulative, strict)?
    };
    Ok((hseg, length))
}

fn parse_circular_arc_segment(
    curve: &DecodedEntity,
    curve_id: u32,
    sx: f64,
    sy: f64,
    heading: f64,
    length: f64,
    cumulative: f64,
) -> Result<HSeg> {
    let radius = curve
        .real_at(slot::IfcCircularArcSegment2D::RADIUS)
        .ok_or_else(|| Error::geometry_fmt(format_args!("CircularArcSegment2D #{} missing Radius", curve_id)))?;
    if radius < 1e-12 {
        return Err(Error::geometry_fmt(format_args!(
            "CircularArcSegment2D #{} has non-positive radius {}",
            curve_id, radius,
        )));
    }
    let ccw = curve.logical_at(slot::IfcCircularArcSegment2D::IS_CCW).unwrap_or(false);
    Ok(HSeg::Arc { sx, sy, heading, radius, length, ccw, cum_start: cumulative })
}

fn parse_transition_segment(
    curve: &DecodedEntity,
    sx: f64,
    sy: f64,
    heading: f64,
    length: f64,
    cumulative: f64,
    strict: bool,
) -> Result<HSeg> {
    let kind_name = curve.enum_at(slot::IfcTransitionCurveSegment2D::TRANSITION_CURVE_TYPE);
    if strict
        && !matches!(
            kind_name,
            Some(
                "CLOTHOIDCURVE"
                    | "BLOSSCURVE"
                    | "COSINECURVE"
                    | "SINECURVE"
                    | "CUBICPARABOLA"
                    | "BIQUADRATICPARABOLA"
            )
        )
    {
        return Err(Error::geometry("Unknown TransitionCurveType"));
    }
    let start_radius = curve.real_at(slot::IfcTransitionCurveSegment2D::START_RADIUS);
    let end_radius = curve.real_at(slot::IfcTransitionCurveSegment2D::END_RADIUS);
    let start_ccw = curve
        .logical_at(slot::IfcTransitionCurveSegment2D::IS_START_RADIUS_CCW)
        .unwrap_or(false);
    let end_ccw = curve
        .logical_at(slot::IfcTransitionCurveSegment2D::IS_END_RADIUS_CCW)
        .unwrap_or(false);
    let start_curv = match start_radius {
        Some(r) if r.abs() > 1e-12 => (if start_ccw { 1.0 } else { -1.0 }) / r,
        _ => 0.0,
    };
    let end_curv = match end_radius {
        Some(r) if r.abs() > 1e-12 => (if end_ccw { 1.0 } else { -1.0 }) / r,
        _ => 0.0,
    };
    let kind = kind_name.map(TransitionKind::from_enum).unwrap_or(TransitionKind::Clothoid);
    Ok(HSeg::Transition {
        sx,
        sy,
        heading,
        length,
        start_curv,
        end_curv,
        kind,
        cum_start: cumulative,
    })
}

/// `horizontal_base` is the horizontal alignment's `StartDistAlong`; vertical
/// segment chainages are rebased onto the horizontal 0-origin station axis.
pub(super) fn parse_vertical(
    v_id: u32,
    decoder: &mut EntityDecoder,
    horizontal_base: f64,
    strict: bool,
) -> Result<Vec<VSeg>> {
    let v_entity = decoder.decode_by_id(v_id)?;
    if v_entity.ifc_type != t_alignment_2d_vertical() {
        return Err(Error::geometry_fmt(format_args!(
            "AlignmentCurve.Vertical #{} is not IfcAlignment2DVertical",
            v_id,
        )));
    }
    let segs_attr = v_entity
        .attr(slot::IfcAlignment2DVertical::SEGMENTS)
        .ok_or_else(|| Error::geometry("IfcAlignment2DVertical missing Segments".to_string()))?;
    let seg_refs = segs_attr
        .as_list()
        .ok_or_else(|| Error::geometry("Vertical Segments must be a list".to_string()))?;

    let mut segments = Vec::with_capacity(seg_refs.len());
    for seg_ref in seg_refs {
        let seg_id = seg_ref.as_entity_ref().ok_or_else(|| {
            Error::geometry("Vertical segment ref is not an entity reference".to_string())
        })?;
        segments.push(parse_vertical_segment(seg_id, decoder, horizontal_base, strict)?);
    }
    Ok(segments)
}

fn parse_vertical_segment(
    seg_id: u32,
    decoder: &mut EntityDecoder,
    horizontal_base: f64,
    strict: bool,
) -> Result<VSeg> {
    let seg = decoder.decode_by_id(seg_id)?;
    // Read the shared layout even for unrecognized subtypes in lenient mode.
    let start = seg
        .real_at(slot::IfcAlignment2DVerticalSegment::START_DIST_ALONG.index())
        .ok_or_else(|| {
            Error::geometry_fmt(format_args!(
                "VerticalSegment #{} missing StartDistAlong",
                seg_id,
            ))
        })?
        - horizontal_base;
    let length = seg
        .real_at(slot::IfcAlignment2DVerticalSegment::HORIZONTAL_LENGTH.index())
        .ok_or_else(|| {
            Error::geometry_fmt(format_args!(
                "VerticalSegment #{} missing HorizontalLength",
                seg_id,
            ))
        })?;
    if !length.is_finite() || length < 0.0 {
        return Err(Error::geometry_fmt(format_args!(
            "VerticalSegment #{} has negative/non-finite HorizontalLength {}",
            seg_id, length
        )));
    }
    let h0 = seg
        .real_at(slot::IfcAlignment2DVerticalSegment::START_HEIGHT.index())
        .ok_or_else(|| Error::geometry_fmt(format_args!("VerticalSegment #{} missing StartHeight", seg_id)))?;
    let g0 = seg
        .real_at(slot::IfcAlignment2DVerticalSegment::START_GRADIENT.index())
        .ok_or_else(|| {
            Error::geometry_fmt(format_args!(
                "VerticalSegment #{} missing StartGradient",
                seg_id,
            ))
        })?;

    if seg.ifc_type == t_ver_seg_line() {
        Ok(VSeg::Line { start, length, h0, g0 })
    } else if seg.ifc_type == t_ver_seg_parabolic() {
        let parabola_constant = seg
            .real_at(slot::IfcAlignment2DVerSegParabolicArc::PARABOLA_CONSTANT)
            .ok_or_else(|| {
                Error::geometry_fmt(format_args!(
                    "ParabolicVerSeg #{} missing ParabolaConstant",
                    seg_id,
                ))
            })?;
        if strict && (!parabola_constant.is_finite() || parabola_constant <= 0.0) {
            return Err(Error::geometry_fmt(format_args!(
                "ParabolicVerSeg #{} has invalid ParabolaConstant",
                seg_id
            )));
        }
        let is_convex = seg.logical_at(slot::IfcAlignment2DVerSegParabolicArc::IS_CONVEX).unwrap_or(false);
        Ok(VSeg::Parabolic { start, length, h0, g0, parabola_constant, is_convex })
    } else if seg.ifc_type == t_ver_seg_circular() {
        let radius = seg
            .real_at(slot::IfcAlignment2DVerSegCircularArc::RADIUS)
            .ok_or_else(|| Error::geometry_fmt(format_args!("CircularVerSeg #{} missing Radius", seg_id)))?;
        if strict && (!radius.is_finite() || radius <= 0.0) {
            return Err(Error::geometry_fmt(format_args!("CircularVerSeg #{} has invalid Radius", seg_id)));
        }
        let is_convex = seg.logical_at(slot::IfcAlignment2DVerSegCircularArc::IS_CONVEX).unwrap_or(false);
        Ok(VSeg::CircularArc { start, length, h0, g0, radius, is_convex })
    } else {
        if strict {
            return Err(Error::geometry_fmt(format_args!(
                "Unsupported vertical segment #{}: {}",
                seg_id, seg.ifc_type
            )));
        }
        crate::diag::diag_warn!(
            { vertical_segment = seg_id, ifc_type = %seg.ifc_type,
              "alignment: unknown vertical segment subtype, degrading to a straight gradient" }
            else {
                eprintln!(
                    "[ifc-lite][alignment] vertical segment #{} has unsupported subtype {}; \
                     degrading to a straight gradient segment",
                    seg_id, seg.ifc_type,
                );
            }
        );
        Ok(VSeg::Line { start, length, h0, g0 })
    }
}
