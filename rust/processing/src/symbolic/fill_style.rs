// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The authored style of an `IfcAnnotationFillArea`: none, solid or hatched.
//!
//! IFC references: `IfcFillAreaStyle` (`FillStyles` is a set of
//! `IfcFillStyleSelect`), `IfcFillAreaStyleHatching` (`HatchLineAppearance`,
//! `StartOfNextHatchLine`, `HatchLineAngle` in `PLANEANGLEUNIT`),
//! `IfcDraughtingPreDefinedColour` (eight named colours).

use super::primitives::SymbolicFillStyle;
use super::rebase::RenderFrameRebase;
use super::transform::Transform2D;
use crate::style::fill::colour_rgba;
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcType};
use std::collections::HashMap;

/// Resolve the style of fill item `item_id`: the first `IfcFillAreaStyle` in
/// its styled-item list that has a usable entry (see [`SymbolicFillStyle`] for
/// precedence). Styles of other kinds are skipped, as the colour reader does.
pub(super) fn resolve_fill_style(
    item_id: u32,
    styled_items: &HashMap<u32, Vec<u32>>,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
) -> SymbolicFillStyle {
    let Some(style_refs) = styled_items.get(&item_id) else {
        return SymbolicFillStyle::None;
    };
    for style_ref in style_refs {
        let Ok(style) = decoder.decode_by_id(*style_ref) else {
            continue;
        };
        if style.ifc_type != IfcType::IfcFillAreaStyle {
            continue;
        }
        let resolved = from_fill_area_style(&style, decoder, unit_scale, transform, rebase);
        if resolved != SymbolicFillStyle::None {
            return resolved;
        }
    }
    SymbolicFillStyle::None
}

fn from_fill_area_style(
    style: &DecodedEntity,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
) -> SymbolicFillStyle {
    let Some(entries) = style.get_refs(1) else {
        return SymbolicFillStyle::None;
    };
    let mut colour: Option<[f32; 4]> = None;
    let mut hatch: Option<(f32, f32, Option<[f32; 4]>)> = None;
    for id in entries {
        let Ok(entry) = decoder.decode_by_id(id) else {
            continue;
        };
        if entry.ifc_type == IfcType::IfcFillAreaStyleHatching {
            if hatch.is_none() {
                hatch = read_hatching(&entry, decoder, unit_scale, transform, rebase);
            }
        } else if colour.is_none() {
            colour = colour_rgba(&entry);
        }
    }
    match (hatch, colour) {
        // The colour beside a hatching is its BACKGROUND, never the line
        // colour (the `IfcFillAreaStyle` definition, quoted in `SymbolicFillStyle`).
        (Some((angle, spacing, line)), background) => SymbolicFillStyle::Hatch {
            angle,
            spacing,
            line_rgba: line.unwrap_or([0.0, 0.0, 0.0, 1.0]),
            background_rgba: background,
        },
        (None, Some(rgba)) => SymbolicFillStyle::Solid { rgba },
        (None, None) => SymbolicFillStyle::None,
    }
}

/// `(angle radians in plan frame, spacing metres, line colour)`; `None` when
/// the hatching cannot be drawn (no angle, no positive finite spacing).
fn read_hatching(
    hatching: &DecodedEntity,
    decoder: &mut EntityDecoder,
    unit_scale: f64,
    transform: &Transform2D,
    rebase: RenderFrameRebase,
) -> Option<(f32, f32, Option<[f32; 4]>)> {
    // HatchLineAngle (attribute 4) is in the file's PLANEANGLEUNIT. It is
    // relative to the local X axis of the annotation, which the placement
    // chain carries into the world and `rebase` into the plan pair.
    let angle = hatching.get_float(4)? * decoder.plane_angle_to_radians();
    if !angle.is_finite() {
        return None;
    }
    let (dx, dy) = (angle.cos(), angle.sin());
    let o = transform.transform_point3(0.0, 0.0, 0.0);
    let t = transform.transform_point3(dx, dy, 0.0);
    let (wx, wy) = (t.0 - o.0, t.1 - o.1);
    let norm = wx.hypot(wy);
    if !norm.is_finite() || norm <= 1e-12 {
        return None; // the annotation stands on edge in plan: no plan direction
    }
    let (px, py) = rebase.plan_direction(wx / norm, wy / norm);
    let plan_angle = (py as f64).atan2(px as f64);

    // StartOfNextHatchLine (attribute 1): IfcPositiveLengthMeasure is the
    // perpendicular distance; IfcOneDirectionRepeatFactor holds an IfcVector
    // offset to the next line, whose perpendicular component is the distance.
    let start = hatching.get(1)?;
    let spacing = if let Some(id) = start.as_entity_ref() {
        // IFC4 takes an IfcVector directly; IFC2x3 and older writers wrap it
        // in a repeat factor.
        let factor = decoder.decode_by_id(id).ok()?;
        let vector = match factor.ifc_type {
            IfcType::IfcVector => factor,
            IfcType::IfcOneDirectionRepeatFactor | IfcType::IfcTwoDirectionRepeatFactor => {
                decoder.decode_by_id(factor.get_ref(0)?).ok()?
            }
            _ => return None,
        };
        // The canonical direction read: 2 or 3 finite ratios, no defaulted component.
        let [rx, ry, _] = decoder.direction3(vector.get_ref(0)?).ok()?;
        let rnorm = rx.hypot(ry);
        if !rnorm.is_finite() || rnorm <= 0.0 {
            return None;
        }
        // |offset x hatch direction|. The offset's ratios and the hatch
        // direction `(dx, dy)` are both in the annotation's local X/Y axes (the
        // frame `HatchLineAngle` is measured in), not in axes turned with the
        // hatch, so the perpendicular component is their cross product.
        vector.get(1)?.as_float()?.abs() * unit_scale * ((rx * dy - ry * dx) / rnorm).abs()
    } else {
        start.as_float()?.abs() * unit_scale
    };
    if !(spacing.is_finite() && spacing > 0.0) {
        return None;
    }

    let line = hatching
        .get_ref(0)
        .and_then(|id| decoder.decode_by_id(id).ok())
        .filter(|curve_style| curve_style.ifc_type == IfcType::IfcCurveStyle)
        .and_then(|curve_style| curve_style.get_ref(3))
        .and_then(|id| decoder.decode_by_id(id).ok())
        .and_then(|c| colour_rgba(&c));
    Some((plan_angle as f32, spacing as f32, line))
}
