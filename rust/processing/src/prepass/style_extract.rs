// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Styled-item resolution chain shared by the prepass and appearance resolvers.

use crate::style::GeometryStyleInfo;
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder};
use rustc_hash::FxHashMap;

/// Resolve a geometry-attached `IfcStyledItem` into the style index with
/// first-wins precedence per geometry id (file order = authored intent).
pub(crate) fn collect_geometry_style_info(
    geometry_styles: &mut FxHashMap<u32, GeometryStyleInfo>,
    styled_item: &DecodedEntity,
    decoder: &mut EntityDecoder,
) {
    let Some(geometry_id) = styled_item.get_ref(slot::IfcStyledItem::ITEM.index()) else {
        return;
    };
    if geometry_styles.contains_key(&geometry_id) {
        return;
    }
    if let Some(style_info) = extract_style_info_from_styled_item(styled_item, decoder) {
        geometry_styles.insert(geometry_id, style_info);
    }
}

/// Extract colour + name from an `IfcStyledItem` by traversing its style
/// references (directly or through `IfcPresentationStyleAssignment`).
pub(crate) fn extract_style_info_from_styled_item(
    styled_item: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<GeometryStyleInfo> {
    surface_style_from_styled_item(styled_item, decoder)
        .map(|(_, info)| info)
        .or_else(|| crate::style::fill::fill_style_from_styled_item(styled_item, decoder))
}

/// Canonical first valid rendering style, also used when authoring clones its
/// non-albedo properties instead of discarding them (#4260).
pub(crate) fn surface_style_from_styled_item(
    styled_item: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<(u32, GeometryStyleInfo)> {
    for style_id in styled_item.get_refs(slot::IfcStyledItem::STYLES.index())? {
        if let Ok(style) = decoder.decode_by_id(style_id) {
            if let Some(inner_refs) =
                style.get_refs(slot::IfcPresentationStyleAssignment::STYLES.index())
            {
                for inner_id in inner_refs {
                    if let Some(info) = extract_surface_style_info(inner_id, decoder) {
                        return Some((inner_id, info));
                    }
                }
            }
            if let Some(info) = extract_surface_style_info(style_id, decoder) {
                return Some((style_id, info));
            }
        }
    }
    None
}

/// Extract colour + style name from an `IfcSurfaceStyle`. Colour resolution is
/// the canonical [`crate::style::extract_surface_style_colors`], shared with
/// the browser pre-pass so the server and viewer can't disagree on
/// `SurfaceColour` vs `DiffuseColour` precedence (#997).
fn extract_surface_style_info(
    style_id: u32,
    decoder: &mut EntityDecoder,
) -> Option<GeometryStyleInfo> {
    let style = decoder.decode_by_id(style_id).ok()?;
    let material_name = normalize_style_name(style.get_string(slot::IfcSurfaceStyle::NAME.index()));
    let (color, shading_color) = crate::style::extract_surface_style_colors(style_id, decoder)?;
    Some(GeometryStyleInfo {
        color,
        shading_color,
        material_name,
    })
}

fn normalize_style_name(raw: Option<&str>) -> Option<String> {
    let name = ifc_lite_core::optional_text(raw)?;
    if name.eq_ignore_ascii_case("<unnamed>") || name.eq_ignore_ascii_case("unnamed") {
        return None;
    }
    Some(name.to_string())
}
