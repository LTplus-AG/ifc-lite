// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::output_cap::SymbolicAccumulator;
use super::rebase::RenderFrameRebase;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use std::collections::HashMap;

const _: () = assert!(
    slot::IfcCartesianPointList2D::COORD_LIST.index()
        == slot::IfcCartesianPointList3D::COORD_LIST.index()
);

use super::fill_style::resolve_fill_style;
use super::conic::{conic_basis, Conic};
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
    let mut points = extract_curve_ring(outer_ref, decoder, unit_scale, transform, rebase);
    if points.len() < 6 {
        return;
    }

    let mut holes_offsets: Vec<u32> = Vec::new();
    if let Some(inners_attr) = item.get(slot::IfcAnnotationFillArea::INNER_BOUNDARIES.index()) {
        if let Ok(inner_list) = decoder.resolve_ref_list(inners_attr) {
            for inner in inner_list {
                let hole = extract_curve_ring(inner.id, decoder, unit_scale, transform, rebase);
                if hole.len() >= 6 {
                    let vertex_index = (points.len() / 2) as u32;
                    holes_offsets.push(vertex_index);
                    points.extend(hole);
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
    let world_y = rebase.elevation(sample_curve_world_y(
        outer_ref, decoder, unit_scale, transform,
    ));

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

/// Extract one ring of `(x, y)` points from any supported boundary curve.
/// Returns an empty vec on unsupported types or parse failure.
fn extract_curve_ring(
    curve_id: u32,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
) -> Vec<f32> {
    let Ok(curve) = decoder.decode_by_id(curve_id) else {
        return Vec::new();
    };
    match curve.ifc_type {
        IfcType::IfcPolyline => {
            let Some(points_attr) = curve.attr(slot::IfcPolyline::POINTS) else { return Vec::new() };
            let Ok(point_entities) = decoder.resolve_ref_list(points_attr) else {
                return Vec::new();
            };
            let mut out = Vec::with_capacity(point_entities.len() * 2);
            for pe in point_entities {
                if pe.ifc_type != IfcType::IfcCartesianPoint {
                    continue;
                }
                let Some(coords) = pe.attr(slot::IfcCartesianPoint::COORDINATES).and_then(|a| a.as_list()) else { continue };
                let (wx, wy, _) = transform.transform_coordinates(coords, unit_scale);
                let (px, py) = rebase.plan(wx, wy);
                push_finite_point(&mut out, px, py);
            }
            out
        }
        IfcType::IfcIndexedPolyCurve => {
            let Some(points_ref) = curve.ref_at(slot::IfcIndexedPolyCurve::POINTS) else { return Vec::new() };
            let Ok(points_entity) = decoder.decode_by_id(points_ref) else { return Vec::new() };
            let Some(coord_list_attr) = points_entity.get(slot::IfcCartesianPointList2D::COORD_LIST.index()) else { return Vec::new() };
            let Some(coord_list) = coord_list_attr.as_list() else { return Vec::new() };
            let mut out = Vec::with_capacity(coord_list.len() * 2);
            for tuple in coord_list {
                let Some(coords) = tuple.as_list() else { continue };
                let (wx, wy, _) = transform.transform_coordinates(coords, unit_scale);
                let (px, py) = rebase.plan(wx, wy);
                push_finite_point(&mut out, px, py);
            }
            out
        }
        IfcType::IfcCircle | IfcType::IfcEllipse => {
            let Some(mut conic) = Conic::read(&curve, decoder, unit_scale) else { return Vec::new() };
            conic.basis = compose_transforms(transform, &conic.basis);
            let segments = if curve.ifc_type == IfcType::IfcCircle && conic.semi_a < 0.05 { 32 } else { 64 };
            let mut out = Vec::with_capacity(segments * 2);
            for i in 0..segments {
                let theta = (i as f64) * std::f64::consts::TAU / (segments as f64);
                let (wx, wy) = conic.point_at(theta);
                let (px, py) = rebase.plan(wx, wy);
                push_finite_point(&mut out, px, py);
            }
            out
        }
        _ => Vec::new(),
    }
}

/// Transform the boundary curve's first 3D point so a fill carries its
/// elevation forward. Conic centers use the full composed 3D frame.
/// Returns the ambient elevation for 2D-only curves and NaN (unresolved,
/// serialised as `null`) for a conic whose mandatory `Position` is missing.
fn sample_curve_world_y(
    curve_id: u32,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
) -> f64 {
    let Ok(curve) = decoder.decode_by_id(curve_id) else {
        return transform.tz;
    };
    if matches!(curve.ifc_type, IfcType::IfcCircle | IfcType::IfcEllipse) {
        return compose_transforms(transform, &conic_basis(&curve, decoder, unit_scale)).tz;
    }
    match curve.ifc_type {
        IfcType::IfcPolyline => {
            let Some(points_attr) = curve.attr(slot::IfcPolyline::POINTS) else { return transform.tz };
            let Ok(point_entities) = decoder.resolve_ref_list(points_attr) else { return transform.tz };
            for pe in point_entities {
                if pe.ifc_type != IfcType::IfcCartesianPoint {
                    continue;
                }
                if let Some(coords) = pe.attr(slot::IfcCartesianPoint::COORDINATES).and_then(|a| a.as_list()) {
                    return transform.transform_coordinates(coords, unit_scale).2;
                }
            }
            transform.tz
        }
        IfcType::IfcIndexedPolyCurve => {
            let Some(points_ref) = curve.ref_at(slot::IfcIndexedPolyCurve::POINTS) else { return transform.tz };
            let Ok(points_entity) = decoder.decode_by_id(points_ref) else { return transform.tz };
            let Some(coord_list_attr) = points_entity.get(slot::IfcCartesianPointList2D::COORD_LIST.index()) else { return transform.tz };
            let Some(coord_list) = coord_list_attr.as_list() else { return transform.tz };
            if let Some(first) = coord_list.first().and_then(|v| v.as_list()) {
                return transform.transform_coordinates(first, unit_scale).2;
            }
            transform.tz
        }
        _ => transform.tz,
    }
}
