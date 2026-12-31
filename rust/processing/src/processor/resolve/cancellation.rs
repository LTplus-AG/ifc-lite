// SPDX-License-Identifier: MPL-2.0
//! Cheap phase exits after request cancellation, plus lookup and filtering.
use super::super::job::geometry_priority_score;
use super::super::opening_filter::apply_opening_filter;
use super::super::phase_marks::{mark, Clock, Mark};
use super::super::properties::resolve_space_zone_properties_lazy;
use super::super::OpeningFilterMode;
use super::{detect_schema_version, unit_phase, ProcessingRequest, Scanned};
use crate::prepass::UnitScales;
use crate::project_units::ProjectUnitPlan;
use rustc_hash::FxHashMap;
use std::collections::HashSet;
use std::time::Duration;

pub(super) struct Prepared {
    pub(super) lookup_time: Duration,
    pub(super) skipped_entity_ids: HashSet<u32>,
    pub(super) filtered_void_index: FxHashMap<u32, Vec<u32>>,
    pub(super) schema_version: String,
    pub(super) unit_scales: UnitScales,
    pub(super) project_units: ProjectUnitPlan,
}

pub(super) fn prepare(
    content: &[u8],
    req: &ProcessingRequest,
    scanned: &mut Scanned<'_>,
) -> Prepared {
    // The phases are cheap; one check before them is enough.
    if req.is_cancelled() {
        scanned.jobs.clear();
        return Prepared {
            lookup_time: Duration::ZERO,
            skipped_entity_ids: HashSet::new(),
            filtered_void_index: FxHashMap::default(),
            schema_version: String::new(),
            unit_scales: UnitScales::default(),
            project_units: ProjectUnitPlan::default(),
        };
    }
    let lookup_time = lookup_phase(req, scanned);
    let (skipped_entity_ids, filtered_void_index) = filter_phase(req, scanned);
    let schema_version = detect_schema_version(content).to_string();
    let (unit_scales, project_units) = unit_phase(content, scanned);
    Prepared {
        lookup_time,
        skipped_entity_ids,
        filtered_void_index,
        schema_version,
        unit_scales,
        project_units,
    }
}

/// Space/zone properties and, under `fast_first`, the priority order.
fn lookup_phase(req: &ProcessingRequest, s: &mut Scanned<'_>) -> Duration {
    let lookup_start = mark(Mark::LookupStart, Clock::now());
    let lookup_span = tracing::debug_span!(target: "ifc_lite_processing::processor", "lookup", phase_ms = tracing::field::Empty).entered();
    if s.needs.space_zone_properties {
        resolve_space_zone_properties_lazy(&mut s.jobs, &mut s.decoder, &s.rel_defines_spans);
    }
    if req.batching.fast_first {
        s.jobs.sort_by(|left, right| {
            geometry_priority_score(&right.ifc_type).cmp(&geometry_priority_score(&left.ifc_type))
        });
    }
    let lookup_time = mark(Mark::LookupEnd, lookup_start.elapsed());
    lookup_span.record("phase_ms", lookup_time.as_millis() as u64);
    lookup_time
}

/// The opening filter, then the id allow-list. Returns the skipped ids and the
/// void index the pass cuts with.
fn filter_phase(
    req: &ProcessingRequest,
    s: &mut Scanned<'_>,
) -> (HashSet<u32>, FxHashMap<u32, Vec<u32>>) {
    // Fold indexed-colour-map colours in where no IFCSTYLEDITEM already claimed
    // the geometry (styled items win, matching the browser precedence). Before
    // the opening filter, so IgnoreOpaque sees the colours the meshes will get.
    crate::prepass::merge_indexed_colours(
        &mut s.prepass.geometry_style_index,
        &s.prepass.indexed_colour_index,
    );
    let (skipped_entity_ids, mut filtered_void_index) =
        if req.opening_filter == OpeningFilterMode::Default {
            (HashSet::default(), std::mem::take(&mut s.prepass.void_index))
        } else {
            apply_opening_filter(
                &s.jobs,
                &s.prepass.void_index,
                &s.prepass.filling_by_opening,
                &s.prepass.geometry_style_index,
                &s.prepass.element_material_colors,
                &mut s.decoder,
                req.opening_filter,
            )
        };

    // Filter output jobs only after the whole-file relationship/style pre-pass
    // and opening-filter resolution. A selected host still needs unselected
    // IfcOpeningElement cutters from `filtered_void_index`, but only selected
    // products should enter the tessellation loop. Keeping `None` apart from
    // `Some(empty)` is part of the public filtering contract.
    if let Some(ids) = req.entity_ids.as_deref() {
        s.jobs.retain(|job| ids.contains(&job.id));
    }
    if req.skip_voids {
        filtered_void_index.clear();
    }
    (skipped_entity_ids, filtered_void_index)
}
