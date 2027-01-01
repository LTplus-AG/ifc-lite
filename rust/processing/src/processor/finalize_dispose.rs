// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Extract georeferencing metadata and dispose warm pass caches before return.

use super::super::entity_index::ProcessingIndex;
use super::super::jobs::{WorkerDecoderCaches, WorkerPointCaches};
use super::super::pass::Spent;
use super::super::resolve::{Facts, Times};
use crate::georeferencing::{Georeferencing, GeoreferencingUnits};
use crate::mesh_frame::MeshFrame;
use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{ItemDedupCache, SharedBrepSignatureCache, SharedMappedItemCache};

#[cfg_attr(target_arch = "wasm32", allow(dead_code))]
pub(super) struct DisposeBag<'c, C> {
    pub(super) decoder: EntityDecoder<'c>,
    pub(super) item_dedup_cache: ItemDedupCache,
    pub(super) mapped_item_cache: SharedMappedItemCache,
    pub(super) brep_signature_cache: SharedBrepSignatureCache,
    pub(super) worker_point_caches: WorkerPointCaches,
    pub(super) worker_decoder_caches: WorkerDecoderCaches<'c>,
    pub(super) spent: Spent,
    pub(super) ctx_heavy: C,
}

pub(super) struct FinalizedFacts {
    pub(super) schema_version: String,
    pub(super) total_entities: usize,
    pub(super) geometry_entity_count: usize,
    pub(super) refused_unit_jobs: u64,
    pub(super) site_transform: Option<Vec<f64>>,
    pub(super) building_transform: Option<Vec<f64>>,
    pub(super) frame: MeshFrame,
    pub(super) times: Times,
    pub(super) georeferencing: Option<(Georeferencing, GeoreferencingUnits)>,
}

/// Extract georeferencing metadata and dispose warm caches before returning.
/// Small models stay serial to avoid waking rayon; large models drop in parallel.
pub(super) fn extract_and_dispose<C: Send>(
    content: &[u8],
    facts: Facts,
    entity_index: ProcessingIndex,
    bag: DisposeBag<'_, C>,
) -> FinalizedFacts {
    let Facts {
        schema_version,
        total_entities,
        geometry_entity_count,
        refused_unit_jobs,
        site_transform,
        building_transform,
        frame,
        georeferencing_candidates,
        times,
        prepass_spans,
        _prepass_rest,
        _rel_defines_spans,
        router,
        material_layers,
        ..
    } = facts;
    let georeferencing =
        if !super::super::model_needs::has_georeferencing_candidates(&georeferencing_candidates) {
            None
        } else {
            crate::georeferencing::extract_georeferencing_from_candidates(
                content,
                &mut entity_index.decoder(content),
                &georeferencing_candidates,
            )
        };
    let facts_heavy = (prepass_spans, _prepass_rest, _rel_defines_spans, material_layers);
    // #3987: join ALL disposal before returning so no cleanup survives readiness.
    #[cfg(not(target_arch = "wasm32"))]
    if total_entities >= 4096 && rayon::current_num_threads() > 1 {
        rayon::in_place_scope(|scope| {
            scope.spawn(move |_| drop(entity_index));
            scope.spawn(move |_| drop(bag.decoder));
            scope.spawn(move |_| drop(bag.item_dedup_cache));
            scope.spawn(move |_| drop((bag.mapped_item_cache, bag.brep_signature_cache)));
            scope.spawn(move |_| drop(bag.spent));
            scope.spawn(move |_| drop(facts_heavy));
            scope.spawn(move |_| drop(bag.ctx_heavy));
            for slot in bag.worker_point_caches {
                scope.spawn(move |_| drop(slot));
            }
            for slot in bag.worker_decoder_caches {
                scope.spawn(move |_| drop(slot));
            }
            drop(router);
        });
        return FinalizedFacts {
            schema_version, total_entities, geometry_entity_count, refused_unit_jobs,
            site_transform, building_transform, frame, times, georeferencing,
        };
    }
    drop((router, facts_heavy, bag, entity_index));
    FinalizedFacts {
        schema_version, total_entities, geometry_entity_count, refused_unit_jobs,
        site_transform, building_transform, frame, times, georeferencing,
    }
}
