// SPDX-License-Identifier: MPL-2.0
use super::select::{contextual_body_role, BodyRole};
use crate::{GeometryRouter, Result};
use ifc_lite_core::{slot, EntityDecoder, IfcType};
use rustc_hash::{FxHashMap, FxHashSet};

/// Filter scheduled standalone type maps by context and identifier. Unlike
/// occurrence shape admission, standalone maps have always dispatched by
/// item type. In particular, a Surface map can carry a swept surface.
pub fn retain_body_type_maps(
    authored: &[u32],
    planned: &mut Vec<(u32, u8)>,
    decoder: &mut EntityDecoder,
) {
    if planned.is_empty() {
        return;
    }
    let roles: FxHashMap<_, _> = authored
        .iter()
        .filter_map(|&id| {
            // Unreadable maps stay scheduled for the normal geometry diagnostics.
            let rep = map_representation(id, decoder)?;
            Some((id, contextual_body_role(&rep, decoder)))
        })
        .collect();
    let has_fallback = planned
        .iter()
        .any(|(id, _)| roles.get(id) == Some(&Some(BodyRole::Fallback)));
    let mut primary = authored
        .iter()
        .copied()
        .filter(|id| roles.get(id) == Some(&Some(BodyRole::Primary)))
        .peekable();
    let has_primary = primary.peek().is_some();

    // Only competing maps require evaluating the Body. An error leaves the
    // primary scheduled so its normal job can diagnose or propagate it.
    // A referenced Body belongs to its occurrence, not the type's origin.
    let use_fallback = if has_primary && has_fallback {
        let scheduled: FxHashSet<_> = planned.iter().map(|&(id, _)| id).collect();
        primary.clone().all(|id| scheduled.contains(&id))
            && matches!(body_maps_have_mesh(primary, decoder), Ok(false))
    } else {
        false
    };

    planned.retain(|(id, _)| match roles.get(id) {
        Some(Some(BodyRole::Primary)) => !use_fallback,
        Some(Some(BodyRole::Fallback)) => !has_primary || use_fallback,
        Some(Some(BodyRole::Legacy)) => !has_primary,
        Some(None) => false,
        None => true,
    });
}

fn map_representation(
    id: u32,
    decoder: &mut EntityDecoder,
) -> Option<ifc_lite_core::DecodedEntity> {
    let map = decoder.decode_by_id(id).ok()?;
    if map.ifc_type != IfcType::IfcRepresentationMap {
        return None;
    }
    decoder
        .decode_by_id(map.ref_at(slot::IfcRepresentationMap::MAPPED_REPRESENTATION)?)
        .ok()
}

fn body_maps_have_mesh(
    ids: impl Iterator<Item = u32>,
    decoder: &mut EntityDecoder,
) -> Result<bool> {
    let router = GeometryRouter::with_scale(decoder.length_unit_scale());
    for id in ids {
        let map = decoder.decode_by_id(id)?;
        let parts = crate::program::GeometryProgram::type_map_probe(&map)
            .drain_type_parts(&router, decoder)?;
        if parts.iter().any(|(mesh, _, _)| !mesh.indices.is_empty()) {
            return Ok(true);
        }
    }
    Ok(false)
}
