// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::output_cap::SymbolicAccumulator;
use super::rebase::RenderFrameRebase;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use ifc_lite_geometry::GridAxisReader;

use super::primitives::{SymbolicGridAxis, SymbolicPolyline, SymbolicText};
use super::transform::Transform2D;

// ────────────────────────────────────────────────────────────────────────────
// Grid extraction (axis lines + bubble/tag pairs).
// ────────────────────────────────────────────────────────────────────────────

const BUBBLE_OFFSET_M: f32 = 1.2;
/// Below this an axis has no direction to stand a bubble off along.
const MIN_AXIS_LENGTH_M: f32 = 1e-4;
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
    curves: &mut GridAxisReader,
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

            let Some(curve_ref) = axis.ref_at(slot::IfcGridAxis::AXIS_CURVE) else {
                continue;
            };
            let Ok(curve) = decoder.decode_by_id(curve_ref) else {
                continue;
            };
            let Some(course) = curves.points(&curve, decoder) else {
                continue;
            };
            let course: Vec<(f32, f32)> = course
                .iter()
                .map(|p| transform.transform_point(p[0] * unit_scale, p[1] * unit_scale))
                .map(|(x, y)| rebase.plan(x, y))
                .collect();
            // Same finiteness hazard as items.rs's polyline/curve paths and
            // fill.rs's boundary rings (a non-finite STEP REAL survives
            // unsanitized to here). Dropping one point would draw the axis
            // along a line it does not follow, so a non-finite point drops the
            // whole axis (grid_express_id, bubbles included), matching items.rs's
            // whole-item IfcCircle convention rather than the per-point one.
            if !course.iter().all(|p| p.0.is_finite() && p.1.is_finite()) {
                continue;
            }
            let (Some(&a), Some(&b)) = (course.first(), course.last()) else {
                continue;
            };
            let world_y = rebase.elevation(transform.tz);

            // Compact server-friendly entry: the ends of the axis. Its course is
            // the polyline below.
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
                points: course.iter().flat_map(|p| [p.0, p.1]).collect(),
                closed: false,
                world_y,
                representation: "Axis".to_string(),
            });

            // A bubble stands off each end along the axis's own direction there.
            // An axis that closes on itself has one place to label, not two.
            if let Some((nx, ny)) = direction_from(a, course.iter()) {
                emit_bubble(
                    axis_id,
                    a.0 - nx * BUBBLE_OFFSET_M,
                    a.1 - ny * BUBBLE_OFFSET_M,
                    world_y,
                    &tag,
                    out,
                );
            }
            let closed = course.len() > 2 && (b.0 - a.0).hypot(b.1 - a.1) < MIN_AXIS_LENGTH_M;
            if let Some((nx, ny)) = direction_from(b, course.iter().rev()).filter(|_| !closed) {
                emit_bubble(
                    axis_id,
                    b.0 - nx * BUBBLE_OFFSET_M,
                    b.1 - ny * BUBBLE_OFFSET_M,
                    world_y,
                    &tag,
                    out,
                );
            }
        }
    }
}

/// Unit direction from an end of an axis to the first of `course` that is away
/// from it, or `None` when the axis has no length.
fn direction_from<'a>(
    end: (f32, f32),
    mut course: impl Iterator<Item = &'a (f32, f32)>,
) -> Option<(f32, f32)> {
    course.find_map(|p| {
        let (dx, dy) = (p.0 - end.0, p.1 - end.1);
        let len = (dx * dx + dy * dy).sqrt();
        (len >= MIN_AXIS_LENGTH_M).then(|| (dx / len, dy / len))
    })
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
