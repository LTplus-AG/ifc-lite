// SPDX-License-Identifier: MPL-2.0
//! First-model facts every later model unifies against.

use std::collections::HashMap;

use super::plan::{self, ModelIndex};
use super::spatial::SpatialLookup;
use super::units::{self, UnitReconciliation};
use super::MergedModel;

/// The first model's project, shared infrastructure and spatial containers,
/// restricted to its VISIBLE set: a redirect target that visibility excludes
/// from emission would leave later models dangling a `#ref` to a line never
/// written (Greptile P1 / CR). An excluded canonical simply isn't a target —
/// later models then keep their own project/infra/containers (less dedup,
/// still valid).
pub(super) struct FirstModelFacts {
    pub(super) canonical_project: Option<u32>,
    pub(super) first_infra: HashMap<&'static str, u32>,
    pub(super) spatial_lookup: SpatialLookup,
}

impl FirstModelFacts {
    pub(super) fn build(first_model: &MergedModel, primary_scale: f64, reconciliation: UnitReconciliation) -> Self {
        // `None`: the emit loop re-resolves model 0 at i == 0 and is the scan
        // that gets reported (CodeRabbit, PR #3766).
        let first = ModelIndex::build(first_model.content);
        let first_included = plan::resolve_included(&first, &first_model.included, None);
        let canonical_project = first.projects.iter().copied().find(|id| first_included.contains(id));
        let first_infra: HashMap<&'static str, u32> = first
            .first_infra
            .iter()
            .filter(|(_, id)| first_included.contains(id))
            .map(|(&ty, &id)| (ty, id))
            .collect();
        let foreign = units::in_other_units(first_model.content, primary_scale, reconciliation);
        let spatial_lookup = SpatialLookup::build_without(&first, |id| first_included.contains(&id), foreign, primary_scale);
        Self { canonical_project, first_infra, spatial_lookup }
    }
}
