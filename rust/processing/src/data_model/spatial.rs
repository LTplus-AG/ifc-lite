// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Spatial hierarchy extraction.
//!
//! Split across three files (#3965 follow-up, to stay under the module-size
//! ratchet): this file builds the relationship maps (`canonical_parent`,
//! `spatial_children_map`, `element_containment_map`) and drives the
//! orphan-fill pass; `spatial_tree.rs` walks those maps into `SpatialNode`s
//! with the cycle/depth guards; `spatial_elevation.rs` reads
//! `IfcBuildingStorey.Elevation`. `spatial_tests.rs` stays attached to this
//! file and exercises functions from all three via `use super::*` plus the
//! re-exports below.

#[path = "spatial_canonical_parent.rs"]
mod spatial_canonical_parent;
#[path = "spatial_elevation.rs"]
mod spatial_elevation;
#[path = "spatial_invariant.rs"]
mod spatial_invariant;
#[path = "spatial_lookups.rs"]
mod spatial_lookups;
#[path = "spatial_tree.rs"]
mod spatial_tree;

use self::spatial_canonical_parent::{
    count_nested_spaces_as_aggregated, part_links, resolve_aggregate_canonical_parents,
};
pub use self::spatial_elevation::extract_elevation_if_storey;
use self::spatial_lookups::build_element_lookups;
pub(super) use self::spatial_invariant::spatial_hierarchy_consistency_violations;
#[cfg(test)]
pub(super) use self::spatial_canonical_parent::resolve_aggregate_canonical_parents as resolve_aggregate_canonical_parents_for_tests;
use self::spatial_tree::build_spatial_nodes_recursive;
use super::aggregate_parent::AggregateParents;
use super::refused::RefusedRecords;
use super::types::{EntityMetadata, Relationship, SpatialHierarchyData, SpatialNode};
use ifc_lite_core::EntityDecoder;
use rustc_hash::{FxHashMap, FxHashSet};
use std::sync::Arc;

/// Build spatial hierarchy from relationships. `project_ids` are the file's projects in file order.
pub(super) fn build_spatial_hierarchy(
    relationships: &[Relationship],
    entities: &[EntityMetadata],
    content: &[u8],
    entity_index: &Arc<ifc_lite_core::EntityIndex>,
    project_ids: &[u32],
    units: &super::material_units::MaterialUnitContext,
    refused: &RefusedRecords,
) -> SpatialHierarchyData {
    let mut decoder = EntityDecoder::with_arc_index(content, entity_index.clone());
    refused.watch(&mut decoder);

    // Build entity map for quick lookup
    let entity_map: FxHashMap<u32, &EntityMetadata> =
        entities.iter().map(|e| (e.entity_id, e)).collect();

    let relationships = &*count_nested_spaces_as_aggregated(relationships, |id| {
        entity_map
            .get(&id)
            .is_some_and(|e| is_space_like_spatial_type(&e.type_name.to_uppercase()))
    });
    let maps = SpatialMaps::split(relationships, &entity_map);

    // Build all spatial nodes with full information
    let mut nodes_map: FxHashMap<u32, SpatialNode> = FxHashMap::default();

    // Build nodes recursively starting from every project of the file, each in
    // its own length unit (#16085). `visited` tracks every
    // entity the walk actually reached, including one excluded for depth
    // (see build_spatial_nodes_recursive) - it survives the call so the
    // orphan-fill pass below can tell "reached and deliberately excluded"
    // apart from "never reached at all".
    let mut visited: FxHashSet<u32> = FxHashSet::default();
    for &project_id in project_ids {
        build_spatial_nodes_recursive(
            project_id,
            0,
            0,
            "",
            &maps.spatial_children,
            &maps.element_containment,
            &entity_map,
            &mut decoder,
            &mut nodes_map,
            &mut visited,
            units.storey_scale(project_id),
        );
    }

    // Snapshot the project-reachable node set before rescuing orphans: the
    // first-declared storey ruling below (#4310) only competes among these,
    // matching packages/parser, which never visits an orphan storey.
    let project_reachable: FxHashSet<u32> = nodes_map.keys().copied().collect();

    maps.rescue_orphans(
        entities,
        &entity_map,
        &visited,
        &mut decoder,
        &mut nodes_map,
        units,
    );
    refused.collect(&decoder);
    // Check recursive links and rescued roots together. Skip the full tree scan in release.
    debug_assert!(
        {
            let values: Vec<&SpatialNode> = nodes_map.values().collect();
            let violations = spatial_hierarchy_consistency_violations(&values);
            if !violations.is_empty() {
                tracing::error!(violations = ?violations, "spatial hierarchy consistency violated");
            }
            violations.is_empty()
        },
        "build_spatial_hierarchy produced an inconsistent tree (see logged violations)"
    );

    let lookups = build_element_lookups(
        relationships,
        &maps.members,
        &maps.wholes,
        &nodes_map,
        &project_reachable,
        is_building_like_spatial_type,
        is_space_like_spatial_type,
    );

    SpatialHierarchyData {
        nodes: nodes_map.into_values().collect(),
        // The first project; 0 for none. The later ones are the other IfcProject nodes.
        project_id: project_ids.first().copied().unwrap_or(0),
        element_to_storey: lookups.storey,
        element_to_building: lookups.building,
        element_to_site: lookups.site,
        element_to_space: lookups.space,
    }
}

// Types treated as spatial-structure nodes, mirroring
// packages/data/src/spatial-types.ts's SPATIAL_STRUCTURE_TYPE_ENUMS. IFCSPATIALZONE,
// IFCMARINEPART and IFCFACILITYPARTCOMMON were missing here (#3965): the TS side has
// carried them since #1075 (IfcSpatialZone) and #3248/#3249 (the IFC4X3 pair), so an
// aggregated instance of any of the three already built a node via
// build_spatial_nodes_recursive's blind children_ids walk - only the orphan fill
// (SpatialMaps::rescue_orphans) and the containment promotion added by #3965
// (SpatialMaps::split) depended on this list. Since #14614 split reads it for
// aggregated children too: only a spatial one is a node, any other is an element.
pub(super) fn is_spatial_type(type_name: &str) -> bool {
    matches!(
        type_name.to_uppercase().as_str(),
        "IFCPROJECT"
            | "IFCSITE"
            | "IFCBUILDING"
            | "IFCBUILDINGSTOREY"
            | "IFCSPACE"
            | "IFCSPATIALZONE"
            | "IFCFACILITY"
            | "IFCFACILITYPART"
            | "IFCFACILITYPARTCOMMON"
            | "IFCBRIDGE"
            | "IFCBRIDGEPART"
            | "IFCROAD"
            | "IFCROADPART"
            | "IFCRAILWAY"
            | "IFCRAILWAYPART"
            | "IFCMARINEFACILITY"
            | "IFCMARINEPART"
    )
}

fn is_building_like_spatial_type(type_name: &str) -> bool {
    matches!(
        type_name.to_uppercase().as_str(),
        "IFCBUILDING"
            | "IFCFACILITY"
            | "IFCBRIDGE"
            | "IFCROAD"
            | "IFCRAILWAY"
            | "IFCMARINEFACILITY"
    )
}

// Space-like: bucket into element_to_space, mirroring
// packages/data/src/spatial-types.ts's isSpaceLikeSpatialType (IfcSpace and
// IfcSpatialZone roll their contained elements up the same way there).
fn is_space_like_spatial_type(type_upper: &str) -> bool {
    matches!(type_upper, "IFCSPACE" | "IFCSPATIALZONE")
}

/// The relationship maps the tree is walked from.
struct SpatialMaps {
    /// Spatial parent -> spatial children, aggregated or promoted.
    spatial_children: FxHashMap<u32, Vec<u32>>,
    /// Spatial container -> its direct (non-spatial) elements.
    element_containment: FxHashMap<u32, Vec<u32>>,
    /// The same as `(container, element)` rows: the contained ones in file
    /// order, then those a container aggregates or nests and nothing contains.
    members: Vec<(u32, u32)>,
    /// What aggregates or nests each part.
    wholes: AggregateParents,
    /// Each spatial child's one canonical parent.
    canonical_parent: FxHashMap<u32, u32>,
}

impl SpatialMaps {
    // Separate spatial relationships from element containment
    // IFCRELAGGREGATES: spatial parent -> spatial child (Project -> Site -> Building -> Storey)
    // IFCRELCONTAINEDINSPATIALSTRUCTURE: spatial container -> elements (Storey -> Wall, Door,
    // etc.), EXCEPT when the target is itself a spatial-structure type: an IfcSpace or
    // IfcSpatialZone placed under its storey via containment instead of aggregation (the
    // common Revit Family / Dynamo export pattern, #1075) is a tree NODE, not a leaf
    // element, so it is promoted into spatial_children_map instead - mirroring
    // packages/parser/src/spatial-hierarchy-builder.ts's addSpatialChild, which merges
    // aggregated and contained spatial children into one deduped set (#3965).
    fn split(relationships: &[Relationship], entity_map: &FxHashMap<u32, &EntityMetadata>) -> Self {
        let mut spatial_children_map: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        let mut members: Vec<(u32, u32)> = Vec::new();

        // Each spatial child gets exactly ONE canonical parent. Without this, a
        // space aggregated under one storey AND contained under a different one
        // (a malformed but real cross-linked authoring-tool export, #3973) would
        // end up in both parents' children_ids, while build_spatial_nodes_recursive
        // only ever builds one SpatialNode for it (a single-visit walk keyed by
        // entity id) - so one parent's children_ids referenced a node that both
        // belonged to another parent AND carried that other parent's parent_id, and
        // which parent "won" depended on relationship-list/HashMap iteration order,
        // not a rule. IfcRelAggregates is the canonical spatial-hierarchy
        // relationship (IFCRELCONTAINEDINSPATIALSTRUCTURE promotion below exists
        // only to cover the case where NO aggregates edge exists at all, #1075), so
        // it always wins; ties within a kind resolve to the first occurrence in
        // file order (`relationships` preserves source/parse order), never a
        // HashMap's iteration order.
        // Each spatial child's canonical IFCRELAGGREGATES parent, resolved per
        // child in `spatial_canonical_parent.rs`: plain first-declared-wins,
        // except a candidate that would close an aggregation cycle back through
        // the child is skipped first (#4246 - the same rule as
        // packages/parser/src/spatial-hierarchy-canonical-parent.ts's
        // computeCanonicalParent). The IFCRELCONTAINEDINSPATIALSTRUCTURE
        // promotion below (no Aggregates edge at all, #1075) is layered on top,
        // unaffected by that rule.
        let mut canonical_parent: FxHashMap<u32, u32> =
            resolve_aggregate_canonical_parents(relationships);

        let is_spatial = |id: &u32| entity_map.get(id).is_some_and(|e| is_spatial_type(&e.type_name));
        let is_project = |id: &u32| {
            entity_map.get(id).is_some_and(|e| e.type_name.eq_ignore_ascii_case("IFCPROJECT"))
        };
        let mut aggregated_members: Vec<(u32, u32)> = Vec::new();
        let mut contained: FxHashSet<u32> = FxHashSet::default();

        for rel in relationships {
            let rel_type_upper = rel.rel_type.to_uppercase();
            if rel_type_upper == "IFCRELAGGREGATES" || rel_type_upper == "IFCRELNESTS" {
                if is_spatial(&rel.related_id) {
                    // Spatial hierarchy: parent -> child spatial nodes. Only the
                    // canonical (first-seen) aggregates edge feeds the tree; a
                    // duplicate aggregates edge naming a different parent for the same
                    // child is dropped here. The walk removes repeated same-parent edges.
                    // A nested space counts as aggregated by now; no other node nests.
                    // A project is a root, also where another project aggregates it (#16085).
                    if rel_type_upper == "IFCRELAGGREGATES"
                        && !is_project(&rel.related_id)
                        && canonical_parent.get(&rel.related_id) == Some(&rel.relating_id)
                    {
                        spatial_children_map
                            .entry(rel.relating_id)
                            .or_default()
                            .push(rel.related_id);
                    }
                } else if is_spatial(&rel.relating_id) && entity_map.contains_key(&rel.related_id) {
                    // A child without a row may be a container that cannot be read.
                    aggregated_members.push((rel.relating_id, rel.related_id));
                }
            } else if rel_type_upper == "IFCRELCONTAINEDINSPATIALSTRUCTURE" {
                if is_spatial(&rel.related_id) && !is_project(&rel.related_id) {
                    // Promote: a contained spatial child becomes a tree node,
                    // unless an IfcRelAggregates edge already claimed it for a
                    // (possibly different) parent - aggregation always wins, per
                    // canonical_parent above. Dedup against an edge to the same
                    // parent so a space that is both aggregated and contained
                    // under the same parent isn't listed twice.
                    let winner = *canonical_parent
                        .entry(rel.related_id)
                        .or_insert(rel.relating_id);
                    if winner == rel.relating_id {
                        let children = spatial_children_map.entry(rel.relating_id).or_default();
                        if !children.contains(&rel.related_id) {
                            children.push(rel.related_id);
                        }
                    }
                } else {
                    // Element containment: spatial container -> elements
                    contained.insert(rel.related_id);
                    members.push((rel.relating_id, rel.related_id));
                }
            }
        }
        // An element a container aggregates directly is its member too, unless
        // something contains it or it is part of another whole (#14614): the rule
        // of packages/parser's builder. `insert` also drops a repeated edge.
        aggregated_members.retain(|(_, id)| !contained.contains(id));
        let wholes = AggregateParents::from_links(part_links(relationships));
        let is_member = |&(container, id): &(u32, u32)| wholes.parent(id) == Some(container) && contained.insert(id);
        members.extend(aggregated_members.into_iter().filter(is_member));
        let mut element_containment: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        for &(container, element) in &members {
            element_containment.entry(container).or_default().push(element);
        }
        Self {
            spatial_children: spatial_children_map,
            element_containment,
            members,
            wholes,
            canonical_parent,
        }
    }

    // Process any spatial nodes genuinely unreachable from project - not
    // merely absent from `nodes_map`. Two other cases are also absent from it
    // and must NOT be rescued here:
    //   - `visited` but excluded (a depth-capped node itself, or a cyclic
    //     revisit) - it was reached and deliberately dropped, not orphaned;
    //   - named as someone's child in `canonical_parent` but never reached
    //     (a descendant of a depth-capped node: the recursion never got far
    //     enough to even visit it, since it stops before descending past the
    //     cap) - it still structurally belongs to a parent, so leaving the
    //     whole subtree dropped is consistent, not a dangling reference. Only
    //     an entity that is spatial-typed AND has no parent relationship
    //     anywhere in the file is a genuine orphan worth rescuing as a root.
    // Rescuing either of the first two would reinsert a fake root (parent_id:
    // 0, level: 0) while its real parent's children_ids either still names it
    // as a child, or the parent chain above it was intentionally truncated -
    // two representations of the same entity's place in the tree disagreeing.
    fn rescue_orphans(
        &self,
        entities: &[EntityMetadata],
        entity_map: &FxHashMap<u32, &EntityMetadata>,
        visited: &FxHashSet<u32>,
        decoder: &mut EntityDecoder,
        nodes_map: &mut FxHashMap<u32, SpatialNode>,
        units: &super::material_units::MaterialUnitContext,
    ) {
        let (canonical_parent, element_containment_map) = (
            &self.canonical_parent,
            &self.element_containment,
        );
        // Collect all supported spatial entity IDs, including IFC4.3 facility hierarchies.
        let spatial_entity_ids: Vec<u32> = entities
            .iter()
            .filter(|e| is_spatial_type(&e.type_name))
            .map(|e| e.entity_id)
            .collect();

        for &entity_id in &spatial_entity_ids {
            if visited.contains(&entity_id) || canonical_parent.contains_key(&entity_id) {
                continue;
            }
            if let std::collections::hash_map::Entry::Vacant(e) = nodes_map.entry(entity_id) {
                if let Some(entity) = entity_map.get(&entity_id) {
                    let name = entity
                        .name
                        .clone()
                        .unwrap_or_else(|| format!("{}#{}", entity.type_name, entity_id));

                    e.insert(SpatialNode {
                        entity_id,
                        parent_id: 0,
                        level: 0,
                        path: name.clone(),
                        type_name: entity.type_name.clone(),
                        name: entity.name.clone(),
                        elevation: units.scale_for(entity_id).and_then(|scale| {
                            extract_elevation_if_storey(&entity.type_name, entity_id, decoder, scale)
                        }),
                        // Rescue adds roots only. No child was reached through this node.
                        children_ids: Vec::new(),
                        element_ids: element_containment_map
                            .get(&entity_id)
                            .cloned()
                            .unwrap_or_default(),
                    });
                }
            }
        }
    }
}

#[cfg(test)]
#[path = "spatial_tests.rs"]
mod spatial_tests;
