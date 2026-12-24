// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The units a job is meshed in, and the caches that only hold for them.
//!
//! An ordinary file has one lane. A file whose projects differ in their units
//! has one more per other pair of units (#14634): a cached point, placement or
//! mesh is in metres, so two lanes never share one.

use super::jobs::{new_worker_decoder_caches, new_worker_point_caches, WorkerDecoderCaches, WorkerPointCaches};
use crate::execution::RouterCaches;
use ifc_lite_core::{ProjectUnitMap, UnitScales};
use ifc_lite_geometry::{GeometryRouter, ItemDedupCache, SharedBrepSignatureCache, SharedMappedItemCache};

pub(super) struct UnitLane<'c> {
    pub(super) unit_scale: f64,
    /// Resolved once on the warm shared decoder and seeded into every
    /// per-element decoder, which is cold-cached: without it every arc-bearing
    /// element would re-pay an O(file) IFCPROJECT scan.
    pub(super) plane_angle_to_radians: f64,
    /// Model-wide content-dedup cache: every per-job router dedups against it, so
    /// byte-identical geometry the exporter failed to share via IfcMappedItem
    /// (Tekla parts) is meshed once across the pool. Held only for a hash
    /// get/insert; meshing runs outside the lock.
    pub(super) item_dedup_cache: ItemDedupCache,
    pub(super) brep_signature_cache: SharedBrepSignatureCache,
    /// Shared IfcMappedItem source cache (#1623): each RepresentationMap source is
    /// meshed once, not once per owning element.
    pub(super) mapped_item_cache: SharedMappedItemCache,
    /// One slot per rayon worker, indexed by thread index (see `jobs.rs`).
    pub(super) worker_point_caches: WorkerPointCaches,
    /// Sized identically to `worker_point_caches`: memoizes each worker's
    /// resolved placements and representation contexts across the model.
    pub(super) worker_decoder_caches: WorkerDecoderCaches<'c>,
}

impl UnitLane<'_> {
    fn new(unit_scale: f64, plane_angle_to_radians: f64) -> Self {
        Self {
            unit_scale,
            plane_angle_to_radians,
            item_dedup_cache: GeometryRouter::new_dedup_cache(),
            brep_signature_cache: GeometryRouter::new_brep_signature_cache(),
            mapped_item_cache: GeometryRouter::new_mapped_item_cache(),
            worker_point_caches: new_worker_point_caches(),
            worker_decoder_caches: new_worker_decoder_caches(),
        }
    }

    pub(super) fn router_caches(&self) -> RouterCaches {
        RouterCaches {
            items: self.item_dedup_cache.clone(),
            brep_signatures: self.brep_signature_cache.clone(),
            mapped_items: self.mapped_item_cache.clone(),
        }
    }
}

pub(super) struct UnitLanes<'c> {
    /// The first project's units, and those of every element without an entry.
    pub(super) first: UnitLane<'c>,
    /// Parallel to [`ProjectUnitMap::groups`].
    pub(super) others: Vec<UnitLane<'c>>,
    pub(super) projects: Option<ProjectUnitMap>,
}

impl<'c> UnitLanes<'c> {
    pub(super) fn new(unit_scale: f64, plane_angle_to_radians: f64, projects: Option<ProjectUnitMap>) -> Self {
        let groups: &[UnitScales] = projects.as_ref().map_or(&[], ProjectUnitMap::groups);
        let others = groups
            .iter()
            .map(|scales| UnitLane::new(scales.geometry_length_scale(), scales.plane_angle_to_radians))
            .collect();
        Self { first: UnitLane::new(unit_scale, plane_angle_to_radians), others, projects }
    }

    /// The group `id` belongs to, and the lane it is meshed in.
    pub(super) fn of(&self, id: u32) -> (Option<usize>, &UnitLane<'c>) {
        let group = self.projects.as_ref().and_then(|projects| projects.group_of(id));
        (group, group.and_then(|group| self.others.get(group)).unwrap_or(&self.first))
    }
}
