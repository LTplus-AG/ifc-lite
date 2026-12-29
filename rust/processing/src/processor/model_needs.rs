// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! File-adaptive pass gates derived from scan discovery and the request.
//!
//! Each predicate here answers whether a downstream whole-file, whole-index,
//! or pre-pass phase has any input to act on for this model. When `false`,
//! skipping the phase is bit-identical to running it.

use super::job::EntityJob;
use super::{OpeningFilterMode, ProcessingRequest};
use crate::prepass::{PrepassSpans, PrepassStages};
use ifc_lite_core::{EntityDecoder, IfcType, RtcVerdict};
use ifc_lite_geometry::{GeometryRouter, MaterialLayerIndex};
use std::sync::Arc;

/// Scan-derived feature gates for one native processing pass.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub(super) struct ModelNeeds {
    /// Whether `IfcRelFillsElement` must be decoded into `filling_by_opening`
    /// (`OpeningFilterMode::IgnoreOpaque` with both voids and window/door jobs).
    pub(super) opening_fills: bool,
    /// Whether `IfcRelVoidsElement` and `IfcRelAggregates` must be resolved
    /// into `void_index`.
    pub(super) voids: bool,
    /// Whether `resolve_space_zone_properties_lazy` has any
    /// `IfcRelDefinesByProperties` spans to inspect.
    pub(super) space_zone_properties: bool,
    /// Whether `MaterialLayerIndex` slicing is requested and the model carries
    /// `IfcRelAssociatesMaterial` associations.
    pub(super) material_layers: bool,
}

impl ModelNeeds {
    pub(super) fn from_scan(
        req: &ProcessingRequest,
        jobs: &[EntityJob],
        spans: &PrepassSpans,
        rel_defines_spans: &[(usize, usize)],
    ) -> Self {
        let has_filling_jobs = req.opening_filter != OpeningFilterMode::Default
            && jobs
                .iter()
                .any(|job| matches!(job.ifc_type, IfcType::IfcWindow | IfcType::IfcDoor));
        let voids = !(req.skip_voids
            || spans.void_rels.is_empty()
            || (req.opening_filter == OpeningFilterMode::IgnoreAll && has_filling_jobs));
        let opening_fills = req.opening_filter == OpeningFilterMode::IgnoreOpaque
            && voids
            && !spans.fills_rels.is_empty()
            && has_filling_jobs;
        Self {
            opening_fills,
            voids,
            space_zone_properties: req.features.properties && !rel_defines_spans.is_empty(),
            material_layers: req.layer_slicing && !spans.rel_associates_material.is_empty(),
        }
    }

    pub(super) fn prepass_stages(self) -> PrepassStages {
        PrepassStages {
            require_orphan_styles_for_materials: true,
            fills: self.opening_fills,
            voids: self.voids,
        }
    }
}

/// File-order geometry spans used by RTC offset detection without a second
/// whole-file `EntityScanner` walk.
pub(super) enum RtcGeometrySpans {
    /// `Scanned::jobs` is still in original file order (not priority-sorted,
    /// allow-list filtered, or cleared), so spans can be read directly without
    /// allocating a copy.
    LiveJobs,
    /// Snapshot captured before `lookup_phase` / `filter_phase` /
    /// `door_topology` / unit refusal mutated `Scanned::jobs`.
    Snapshot(Vec<(usize, usize)>),
}

impl RtcGeometrySpans {
    /// Snapshot original file-order geometry spans when a later pre-placement
    /// phase will reorder or filter `jobs`.
    pub(super) fn capture_if_needed(req: &ProcessingRequest, jobs: &[EntityJob]) -> Self {
        if !req.is_cancelled()
            && (req.batching.fast_first || req.entity_ids.is_some() || req.door_topology)
        {
            Self::Snapshot(file_order_spans(jobs).collect())
        } else {
            Self::LiveJobs
        }
    }

    /// Snapshot before `refuse_jobs_for_unit` clears `jobs`.
    pub(super) fn snapshot_before_clear(&mut self, will_clear: bool, jobs: &[EntityJob]) {
        if will_clear && matches!(self, Self::LiveJobs) {
            *self = Self::Snapshot(file_order_spans(jobs).collect());
        }
    }

    /// Run canonical RTC offset detection over the scanned file-order spans.
    pub(super) fn detect(
        &self,
        router: &GeometryRouter,
        content: &[u8],
        jobs: &[EntityJob],
        decoder: &mut EntityDecoder<'_>,
    ) -> Option<RtcVerdict> {
        match self {
            Self::LiveJobs => {
                router.detect_rtc_offset_for_spans(content, file_order_spans(jobs), decoder)
            }
            Self::Snapshot(spans) => {
                router.detect_rtc_offset_for_spans(content, spans.iter().copied(), decoder)
            }
        }
    }
}

fn file_order_spans(jobs: &[EntityJob]) -> impl Iterator<Item = (usize, usize)> + '_ {
    jobs.iter()
        .filter(|job| job.representation_map_id.is_none())
        .map(|job| (job.start, job.end))
}

/// Build the material-layer index only when slicing is requested and the scan
/// found material associations. Returns `None` when no buildup is sliceable so
/// per-element jobs skip map lookups.
pub(super) fn build_material_layers(
    req: &ProcessingRequest,
    needs: ModelNeeds,
    rel_associates_material: &[(u32, usize, usize)],
    decoder: &mut EntityDecoder<'_>,
) -> Option<Arc<MaterialLayerIndex>> {
    if !needs.material_layers || req.is_cancelled() {
        return None;
    }
    let index = MaterialLayerIndex::from_spans(rel_associates_material, decoder);
    (index.sliceable_count() > 0).then(|| Arc::new(index))
}

/// Whether `georeferencing_candidates` carries anything beyond bare
/// `IfcProject` records (which cannot produce a `Georeferencing` on their own).
pub(super) fn has_georeferencing_candidates(candidates: &[(u32, IfcType)]) -> bool {
    candidates.iter().any(|(_, ty)| *ty != IfcType::IfcProject)
}
