// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Which `IfcProject` owns an entity, read from the ownership relations of a
//! file with several projects (#14634).

use ifc_lite_core::parser::StepRecord;
use ifc_lite_core::{slot, EntityDecoder, EntityScanner};
use rustc_hash::{FxHashMap, FxHashSet};

/// The owning project of each entity, for readers that need more of its units
/// than length and angle. A file with one project is not scanned.
pub struct ProjectOwners {
    /// In file order.
    projects: Vec<u32>,
    /// Entity id → 1-based position in `projects`, for the entities a relation places in one.
    placed: FxHashMap<u32, u32>,
}

impl ProjectOwners {
    pub fn resolve(content: &[u8], decoder: &mut EntityDecoder) -> Self {
        let projects = decoder.project_ids();
        let mut placed = FxHashMap::default();
        if projects.len() > 1 {
            let positions: Vec<u32> = (1..=projects.len() as u32).collect();
            let project_rank = projects.iter().copied().zip(0..).collect();
            placed = resolve_entity_classes(&OwnershipGraph::scan(content), &project_rank, &positions);
        }
        Self { projects, placed }
    }

    /// The projects of the file, in file order.
    pub(crate) fn projects(&self) -> &[u32] {
        &self.projects
    }

    /// The project that owns `entity_id`: the first one of the file when no
    /// relation names another. `None` for a file without a project.
    pub fn of(&self, entity_id: u32) -> Option<u32> {
        self.placed_in(entity_id).or_else(|| self.projects.first().copied())
    }

    /// The project a relation places `entity_id` in. `None` when none does, or
    /// the file has one project.
    pub fn placed_in(&self, entity_id: u32) -> Option<u32> {
        let position = self.placed.get(&entity_id)?;
        self.projects.get(*position as usize - 1).copied()
    }
}

#[derive(Default)]
pub(super) struct OwnershipGraph {
    parents: FxHashMap<u32, Vec<u32>>,
    type_peers: FxHashMap<u32, Vec<u32>>,
    /// What an object without a place belongs to: its group, the building a
    /// system serves, the item a structural activity acts on.
    groups: FxHashMap<u32, Vec<u32>>,
}

impl OwnershipGraph {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn scan(content: &[u8]) -> Self {
        let mut graph = Self::default();
        let mut refs = Vec::new();
        let mut scanner = EntityScanner::new(content);
        while let Some((_id, kw, start, end)) = scanner.next_entity() {
            let raw = &content[start..end];
            if kw.eq_ignore_ascii_case("IFCRELCONTAINEDINSPATIALSTRUCTURE") {
                // RelatedElements precedes RelatingStructure, unlike the other lists.
                use slot::IfcRelContainedInSpatialStructure as R;
                add_parent_to_list(raw, R::RELATING_STRUCTURE.index(), R::RELATED_ELEMENTS.index(), &mut refs, &mut graph.parents);
            } else if kw.eq_ignore_ascii_case("IFCRELNESTS") {
                add_parent_to_list(raw, slot::IfcRelNests::RELATING_OBJECT.index(), slot::IfcRelNests::RELATED_OBJECTS.index(), &mut refs, &mut graph.parents);
            } else if kw.eq_ignore_ascii_case("IFCRELDECLARES") {
                add_parent_to_list(raw, slot::IfcRelDeclares::RELATING_CONTEXT.index(), slot::IfcRelDeclares::RELATED_DEFINITIONS.index(), &mut refs, &mut graph.parents);
            } else if kw.eq_ignore_ascii_case("IFCRELAGGREGATES") {
                add_parent_to_list(raw, slot::IfcRelAggregates::RELATING_OBJECT.index(), slot::IfcRelAggregates::RELATED_OBJECTS.index(), &mut refs, &mut graph.parents);
            } else if kw.eq_ignore_ascii_case("IFCRELVOIDSELEMENT") {
                add_parent_to_single(raw, slot::IfcRelVoidsElement::RELATING_BUILDING_ELEMENT.index(), slot::IfcRelVoidsElement::RELATED_OPENING_ELEMENT.index(), &mut graph.parents);
            } else if kw.eq_ignore_ascii_case("IFCRELFILLSELEMENT") {
                add_parent_to_single(raw, slot::IfcRelFillsElement::RELATING_OPENING_ELEMENT.index(), slot::IfcRelFillsElement::RELATED_BUILDING_ELEMENT.index(), &mut graph.parents);
            } else if kw.eq_ignore_ascii_case("IFCRELDEFINESBYTYPE") {
                add_type_peers(raw, &mut refs, &mut graph.type_peers);
            } else if kw.eq_ignore_ascii_case("IFCRELASSIGNSTOGROUP") || kw.eq_ignore_ascii_case("IFCRELASSIGNSTOGROUPBYFACTOR") {
                add_parent_to_list(raw, slot::IfcRelAssignsToGroup::RELATING_GROUP.index(), slot::IfcRelAssignsToGroup::RELATED_OBJECTS.index(), &mut refs, &mut graph.groups);
            } else if kw.eq_ignore_ascii_case("IFCRELCONNECTSSTRUCTURALACTIVITY") {
                use slot::IfcRelConnectsStructuralActivity as R;
                add_parent_to_single(raw, R::RELATING_ELEMENT.index(), R::RELATED_STRUCTURAL_ACTIVITY.index(), &mut graph.groups);
            } else if kw.eq_ignore_ascii_case("IFCRELSERVICESBUILDINGS") {
                add_served_buildings(raw, &mut refs, &mut graph.groups);
            }
        }
        graph
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn push_edge(map: &mut FxHashMap<u32, Vec<u32>>, key: u32, val: u32) {
    map.entry(key).or_default().push(val);
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn add_parent_to_list(
    raw: &[u8],
    parent_idx: usize,
    children_idx: usize,
    refs: &mut Vec<u32>,
    parents: &mut FxHashMap<u32, Vec<u32>>,
) {
    let Some(rec) = StepRecord::parse(raw) else { return };
    let Some(parent) = rec.ref_at(parent_idx) else { return };
    refs.clear();
    if rec.ref_list_at(children_idx, refs).is_some() {
        for &child in refs.iter() {
            push_edge(parents, child, parent);
        }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn add_parent_to_single(raw: &[u8], parent_idx: usize, child_idx: usize, parents: &mut FxHashMap<u32, Vec<u32>>) {
    let Some(rec) = StepRecord::parse(raw) else { return };
    if let (Some(parent), Some(child)) = (rec.ref_at(parent_idx), rec.ref_at(child_idx)) {
        push_edge(parents, child, parent);
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn add_type_peers(raw: &[u8], refs: &mut Vec<u32>, type_peers: &mut FxHashMap<u32, Vec<u32>>) {
    let Some(rec) = StepRecord::parse(raw) else { return };
    let Some(type_id) = rec.ref_at(slot::IfcRelDefinesByType::RELATING_TYPE.index()) else { return };
    refs.clear();
    if rec.ref_list_at(slot::IfcRelDefinesByType::RELATED_OBJECTS.index(), refs).is_some() {
        for &occ_id in refs.iter() {
            push_edge(type_peers, occ_id, type_id);
            push_edge(type_peers, type_id, occ_id);
        }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn add_served_buildings(raw: &[u8], refs: &mut Vec<u32>, groups: &mut FxHashMap<u32, Vec<u32>>) {
    let Some(rec) = StepRecord::parse(raw) else { return };
    let Some(system) = rec.ref_at(slot::IfcRelServicesBuildings::RELATING_SYSTEM.index()) else { return };
    refs.clear();
    if rec.ref_list_at(slot::IfcRelServicesBuildings::RELATED_BUILDINGS.index(), refs).is_some() {
        for &building in refs.iter() {
            push_edge(groups, system, building);
        }
    }
}

/// The earliest project above `start`, over the edges of every map in `parents`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn climb_earliest_project(
    start: u32,
    parents: &[&FxHashMap<u32, Vec<u32>>],
    project_rank: &FxHashMap<u32, u32>,
    visited: &mut FxHashSet<u32>,
    stack: &mut Vec<u32>,
) -> Option<u32> {
    visited.clear();
    stack.clear();
    stack.push(start);
    let mut best_rank: Option<u32> = None;
    while let Some(node) = stack.pop() {
        if !visited.insert(node) {
            continue;
        }
        if let Some(&rank) = project_rank.get(&node) {
            if best_rank.is_none_or(|best| rank < best) {
                best_rank = Some(rank);
            }
            // Never climb through a project into another project.
            continue;
        }
        for &p in parents.iter().filter_map(|map| map.get(&node)).flatten() {
            if !visited.contains(&p) {
                stack.push(p);
            }
        }
    }
    best_rank
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn resolve_entity_classes(
    graph: &OwnershipGraph,
    project_rank: &FxHashMap<u32, u32>,
    project_classes: &[u32],
) -> FxHashMap<u32, u32> {
    let mut candidates = FxHashSet::default();
    for &pid in project_rank.keys() {
        candidates.insert(pid);
    }
    for map in [&graph.parents, &graph.type_peers, &graph.groups] {
        for &id in map.keys() {
            candidates.insert(id);
        }
    }

    let mut visited = FxHashSet::default();
    let mut stack = Vec::new();
    let mut entity_classes = FxHashMap::default();
    for id in candidates {
        let mut best_rank = climb_earliest_project(id, &[&graph.parents], project_rank, &mut visited, &mut stack);
        if best_rank.is_none() {
            // One-hop type fallback: occurrence -> type, or type -> occurrences.
            for &peer in graph.type_peers.get(&id).into_iter().flatten() {
                if let Some(rank) = climb_earliest_project(peer, &[&graph.parents], project_rank, &mut visited, &mut stack)
                    .filter(|&r| best_rank.is_none_or(|best| r < best))
                {
                    best_rank = Some(rank);
                }
            }
        }
        if best_rank.is_none() {
            best_rank = climb_earliest_project(id, &[&graph.parents, &graph.groups], project_rank, &mut visited, &mut stack);
        }
        if let Some(cls) = best_rank.and_then(|r| project_classes.get(r as usize).copied()).filter(|&cls| cls != 0) {
            entity_classes.insert(id, cls);
        }
    }
    entity_classes
}
