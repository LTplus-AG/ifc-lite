// SPDX-License-Identifier: MPL-2.0
//! glTF 2.0 JSON schema subset and shared document assembly.

use std::borrow::Cow;

use serde::Serialize;
use serde_json::{json, Value};

use super::options::GltfStats;
use super::texture::{GltfTextures, TextureInfo};

/// The document's top-level members; [`super::json_text::document`] writes them.
pub(super) struct Gltf<'a> {
    pub(super) asset: Asset,
    pub(super) scene: u32,
    pub(super) scenes: Vec<Scene>,
    pub(super) nodes: Vec<Node<'a>>,
    pub(super) meshes: Vec<Mesh>,
    pub(super) materials: Option<Vec<Material>>,
    pub(super) accessors: Vec<Accessor>,
    pub(super) buffer_views: Vec<BufferView>,
    pub(super) buffers: Vec<Buffer>,
    pub(super) extensions_used: Option<Vec<&'static str>>,
    pub(super) extensions_required: Option<Vec<&'static str>>,
    /// Opt-in texture arrays (#7955 J5); empty, and so absent, by default.
    pub(super) textures: GltfTextures,
}

#[derive(Serialize)]
pub(super) struct Asset {
    pub(super) version: &'static str,
    pub(super) generator: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) extras: Option<Value>,
}

#[derive(Serialize)]
pub(super) struct Scene {
    pub(super) nodes: Vec<u32>,
}

#[derive(Serialize)]
pub(super) struct Node<'a> {
    // The element's `GlobalId` on an element node (#9011); absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) mesh: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) children: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) translation: Option<[f64; 3]>,
    // Unit quaternion (x, y, z, w), glTF order. Carries a rotated `IfcSite`
    // placement on the scene root.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) rotation: Option<[f32; 4]>,
    // Per-mesh dequantization scale for `KHR_mesh_quantization`.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) scale: Option<[f64; 3]>,
    // Column-major 4x4 (glTF convention) for instanced occurrences (mutually exclusive with TRS).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) matrix: Option<[f32; 16]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) extras: Option<NodeExtras<'a>>,
}

/// The ids of a node. Members in byte order of their names.
#[derive(Serialize)]
pub(super) struct NodeExtras<'a> {
    // EXPRESS PascalCase for the IFC attribute (AGENTS.md).
    #[serde(rename = "GlobalId", skip_serializing_if = "Option::is_none")]
    pub(super) global_id: Option<Cow<'a, str>>,
    #[serde(rename = "expressId")]
    pub(super) express_id: u32,
    #[serde(rename = "ifcType")]
    pub(super) ifc_type: Cow<'a, str>,
    #[serde(rename = "modelId", skip_serializing_if = "Option::is_none")]
    pub(super) model_id: Option<&'a str>,
}

#[derive(Serialize)]
pub(super) struct Mesh {
    pub(super) primitives: Vec<Primitive>,
}

#[derive(Serialize)]
pub(super) struct Primitive {
    pub(super) attributes: Attributes,
    pub(super) indices: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) material: Option<u32>,
}

#[derive(Serialize)]
pub(super) struct Attributes {
    #[serde(rename = "POSITION")]
    pub(super) position: u32,
    #[serde(rename = "NORMAL")]
    pub(super) normal: u32,
    #[serde(rename = "TEXCOORD_0", skip_serializing_if = "Option::is_none")]
    pub(super) texcoord_0: Option<u32>,
}

#[derive(Serialize)]
pub(super) struct Material {
    #[serde(rename = "pbrMetallicRoughness")]
    pub(super) pbr: Pbr,
    #[serde(rename = "emissiveFactor", skip_serializing_if = "Option::is_none")]
    pub(super) emissive_factor: Option<[f32; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) extensions: Option<Extensions>,
    #[serde(rename = "alphaMode", skip_serializing_if = "Option::is_none")]
    pub(super) alpha_mode: Option<&'static str>,
    /// `Some` only for a textured `MASK` material (#7955 J5).
    #[serde(rename = "alphaCutoff", skip_serializing_if = "Option::is_none")]
    pub(super) alpha_cutoff: Option<f32>,
    #[serde(rename = "doubleSided")]
    pub(super) double_sided: bool,
}

#[derive(Serialize)]
pub(super) struct Pbr {
    #[serde(rename = "baseColorFactor")]
    pub(super) base_color_factor: [f32; 4],
    #[serde(rename = "metallicFactor")]
    pub(super) metallic_factor: f32,
    #[serde(rename = "roughnessFactor")]
    pub(super) roughness_factor: f32,
    #[serde(rename = "baseColorTexture", skip_serializing_if = "Option::is_none")]
    pub(super) base_color_texture: Option<TextureInfo>,
}

#[derive(Serialize)]
pub(super) struct Extensions {
    #[serde(rename = "KHR_materials_unlit")]
    pub(super) khr_materials_unlit: EmptyObj,
}

#[derive(Serialize)]
pub(super) struct EmptyObj {}

#[derive(Serialize)]
pub(super) struct Accessor {
    #[serde(rename = "bufferView")]
    pub(super) buffer_view: u32,
    #[serde(rename = "byteOffset")]
    pub(super) byte_offset: u32,
    #[serde(rename = "componentType")]
    pub(super) component_type: u32,
    pub(super) count: u32,
    #[serde(rename = "type")]
    pub(super) ty: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) normalized: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) min: Option<[f32; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) max: Option<[f32; 3]>,
}

/// The part of `gltf` that carries a non-finite number, if any. JSON has no
/// `Infinity` or `NaN`, so serde writes `null`, which the glTF schema rejects.
/// The numbers a bake or a placement can push out of range are the accessor
/// `min`/`max` (f32 positions baked against the scene centre) and the node
/// `translation`/`rotation`/`scale`/`matrix` (an occurrence's f32 matrix).
/// Every assembler checks its document with this one predicate (#14048).
pub(super) fn non_finite_part(gltf: &Gltf<'_>) -> Option<&'static str> {
    let bounds_ok = gltf
        .accessors
        .iter()
        .flat_map(|a| a.min.iter().chain(&a.max))
        .flatten()
        .all(|v| v.is_finite());
    if !bounds_ok {
        return Some("accessor bounds");
    }
    let node_ok = |n: &Node| {
        n.translation.iter().chain(&n.scale).flatten().all(|v| v.is_finite())
            && n.rotation.iter().flatten().all(|v| v.is_finite())
            && n.matrix.iter().flatten().all(|v| v.is_finite())
    };
    if !gltf.nodes.iter().all(node_ok) {
        return Some("node transforms");
    }
    None
}

#[derive(Serialize)]
pub(super) struct BufferView {
    pub(super) buffer: u32,
    #[serde(rename = "byteOffset")]
    pub(super) byte_offset: u32,
    #[serde(rename = "byteLength")]
    pub(super) byte_length: u32,
    #[serde(rename = "byteStride", skip_serializing_if = "Option::is_none")]
    pub(super) byte_stride: Option<u32>,
    /// `None` only for an embedded image's view (#7955 J5), which has no target.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) target: Option<u32>,
}

#[derive(Serialize)]
pub(super) struct Buffer {
    #[serde(rename = "byteLength")]
    pub(super) byte_length: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) uri: Option<String>,
}

/// Shared glTF document assembly across the in-memory, multi-buffer streaming,
/// and bounded single-GLB paths so extension declarations and asset metadata stay
/// byte-identical.
#[allow(clippy::too_many_arguments)]
pub(super) fn assemble_gltf_document<'a>(
    include_metadata: bool,
    (lit, emissive): (bool, bool),
    quantize: bool,
    stats: &GltfStats,
    scene_nodes: Vec<u32>,
    nodes: Vec<Node<'a>>,
    meshes: Vec<Mesh>,
    materials: Vec<Material>,
    accessors: Vec<Accessor>,
    buffer_views: Vec<BufferView>,
    buffers: Vec<Buffer>,
    textures: GltfTextures,
) -> Gltf<'a> {
    let asset_extras = include_metadata.then(|| {
        json!({
            "meshCount": stats.meshes,
            "vertexCount": stats.vertices,
            "triangleCount": stats.triangles,
        })
    });
    let mut ext: Vec<&'static str> = Vec::new();
    // Emissive suppresses unlit (mutually exclusive; see `make_material`).
    if !lit && !emissive && stats.materials > 0 {
        ext.push("KHR_materials_unlit");
    }
    if quantize {
        ext.push("KHR_mesh_quantization");
    }
    Gltf {
        asset: Asset { version: "2.0", generator: "IFC-Lite", extras: asset_extras },
        scene: 0,
        scenes: vec![Scene { nodes: scene_nodes }],
        nodes,
        meshes,
        materials: if materials.is_empty() { None } else { Some(materials) },
        accessors,
        buffer_views,
        buffers,
        extensions_used: (!ext.is_empty()).then_some(ext),
        // `KHR_mesh_quantization` is hard-required: a loader without it cannot read SHORT attributes.
        extensions_required: quantize.then(|| vec!["KHR_mesh_quantization"]),
        textures,
    }
}
