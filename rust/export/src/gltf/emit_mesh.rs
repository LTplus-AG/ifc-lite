// SPDX-License-Identifier: MPL-2.0
//! Mesh accessor assembly (`push_mesh`, `push_mesh_quantized`) and GLB container packing.

use rustc_hash::FxHashMap;

use crate::error::ExportError;
use crate::material_key::MaterialKey;

use super::build::MeshView;
use super::chunker::Chunker;
use super::material::make_material;
use super::options::GltfStats;
use super::schema::{Accessor, Attributes, Material, Mesh, Primitive};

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
///
/// A container whose total exceeds the GLB header's 32-bit `length` is refused
/// with [`ExportError::TooLarge`] before anything is allocated. Sizes are summed
/// in `u64`, so on wasm32 a `usize` sum cannot wrap past the check.
pub(super) fn pack_glb(json_bytes: &[u8], runs: &[&[u8]]) -> Result<Vec<u8>, ExportError> {
    let bin_len: u64 = runs.iter().map(|run| run.len() as u64).sum();
    let json_len = json_bytes.len() as u64;
    let json_pad = (4 - (json_len % 4)) % 4;
    let bin_pad = (4 - (bin_len % 4)) % 4;
    let padded_json = json_len + json_pad;
    let padded_bin = bin_len + bin_pad;

    let total = 12 + 8 + padded_json + 8 + padded_bin;
    let (Ok(total32), Ok(capacity)) = (u32::try_from(total), usize::try_from(total)) else {
        return Err(ExportError::TooLarge { bytes: total });
    };
    let mut out = Vec::with_capacity(capacity);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&total32.to_le_bytes());
    // Both chunk lengths are below `total`, which fits `u32`.
    out.extend_from_slice(&(padded_json as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(json_bytes);
    out.extend(std::iter::repeat_n(0x20, json_pad as usize));
    out.extend_from_slice(&(padded_bin as u32).to_le_bytes());
    out.extend_from_slice(b"BIN\0");
    for run in runs {
        out.extend_from_slice(run);
    }
    out.extend(std::iter::repeat_n(0x00, bin_pad as usize));
    Ok(out)
}
