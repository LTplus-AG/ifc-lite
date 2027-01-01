// SPDX-License-Identifier: MPL-2.0
//! Batch-local don't-bake completion and sub-threshold flat recovery.
use super::batch_output::ElementMeshOutput;
use super::batch_partition::{is_instancing_candidate, INSTANCE_MIN_OCCURRENCES};
use super::style_finishes::BatchFinishes;

pub(super) fn recover(
    outputs: &mut Vec<ElementMeshOutput>,
    all_occurrences: Vec<(ifc_lite_processing::RawInstanceOccurrence, ifc_lite_processing::element::StyleSource)>,
    unjoined: &[ifc_lite_processing::element::Unjoined],
    mapped_item_cache: &ifc_lite_geometry::SharedMappedItemCache,
    rtc: [f64; 3],
    batch_finishes: &BatchFinishes<'_>,
) -> Vec<super::instancing::ShardOccurrence> {
    // Retained instanceable meshes provide batch-local template facts. Resolve
    // kept shard instances and recover sub-threshold/ineligible templates flat.
    // Empty (unarmed / no occurrences) keeps the output byte-identical.
    if all_occurrences.is_empty() {
        Vec::new()
    } else {
        // The native finalize's template selection over this batch's meshes
        // only. Eligibility is the partition's same opaque, untextured class-0
        // candidate gate, so recovery and output cannot drift.
        let mut template_by_rep = ifc_lite_processing::index_templates_by_rep(
            outputs.iter().flat_map(|out| out.meshes.iter()),
            |_, m| super::instancing::TemplateInfo {
                eligible: is_instancing_candidate(m),
                // `index_templates_by_rep` offers only meshes that have it.
                world_transform: m
                    .instance
                    .as_ref()
                    .map_or([0.0; 16], ifc_lite_geometry::compose_instance_world_row_major),
            },
        );
        let joined = ifc_lite_processing::JoinedShapes::new(
            unjoined,
            |rep| template_by_rep.contains_key(&rep),
            outputs.iter().flat_map(|out| out.meshes.iter()),
            all_occurrences.iter().map(|(occ, _)| occ),
        );
        let mut recovered_flats: Vec<(ifc_lite_processing::MeshData, ifc_lite_processing::element::StyleSource)> = Vec::new();
        // A joined template is found under what its copies carry (#14824).
        let all_occurrences = joined.take_own(all_occurrences, mapped_item_cache, rtc, &mut recovered_flats);
        for (rep, shared) in joined.renamed() {
            if let Some(template) = template_by_rep.remove(&shared) {
                template_by_rep.insert(rep, template);
            }
        }
        let mut shard = super::instancing::resolve_batch_occurrences(
            all_occurrences,
            &template_by_rep,
            mapped_item_cache,
            rtc,
            INSTANCE_MIN_OCCURRENCES as usize,
            &mut recovered_flats,
        );
        joined.close(&mut recovered_flats);
        // Recovered occurrences are single-mesh outputs with no instance meta:
        // the partition sends them flat, byte-identical to the flat baseline.
        for (m, style) in recovered_flats {
            let id = m.express_id;
            outputs.push(ElementMeshOutput {
                id,
                finishes: batch_finishes.for_sources(&[style]),
                styles: vec![style.style().unwrap_or(0)],
                meshes: vec![m],
                geometry_hash: None,
                geometry_aabb: None,
                geometry_volume: None,
                geometry_closure_bits: 0,
            });
        }
        for occ in &mut shard {
            occ.finish = batch_finishes.for_source(occ.style);
            occ.rep_identity = joined.template_of(occ.rep_identity);
        }
        shard
    }
}
