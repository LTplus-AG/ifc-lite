// SPDX-License-Identifier: MPL-2.0
//! Bounded-memory single-GLB export types, size projection, and public entry points.
//!
//! Planning ([`super::bounded_plan`]) constructs a [`BoundedGlbPlan`] validated here for
//! empty-model and 4 GiB limits before [`super::bounded_write::write_bounded_glb`]
//! allocates and populates the GLB container.

use std::sync::Arc;

use rustc_hash::FxHashMap;

use crate::error::ExportError;
use ifc_lite_core::EntityIndex;
use ifc_lite_processing::{build_entity_index_parallel, ProcessingRequest};

use super::bounded_plan::plan_bounded_glb;
use super::bounded_write::write_bounded_glb;
use super::options::{GltfOptions, GltfStats};
use super::refuse_empty;

/// Per-mesh record from the metadata streaming pass: everything the glTF JSON
/// needs, WITHOUT the vertex bytes.
pub(super) struct StreamedMeshMeta {
    pub(super) express_id: u32,
    pub(super) ifc_type: Arc<str>,
    pub(super) global_id: Option<String>,
    pub(super) color: [f32; 4],
    /// Y-up per-element origin (`world = origin + position`).
    pub(super) origin: [f64; 3],
    pub(super) nverts: u32,
    pub(super) nidx: u32,
    pub(super) local_min: [f32; 3],
    pub(super) local_max: [f32; 3],
    pub(super) key: u128,
    pub(super) write: Option<StreamedWrite>,
}

/// Byte destinations (offsets WITHIN each run) + bake parameters for one emitted mesh.
pub(super) struct StreamedWrite {
    pub(super) pos_off: u64,
    pub(super) norm_off: u64,
    pub(super) idx_off: u64,
    pub(super) vertex_offset: [f64; 3],
    pub(super) quant: Option<([f64; 3], [f64; 3], bool)>,
}

/// Input-size threshold (bytes) above which `try_export_glb_with_stats` uses the
/// bounded streaming assembler instead of the in-memory instanced one.
pub(super) fn glb_stream_threshold_bytes() -> usize {
    const DEFAULT_MB: usize = 64;
    let mb = std::env::var("IFC_LITE_GLB_STREAM_THRESHOLD_MB")
        .ok()
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(DEFAULT_MB);
    if mb == 0 {
        return usize::MAX;
    }
    mb.saturating_mul(1024 * 1024)
}

/// GLB container size in bytes (12B file header + 4-aligned JSON chunk + 4-aligned BIN chunk).
/// Computed in u64 so an oversize model never truncates on wasm32 (#1516).
pub(super) fn glb_container_size(json_len: u64, bin_total: u64) -> u64 {
    let json_pad = (4 - (json_len % 4)) % 4;
    let bin_pad = (4 - (bin_total % 4)) % 4;
    12 + 8 + (json_len + json_pad) + 8 + (bin_total + bin_pad)
}

/// Projected size of the single-GLB export for a model, computed from pass 1 only (#1516).
#[derive(Debug, Clone, Copy)]
pub struct GlbSizeProjection {
    pub total_bytes: u64,
    pub bin_bytes: u64,
    pub fits_single_glb: bool,
    pub stats: GltfStats,
}

/// Bounded-memory single-**GLB** export: two passes over the deterministic mesh stream
/// (`retain_emitted_meshes: false`, peak input = one batch), or one pass when distinct
/// shapes fit [`GltfOptions::single_pass_budget_bytes`].
pub fn try_export_glb_streaming_bounded(
    content: &[u8],
    opts: &GltfOptions,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    try_export_glb_streaming_bounded_impl(content, opts, None)
}

/// Like [`try_export_glb_streaming_bounded`] but reuses a pre-built entity index (#1516).
pub fn try_export_glb_streaming_bounded_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    try_export_glb_streaming_bounded_impl(content, opts, Some(index))
}

fn try_export_glb_streaming_bounded_impl(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    opts.refuse_textures("bounded GLB")?;
    let index = index.or_else(|| Some(Arc::new(build_entity_index_parallel(content))));
    let plan = plan_bounded_glb(content, opts, index.clone(), opts.single_pass_budget_bytes);
    refuse_empty(&plan.stats)?;
    if plan.bin_total > u32::MAX as u64 || plan.total > u32::MAX as u64 {
        return Err(ExportError::TooLarge { bytes: plan.total });
    }
    Ok(write_bounded_glb(content, opts, index, plan))
}

/// Project the single-GLB size for `content` from pass 1 only (#1516).
pub fn project_glb_size(content: &[u8], opts: &GltfOptions) -> GlbSizeProjection {
    project_glb_size_impl(content, opts, None)
}

/// Shared-index [`project_glb_size`].
pub fn project_glb_size_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
) -> GlbSizeProjection {
    project_glb_size_impl(content, opts, Some(index))
}

fn project_glb_size_impl(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
) -> GlbSizeProjection {
    let index = index.or_else(|| Some(Arc::new(build_entity_index_parallel(content))));
    let plan = plan_bounded_glb(content, opts, index, 0);
    GlbSizeProjection {
        total_bytes: plan.total,
        bin_bytes: plan.bin_total,
        fits_single_glb: plan.bin_total <= u32::MAX as u64 && plan.total <= u32::MAX as u64,
        stats: plan.stats,
    }
}

/// Checked plan produced by pass 1 ([`plan_bounded_glb`]) and consumed by pass 2
/// ([`write_bounded_glb`]) after validating size and emptiness.
pub(super) struct BoundedGlbPlan {
    pub(super) metas: Vec<StreamedMeshMeta>,
    pub(super) json: Vec<u8>,
    pub(super) pos_len: u64,
    pub(super) norm_len: u64,
    pub(super) bin_total: u64,
    pub(super) total: u64,
    pub(super) stats: GltfStats,
    pub(super) retained: Option<FxHashMap<u128, RetainedMesh>>,
}

/// One distinct shape as pass 1 computed it, Y-up and before baking.
pub(super) struct RetainedMesh {
    pub(super) positions: Vec<f32>,
    pub(super) normals: Vec<f32>,
    pub(super) indices: Vec<u32>,
}

/// Pass 1's shapes by content key, kept while they fit a budget.
pub(super) struct Retention {
    pub(super) kept: Option<FxHashMap<u128, RetainedMesh>>,
    pub(super) bytes: u64,
    budget: u64,
}

impl Retention {
    pub(super) fn new(budget: u64) -> Self {
        Self { kept: (budget > 0).then(FxHashMap::default), bytes: 0, budget }
    }

    pub(super) fn keep(&mut self, key: u128, y: &crate::frame::YUpScratch) {
        let Some(kept) = &mut self.kept else { return };
        if kept.contains_key(&key) {
            return;
        }
        let (positions, normals, indices) = (&y.positions, &y.normals, &y.indices);
        let cost = 4 * (positions.len() + normals.len() + indices.len()) as u64
            + 3 * std::mem::size_of::<(u128, RetainedMesh)>() as u64;
        if self.bytes + cost > self.budget {
            self.kept = None;
            return;
        }
        self.bytes += cost;
        kept.insert(
            key,
            RetainedMesh {
                positions: positions.to_vec(),
                normals: normals.to_vec(),
                indices: indices.to_vec(),
            },
        );
    }

    pub(super) fn finish(self, metas: &[StreamedMeshMeta]) -> Option<FxHashMap<u128, RetainedMesh>> {
        let mut kept = self.kept?;
        let mut written = FxHashMap::default();
        for meta in metas.iter().filter(|m| m.write.is_some()) {
            if let std::collections::hash_map::Entry::Vacant(slot) = written.entry(meta.key) {
                slot.insert(kept.remove(&meta.key)?);
            }
        }
        Some(written)
    }
}

/// Streamed processing request shared by the multi-buffer and bounded GLB paths.
pub(super) fn streamed_request(
    opts: &GltfOptions,
    index: &Option<Arc<EntityIndex>>,
) -> ProcessingRequest {
    let request = ProcessingRequest::default()
        .quality(opts.tessellation_quality)
        .layer_slicing(opts.layer_slicing)
        .retain_meshes(false);
    match index {
        Some(index) => request.index(index.clone()),
        None => request,
    }
}
