// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::output_cap::SymbolicAccumulator;
use super::rebase::RenderFrameRebase;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};
use std::collections::HashMap;

use super::color::resolve_color_via_styles;
use super::primitives::{SymbolicText};
use super::transform::{compose_transforms, is_refused, parse_axis2_placement_2d, Transform2D};

// ────────────────────────────────────────────────────────────────────────────
// Text extraction (IfcTextLiteral / IfcTextLiteralWithExtent).
// ────────────────────────────────────────────────────────────────────────────

#[allow(clippy::too_many_arguments)]
pub(super) fn extract_text_literal(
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
) {
    let content = match item.get(slot::IfcTextLiteral::LITERAL.index()).and_then(|a| a.as_string()) {
        Some(s) => s.to_string(),
        None => return,
    };

    // `Placement` (IfcTextLiteral attribute 1) is MANDATORY per schema — not
    // OPTIONAL like IfcProduct.ObjectPlacement (see transform.rs). A dangling
    // ref or an absent/null attribute here is malformed data, not a
    // legitimate zero, so both are genuine failures (#2256).
    let placement_transform = match item.get_ref(slot::IfcTextLiteral::PLACEMENT.index()) {
        Some(p_ref) => match decoder.decode_by_id(p_ref) {
            Ok(p) => parse_axis2_placement_2d(&p, decoder, unit_scale),
            Err(e) => Transform2D::undecodable(&e), // refused (#7678), or dangling (#2256)
        },
        None => Transform2D::unresolved(), // mandatory attr absent (#2256)
    };
    let composed = compose_transforms(transform, &placement_transform);

    const CAP_TO_BOX_RATIO: f64 = 0.7;
    const FALLBACK_CAP_HEIGHT_M: f64 = 0.18;
    let fallback_height = FALLBACK_CAP_HEIGHT_M / unit_scale.max(1e-6);
    let extent_ref = if item.ifc_type == IfcType::IfcTextLiteralWithExtent {
        item.ref_at(slot::IfcTextLiteralWithExtent::EXTENT)
    } else {
        None
    };
    let height_model_units = match extent_ref.map(|r| decoder.decode_by_id(r)) {
        Some(Ok(extent)) => extent
            .get(slot::IfcPlanarExtent::SIZE_IN_Y.index())
            .and_then(|a| a.as_float())
            .map_or(fallback_height, |h| h * CAP_TO_BOX_RATIO),
        // A refused extent drops the text (#7678 D15) rather than drawing it
        // at a fabricated default height.
        Some(Err(e)) if is_refused(&e) => return,
        Some(Err(_)) | None => fallback_height,
    };

    let alignment = if item.ifc_type == IfcType::IfcTextLiteralWithExtent {
        item.attr(slot::IfcTextLiteralWithExtent::BOX_ALIGNMENT)
            .and_then(|a| a.as_string())
            .unwrap_or("")
            .to_string()
    } else {
        String::new()
    };

    let (wx, wy) = composed.transform_point(0.0, 0.0);
    let plan = rebase.plan(wx, wy);
    // Same finiteness hazard as items.rs's polyline/curve paths and fill.rs's
    // boundary rings: a malformed STEP REAL (e.g. `1.E400`) in the placement
    // chain reaches here as Infinity/NaN. Unlike `tz` (which legitimately
    // carries `f32::NAN` as the "unresolved placement" sentinel via
    // `Transform2D::unresolved()`), `tx`/`ty` never do — identity leaves them
    // at 0.0 — so a non-finite (x, y) here is genuine malformed data, not a
    // sentinel, and the whole text item is dropped rather than emitted with
    // a corrupt position.
    if !plan.0.is_finite() || !plan.1.is_finite() {
        return;
    }
    let raw_scale = composed.scale();
    // Height keeps a ZERO scale (the glyph collapses exactly as the symbol does);
    // only a non-finite scale falls back. The direction below needs the stricter
    // positive test, since it divides.
    let text_scale = if raw_scale.is_finite() { raw_scale } else { 1.0 };
    // The glyph height has to pick that same scale up here: a height never
    // passes through `transform_point`. A finite f64 past f32's range (or a
    // negative extent) is no glyph height; serialized it would be JSON `null`,
    // which `SymbolicDataWithProvenance` cannot read back from a cache.
    let height = (height_model_units * unit_scale * text_scale) as f32;
    if !(height.is_finite() && height >= 0.0) {
        return;
    }
    // Only the X-axis column (m00, m10) feeds the direction — NOT the Y
    // column, which is where a mirroring MappingTarget's reflection lives
    // (see `resolve_mapping_target`). Glyphs therefore stay
    // readable (non-mirrored) under a mirroring transform, same as before
    // #1994: Axis1 is unaffected by an Axis2 mirror by construction, so this
    // is not a special case — it falls out of reading only the X column.
    //
    // Through `plan_direction` for the same reason the anchor goes through
    // `plan`: the frame can carry a rotation (a site-local response removes
    // the site's yaw from its meshes), and a baseline left in world axes
    // would have the glyphs running across a wall that is no longer parallel
    // to them (#4706). It applies the handedness flip this used to spell
    // inline as the minus on `m10`.
    let baseline_length = composed.m00.hypot(composed.m10);
    let dir = if baseline_length.is_finite() && baseline_length > 0.0 {
        rebase.plan_direction(composed.m00 / baseline_length, composed.m10 / baseline_length)
    } else {
        // The degenerate-transform fallback is a RENDER-frame default ("read
        // left to right"), not a world direction, so it is not re-based.
        (1.0, 0.0)
    };
    let color = resolve_color_via_styles(item.id, styled_items, decoder)
        .unwrap_or([0.05, 0.05, 0.05, 1.0]);

    out.push_text(SymbolicText {
        express_id,
        ifc_type: ifc_type.to_string(),
        x: plan.0,
        y: plan.1,
        // Direction must stay UNIT: `composed`'s linear block can carry a
        // mapped-item Scale (#1985), and consumers read this pair as a bare
        // direction vector. Any scale that is not finite and positive (a
        // degenerate transform) falls back to +X rather than emitting NaN.
        dir_x: dir.0,
        dir_y: dir.1,
        height,
        content,
        alignment,
        world_y: rebase.elevation(composed.tz),
        color,
        target_px: 0.0,
        representation: rep_identifier.to_string(),
    });
}
