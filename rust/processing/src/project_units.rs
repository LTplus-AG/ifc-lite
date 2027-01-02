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

use ifc_lite_core::{EntityDecoder, IfcType, ProjectUnits, UnitScales};
use rustc_hash::{FxHashMap, FxHashSet};

mod ownership;
pub use ownership::ProjectOwners;
use ownership::{push_edge, resolve_entity_classes, OwnershipGraph};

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
    /// Non-class-0 entity id → class index (`1..classes.len()`), stored as `u32`
    /// to reuse the existing `FxHashMap<u32, u32>` monomorphization in `wasm32`.
    entity_classes: FxHashMap<u32, u32>,
}

impl Default for ProjectUnitPlan {
    fn default() -> Self { Self::uniform(UnitScales::default()) }
}

impl ProjectUnitPlan {
    /// Fast-path plan where every element uses `scales`.
    pub fn uniform(scales: UnitScales) -> Self {
        Self { classes: vec![scales], entity_classes: FxHashMap::default() }
    }

    /// Resolve per-project units from `project_ids` (in file order).
    /// Performs zero ownership work unless at least two projects differ.
    pub fn resolve(
        content: &[u8],
        project_ids: &[u32],
        first_scales: &UnitScales,
        decoder: &mut EntityDecoder,
    ) -> Self {
        if project_ids.len() <= 1 {
            return Self::uniform(*first_scales);
        }
        Self::resolve_multi_project(content, project_ids, first_scales, decoder)
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn resolve_multi_project(
        content: &[u8],
        project_ids: &[u32],
        first_scales: &UnitScales,
        decoder: &mut EntityDecoder,
    ) -> Self {
        let mut classes = vec![*first_scales];
        // Reuses `FxHashMap<u32, Vec<u32>>` (already monomorphized in wasm32)
        // for O(1) class lookup with exact `(bool, u64, u64)` key comparison.
        let mut class_buckets: FxHashMap<u32, Vec<u32>> = FxHashMap::default();
        push_edge(&mut class_buckets, scale_bucket(scale_key(first_scales)), 0);

        // `project_rank` maps project id → file-order rank (`0..project_classes.len()`)
        // using the existing `FxHashMap<u32, u32>` monomorphization for O(1) lookup.
        let mut project_rank: FxHashMap<u32, u32> = FxHashMap::default();
        let mut project_classes: Vec<u32> = vec![0];
        project_rank.insert(project_ids[0], 0);

        for &pid in &project_ids[1..] {
            if project_rank.contains_key(&pid) {
                continue;
            }
            let scales = later_project_scales(decoder, pid, *first_scales);
            let key = scale_key(&scales);
            let bucket = scale_bucket(key);
            let class_idx = match class_buckets
                .get(&bucket)
                .and_then(|idxs| idxs.iter().copied().find(|&i| scale_key(&classes[i as usize]) == key))
            {
                Some(idx) => idx,
                None => {
                    let idx = classes.len() as u32;
                    classes.push(scales);
                    push_edge(&mut class_buckets, bucket, idx);
                    idx
                }
            };
            let rank = project_classes.len() as u32;
            project_rank.insert(pid, rank);
            project_classes.push(class_idx);
        }
        if classes.len() <= 1 {
            return Self::uniform(*first_scales);
        }

        let graph = OwnershipGraph::scan(content);
        let entity_classes = resolve_entity_classes(&graph, &project_rank, &project_classes);
        Self { classes, entity_classes }
    }

    /// Standalone helper for readers that did not pre-collect `project_ids`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn from_decoder(content: &[u8], first_scales: &UnitScales, decoder: &mut EntityDecoder) -> Self {
        let project_ids = decoder.project_ids();
        Self::resolve(content, &project_ids, first_scales, decoder)
    }

    /// Whether one of `later_projects` uses other units than `first`, the first project's.
    pub fn units_differ(first: &UnitScales, later_projects: &[u32], decoder: &mut EntityDecoder) -> bool {
        let key = scale_key(first);
        later_projects.iter().any(|&id| scale_key(&later_project_scales(decoder, id, *first)) != key)
    }

    /// True when every project shares class 0 (single-project fast path).
    #[inline]
    pub fn is_uniform(&self) -> bool { self.classes.len() <= 1 }

    /// True when every unit class has a refused length unit.
    #[inline]
    pub fn all_refused(&self) -> bool { self.classes.iter().all(|c| c.length_unit_refused.is_some()) }

    /// The one length scale of the whole file, or `None` when projects differ
    /// in length or any length unit is refused.
    pub(crate) fn shared_length_scale(&self) -> Option<f64> {
        let scale = self.classes[0].length_unit_scale;
        let shared = |c: &UnitScales| c.length_unit_refused.is_none() && c.length_unit_scale == scale;
        self.classes.iter().all(shared).then_some(scale)
    }

    /// Whether projects differ in their plane-angle unit.
    pub(crate) fn mixed_plane_angles(&self) -> bool {
        let first = self.classes[0].plane_angle_to_radians;
        self.classes.iter().any(|c| c.plane_angle_to_radians != first)
    }

    /// Number of distinct unit classes (always `>= 1`).
    #[inline]
    pub fn class_count(&self) -> usize { self.classes.len() }

    /// Class index (`0..class_count()`) for `entity_id`.
    #[inline]
    pub fn class_for(&self, entity_id: u32) -> usize {
        if self.entity_classes.is_empty() { return 0; }
        self.entity_classes.get(&entity_id).copied().unwrap_or(0) as usize
    }

    /// Unit scales for a specific class index.
    #[inline]
    pub fn scales_for_class(&self, class_idx: usize) -> &UnitScales { &self.classes[class_idx] }

    /// Unit scales for `entity_id`.
    #[inline]
    pub fn scales_for(&self, entity_id: u32) -> &UnitScales { &self.classes[self.class_for(entity_id)] }

    /// Resolve `entity_id`'s length scale (seeding `decoder` when non-uniform),
    /// returning `None` if the owning project's length unit is refused.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn resolve_element_scale(
        &self,
        entity_id: u32,
        default_scale: f64,
        decoder: &mut EntityDecoder,
    ) -> Option<f64> {
        if self.is_uniform() {
            return Some(default_scale);
        }
        let scales = self.scales_for(entity_id);
        if scales.length_unit_refused.is_some() {
            return None;
        }
        decoder.seed_unit_scales(scales.length_unit_scale, scales.plane_angle_to_radians);
        Some(scales.length_unit_scale)
    }

    /// Build compact wire columns for two job-span slices, or `None` when uniform.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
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
        let mut length_scales = Vec::with_capacity(self.classes.len());
        let mut plane_angles = Vec::with_capacity(self.classes.len());
        for c in &self.classes {
            length_scales.push(if c.length_unit_refused.is_some() { f64::NAN } else { c.length_unit_scale });
            plane_angles.push(c.plane_angle_to_radians);
        }
        Some(ProjectUnitWire { job_ids, job_classes, length_scales, plane_angles })
    }
}

fn scale_key(scales: &UnitScales) -> (bool, u64, u64) {
    let refused = scales.length_unit_refused.is_some();
    let len_bits = if refused { 0 } else { scales.length_unit_scale.to_bits() };
    (refused, len_bits, scales.plane_angle_to_radians.to_bits())
}

fn scale_bucket(key: (bool, u64, u64)) -> u32 {
    let h = key.1.wrapping_mul(0x9e37_79b9_7f4a_7c15)
        ^ key.2.wrapping_mul(0xbf58_476d_1ce4_e5b9)
        ^ u64::from(key.0);
    (h ^ (h >> 32)) as u32
}

/// A later project's scales, inheriting the first project's for a unit it does not declare.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn later_project_scales(decoder: &mut EntityDecoder, project_id: u32, first: UnitScales) -> UnitScales {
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
