// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Per-project length and plane-angle unit resolution for multi-project IFC (#14634).
//!
//! Single-project files (and multi-project files whose projects resolve to the
//! same length and angle scales) take the zero-cost uniform fast path with no
//! ownership scan. Only when a file holds multiple `IfcProject` records with
//! distinct units do we scan ownership relations and map each element to its
//! owning project's unit class.

use ifc_lite_core::parser::StepRecord;
use ifc_lite_core::{EntityDecoder, EntityScanner, IfcType, ProjectUnits, UnitScales};
use rustc_hash::{FxHashMap, FxHashSet};

/// Compact wire encoding matching `ProjectUnitColumns` in JS/TS consumers.
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectUnitWire {
    /// Jobs whose owning project is not in class 0.
    pub job_ids: Vec<u32>,
    /// Class index (`1..length_scales.len()`) for each `job_ids` entry.
    pub job_classes: Vec<u32>,
    /// Length unit → metres per class; `f64::NAN` where the length unit is refused.
    pub length_scales: Vec<f64>,
    /// Plane angle → radians per class.
    pub plane_angles: Vec<f64>,
}

/// Resolved unit classes and element-to-class mapping for one IFC file.
#[derive(Clone, Debug)]
pub struct ProjectUnitPlan {
    classes: Vec<UnitScales>,
    /// Non-class-0 entity id → class index (`1..classes.len()`).
    /// Empty whenever `classes.len() <= 1`.
    entity_classes: FxHashMap<u32, usize>,
}

impl Default for ProjectUnitPlan {
    fn default() -> Self {
        Self::uniform(UnitScales::default())
    }
}

impl ProjectUnitPlan {
    /// Fast-path plan where every element uses `scales`.
    pub fn uniform(scales: UnitScales) -> Self {
        Self { classes: vec![scales], entity_classes: FxHashMap::default() }
    }

    /// Resolve per-project units from `project_ids` (in file order).
    ///
    /// Performs zero ownership work unless at least two projects resolve to
    /// different `(length_scale / refused, plane_angle)` classes.
    pub fn resolve(
        content: &[u8],
        project_ids: &[u32],
        first_scales: &UnitScales,
        decoder: &mut EntityDecoder,
    ) -> Self {
        if project_ids.len() <= 1 {
            return Self::uniform(*first_scales);
        }
        let mut classes = vec![*first_scales];
        let mut class_keys: FxHashMap<(bool, u64, u64), usize> = FxHashMap::default();
        class_keys.insert(scale_key(first_scales), 0);

        let mut project_class: FxHashMap<u32, usize> = FxHashMap::default();
        let mut project_order: FxHashMap<u32, usize> = FxHashMap::default();
        project_class.insert(project_ids[0], 0);
        project_order.insert(project_ids[0], 0);

        for (rank, &pid) in project_ids.iter().enumerate().skip(1) {
            if project_class.contains_key(&pid) {
                continue;
            }
            let scales = resolve_later_project_scales(decoder, pid, *first_scales);
            let key = scale_key(&scales);
            let class_idx = *class_keys.entry(key).or_insert_with(|| {
                let idx = classes.len();
                classes.push(scales);
                idx
            });
            project_class.insert(pid, class_idx);
            project_order.insert(pid, rank);
        }
        if classes.len() <= 1 {
            return Self::uniform(*first_scales);
        }

        let graph = OwnershipGraph::scan(content);
        let entity_classes = resolve_entity_classes(&graph, &project_class, &project_order);
        Self { classes, entity_classes }
    }

    /// Standalone helper for readers that did not pre-collect `project_ids`.
    pub fn from_decoder(
        content: &[u8],
        first_scales: &UnitScales,
        decoder: &mut EntityDecoder,
    ) -> Self {
        let project_ids = decoder.project_ids();
        Self::resolve(content, &project_ids, first_scales, decoder)
    }

    /// True when every project shares class 0 (single-project fast path).
    #[inline]
    pub fn is_uniform(&self) -> bool {
        self.classes.len() <= 1
    }

    /// True when every unit class has a refused length unit.
    #[inline]
    pub fn all_refused(&self) -> bool {
        self.classes.iter().all(|c| c.length_unit_refused.is_some())
    }

    /// Number of distinct unit classes (always `>= 1`).
    #[inline]
    pub fn class_count(&self) -> usize {
        self.classes.len()
    }

    /// Class index (`0..class_count()`) for `entity_id`.
    #[inline]
    pub fn class_for(&self, entity_id: u32) -> usize {
        if self.entity_classes.is_empty() {
            return 0;
        }
        self.entity_classes.get(&entity_id).copied().unwrap_or(0)
    }

    /// Unit scales for a specific class index.
    #[inline]
    pub fn scales_for_class(&self, class_idx: usize) -> &UnitScales {
        &self.classes[class_idx]
    }

    /// Unit scales for `entity_id`.
    #[inline]
    pub fn scales_for(&self, entity_id: u32) -> &UnitScales {
        &self.classes[self.class_for(entity_id)]
    }

    /// Build compact wire columns for two job-span slices, or `None` when uniform.
    pub fn wire_columns(
        &self,
        first_jobs: &[(u32, usize, usize, IfcType)],
        second_jobs: &[(u32, usize, usize, IfcType)],
    ) -> Option<ProjectUnitWire> {
        if self.is_uniform() {
            return None;
        }
        let mut job_ids = Vec::new();
        let mut job_classes = Vec::new();
        let mut seen = FxHashSet::default();
        for jobs in [first_jobs, second_jobs] {
            for &(id, ..) in jobs {
                let cls = self.class_for(id);
                if cls != 0 && seen.insert(id) {
                    job_ids.push(id);
                    job_classes.push(cls as u32);
                }
            }
        }
        let length_scales = self
            .classes
            .iter()
            .map(|c| if c.length_unit_refused.is_some() { f64::NAN } else { c.length_unit_scale })
            .collect();
        let plane_angles = self.classes.iter().map(|c| c.plane_angle_to_radians).collect();
        Some(ProjectUnitWire { job_ids, job_classes, length_scales, plane_angles })
    }
}

fn scale_key(scales: &UnitScales) -> (bool, u64, u64) {
    let refused = scales.length_unit_refused.is_some();
    let len_bits = if refused { 0 } else { scales.length_unit_scale.to_bits() };
    (refused, len_bits, scales.plane_angle_to_radians.to_bits())
}

fn resolve_later_project_scales(
    decoder: &mut EntityDecoder,
    project_id: u32,
    first: UnitScales,
) -> UnitScales {
    let units = ProjectUnits::resolve(decoder, project_id);
    let own = units.scales();
    let length = units.length_unit_or_inherit(first.length_unit());
    let plane_angle_to_radians = if units.resolved_for_unit_type("PLANEANGLEUNIT").is_some() {
        own.plane_angle_to_radians
    } else {
        first.plane_angle_to_radians
    };
    UnitScales {
        length_unit_scale: length.scale,
        plane_angle_to_radians,
        project_id: Some(project_id),
        length_unit_refused: length.unusable_factor,
    }
}

#[derive(Default)]
struct OwnershipGraph {
    parents: FxHashMap<u32, Vec<u32>>,
    type_of_occ: FxHashMap<u32, Vec<u32>>,
    occs_of_type: FxHashMap<u32, Vec<u32>>,
}

impl OwnershipGraph {
    fn scan(content: &[u8]) -> Self {
        let mut graph = Self::default();
        let mut refs = Vec::new();
        let mut scanner = EntityScanner::new(content);
        while let Some((_id, kw, start, end)) = scanner.next_entity() {
            let raw = &content[start..end];
            if kw.eq_ignore_ascii_case("IFCRELCONTAINEDINSPATIALSTRUCTURE") {
                // RelatedElements precedes RelatingStructure, unlike the other lists.
                add_parent_to_list(raw, 5, 4, &mut refs, &mut graph.parents);
            } else if kw.eq_ignore_ascii_case("IFCRELNESTS")
                || kw.eq_ignore_ascii_case("IFCRELDECLARES")
                || kw.eq_ignore_ascii_case("IFCRELAGGREGATES")
            {
                add_parent_to_list(raw, 4, 5, &mut refs, &mut graph.parents);
            } else if kw.eq_ignore_ascii_case("IFCRELVOIDSELEMENT")
                || kw.eq_ignore_ascii_case("IFCRELFILLSELEMENT")
            {
                add_parent_to_single(raw, 4, 5, &mut graph.parents);
            } else if kw.eq_ignore_ascii_case("IFCRELDEFINESBYTYPE") {
                let Some(rec) = StepRecord::parse(raw) else { continue };
                let Some(type_id) = rec.ref_at(5) else { continue };
                refs.clear();
                if rec.ref_list_at(4, &mut refs).is_some() {
                    for &occ_id in &refs {
                        graph.type_of_occ.entry(occ_id).or_default().push(type_id);
                        graph.occs_of_type.entry(type_id).or_default().push(occ_id);
                    }
                }
            }
        }
        graph
    }
}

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
            parents.entry(child).or_default().push(parent);
        }
    }
}

fn add_parent_to_single(
    raw: &[u8],
    parent_idx: usize,
    child_idx: usize,
    parents: &mut FxHashMap<u32, Vec<u32>>,
) {
    let Some(rec) = StepRecord::parse(raw) else { return };
    if let (Some(parent), Some(child)) = (rec.ref_at(parent_idx), rec.ref_at(child_idx)) {
        parents.entry(child).or_default().push(parent);
    }
}

fn climb_earliest_project(
    start: u32,
    parents: &FxHashMap<u32, Vec<u32>>,
    project_order: &FxHashMap<u32, usize>,
) -> Option<u32> {
    let mut visited = FxHashSet::default();
    let mut stack = vec![start];
    let mut best: Option<(usize, u32)> = None;
    while let Some(node) = stack.pop() {
        if !visited.insert(node) {
            continue;
        }
        if let Some(&rank) = project_order.get(&node) {
            if best.is_none_or(|(best_rank, _)| rank < best_rank) {
                best = Some((rank, node));
            }
            // Never climb through a project into another project.
            continue;
        }
        if let Some(ps) = parents.get(&node) {
            for &p in ps {
                if !visited.contains(&p) {
                    stack.push(p);
                }
            }
        }
    }
    best.map(|(_, pid)| pid)
}

fn resolve_entity_classes(
    graph: &OwnershipGraph,
    project_class: &FxHashMap<u32, usize>,
    project_order: &FxHashMap<u32, usize>,
) -> FxHashMap<u32, usize> {
    let mut candidates = FxHashSet::default();
    candidates.extend(project_class.keys().copied());
    candidates.extend(graph.parents.keys().copied());
    candidates.extend(graph.type_of_occ.keys().copied());
    candidates.extend(graph.occs_of_type.keys().copied());

    let mut entity_classes = FxHashMap::default();
    for id in candidates {
        let mut owner = climb_earliest_project(id, &graph.parents, project_order);
        if owner.is_none() {
            // One-hop type fallback: occurrence -> type, or type -> occurrences.
            let mut best: Option<(usize, u32)> = None;
            let fallback_iter = graph
                .type_of_occ
                .get(&id)
                .into_iter()
                .flatten()
                .chain(graph.occs_of_type.get(&id).into_iter().flatten());
            for &peer in fallback_iter {
                if let Some(pid) = climb_earliest_project(peer, &graph.parents, project_order) {
                    let rank = project_order[&pid];
                    if best.is_none_or(|(r, _)| rank < r) {
                        best = Some((rank, pid));
                    }
                }
            }
            owner = best.map(|(_, pid)| pid);
        }
        if let Some(pid) = owner {
            let cls = project_class[&pid];
            if cls != 0 {
                entity_classes.insert(id, cls);
            }
        }
    }
    entity_classes
}
