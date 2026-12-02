// SPDX-License-Identifier: MPL-2.0

use ifc_lite_processing::{style::SpecularMaterial, MeshData, ProcessingRequest, ProcessingSink};

use crate::material_key::MaterialKey;
use rustc_hash::FxHashMap;

type Finish = Option<SpecularMaterial>;

#[derive(Default)]
pub(super) struct CollectFinishes(pub(super) Vec<Finish>);

impl ProcessingSink for CollectFinishes {
    fn on_finishes(&mut self, finishes: &[Finish]) {
        self.0.extend_from_slice(finishes);
    }
}

/// Pairs the processor's finish event with the immediately following mesh batch.
pub(super) struct OnFinishedBatch<F> {
    callback: F,
    finishes: Vec<Finish>,
}

impl<F: FnMut(&[MeshData], &[Finish])> OnFinishedBatch<F> {
    pub(super) fn new(callback: F) -> Self {
        Self { callback, finishes: Vec::new() }
    }
}

impl<F: FnMut(&[MeshData], &[Finish])> ProcessingSink for OnFinishedBatch<F> {
    fn on_finishes(&mut self, finishes: &[Finish]) {
        self.finishes.extend_from_slice(finishes);
    }

    fn on_batch(&mut self, meshes: &[MeshData], _: usize, _: usize) {
        assert_eq!(meshes.len(), self.finishes.len());
        (self.callback)(meshes, &self.finishes);
        self.finishes.clear();
    }
}

pub(super) fn with_finishes(request: ProcessingRequest) -> ProcessingRequest {
    let features = request.features.finishes(true);
    request.features(features)
}

/// Keep non-default finish data outside the hot per-mesh streaming plan.
#[derive(Default)]
pub(super) struct SparseFinishes(FxHashMap<usize, [u32; 2]>);

impl SparseFinishes {
    pub(super) fn record(&mut self, mesh_index: usize, color: [f32; 4], finish: Finish) {
        let bits = MaterialKey::new(color, finish).finish_bits();
        if bits != MaterialKey::DEFAULT_FINISH {
            self.0.insert(mesh_index, bits);
        }
    }

    pub(super) fn bits_at(&self, mesh_index: usize) -> [u32; 2] {
        self.0.get(&mesh_index).copied().unwrap_or(MaterialKey::DEFAULT_FINISH)
    }
}
