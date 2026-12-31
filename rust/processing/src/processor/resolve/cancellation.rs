// SPDX-License-Identifier: MPL-2.0
//! Cheap phase exits after request cancellation.
use super::{
    detect_schema_version, filter_phase, lookup_phase, unit_phase, ProcessingRequest, Scanned,
};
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
