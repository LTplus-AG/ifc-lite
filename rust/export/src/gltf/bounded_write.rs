// SPDX-License-Identifier: MPL-2.0
//! Pass 2 of the bounded single-GLB exporter: container preallocation, retained or
//! deterministic re-streamed geometry baking into precomputed offsets.

use std::sync::Arc;

use rustc_hash::FxHashMap;

use ifc_lite_core::EntityIndex;
use ifc_lite_processing::{process, OnBatch};

use super::bounded::{
    streamed_request, BoundedGlbPlan, RetainedMesh, StreamedMeshMeta, StreamedWrite,
};
use super::material::geom_color_key;
use super::options::{GltfOptions, GltfStats, VisibilityFilter};

/// Preallocate the exact GLB container (header + padded JSON + zeroed BIN chunk)
/// and return `(buffer, [pos_base, norm_base, idx_base])`.
fn allocate_glb_container(
    json: &[u8],
    pos_len: u64,
    norm_len: u64,
    bin_total: u64,
    total: u64,
) -> (Vec<u8>, [usize; 3]) {
    let total = total as usize;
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
    out.resize(total, 0);
    (out, [bin_base, bin_base + pos_len as usize, bin_base + (pos_len + norm_len) as usize])
}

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

fn write_streamed_shapes(
    content: &[u8],
    opts: &GltfOptions,
    index: &Option<Arc<EntityIndex>>,
    metas: &[StreamedMeshMeta],
    out: &mut [u8],
    bases: [usize; 3],
) {
    let filter = VisibilityFilter::new(opts);
    let mut yscratch = crate::frame::YUpScratch::new();
    let mut cursor = 0usize;
    process(
        content,
        &streamed_request(opts, index),
        &mut OnBatch::new(|batch, _, _| {
            for m in batch {
                if !filter.visible(m) {
                    continue;
                }
                crate::frame::to_yup_into(
                    &mut yscratch,
                    &m.positions,
                    &m.normals,
                    &m.indices,
                    m.origin,
                );
                let y = &yscratch;
                if y.indices.is_empty()
                    || y.positions.len() < 9
                    || !y.positions.len().is_multiple_of(3)
                    || y.normals.len() != y.positions.len()
                {
                    continue;
                }
                let meta = metas.get(cursor).unwrap_or_else(|| {
                    panic!(
                        "GLB streaming pass 2 saw more meshes than pass 1 ({cursor}); \
                         the mesh stream is not deterministic"
                    )
                });
                assert!(
                    meta.express_id == m.express_id
                        && meta.nverts as usize * 3 == y.positions.len()
                        && meta.nidx as usize == y.indices.len()
                        && meta.key == geom_color_key(&y.positions, &y.normals, &y.indices, m.color),
                    "GLB streaming pass 2 diverged from pass 1 at mesh {cursor} \
                     (expected #{} {}v/{}i, got #{} {}v/{}i); the mesh stream is not deterministic",
                    meta.express_id,
                    meta.nverts,
                    meta.nidx,
                    m.express_id,
                    y.positions.len() / 3,
                    y.indices.len(),
                );
                if let Some(w) = &meta.write {
                    bake_mesh(out, bases, w, &y.positions, &y.normals, &y.indices);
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
}

/// Pass 2 of the bounded assembler: write `plan` into a preallocated GLB container.
/// Callers MUST have validated `plan.total`/`plan.bin_total` fit the 4 GiB limits.
pub(super) fn write_bounded_glb(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    plan: BoundedGlbPlan,
) -> (Vec<u8>, GltfStats) {
    let BoundedGlbPlan { metas, json, pos_len, norm_len, bin_total, total, stats, retained } = plan;
    let (mut out, bases) = allocate_glb_container(&json, pos_len, norm_len, bin_total, total);
    if let Some(shapes) = retained {
        write_retained_shapes(&mut out, bases, &metas, &shapes);
        return (out, stats);
    }
    write_streamed_shapes(content, opts, &index, &metas, &mut out, bases);
    (out, stats)
}

/// Bake one emitted mesh's Y-up geometry into the BIN region of `out` at planned offsets.
fn bake_mesh(
    out: &mut [u8],
    [pos_base, norm_base, idx_base]: [usize; 3],
    w: &StreamedWrite,
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
) {
    if let Some((center, half, small)) = &w.quant {
        let mut po = pos_base + w.pos_off as usize;
        for p in positions.chunks_exact(3) {
            for (k, &v) in p.iter().enumerate() {
                let n = ((v as f64 - center[k]) / half[k]).clamp(-1.0, 1.0);
                let q = (n * 32767.0).round() as i16;
                out[po..po + 2].copy_from_slice(&q.to_le_bytes());
                po += 2;
            }
            po += 2;
        }
        let mut no = norm_base + w.norm_off as usize;
        for nrm in normals.chunks_exact(3) {
            let mut v = [nrm[0] as f64 * half[0], nrm[1] as f64 * half[1], nrm[2] as f64 * half[2]];
            let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
            if len > 0.0 {
                v = [v[0] / len, v[1] / len, v[2] / len];
            }
            for c in v {
                let q = (c.clamp(-1.0, 1.0) * 32767.0).round() as i16;
                out[no..no + 2].copy_from_slice(&q.to_le_bytes());
                no += 2;
            }
            no += 2;
        }
        let mut io = idx_base + w.idx_off as usize;
        if *small {
            for &i in indices {
                out[io..io + 2].copy_from_slice(&(i as u16).to_le_bytes());
                io += 2;
            }
        } else {
            for &i in indices {
                out[io..io + 4].copy_from_slice(&i.to_le_bytes());
                io += 4;
            }
        }
    } else {
        let mut po = pos_base + w.pos_off as usize;
        for p in positions.chunks_exact(3) {
            for (&pv, &off) in p.iter().zip(&w.vertex_offset) {
                let baked = (pv as f64 + off) as f32;
                out[po..po + 4].copy_from_slice(&baked.to_le_bytes());
                po += 4;
            }
        }
        let mut no = norm_base + w.norm_off as usize;
        for &n in normals {
            out[no..no + 4].copy_from_slice(&n.to_le_bytes());
            no += 4;
        }
        let mut io = idx_base + w.idx_off as usize;
        for &i in indices {
            out[io..io + 4].copy_from_slice(&i.to_le_bytes());
            io += 4;
        }
    }
}
