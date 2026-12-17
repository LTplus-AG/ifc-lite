// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::style::fill::extract_color_from_fill_area_style;
use ifc_lite_core::{keyword_eq, slot, DecodedEntity, EntityDecoder, EntityScanner, IfcType};
use std::collections::HashMap;

// ────────────────────────────────────────────────────────────────────────────
// IfcStyledItem reverse index + colour resolution.
// ────────────────────────────────────────────────────────────────────────────

pub(super) fn build_styled_item_index(content: &[u8], decoder: &mut EntityDecoder) -> HashMap<u32, Vec<u32>> {
    // One scan finds both record kinds (PROCESSING-SYM-18). Decoding resolves
    // each scanned id through `decode_by_id` at its final scanned position so
    // overwritten wrappers/styled items are skipped and duplicates are indexed
    // once in file order.
    let mut assignments: Vec<u32> = Vec::new();
    let mut last_assignment_pos: HashMap<u32, usize> = HashMap::new();
    let mut styled_items: Vec<u32> = Vec::new();
    let mut last_styled_pos: HashMap<u32, usize> = HashMap::new();
    let mut scanner = EntityScanner::new(content);
    while let Some((id, type_name, _start, _end)) = scanner.next_entity() {
        if keyword_eq(type_name, "IFCPRESENTATIONSTYLEASSIGNMENT") {
            last_assignment_pos.insert(id, assignments.len());
            assignments.push(id);
        } else if keyword_eq(type_name, "IFCSTYLEDITEM") {
            last_styled_pos.insert(id, styled_items.len());
            styled_items.push(id);
        }
    }

    // Presentation-style-assignment wrapper map (canonical records only).
    let mut wrappers: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pos, id) in assignments.into_iter().enumerate() {
        if last_assignment_pos.get(&id).copied() != Some(pos) {
            continue;
        }
        let Ok(entity) = decoder.decode_by_id(id) else { continue };
        if entity.ifc_type != IfcType::IfcPresentationStyleAssignment {
            continue;
        }
        if let Some(inner_refs) = entity.get_refs(slot::IfcPresentationStyleAssignment::STYLES.index()) {
            wrappers.insert(id, inner_refs);
        }
    }

    // Item → style index, unwrapping canonical wrappers transparently.
    let mut out: HashMap<u32, Vec<u32>> = HashMap::new();
    for (pos, id) in styled_items.into_iter().enumerate() {
        if last_styled_pos.get(&id).copied() != Some(pos) {
            continue;
        }
        let Ok(entity) = decoder.decode_by_id(id) else { continue };
        if entity.ifc_type != IfcType::IfcStyledItem {
            continue;
        }
        let Some(item_ref) = entity.ref_at(slot::IfcStyledItem::ITEM) else { continue };
        let Some(styles) = entity.ref_list_at(slot::IfcStyledItem::STYLES) else { continue };
        let mut final_refs: Vec<u32> = Vec::new();
        for raw_ref in styles {
            if let Some(inner) = wrappers.get(&raw_ref) {
                final_refs.extend(inner.iter().copied());
            } else {
                final_refs.push(raw_ref);
            }
        }
        if !final_refs.is_empty() {
            out.entry(item_ref).or_default().extend(final_refs);
        }
    }
    out
}

pub(super) fn resolve_color_via_styles(
    item_id: u32,
    styled_items: &HashMap<u32, Vec<u32>>,
    decoder: &mut EntityDecoder,
) -> Option<[f32; 4]> {
    let style_refs = styled_items.get(&item_id)?;
    for style_ref in style_refs {
        if let Some(color) = extract_color_from_style_ref(*style_ref, decoder) {
            return Some(color);
        }
    }
    None
}

fn extract_color_from_style_ref(style_ref: u32, decoder: &mut EntityDecoder) -> Option<[f32; 4]> {
    let style = decoder.decode_by_id(style_ref).ok()?;
    match style.ifc_type {
        IfcType::IfcFillAreaStyle => extract_color_from_fill_area_style(&style, decoder),
        IfcType::IfcTextStyle => extract_color_from_text_style(&style, decoder),
        _ => None,
    }
}

fn extract_color_from_text_style(
    style: &DecodedEntity,
    decoder: &mut EntityDecoder,
) -> Option<[f32; 4]> {
    let appearance = decoder.decode_by_id(style.ref_at(slot::IfcTextStyle::TEXT_CHARACTER_APPEARANCE)?).ok()?;
    if appearance.ifc_type != IfcType::IfcTextStyleForDefinedFont {
        return None;
    }
    let colour = decoder.decode_by_id(appearance.ref_at(slot::IfcTextStyleForDefinedFont::COLOUR)?).ok()?;
    if colour.ifc_type != IfcType::IfcColourRgb {
        return None;
    }
    let r = colour.real_at(slot::IfcColourRgb::RED)? as f32;
    let g = colour.real_at(slot::IfcColourRgb::GREEN)? as f32;
    let b = colour.real_at(slot::IfcColourRgb::BLUE)? as f32;
    Some([r, g, b, 1.0])
}

#[cfg(test)]
#[path = "color_tests.rs"]
mod tests;
