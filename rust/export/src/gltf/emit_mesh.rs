// SPDX-License-Identifier: MPL-2.0
//! Mesh accessor assembly (`push_mesh`, `push_mesh_quantized`) and GLB container packing.

use rustc_hash::FxHashMap;

use crate::material_key::MaterialKey;

use super::bounded::StreamedMeshMeta;
use super::build::MeshView;
use super::chunker::Chunker;
use super::material::make_material;
use super::options::GltfStats;
use super::schema::{Accessor, Attributes, Material, Mesh, Primitive};

/// Per-mesh local bbox center + half-extent (degenerate axes guarded to 1.0) from bounds.
pub(super) fn meta_quant_frame(meta: &StreamedMeshMeta) -> ([f64; 3], [f64; 3]) {
    let mut c = [0.0f64; 3];
    let mut h = [1.0f64; 3];
    for k in 0..3 {
        let (lo, hi) = (meta.local_min[k] as f64, meta.local_max[k] as f64);
        c[k] = (lo + hi) * 0.5;
        let hh = (hi - lo) * 0.5;
        if hh > 0.0 {
            h[k] = hh;
        }
    }
    (c, h)
}

/// Push the three accessors (pos/norm/idx) for a bounded-plan mesh at precomputed offsets.
#[allow(clippy::too_many_arguments)]
pub(super) fn push_planned_accessors(
    accessors: &mut Vec<Accessor>,
    meta: &StreamedMeshMeta,
    quantize: bool,
    q_center: [f64; 3],
    q_half: [f64; 3],
    vertex_offset: [f64; 3],
    (pos_len, norm_len, idx_len): (u64, u64, u64),
) -> (u32, u32, u32) {
    let pos_acc = accessors.len() as u32;
    let (pos_min, pos_max, comp, norm_flag, idx_comp) = if quantize {
        let q1 = |v: f32, k: usize| -> f32 {
            let n = ((v as f64 - q_center[k]) / q_half[k]).clamp(-1.0, 1.0);
            ((n * 32767.0).round() as i16) as f32
        };
        let qv = |v: [f32; 3]| [q1(v[0], 0), q1(v[1], 1), q1(v[2], 2)];
        let small = meta.nverts <= u16::MAX as u32 + 1;
        (qv(meta.local_min), qv(meta.local_max), 5122, Some(true), if small { 5123 } else { 5125 })
    } else {
        let bake = |local: [f32; 3]| -> [f32; 3] {
            [
                (local[0] as f64 + vertex_offset[0]) as f32,
                (local[1] as f64 + vertex_offset[1]) as f32,
                (local[2] as f64 + vertex_offset[2]) as f32,
            ]
        };
        (bake(meta.local_min), bake(meta.local_max), 5126, None, 5125)
    };
    accessors.push(Accessor {
        buffer_view: 0,
        byte_offset: pos_len as u32,
        component_type: comp,
        count: meta.nverts,
        ty: "VEC3",
        normalized: norm_flag,
        min: Some(pos_min),
        max: Some(pos_max),
    });
    let norm_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: 1,
        byte_offset: norm_len as u32,
        component_type: comp,
        count: meta.nverts,
        ty: "VEC3",
        normalized: norm_flag,
        min: None,
        max: None,
    });
    let idx_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: 2,
        byte_offset: idx_len as u32,
        component_type: idx_comp,
        count: meta.nidx,
        ty: "SCALAR",
        normalized: None,
        min: None,
        max: None,
    });
    (pos_acc, norm_acc, idx_acc)
}

/// Emit one f32 mesh's geometry, accessors, deduped material, and glTF `Mesh`.
#[allow(clippy::too_many_arguments)]
pub(super) fn push_mesh(
    ch: &mut Chunker,
    accessors: &mut Vec<Accessor>,
    meshes: &mut Vec<Mesh>,
    materials: &mut Vec<Material>,
    material_map: &mut FxHashMap<MaterialKey, u32>,
    mesh: &MeshView,
    vertex_offset: [f64; 3],
    lit: bool,
    emissive: bool,
    stats: &mut GltfStats,
) -> u32 {
    let nverts = (mesh.positions.len() / 3) as u32;
    let w = ch.write_mesh_f32(mesh, vertex_offset);

    let pos_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: w.bv,
        byte_offset: w.pos_off,
        component_type: 5126, // FLOAT
        count: nverts,
        ty: "VEC3",
        normalized: None,
        min: Some(w.min),
        max: Some(w.max),
    });
    let norm_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: w.bv + 1,
        byte_offset: w.norm_off,
        component_type: 5126,
        count: nverts,
        ty: "VEC3",
        normalized: None,
        min: None,
        max: None,
    });
    let idx_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: w.bv + 2,
        byte_offset: w.idx_off,
        component_type: 5125, // UNSIGNED_INT
        count: mesh.indices.len() as u32,
        ty: "SCALAR",
        normalized: None,
        min: None,
        max: None,
    });

    // A textured view gets its textured material from `attach_texture`, next.
    let material = mesh.appearance.is_none().then(|| {
        *material_map.entry(mesh.material_key()).or_insert_with(|| {
            let idx = materials.len() as u32;
            materials.push(make_material(mesh.color, mesh.material_key(), lit, emissive));
            idx
        })
    });

    let mesh_idx = meshes.len() as u32;
    meshes.push(Mesh {
        primitives: vec![Primitive {
            attributes: Attributes { position: pos_acc, normal: norm_acc, texcoord_0: None },
            indices: idx_acc,
            material,
        }],
    });
    stats.meshes += 1;
    stats.vertices += nverts as usize;
    stats.triangles += mesh.indices.len() / 3;
    mesh_idx
}

/// Emit one `KHR_mesh_quantization` mesh (normalized SHORT pos/normals, u16/u32 indices).
#[allow(clippy::too_many_arguments)]
pub(super) fn push_mesh_quantized(
    ch: &mut Chunker,
    accessors: &mut Vec<Accessor>,
    meshes: &mut Vec<Mesh>,
    materials: &mut Vec<Material>,
    material_map: &mut FxHashMap<MaterialKey, u32>,
    mesh: &MeshView,
    lit: bool,
    emissive: bool,
    stats: &mut GltfStats,
) -> (u32, [f64; 3], [f64; 3]) {
    let nverts = (mesh.positions.len() / 3) as u32;
    let w = ch.write_mesh_quantized(mesh);
    let qf = |a: [i16; 3]| [a[0] as f32, a[1] as f32, a[2] as f32];

    let pos_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: w.bv,
        byte_offset: w.pos_off,
        component_type: 5122, // SHORT
        count: nverts,
        ty: "VEC3",
        normalized: Some(true),
        min: Some(qf(w.qmin)),
        max: Some(qf(w.qmax)),
    });
    let norm_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: w.bv + 1,
        byte_offset: w.norm_off,
        component_type: 5122,
        count: nverts,
        ty: "VEC3",
        normalized: Some(true),
        min: None,
        max: None,
    });
    let idx_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: w.bv + 2,
        byte_offset: w.idx_off,
        component_type: if w.small_indices { 5123 } else { 5125 },
        count: mesh.indices.len() as u32,
        ty: "SCALAR",
        normalized: None,
        min: None,
        max: None,
    });

    let key = mesh.material_key();
    let material = *material_map.entry(key).or_insert_with(|| {
        let idx = materials.len() as u32;
        materials.push(make_material(mesh.color, mesh.material_key(), lit, emissive));
        idx
    });
    let mesh_idx = meshes.len() as u32;
    meshes.push(Mesh {
        primitives: vec![Primitive {
            attributes: Attributes { position: pos_acc, normal: norm_acc, texcoord_0: None },
            indices: idx_acc,
            material: Some(material),
        }],
    });
    stats.meshes += 1;
    stats.vertices += nverts as usize;
    stats.triangles += mesh.indices.len() / 3;
    (mesh_idx, w.center, w.half)
}

/// Pack a glTF JSON document and binary buffer runs into a little-endian GLB container.
pub(super) fn pack_glb(json_bytes: &[u8], runs: &[&[u8]]) -> Vec<u8> {
    let bin_len: usize = runs.iter().map(|run| run.len()).sum();
    let json_pad = (4 - (json_bytes.len() % 4)) % 4;
    let bin_pad = (4 - (bin_len % 4)) % 4;
    let padded_json = json_bytes.len() + json_pad;
    let padded_bin = bin_len + bin_pad;

    let total = 12 + 8 + padded_json + 8 + padded_bin;
    assert!(
        total <= u32::MAX as usize,
        "GLB total size is {total} bytes, over the glTF 32-bit container limit (4 GiB)",
    );
    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(padded_json as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(json_bytes);
    out.extend(std::iter::repeat_n(0x20, json_pad));
    out.extend_from_slice(&(padded_bin as u32).to_le_bytes());
    out.extend_from_slice(b"BIN\0");
    for run in runs {
        out.extend_from_slice(run);
    }
    out.extend(std::iter::repeat_n(0x00, bin_pad));
    out
}
