// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::output_cap::SymbolicAccumulator;
use super::rebase::RenderFrameRebase;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcSchema, IfcType};
use ifc_lite_geometry::{ProfileProcessor, TessellationQuality};

use super::primitives::{SymbolicGridAxis, SymbolicPolyline, SymbolicText};
use super::transform::Transform2D;

// ────────────────────────────────────────────────────────────────────────────
// Grid extraction (axis lines + bubble/tag pairs).
// ────────────────────────────────────────────────────────────────────────────

const BUBBLE_OFFSET_M: f32 = 1.2;
const BUBBLE_CAP_M: f32 = 2.0;
const BUBBLE_TARGET_PX: f32 = 32.0;
const TAG_CAP_M: f32 = 0.7;
const TAG_TARGET_PX: f32 = 14.0;

#[allow(clippy::too_many_arguments)]
pub(super) fn extract_grid(
    grid: &DecodedEntity,
    grid_id: u32,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
    out: &mut SymbolicAccumulator,
) {
    for axis_attr_idx in [
        slot::IfcGrid::U_AXES.index(),
        slot::IfcGrid::V_AXES.index(),
        slot::IfcGrid::W_AXES.index(),
    ] {
        let Some(axes_attr) = grid.get(axis_attr_idx) else { continue };
        let Ok(axes) = decoder.resolve_ref_list(axes_attr) else { continue };
        for axis in axes {
            if out.is_exhausted() { return; }
            if axis.ifc_type != IfcType::IfcGridAxis {
                continue;
            }
            let axis_id = axis.id;
            let tag = axis
                .attr(slot::IfcGridAxis::AXIS_TAG)
                .and_then(|a| a.as_string())
                .unwrap_or("")
                .to_string();

            let Some(curve_ref) = axis.ref_at(slot::IfcGridAxis::AXIS_CURVE) else { continue };
            let Ok(curve) = decoder.decode_by_id(curve_ref) else { continue };
            let Some((p0, p1)) = sample_grid_axis_endpoints(&curve, decoder, unit_scale, transform)
            else {
                continue;
            };

            let a = rebase.plan(p0.0, p0.1);
            let b = rebase.plan(p1.0, p1.1);
            // Same finiteness hazard as items.rs's polyline/curve paths and
            // fill.rs's boundary rings (a non-finite STEP REAL survives
            // unsanitized to here): unlike a multi-point polyline, an axis is
            // exactly two points defining a segment, so there is no partial
            // point to drop — a non-finite endpoint drops the whole axis
            // (grid_express_id, bubbles included), matching items.rs's
            // whole-item IfcCircle convention rather than the per-point one.
            if !a.0.is_finite() || !a.1.is_finite() || !b.0.is_finite() || !b.1.is_finite() {
                continue;
            }
            let world_y = rebase.elevation(transform.tz);

            // Compact server-friendly entry — keeps the existing endpoint-pair shape.
            out.push_grid_axis(SymbolicGridAxis {
                express_id: axis_id,
                grid_express_id: grid_id,
                tag: tag.clone(),
                endpoints: [a.0, a.1, b.0, b.1],
                world_y,
            });

            // Axis line (browser pipeline: SymbolicPolyline + bubble texts).
            out.push_polyline(SymbolicPolyline {
                express_id: axis_id,
                ifc_type: "IfcGridAxis".to_string(),
                points: vec![a.0, a.1, b.0, b.1],
                closed: false,
                world_y,
                representation: "Axis".to_string(),
            });

            // Unit direction along the axis for bubble offset.
            let dx = b.0 - a.0;
            let dy = b.1 - a.1;
            let len = (dx * dx + dy * dy).sqrt();
            if len < 1e-4 {
                continue;
            }
            let nx = dx / len;
            let ny = dy / len;

            let cx0 = a.0 - nx * BUBBLE_OFFSET_M;
            let cy0 = a.1 - ny * BUBBLE_OFFSET_M;
            emit_bubble(axis_id, cx0, cy0, world_y, &tag, out);

            let cx1 = b.0 + nx * BUBBLE_OFFSET_M;
            let cy1 = b.1 + ny * BUBBLE_OFFSET_M;
            emit_bubble(axis_id, cx1, cy1, world_y, &tag, out);
        }
    }
}

/// Emit a bubble (transparent interior + black outline ○ + tag text) as
/// two stacked text instances. The shader's per-instance `target_px` keeps
/// them at the right relative size at every zoom level.
fn emit_bubble(axis_id: u32, cx: f32, cy: f32, world_y: f32, tag: &str, out: &mut SymbolicAccumulator) {
    out.push_text(SymbolicText {
        express_id: axis_id,
        ifc_type: "IfcGridAxis".to_string(),
        x: cx,
        y: cy,
        dir_x: 1.0,
        dir_y: 0.0,
        height: BUBBLE_CAP_M,
        content: "\u{25EF}".to_string(),
        alignment: "center".to_string(),
        world_y,
        color: [0.0, 0.0, 0.0, 1.0],
        target_px: BUBBLE_TARGET_PX,
        representation: "Axis".to_string(),
    });
    out.push_text(SymbolicText {
        express_id: axis_id,
        ifc_type: "IfcGridAxis".to_string(),
        x: cx,
        y: cy,
        dir_x: 1.0,
        dir_y: 0.0,
        height: TAG_CAP_M,
        content: tag.to_string(),
        alignment: "center".to_string(),
        world_y,
        color: [0.0, 0.0, 0.0, 1.0],
        target_px: TAG_TARGET_PX,
        representation: "Axis".to_string(),
    });
}

/// Sample the two endpoints of an `IfcGridAxis` curve: the first and last
/// points of an `IfcPolyline`, or of an `IfcIndexedPolyCurve` (what Revit's
/// IFC4 export writes, #14108) in the order its `Segments` run.
fn sample_grid_axis_endpoints(
    curve: &DecodedEntity,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
) -> Option<((f64, f64), (f64, f64))> {
    if curve.ifc_type == IfcType::IfcIndexedPolyCurve {
        let points = ProfileProcessor::new(IfcSchema::new())
            .get_curve_points(curve, decoder, TessellationQuality::Medium)
            .ok()?;
        let [first, .., last] = points.as_slice() else {
            return None;
        };
        let place = |x: f64, y: f64| transform.transform_point(x * unit_scale, y * unit_scale);
        return Some((place(first.x, first.y), place(last.x, last.y)));
    }
    if curve.ifc_type != IfcType::IfcPolyline {
        return None;
    }
    let pts_attr = curve.attr(slot::IfcPolyline::POINTS)?;
    let point_entities = decoder.resolve_ref_list(pts_attr).ok()?;
    if point_entities.len() < 2 {
        return None;
    }
    let extract = |pe: &DecodedEntity| -> Option<(f64, f64)> {
        if pe.ifc_type != IfcType::IfcCartesianPoint {
            return None;
        }
        let coords = pe.attr(slot::IfcCartesianPoint::COORDINATES)?.as_list()?;
        let [x, y, ..] = coords else {
            return None;
        };
        let x = x.as_float()? * unit_scale;
        let y = y.as_float()? * unit_scale;
        Some(transform.transform_point(x, y))
    };
    let first = extract(&point_entities[0])?;
    let last = extract(&point_entities[point_entities.len() - 1])?;
    Some((first, last))
}
