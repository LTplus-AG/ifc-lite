// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::output_cap::SymbolicAccumulator;
use super::rebase::RenderFrameRebase;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use std::collections::HashMap;

use super::conic::Conic;
use super::fill_style::resolve_fill_style;
use super::items_curves::{indexed_poly_curve_points, polyline_points, CurvePoints};
use super::primitives::{SymbolicFillArea, SymbolicFillStyle};
use super::transform::{compose_transforms, push_finite_point, Transform2D};

// ────────────────────────────────────────────────────────────────────────────
// Fill area extraction (IfcAnnotationFillArea).
// ────────────────────────────────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
pub(super) fn extract_annotation_fill_area(
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
    express_id: u32,
    ifc_type: &str,
    rep_identifier: &str,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
    styled_items: &HashMap<u32, Vec<u32>>,
    out: &mut SymbolicAccumulator,
    geometry_item_id: Option<u32>,
) {
    let Some(outer_ref) = item.get_ref(slot::IfcAnnotationFillArea::OUTER_BOUNDARY.index()) else { return };
    let room = out.coordinate_room();
    let outer = extract_curve_ring(outer_ref, decoder, unit_scale, transform, rebase, room);
    let mut points = outer.points;
    if points.len() < 6 {
        return out.charge_undrawn(outer.read);
    }

    let mut holes_offsets: Vec<u32> = Vec::new();
    if let Some(inners_attr) = item.get(slot::IfcAnnotationFillArea::INNER_BOUNDARIES.index()) {
        if let Ok(inner_list) = decoder.resolve_ref_list(inners_attr) {
            for inner in inner_list {
                let room = out.coordinate_room().saturating_sub(points.len());
                let hole =
                    extract_curve_ring(inner.id, decoder, unit_scale, transform, rebase, room);
                if hole.points.len() >= 6 {
                    let vertex_index = (points.len() / 2) as u32;
                    holes_offsets.push(vertex_index);
                    points.extend(hole.points);
                } else {
                    out.charge_undrawn(hole.read);
                }
                // The output has no room left for this fill.
                if points.len() > out.coordinate_room() {
                    return out.charge_undrawn(points.len());
                }
            }
        }
    }

    let style = resolve_fill_style(item.id, styled_items, decoder, unit_scale, transform, rebase);
    // Legacy flat fields, derived from `style` (the only authority).
    let (fill_color, has_hatching, hatch_spacing, hatch_angle) = match style {
        SymbolicFillStyle::None => ([0.0, 0.0, 0.0, 1.0], false, 0.0, 0.0),
        SymbolicFillStyle::Solid { rgba } => (rgba, false, 0.0, 0.0),
        SymbolicFillStyle::Hatch { angle, spacing, line_rgba, .. } => (line_rgba, true, spacing, angle),
    };
    let world_y = rebase.elevation(outer.first_z.unwrap_or(transform.tz));

    out.push_fill_with_provenance(SymbolicFillArea {
        express_id,
        ifc_type: ifc_type.to_string(),
        points,
        holes_offsets,
        style,
        fill_color,
        has_hatching,
        hatch_spacing,
        hatch_angle,
        hatch_angle_secondary: f32::NAN,
        hatch_line_width: 0.0,
        world_y,
        representation: rep_identifier.to_string(),
    }, geometry_item_id);
}

/// Read one ring of `(x, y)` points from any supported boundary curve. The
/// points are empty on unsupported types, on parse failure and for an indexed
/// curve with more than `room` coordinates.
///
/// The elevation the fill carries forward is that of the curve's first vertex,
/// or of a conic's centre in the full composed 3D frame: NaN (unresolved,
/// serialised as `null`) for a conic whose mandatory `Position` is missing.
fn extract_curve_ring(
    curve_id: u32,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
    room: usize,
) -> CurvePoints {
    let Ok(curve) = decoder.decode_by_id(curve_id) else {
        return CurvePoints::default();
    };
    match curve.ifc_type {
        IfcType::IfcPolyline => polyline_points(&curve, decoder, unit_scale, transform, rebase),
        IfcType::IfcIndexedPolyCurve => {
            indexed_poly_curve_points(&curve, decoder, unit_scale, transform, rebase, room)
        }
        IfcType::IfcCircle | IfcType::IfcEllipse => {
            let Some(mut conic) = Conic::read(&curve, decoder, unit_scale) else {
                return CurvePoints::default();
            };
            conic.basis = compose_transforms(transform, &conic.basis);
            let segments = if curve.ifc_type == IfcType::IfcCircle && conic.semi_a < 0.05 { 32 } else { 64 };
            let mut points = Vec::with_capacity(segments * 2);
            for i in 0..segments {
                let theta = (i as f64) * std::f64::consts::TAU / (segments as f64);
                let (wx, wy) = conic.point_at(theta);
                let (px, py) = rebase.plan(wx, wy);
                push_finite_point(&mut points, px, py);
            }
            CurvePoints {
                points,
                first_z: Some(conic.basis.tz),
                read: segments * 2,
            }
        }
        _ => CurvePoints::default(),
    }
}
