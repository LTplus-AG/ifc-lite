// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What the pass does with a length unit geometry has to refuse (#7678), and
//! how it reports it.

/// A refused length unit (#7678, `UnitScales::length_unit_refused`): no
/// element may be meshed against it, so every geometry job written in it is
/// refused and counted, never meshed at an invented metre scale. `projects`
/// names the jobs written in another project's units (#14634). Returns how many.
pub(super) fn refuse_jobs_for_unit(
    units: &crate::prepass::UnitScales,
    projects: Option<&ifc_lite_core::ProjectUnitMap>,
    jobs: &mut Vec<super::EntityJob>,
) -> u64 {
    let own = |id| projects.and_then(|projects| projects.scales_for(id)).unwrap_or(units);
    let all = jobs.len();
    if projects.is_some() || units.length_unit_refused.is_some() {
        jobs.retain(|job| own(job.id).length_unit_refused.is_none());
    }
    (all - jobs.len()) as u64
}

/// The unit fields of `ModelMetadata` (#7678): a refused length unit reports
/// the refusal (`length_unit_refused`) and no `length_unit_scale`, never an
/// invented `1.0`.
pub(super) fn unit_metadata(units: &crate::prepass::UnitScales, unit_scale: f64) -> super::ModelMetadata {
    super::ModelMetadata {
        length_unit_scale: units.length_unit_refused.is_none().then_some(unit_scale),
        length_unit_refused: units.length_unit_refused,
        ..Default::default()
    }
}

/// `refused_prepass_records`: the distinct records the pre-pass refused
/// (#7678), each counted once however often it was re-read: the scan
/// decoder's, the deferred style decoder's and the refused unit factors.
pub(super) fn distinct_refusals(
    decoder: &ifc_lite_core::EntityDecoder,
    deferred_styles: Vec<u32>,
    units: &crate::prepass::UnitScales,
    projects: Option<&ifc_lite_core::ProjectUnitMap>,
) -> u64 {
    let mut ids: rustc_hash::FxHashSet<u32> = decoder.refused_record_ids().into_iter().collect();
    ids.extend(deferred_styles);
    let others = projects.map_or(&[][..], ifc_lite_core::ProjectUnitMap::groups);
    ids.extend(others.iter().chain([units]).filter_map(|units| units.length_unit_refused));
    ids.len() as u64
}
