// SPDX-License-Identifier: MPL-2.0
//! Bounded relationship scan for selected authored quantity products.

use std::collections::{BTreeMap, HashMap, HashSet};
use ifc_lite_core::{slot, AttributeValue, EntityDecoder, EntityIndex, IfcType};
use ifc_lite_processing::data_model::type_assignments::{Recorded, TypeAssignments};
use super::{may_be_quantity_set, Diagnostics, ProductQuantities, INSPECTIONS_PER_LINK,
    MAX_REF_RECORD_BYTES, MAX_REL_MEMBERS, report_once};

pub(super) struct SourceRelationships {
    pub direct: HashMap<u32, Vec<u32>>,
    pub typed: HashMap<u32, u32>,
}

/// `relationships` are the property/type relationship records in file order.
/// A link is one new (product, quantity set) or (product, type) pair: property
/// sets and repeated pairs cost no link. Every pair a selected product is
/// checked for, new or repeated, and every repeat of a product within one
/// relationship, is an inspection, and a link may be inspected at most
/// [`INSPECTIONS_PER_LINK`] times over. The first link or inspection that does
/// not fit stops admission, so what is admitted is always a file-order prefix
/// (#14048).
pub(super) fn collect_relationships(
    content: &[u8], decoder: &mut EntityDecoder, index: &EntityIndex,
    relationships: &[(u32, usize, usize)], products: &BTreeMap<u32, ProductQuantities>,
    link_budget: usize, diagnostics: &mut Diagnostics,
) -> SourceRelationships {
    let mut direct: HashMap<u32, Vec<u32>> = HashMap::new();
    let mut assignments = TypeAssignments::new();
    let mut linked: HashSet<(u32, u32)> = HashSet::new();
    let mut typed: HashSet<(u32, u32)> = HashSet::new();
    let mut remaining_links = link_budget;
    let mut remaining_inspections = link_budget.saturating_mul(INSPECTIONS_PER_LINK);
    'relationships: for &(id, start, end) in relationships {
        if end.saturating_sub(start) > MAX_REF_RECORD_BYTES {
            diagnostics.push(format!("relationship #{id}: record exceeds work budget"));
            continue;
        }
        let rel = match decoder.decode_at_uncached(start, end) {
            Ok(rel) => rel,
            Err(_) => {
                diagnostics.push(format!("relationship #{id}: cannot decode"));
                continue;
            }
        };
        let by_properties = rel.ifc_type == IfcType::IfcRelDefinesByProperties;
        let targets = if by_properties {
            // Core owns the spellings (single ref, bare or typed set, #7681);
            // this view rejects a non-reference member rather than skip it.
            let members = rel.attr(slot::IfcRelDefinesByProperties::RELATING_PROPERTY_DEFINITION).ok_or("missing RelatingPropertyDefinition").and_then(|value| {
                value.as_ref_members().ok_or("malformed RelatingPropertyDefinition")
            });
            match members.and_then(|refs| {
                if refs.is_empty() || refs.len() > MAX_REL_MEMBERS {
                    return Err("RelatingPropertyDefinition exceeds work budget or is empty");
                }
                refs.iter().map(AttributeValue::as_entity_ref).collect::<Option<Vec<u32>>>()
                    .ok_or("malformed RelatingPropertyDefinition")
            }) {
                Ok(mut refs) => {
                    // Only a quantity set can yield rows (#14048).
                    let mut unique = HashSet::with_capacity(refs.len());
                    refs.retain(|&set| unique.insert(set) && may_be_quantity_set(content, index, set));
                    if refs.is_empty() { continue; }
                    refs
                }
                Err(reason) => {
                    diagnostics.push(format!("relationship #{id}: {reason}"));
                    continue;
                }
            }
        } else {
            let Some(target_id) = rel.ref_at(slot::IfcRelDefinesByType::RELATING_TYPE) else {
                diagnostics.push(format!("relationship #{id}: missing or invalid RelatingType"));
                continue;
            };
            vec![target_id]
        };
        let Some(members) = rel.attr(slot::IfcRelDefines::RELATED_OBJECTS).and_then(|a| a.as_list()) else {
            diagnostics.push(format!("relationship #{id}: malformed RelatedObjects"));
            continue;
        };
        if members.is_empty() || members.len() > MAX_REL_MEMBERS {
            diagnostics.push(format!("relationship #{id}: RelatedObjects is empty or exceeds work budget"));
            continue;
        }
        let mut reported_invalid_member = false;
        let mut members_seen = HashSet::with_capacity(members.len().min(1024));
        for member in members {
            let Some(product_id) = member.as_entity_ref() else {
                if !reported_invalid_member {
                    diagnostics.push(format!("relationship #{id}: malformed RelatedObjects member"));
                    reported_invalid_member = true;
                }
                continue;
            };
            if !products.contains_key(&product_id) { continue; }
            let repeated = !members_seen.insert(product_id);
            let inspections = if repeated || !by_properties { 1 } else { targets.len() };
            if inspections > remaining_inspections {
                report_once(diagnostics, "quantity relationship inspections exceed work budget");
                break 'relationships;
            }
            remaining_inspections -= inspections;
            if repeated { continue; }
            let cost = if by_properties {
                targets.iter().filter(|&&set| !linked.contains(&(product_id, set))).count()
            } else {
                usize::from(!typed.contains(&(product_id, targets[0])))
            };
            if cost == 0 { continue; }
            if cost > remaining_links {
                report_once(diagnostics, "expanded quantity links exceed work budget");
                break 'relationships;
            }
            remaining_links -= cost;
            if by_properties {
                let sets = direct.entry(product_id).or_default();
                sets.extend(targets.iter().filter(|&&set| linked.insert((product_id, set))));
            } else {
                typed.insert((product_id, targets[0]));
                // D42: first wins and conflicts are recorded; this view's policy
                // is that a conflicted product has no type.
                if assignments.record(product_id, targets[0]) == Recorded::NewConflict {
                    diagnostics.push(format!(
                        "product #{product_id}: conflicting IfcRelDefinesByType assignments"));
                }
            }
        }
    }
    let typed = assignments.unambiguous().collect();
    SourceRelationships { direct, typed }
}
