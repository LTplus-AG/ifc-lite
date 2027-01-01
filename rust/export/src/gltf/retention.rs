// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Pass 1's distinct shapes, kept within a budget so the bounded GLB assembler
//! can write them on pass 2 without meshing the model again.

use std::collections::hash_map::Entry;
use std::ops::Range;

use rustc_hash::FxHashMap;

use super::bounded_write::StreamedMeshMeta;

/// Largest shared [`ShapeArena`] block, in 4-byte words (4 MiB).
const BLOCK_WORDS: usize = 1 << 20;

/// Where one distinct shape lies in the [`ShapeArena`]: Y-up, before baking.
pub(super) struct RetainedMesh {
    block: usize,
    pub(super) positions: Range<usize>,
    pub(super) normals: Range<usize>,
    pub(super) indices: Range<usize>,
}

impl RetainedMesh {
    fn words(&self) -> usize {
        self.positions.len() + self.normals.len() + self.indices.len()
    }

    /// Positions, normals and indices, read from the block this shape lies in.
    fn parts_in<'a>(&self, data: &'a [u32]) -> (&'a [f32], &'a [f32], &'a [u32]) {
        (
            bytemuck::cast_slice(&data[self.positions.clone()]),
            bytemuck::cast_slice(&data[self.normals.clone()]),
            &data[self.indices.clone()],
        )
    }
}

/// Vertex data of the kept shapes, packed into a few large blocks.
///
/// Three `Vec`s per shape would be over 100,000 small allocations that outlive
/// the meshing around them. On wasm32 those fragment the heap and grow the
/// memory in small steps, which cost most of the time the second pass saves.
#[derive(Default)]
pub(super) struct ShapeArena {
    blocks: Vec<Vec<u32>>,
    /// The block small shapes are being added to.
    open: Option<usize>,
    /// Capacity of a shared block.
    block_words: usize,
}

impl ShapeArena {
    /// An arena whose shared blocks are never larger than `budget` bytes.
    fn new(budget: u64) -> Self {
        Self { block_words: (budget / 4).min(BLOCK_WORDS as u64) as usize, ..Self::default() }
    }

    fn push(&mut self, positions: &[f32], normals: &[f32], indices: &[u32]) -> RetainedMesh {
        let words = positions.len() + normals.len() + indices.len();
        // A large shape gets a block of its own size, so the unused end of a
        // shared block stays under an eighth of it.
        let block = if words > self.block_words / 8 {
            self.blocks.push(Vec::with_capacity(words));
            self.blocks.len() - 1
        } else {
            match self.open {
                Some(open) if self.blocks[open].len() + words <= self.block_words => open,
                _ => {
                    self.blocks.push(Vec::with_capacity(self.block_words));
                    *self.open.insert(self.blocks.len() - 1)
                }
            }
        };
        let data = &mut self.blocks[block];
        let mut add = |part: &[u32]| {
            let start = data.len();
            data.extend_from_slice(part);
            start..data.len()
        };
        RetainedMesh {
            block,
            positions: add(bytemuck::cast_slice(positions)),
            normals: add(bytemuck::cast_slice(normals)),
            indices: add(indices),
        }
    }

    /// Positions, normals and indices of `mesh`.
    pub(super) fn parts(&self, mesh: &RetainedMesh) -> (&[f32], &[f32], &[u32]) {
        mesh.parts_in(&self.blocks[mesh.block])
    }

    /// Free the vertex data no shape in `live` uses. A block that is at least
    /// half in use stays as it is. The shapes of any other block move to a new
    /// one, and the old block is freed before the next is read, so this never
    /// holds more than about one block extra.
    fn compact<'a>(self, live: impl Iterator<Item = &'a mut RetainedMesh>) -> Self {
        let mut by_block: Vec<Vec<&mut RetainedMesh>> = Vec::new();
        by_block.resize_with(self.blocks.len(), Vec::new);
        for mesh in live {
            by_block[mesh.block].push(mesh);
        }
        let mut out = Self { block_words: self.block_words, ..Self::default() };
        for (data, meshes) in self.blocks.into_iter().zip(by_block) {
            let used: usize = meshes.iter().map(|m| m.words()).sum();
            if used >= data.len().div_ceil(2) {
                for mesh in meshes {
                    mesh.block = out.blocks.len();
                }
                out.blocks.push(data);
            } else {
                for mesh in meshes {
                    let (positions, normals, indices) = mesh.parts_in(&data);
                    *mesh = out.push(positions, normals, indices);
                }
            }
        }
        out
    }
}

/// Pass 1's shapes by content key, kept while they fit a budget. The key
/// hashes the exact Y-up geometry and colour, and pass 2 already treats it as
/// a mesh's identity, so meshes sharing a key share one kept shape.
pub(super) struct Retention {
    pub(super) kept: Option<FxHashMap<u128, RetainedMesh>>,
    arena: ShapeArena,
    pub(super) bytes: u64,
    budget: u64,
}

impl Retention {
    pub(super) fn new(budget: u64) -> Self {
        Self {
            kept: (budget > 0).then(FxHashMap::default),
            arena: ShapeArena::new(budget),
            bytes: 0,
            budget,
        }
    }

    /// Keep the shape of a planned mesh unless its key is already kept. Each
    /// shape is charged its vertex data plus three map entries for the table;
    /// the first shape that would pass the budget drops everything instead of
    /// being copied. A resize of the table and the unused end of a block (under
    /// an eighth of it, but for the last) hold more than that.
    pub(super) fn keep_parts(
        &mut self,
        key: u128,
        positions: &[f32],
        normals: &[f32],
        indices: &[u32],
    ) {
        let Some(kept) = &mut self.kept else { return };
        let words = positions.len() as u64 + normals.len() as u64 + indices.len() as u64;
        let cost = 4 * words + 3 * std::mem::size_of::<(u128, RetainedMesh)>() as u64;
        let known = kept.contains_key(&key);
        if memory_is_tight() || (!known && self.bytes.saturating_add(cost) > self.budget) {
            self.kept = None;
            self.arena = ShapeArena::default();
            return;
        }
        if !known {
            self.bytes += cost;
            kept.insert(key, self.arena.push(positions, normals, indices));
        }
    }

    #[cfg(test)]
    pub(super) fn keep(&mut self, key: u128, y: &crate::frame::YUpScratch) {
        self.keep_parts(key, &y.positions, &y.normals, &y.indices);
    }

    /// The shapes writing meshes use; the rest are freed before pass 2 allocates
    /// the output. `None` when nothing was kept, a writing mesh has no shape, or
    /// building the JSON left memory tight, so pass 2 meshes again.
    pub(super) fn finish(
        self,
        metas: &[StreamedMeshMeta],
    ) -> Option<(FxHashMap<u128, RetainedMesh>, ShapeArena)> {
        if memory_is_tight() {
            return None;
        }
        let mut kept = self.kept?;
        let mut written = FxHashMap::default();
        for meta in metas.iter().filter(|m| m.write.is_some()) {
            if let Entry::Vacant(slot) = written.entry(meta.key) {
                slot.insert(kept.remove(&meta.key)?);
            }
        }
        drop(kept);
        let arena = self.arena.compact(written.values_mut());
        Some((written, arena))
    }
}

/// wasm32 can address 4 GiB and never gives memory back. Past half of that the
/// kept shapes are dropped, so their space serves the meshing and the output
/// and a model that fits with two passes still fits.
#[cfg(target_arch = "wasm32")]
fn memory_is_tight() -> bool {
    const PAGES_2_GIB: usize = 1 << 15;
    core::arch::wasm32::memory_size(0) >= PAGES_2_GIB
}

#[cfg(not(target_arch = "wasm32"))]
fn memory_is_tight() -> bool {
    false
}

#[cfg(test)]
#[path = "retention_tests.rs"]
mod tests;
