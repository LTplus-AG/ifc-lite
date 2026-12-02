// SPDX-License-Identifier: MPL-2.0

use ifc_lite_processing::{style::SpecularMaterial, MeshData, ProcessingSink};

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
