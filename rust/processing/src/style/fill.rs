// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Canonical fill-area colour leaf shared by symbolic and 3D annotations.
use ifc_lite_core::{slot, DecodedEntity, EntityDecoder, IfcType};

pub(crate) fn extract_color_from_fill_area_style(
    style: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<[f32; 4]> {
    for fs_ref in style.get_refs(slot::IfcFillAreaStyle::FILL_STYLES.index())? {
        let Ok(fs) = decoder.decode_by_id(fs_ref) else {
            continue;
        };
        if let Some(rgba) = colour_rgba(&fs) {
            return Some(rgba);
        }
    }
    None
}

/// sRGB of an `IfcColour` select member: an `IfcColourRgb`, or an
/// `IfcDraughtingPreDefinedColour` by its `Name`. The IFC schema (IFC4 and
/// IFC4.3) restricts that name to eight values; any other, or a non-finite
/// component, is no colour. Components outside 0..1 are clamped.
pub(crate) fn colour_rgba(colour: &DecodedEntity) -> Option<[f32; 4]> {
    match colour.ifc_type {
        IfcType::IfcColourRgb => {
            let c = [
                colour.get(slot::IfcColourRgb::RED.index())?.as_float()?,
                colour.get(slot::IfcColourRgb::GREEN.index())?.as_float()?,
                colour.get(slot::IfcColourRgb::BLUE.index())?.as_float()?,
            ];
            if !c.iter().all(|v| v.is_finite()) {
                return None;
            }
            Some([c[0].clamp(0.0, 1.0) as f32, c[1].clamp(0.0, 1.0) as f32, c[2].clamp(0.0, 1.0) as f32, 1.0])
        }
        IfcType::IfcDraughtingPreDefinedColour => {
            let rgb = match colour
                .string_at(slot::IfcDraughtingPreDefinedColour::NAME)?
                .trim()
                .to_ascii_lowercase()
                .as_str()
            {
                "black" => [0.0, 0.0, 0.0],
                "red" => [1.0, 0.0, 0.0],
                "green" => [0.0, 1.0, 0.0],
                "blue" => [0.0, 0.0, 1.0],
                "yellow" => [1.0, 1.0, 0.0],
                "magenta" => [1.0, 0.0, 1.0],
                "cyan" => [0.0, 1.0, 1.0],
                "white" => [1.0, 1.0, 1.0],
                _ => return None,
            };
            Some([rgb[0], rgb[1], rgb[2], 1.0])
        }
        _ => None,
    }
}

/// Separate from surface lookup: appearance cloning must never clone a fill as
/// an IfcSurfaceStyle. Only fill-area items acquire this 3D annotation style.
pub(crate) fn fill_style_from_styled_item(
    styled: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<super::GeometryStyleInfo> {
    let item_ref = styled.get_ref(slot::IfcStyledItem::ITEM.index())?;
    let sparse = decoder.is_sparse();
    // Keep the whole-file pre-pass populating the decoded-item cache before
    // RTC sampling, which reuses those entries.
    if !sparse && decoder.decode_by_id(item_ref).ok()?.ifc_type != IfcType::IfcAnnotationFillArea {
        return None;
    }
    let refs = styled.get_refs(slot::IfcStyledItem::STYLES.index())?;
    if refs.len() > 64 {
        return None;
    }
    // Sparse decoders resolve the style before decoding the item so non-fill
    // styles do not record geometry misses.
    let mut found = None;
    for style_ref in refs {
        let Ok(style) = decoder.decode_by_id(style_ref) else { continue };
        if decoder.get_raw_bytes(style.id).and_then(|raw| {
            ifc_lite_core::EntityScanner::new(raw)
                .next_entity()
                .map(|(_, name, _, _)| ifc_lite_core::keyword_eq(name, "IFCPRESENTATIONSTYLEASSIGNMENT"))
        }) == Some(true)
        {
            let Some(inner) = style.get_refs(slot::IfcPresentationStyleAssignment::STYLES.index()) else { continue };
            if inner.len() > 64 {
                return None;
            }
            for fill_ref in inner {
                let Ok(fill) = decoder.decode_by_id(fill_ref) else { continue };
                if let Some(info) = fill_info(&fill, decoder) {
                    found = Some(info);
                    break;
                }
            }
            if found.is_some() {
                break;
            }
        } else if let Some(info) = fill_info(&style, decoder) {
            found = Some(info);
            break;
        }
    }
    let info = found?;
    if sparse && decoder.decode_by_id(item_ref).ok()?.ifc_type != IfcType::IfcAnnotationFillArea {
        return None;
    }
    Some(info)
}
fn fill_info(
    style: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<super::GeometryStyleInfo> {
    if style.ifc_type != IfcType::IfcFillAreaStyle {
        return None;
    }
    Some(super::GeometryStyleInfo {
        color: extract_color_from_fill_area_style(style, decoder)?,
        shading_color: None,
        material_name: ifc_lite_core::optional_text(style.get_string(slot::IfcFillAreaStyle::NAME.index())).map(str::to_owned),
    })
}
