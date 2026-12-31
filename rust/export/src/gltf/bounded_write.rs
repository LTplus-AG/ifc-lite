// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Bounded single-GLB write plan structures, shape retention cache, and pass-2 container writer.

use std::sync::Arc;

use rustc_hash::FxHashMap;

use ifc_lite_core::EntityIndex;
use ifc_lite_processing::{process, OnBatch};

use super::build::geometry_ok;
use super::material::geom_color_key;
use super::options::{GltfOptions, GltfStats, VisibilityFilter};
use super::streaming::streamed_request;

/// Per-mesh record from the metadata streaming pass: everything the glTF JSON
/// needs, WITHOUT the vertex bytes (those are re-streamed and written directly
/// into the output on the second pass).
pub(super) struct StreamedMeshMeta {
    pub(super) express_id: u32,
    /// Interned per export (Arc<str>): IFC type names come from a tiny fixed set, so the
    /// bounded plan holds one shared allocation per distinct type instead of one String
    /// clone per mesh — the path that exists to bound memory keeps its metadata small.
    pub(super) ifc_type: Arc<str>,
    pub(super) global_id: Option<String>,
    pub(super) color: [f32; 4],
    /// Y-up per-element origin (world = origin + position).
    pub(super) origin: [f64; 3],
    pub(super) nverts: u32,
    pub(super) nidx: u32,
    /// Local (pre-bake) f32 position bbox. Because `x as f32` is monotonic, the
    /// baked accessor min/max equal `(local as f64 + vertex_offset) as f32`
    /// exactly — no second pass needed to fill the JSON.
    pub(super) local_min: [f32; 3],
    pub(super) local_max: [f32; 3],
    /// Content-dedup key (local geometry + colour), same as the in-memory flat path.
    pub(super) key: u128,
    /// `Some(write)` when this occurrence emits geometry bytes on pass 2;
    /// `None` when it shares a previously emitted mesh (content-hash dedup).
    pub(super) write: Option<StreamedWrite>,
}

/// Byte destinations (offsets WITHIN each run) + bake parameters for one emitted mesh.
pub(super) struct StreamedWrite {
    pub(super) pos_off: u64,
    pub(super) norm_off: u64,
    pub(super) idx_off: u64,
    /// f32 path: added to each position (f64) before the f32 downcast:
    /// `origin - scene_center` for singletons, zero for shared meshes.
    pub(super) vertex_offset: [f64; 3],
    /// Quantized path: `(center, half, small_indices)` for the SHORT encoding
    /// (the node carries the dequant); `vertex_offset` is unused when set.
    pub(super) quant: Option<([f64; 3], [f64; 3], bool)>,
}

/// Everything pass 2 ([`write_bounded_glb`]) needs from pass 1: the finished glTF
/// JSON, the per-mesh write plan (`metas`, each carrying its byte offsets), the
/// three run lengths, and the projected sizes — WITHOUT the vertex bytes (those
/// re-stream on pass 2). Holding this between passes is what lets the caller
/// fail fast on an empty, oversize or non-finite model before any output is allocated.
pub(super) struct BoundedGlbPlan {
    pub(super) metas: Vec<StreamedMeshMeta>,
    pub(super) json: Vec<u8>,
    /// Positions / normals run lengths; the index run is `bin_total - pos - norm`
    /// (its base offset is `pos_len + norm_len`, so `idx_len` need not be carried).
    pub(super) pos_len: u64,
    pub(super) norm_len: u64,
    /// BIN payload size (pos + norm + idx), exact (u64).
    pub(super) bin_total: u64,
    /// Projected GLB container size (headers + padded JSON + padded BIN). u64 so
    /// an oversize model does not truncate on wasm32 (32-bit `usize`).
    pub(super) total: u64,
    pub(super) stats: GltfStats,
    /// The part of the document that is not finite (see `schema::non_finite_part`),
    /// which the caller refuses after pass 1 (#14048).
    pub(super) non_finite: Option<&'static str>,
    /// Pass 1's shapes by content key, when they fit the single-pass budget.
    /// `None` means pass 2 meshes the model again.
    pub(super) retained: Option<FxHashMap<u128, RetainedMesh>>,
}

/// One distinct shape as pass 1 computed it, Y-up and before baking.
pub(super) struct RetainedMesh {
    pub(super) positions: Vec<f32>,
    pub(super) normals: Vec<f32>,
    pub(super) indices: Vec<u32>,
}

/// Pass 1's shapes by content key, kept while they fit a budget. The key
/// hashes the exact Y-up geometry and colour, and pass 2 already treats it as
/// a mesh's identity, so meshes sharing a key share one kept shape.
pub(super) struct Retention {
    pub(super) kept: Option<FxHashMap<u128, RetainedMesh>>,
    pub(super) bytes: u64,
    pub(super) budget: u64,
}

impl Retention {
    pub(super) fn new(budget: u64) -> Self {
        Self { kept: (budget > 0).then(FxHashMap::default), bytes: 0, budget }
    }

    /// Keep the shape of a planned mesh unless its key is already kept. Each
    /// shape is charged its vertex data plus three map entries for the table;
    /// the first shape that would pass the budget drops everything instead of
    /// being copied. A resize of the table, and the move in `finish`, briefly
    /// hold more than that.
    pub(super) fn keep_parts(
        &mut self,
        key: u128,
        positions: &[f32],
        normals: &[f32],
        indices: &[u32],
    ) {
        let Some(kept) = &mut self.kept else { return };
        if kept.contains_key(&key) {
            return;
        }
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

    #[cfg(test)]
    pub(super) fn keep(&mut self, key: u128, y: &crate::frame::YUpScratch) {
        self.keep_parts(key, &y.positions, &y.normals, &y.indices);
    }

    /// The shapes writing meshes use, moved out so the rest are freed before
    /// pass 2 allocates the output. `None` when nothing was kept or a writing
    /// mesh has no shape, so pass 2 meshes again.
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

/// Preallocate the exact GLB container (`header + padded JSON + zeroed BIN`) and
/// return `(container, bin_base)`.
fn preallocate_glb_container(json: &[u8], bin_total: u64, total: usize) -> (Vec<u8>, usize) {
    let json_pad = (4 - (json.len() % 4)) % 4;
    let bin_pad = ((4 - (bin_total % 4)) % 4) as usize;
    let padded_json = json.len() + json_pad;
    let padded_bin = bin_total as usize + bin_pad;
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(padded_json as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(json);
    out.extend(std::iter::repeat_n(0x20, json_pad));
    out.extend_from_slice(&(padded_bin as u32).to_le_bytes());
    out.extend_from_slice(b"BIN\0");
    let bin_base = out.len();
    // Zero-fill the BIN region (+ its padding); pass 2 overwrites every emitted byte.
    out.resize(total, 0);
    (out, bin_base)
}

/// Bake all emitted shapes directly from the pass-1 retention map without a second
/// meshing pass.
fn write_retained_shapes(
    out: &mut [u8],
    bases: [usize; 3],
    metas: &[StreamedMeshMeta],
    shapes: &FxHashMap<u128, RetainedMesh>,
) {
    let mut ticks = 0u32;
    for meta in metas {
        ifc_lite_geometry::progress::tick_strided(&mut ticks, 0x3FF);
        if let Some(w) = &meta.write {
            let mesh = &shapes[&meta.key];
            assert!(
                meta.nverts as usize * 3 == mesh.positions.len()
                    && meta.nidx as usize == mesh.indices.len(),
                "GLB single pass: kept shape for #{} does not match its plan",
                meta.express_id,
            );
            bake_mesh(out, bases, w, &mesh.positions, &mesh.normals, &mesh.indices);
        }
    }
}

/// Pass 2 of the bounded assembler: preallocate the exact GLB container from
/// `plan`, write the header + JSON, then re-stream the (deterministic) meshes and
/// bake their bytes straight into the BIN region at the precomputed offsets.
/// Callers MUST have already validated `plan.total`/`plan.bin_total` fit the glTF
/// 4 GiB limits (panic or typed error) — this assumes they do.
pub(super) fn write_bounded_glb(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    plan: BoundedGlbPlan,
) -> (Vec<u8>, GltfStats) {
    // Re-stream with the same (optionally shared) index so pass 2 never re-scans
    // for its entity index either (#1516).
    let stream_request = || streamed_request(opts, &index);
    let BoundedGlbPlan { metas, json, pos_len, norm_len, bin_total, total, stats, retained, .. } = plan;

    // Safe to narrow to usize here: the caller validated `total`/`bin_total` fit
    // the 4 GiB glTF limit, so every value below is < u32::MAX on any target.
    let (mut out, bin_base) = preallocate_glb_container(&json, bin_total, total as usize);
    let bases = [
        bin_base,
        bin_base + pos_len as usize,
        bin_base + (pos_len + norm_len) as usize,
    ];

    // Pass 1 kept every shape: write them from memory and skip meshing the
    // model a second time.
    if let Some(shapes) = retained {
        write_retained_shapes(&mut out, bases, &metas, &shapes);
        return (out, stats);
    }

    let filter = VisibilityFilter::new(opts);
    let mut yscratch = crate::frame::YUpScratch::new();
    let mut cursor = 0usize;
    process(
        content,
        &stream_request(),
        &mut OnBatch::new(|batch, _, _| {
            for m in batch {
                if !filter.visible(m) || !geometry_ok(&m.positions, &m.normals, &m.indices) {
                    continue;
                }
                crate::frame::to_yup_verts_into(&mut yscratch, &m.positions, &m.normals, m.origin);
                let y = &yscratch;
                let meta = metas.get(cursor).unwrap_or_else(|| {
                    panic!("GLB streaming pass 2 saw more meshes than pass 1 ({cursor}); the mesh stream is not deterministic")
                });
                assert!(
                    meta.express_id == m.express_id
                        && meta.nverts as usize * 3 == y.positions.len()
                        && meta.nidx as usize == m.indices.len()
                        // Content-exact: an element can emit multiple submeshes
                        // with identical counts, so id+counts alone could let a
                        // reordered stream write into the wrong offsets.
                        && meta.key == geom_color_key(&y.positions, &y.normals, &m.indices, m.color),
                    "GLB streaming pass 2 diverged from pass 1 at mesh {cursor} \
                     (expected #{} {}v/{}i, got #{} {}v/{}i); the mesh stream is not deterministic",
                    meta.express_id, meta.nverts, meta.nidx,
                    m.express_id, y.positions.len() / 3, m.indices.len(),
                );
                if let Some(w) = &meta.write {
                    bake_mesh(&mut out, bases, w, &y.positions, &y.normals, &m.indices);
                }
                cursor += 1;
            }
        }),
    );
    assert!(
        cursor == metas.len(),
        "GLB streaming pass 2 saw {cursor} meshes, pass 1 saw {}; the mesh stream is not deterministic",
        metas.len(),
    );

    (out, stats)
}

/// Bake one emitted mesh's Y-up geometry into the BIN region of `out` at the
/// offsets pass 1 planned for it. Both pass-2 sources go through here, so a mesh
/// written from memory and a mesh meshed again produce the same bytes.
fn bake_mesh(
    out: &mut [u8],
    [pos_base, norm_base, idx_base]: [usize; 3],
    w: &StreamedWrite,
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
) {
    let po = pos_base + w.pos_off as usize;
    let no = norm_base + w.norm_off as usize;
    let io = idx_base + w.idx_off as usize;
    if let Some((center, half, small)) = &w.quant {
        // SHORT-normalized encoding, identical to push_mesh_quantized;
        // the 2-byte stride pads and the index-run 4-alignment pads
        // are already zero from the container prefill.
        let nverts = positions.len() / 3;
        let pos_dst = &mut out[po..po + nverts * 8];
        for (dst, p) in pos_dst.chunks_exact_mut(8).zip(positions.chunks_exact(3)) {
            let q = [
                (((p[0] as f64 - center[0]) / half[0]).clamp(-1.0, 1.0) * 32767.0).round() as i16,
                (((p[1] as f64 - center[1]) / half[1]).clamp(-1.0, 1.0) * 32767.0).round() as i16,
                (((p[2] as f64 - center[2]) / half[2]).clamp(-1.0, 1.0) * 32767.0).round() as i16,
                0i16,
            ];
            dst.copy_from_slice(bytemuck::cast_slice::<i16, u8>(&q));
        }
        let norm_dst = &mut out[no..no + nverts * 8];
        for (dst, nrm) in norm_dst.chunks_exact_mut(8).zip(normals.chunks_exact(3)) {
            let mut v = [
                nrm[0] as f64 * half[0],
                nrm[1] as f64 * half[1],
                nrm[2] as f64 * half[2],
            ];
            let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
            if len > 0.0 {
                v = [v[0] / len, v[1] / len, v[2] / len];
            }
            let q = [
                (v[0].clamp(-1.0, 1.0) * 32767.0).round() as i16,
                (v[1].clamp(-1.0, 1.0) * 32767.0).round() as i16,
                (v[2].clamp(-1.0, 1.0) * 32767.0).round() as i16,
                0i16,
            ];
            dst.copy_from_slice(bytemuck::cast_slice::<i16, u8>(&q));
        }
        if *small {
            let idx_dst = &mut out[io..io + indices.len() * 2];
            for (dst, &i) in idx_dst.chunks_exact_mut(2).zip(indices) {
                dst.copy_from_slice(&(i as u16).to_le_bytes());
            }
        } else {
            let idx_bytes = bytemuck::cast_slice::<u32, u8>(indices);
            out[io..io + idx_bytes.len()].copy_from_slice(idx_bytes);
        }
    } else {
        let pos_dst = &mut out[po..po + positions.len() * 4];
        if w.vertex_offset.map(f64::to_bits) == [0u64; 3] {
            // Exact IEEE-754 identity with `(pv as f64 + 0.0) as f32` including `-0.0 -> +0.0`.
            for (dst, &pv) in pos_dst.chunks_exact_mut(4).zip(positions) {
                dst.copy_from_slice(&(pv + 0.0f32).to_le_bytes());
            }
        } else {
            let [ox, oy, oz] = w.vertex_offset;
            for (dst, p) in pos_dst.chunks_exact_mut(12).zip(positions.chunks_exact(3)) {
                let b = [
                    (p[0] as f64 + ox) as f32,
                    (p[1] as f64 + oy) as f32,
                    (p[2] as f64 + oz) as f32,
                ];
                dst.copy_from_slice(bytemuck::cast_slice::<f32, u8>(&b));
            }
        }
        let norm_bytes = bytemuck::cast_slice::<f32, u8>(normals);
        out[no..no + norm_bytes.len()].copy_from_slice(norm_bytes);
        let idx_bytes = bytemuck::cast_slice::<u32, u8>(indices);
        out[io..io + idx_bytes.len()].copy_from_slice(idx_bytes);
    }
}
