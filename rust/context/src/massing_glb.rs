// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Bounded glTF 2.0 binary (.glb) encoder for extruded building massing meshes.

use super::MassingMesh;
use serde_json::{json, Value};

const MAX_FEATURES: usize = 50_000;
const MAX_GLB_BYTES: usize = 32 * 1024 * 1024;

/// Encode extruded massing meshes into a standards-compliant glTF 2.0 binary (.glb).
/// Meshes stay Z-up; one parent node turns the scene to glTF's Y-up.
pub fn encode_massing_glb(meshes: &[MassingMesh], asset_extras: Value) -> Result<Vec<u8>, String> {
    if meshes.is_empty() || meshes.len() > MAX_FEATURES {
        return Err("massing GLB requires 1..50000 meshes".into());
    }
    let mut bin = Vec::<u8>::new();
    let mut buffer_views = Vec::<Value>::new();
    let mut accessors = Vec::<Value>::new();
    let mut gltf_meshes = Vec::<Value>::new();
    let mut nodes = Vec::<Value>::new();

    for (idx, mesh) in meshes.iter().enumerate() {
        if mesh.positions.is_empty() || mesh.indices.is_empty() || mesh.positions.len() != mesh.normals.len() {
            return Err("massing mesh has empty or mismatched vertex arrays".into());
        }
        let vcount = mesh.positions.len() / 3;
        if !mesh.positions.len().is_multiple_of(3) || !mesh.indices.len().is_multiple_of(3)
            || mesh.indices.iter().any(|&i| i as usize >= vcount)
        {
            return Err("massing mesh is misaligned or has an index out of range".into());
        }
        let pos_offset = bin.len();
        let mut min = [f32::INFINITY; 3];
        let mut max = [f32::NEG_INFINITY; 3];
        for chunk in mesh.positions.chunks_exact(3) {
            for a in 0..3 {
                min[a] = min[a].min(chunk[a]);
                max[a] = max[a].max(chunk[a]);
            }
            for &v in chunk {
                bin.extend_from_slice(&v.to_le_bytes());
            }
        }
        let pos_len = bin.len() - pos_offset;
        let norm_offset = bin.len();
        for &v in &mesh.normals {
            bin.extend_from_slice(&v.to_le_bytes());
        }
        let norm_len = bin.len() - norm_offset;
        let idx_offset = bin.len();
        for &i in &mesh.indices {
            bin.extend_from_slice(&i.to_le_bytes());
        }
        let idx_len = bin.len() - idx_offset;
        if bin.len() > MAX_GLB_BYTES {
            return Err("massing GLB binary buffer cap exceeded".into());
        }

        let bv_base = buffer_views.len();
        buffer_views.push(json!({"buffer":0,"byteOffset":pos_offset,"byteLength":pos_len,"target":34962}));
        buffer_views.push(json!({"buffer":0,"byteOffset":norm_offset,"byteLength":norm_len,"target":34962}));
        buffer_views.push(json!({"buffer":0,"byteOffset":idx_offset,"byteLength":idx_len,"target":34963}));

        let acc_base = accessors.len();
        accessors.push(json!({"bufferView":bv_base,"componentType":5126,"count":vcount,"type":"VEC3","min":min,"max":max}));
        accessors.push(json!({"bufferView":bv_base+1,"componentType":5126,"count":vcount,"type":"VEC3"}));
        accessors.push(json!({"bufferView":bv_base+2,"componentType":5125,"count":mesh.indices.len(),"type":"SCALAR"}));

        gltf_meshes.push(json!({"name":mesh.id,"primitives":[{"attributes":{"POSITION":acc_base,"NORMAL":acc_base+1},"indices":acc_base+2}]}));
        nodes.push(json!({
            "name": mesh.id,
            "mesh": idx,
            "translation": mesh.origin,
            "extras": {
                "source_id": mesh.id,
                "estimated": mesh.estimated,
                "height_provenance": mesh.height_provenance,
                "height_m": mesh.height_m,
                "min_height_m": mesh.min_height_m,
            }
        }));
    }

    let root = nodes.len();
    nodes.push(json!({
        "name": "massing",
        // Column-major (x, y, z) -> (x, z, -y).
        "matrix": [1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1],
        "children": (0..root).collect::<Vec<_>>(),
    }));

    while !bin.len().is_multiple_of(4) {
        bin.push(0);
    }
    let gltf = json!({
        "asset": { "version": "2.0", "generator": "ifc-lite-context", "extras": asset_extras },
        "scene": 0,
        "scenes": [{ "nodes": [root] }],
        "nodes": nodes,
        "meshes": gltf_meshes,
        "buffers": [{ "byteLength": bin.len() }],
        "bufferViews": buffer_views,
        "accessors": accessors,
    });
    let mut json_bytes = serde_json::to_vec(&gltf).map_err(|e| e.to_string())?;
    while !json_bytes.len().is_multiple_of(4) {
        json_bytes.push(b' ');
    }
    let total = 12usize
        .checked_add(8 + json_bytes.len() + 8 + bin.len())
        .ok_or("GLB size overflow")?;
    if total > MAX_GLB_BYTES {
        return Err("massing GLB total size cap exceeded".into());
    }

    let mut out = Vec::with_capacity(total);
    out.extend_from_slice(b"glTF");
    out.extend_from_slice(&2u32.to_le_bytes());
    out.extend_from_slice(&(total as u32).to_le_bytes());
    out.extend_from_slice(&(json_bytes.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x4e4f534au32.to_le_bytes()); // JSON
    out.extend_from_slice(&json_bytes);
    out.extend_from_slice(&(bin.len() as u32).to_le_bytes());
    out.extend_from_slice(&0x004e4942u32.to_le_bytes()); // BIN
    out.extend_from_slice(&bin);
    Ok(out)
}
