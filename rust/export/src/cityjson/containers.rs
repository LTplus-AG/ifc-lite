// SPDX-License-Identifier: MPL-2.0
//! Spatial containers whose STEP records could not be decoded into
//! [`EntityRow`]s (#15026).
//!
//! Matches the `#14718` hierarchy policy:
//! - A spatial container refused by input admission (e.g. >256 attributes) keeps
//!   its place in the CityJSON tree with at most its `GlobalId` and `Name` read
//!   from the first 4,096 bytes of its record (never truncated), and emits a
//!   warning naming the record and refusal reason.
//! - A spatial container with a syntax error is never fabricated as a City
//!   Object; the walk stops at it so its descendants are not miscounted as site
//!   elements, and either the export warnings or the `CityJsonRefusal` names
//!   the unreadable record.

use std::collections::{HashMap, HashSet};

use ifc_lite_core::step_encoding::{decode_step_literal, step_string_literal_end};
use ifc_lite_core::{EntityDecoder, EntityScanner, IfcType, StepListItems};

use crate::model::EntityRow;

/// How much of a refused container's record is read. Mirrors `#14718` in
/// `ifc_lite_processing::data_model`: an `IfcLabel` holds 255 characters
/// (~2 KiB fully escaped), and any string crossing this cap is left out rather
/// than truncated.
const CONTAINER_HEAD_BYTES: usize = 4096;

/// Spatial containers missing from `model.entities` because their STEP record
/// was refused or malformed.
#[derive(Default)]
pub(super) struct UnreadableContainers {
    /// Synthetic rows (GlobalId + Name only) for containers refused by input admission.
    pub rows: Vec<EntityRow>,
    /// `(express_id, IfcType)` for those refused containers.
    pub types: Vec<(u32, IfcType)>,
    /// Express ids of syntax-error containers (omitted; walk stops at them).
    pub blocked: HashSet<u32>,
    /// Warnings for refused containers, in file order.
    refused_warnings: Vec<String>,
    /// `(express_id, warning)` for syntax-error containers, in file order.
    blocked_warnings: Vec<(u32, String)>,
}

impl UnreadableContainers {
    /// Insert refused containers into the CityJSON lookup tables so they keep
    /// their place in the spatial hierarchy.
    pub(super) fn apply_to<'a>(
        &'a self,
        rows: &mut HashMap<u32, &'a EntityRow>,
        type_of: &mut HashMap<u32, IfcType>,
    ) {
        for row in &self.rows {
            rows.insert(row.express_id, row);
        }
        for (id, ty) in &self.types {
            type_of.insert(*id, ty.clone());
        }
    }

    /// Append warnings for every refused or unreadable container, in file order.
    pub(super) fn push_warnings(&self, warnings: &mut Vec<String>) {
        warnings.extend(self.refused_warnings.iter().cloned());
        warnings.extend(self.blocked_warnings.iter().map(|(_, w)| w.clone()));
    }

    /// Refusal message when no readable `IfcBuilding` was reached in the walk.
    pub(super) fn refusal_reason(&self, reached_blocked: &[u32]) -> String {
        let reached: HashSet<u32> = reached_blocked.iter().copied().collect();
        let mut details: Vec<&str> = self
            .blocked_warnings
            .iter()
            .filter(|(id, _)| reached.contains(id))
            .map(|(_, w)| w.as_str())
            .collect();
        if details.is_empty() {
            details.extend(self.blocked_warnings.iter().map(|(_, w)| w.as_str()));
        }
        if details.is_empty() {
            "the model has no IfcBuilding in its spatial structure; CityJSON export writes buildings".into()
        } else {
            format!(
                "the model has no readable IfcBuilding in its spatial structure; {}",
                details.join("; ")
            )
        }
    }
}

fn is_cityjson_container(ty: &IfcType) -> bool {
    ty.is_subtype_of(IfcType::IfcSite)
        || ty.is_subtype_of(IfcType::IfcBuilding)
        || ty.is_subtype_of(IfcType::IfcBuildingStorey)
        || ty.is_subtype_of(IfcType::IfcSpace)
}

fn refused_container_row(id: u32, ty: &IfcType, record: &[u8]) -> EntityRow {
    let head = &record[..record.len().min(CONTAINER_HEAD_BYTES)];
    let attrs: Vec<&[u8]> = StepListItems::of_record(head).into_iter().flatten().take(3).collect();
    let text = |slot: usize| {
        let literal = *attrs.get(slot)?;
        (literal.first() == Some(&b'\'') && step_string_literal_end(literal, 0)? == literal.len())
            .then_some(())?;
        decode_step_literal(literal)
            .filter(|t| !t.is_empty())
            .map(|t| t.into_owned())
    };
    EntityRow {
        express_id: id,
        ifc_type: ty.name().to_string(),
        global_id: text(0),
        name: text(2),
        description: None,
        object_type: None,
        has_geometry: false,
        placement: None,
        property_sets: Vec::new(),
        quantity_sets: Vec::new(),
        attributes: Vec::new(),
    }
}

/// Find spatial containers that exist in the STEP stream but have no decoded
/// [`EntityRow`]. On a valid file every container is already in `rows`, so no
/// record is re-decoded and the result is empty.
pub(super) fn scan_unreadable_containers(
    content: &[u8],
    rows: &HashMap<u32, &EntityRow>,
) -> UnreadableContainers {
    let mut out = UnreadableContainers::default();
    let mut seen: HashSet<u32> = HashSet::new();
    let mut decoder: Option<EntityDecoder<'_>> = None;

    let mut scanner = EntityScanner::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        if rows.contains_key(&id) {
            continue;
        }
        let ty = IfcType::from_str(type_name);
        if !is_cityjson_container(&ty) || !seen.insert(id) {
            continue;
        }
        let dec = decoder.get_or_insert_with(|| EntityDecoder::new(content));
        match dec.decode_at_with_id(id, start, end) {
            Ok(_) => {}
            Err(err) if err.refused_record().is_some() => {
                out.rows.push(refused_container_row(id, &ty, &content[start..end]));
                out.types.push((id, ty));
                out.refused_warnings.push(format!(
                    "{err}; kept in the CityJSON hierarchy with at most its GlobalId and Name"
                ));
            }
            Err(err) => {
                out.blocked.insert(id);
                out.blocked_warnings.push((
                    id,
                    format!(
                        "Entity #{id} ({}) at byte {start} cannot be read: {err}; omitted with its descendants",
                        ty.name()
                    ),
                ));
            }
        }
    }
    out
}
