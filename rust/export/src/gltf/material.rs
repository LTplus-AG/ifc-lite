// SPDX-License-Identifier: MPL-2.0
//! glTF material construction, content-dedup hashing, texture attachment, and node metadata helpers.

use std::sync::Arc;

use rustc_hash::FxHashMap;

use crate::color_space::{material_key as color_key, srgba_to_linear};
use crate::material_key::MaterialKey;

use super::chunker::Chunker;
use super::schema::{Accessor, EmptyObj, Extensions, Material, Mesh, Node, NodeExtras, Pbr};
use super::texture::{TextureTable, ViewTexture};

/// Intern IFC type names so each distinct type is heap-allocated once per export.
#[derive(Default)]
pub(super) struct TypeInterner(FxHashMap<String, Arc<str>>);

impl TypeInterner {
    pub(super) fn intern(&mut self, name: &str) -> Arc<str> {
        if let Some(cached) = self.0.get(name) {
            return Arc::clone(cached);
        }
        let shared: Arc<str> = Arc::from(name);
        self.0.insert(name.to_owned(), Arc::clone(&shared));
        shared
    }
}

pub(super) type FlatKey = (u128, [u32; 2]);

/// A quantized mesh's dequantization frame: local-bbox (center, half extent).
pub(super) type Dequant = ([f64; 3], [f64; 3]);

/// One material for a mesh colour: the single source of the lit / unlit / emissive
/// rules, shared by every assembler so the paths cannot drift. `emissive` takes
/// precedence over `unlit` because `KHR_materials_unlit` mandates `emissiveFactor = 0` (#1427).
pub(super) fn make_material(
    color: [f32; 4],
    key: MaterialKey,
    lit: bool,
    emissive: bool,
) -> Material {
    // glTF 2.0 `baseColorFactor` components are numbers in `[0, 1]`; RGB is
    // clamped by the sRGB decode, alpha passes through it. A non-finite alpha
    // is opaque (the `mesh_input` scrub rule), a finite one is clamped, and
    // `alphaMode` reads the value actually written.
    let alpha = if color[3].is_finite() { color[3].clamp(0.0, 1.0) } else { 1.0 };
    let mut linear_rgb = srgba_to_linear(color);
    linear_rgb[3] = alpha;
    let [metallic, roughness] = key.finish();
    Material {
        pbr: Pbr {
            base_color_factor: linear_rgb,
            metallic_factor: metallic,
            roughness_factor: roughness,
            base_color_texture: None,
        },
        emissive_factor: emissive.then_some([linear_rgb[0], linear_rgb[1], linear_rgb[2]]),
        extensions: if lit || emissive {
            None
        } else {
            Some(Extensions { khr_materials_unlit: EmptyObj {} })
        },
        alpha_mode: if alpha < 1.0 { Some("BLEND") } else { None },
        alpha_cutoff: None,
        double_sided: true,
    }
}

/// 128-bit content key for the flat-remainder dedup: LOCAL geometry (positions /
/// normals / indices as raw LE bit patterns) folded with colour.
pub(super) fn geom_color_key(
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
    color: [f32; 4],
) -> u128 {
    let (r, g, b, a) = color_key(color);
    let mut h = ifc_lite_core::hash::ContentHash::new();
    h.write_f32s(positions).write_f32s(normals).write_u32s(indices);
    h.write(&r.to_le_bytes())
        .write(&g.to_le_bytes())
        .write(&b.to_le_bytes())
        .write(&a.to_le_bytes());
    h.finish()
}

/// Per-node `extras` (`expressId` / `ifcType`, plus `GlobalId` / `modelId` when
/// available) when metadata is requested.
pub(super) fn node_extras(
    include_metadata: bool,
    express_id: u32,
    ifc_type: &Arc<str>,
    global_id: Option<String>,
    model_id: Option<&Arc<str>>,
) -> Option<NodeExtras> {
    include_metadata.then(|| NodeExtras {
        global_id,
        express_id,
        ifc_type: Arc::clone(ifc_type),
        model_id: model_id.cloned(),
    })
}

/// Push the node(s) for one instanced occurrence placed by `matrix`; returns the
/// index its parent lists. With a quantized `dequant` (center, half), the MESH node
/// carries the dequant TRS + `extras` under a parent carrying `matrix`.
pub(super) fn push_occurrence_node(
    nodes: &mut Vec<Node>,
    mesh: u32,
    matrix: [f32; 16],
    dequant: Option<Dequant>,
    extras: Option<NodeExtras>,
) -> u32 {
    let mesh_node = nodes.len() as u32;
    let (translation, scale) = dequant.map_or((None, None), |(c, h)| (Some(c), Some(h)));
    nodes.push(Node {
        name: None,
        rotation: None,
        mesh: Some(mesh),
        children: None,
        translation,
        scale,
        matrix: dequant.is_none().then_some(matrix),
        extras,
    });
    if dequant.is_none() {
        return mesh_node;
    }
    nodes.push(Node {
        name: None,
        rotation: None,
        mesh: None,
        children: Some(vec![mesh_node]),
        translation: None,
        scale: None,
        matrix: Some(matrix),
        extras: None,
    });
    mesh_node + 1
}

/// Give the mesh [`super::emit_mesh::push_mesh`] just wrote its `TEXCOORD_0` and textured
/// material (#7955 J5). Runs immediately after it, before any flush.
#[allow(clippy::too_many_arguments)]
pub(super) fn attach_texture(
    ch: &mut Chunker,
    accessors: &mut Vec<Accessor>,
    mesh: &mut Mesh,
    materials: &mut Vec<Material>,
    textures: &mut TextureTable,
    appearance: ViewTexture<'_>,
    color: [f32; 4],
    key: MaterialKey,
    (lit, emissive): (bool, bool),
) {
    let Some(material) = textures.material(materials, appearance.texture, color, key, (lit, emissive))
    else {
        debug_assert!(false, "texture {} was not prepared", appearance.texture.texture_id);
        return;
    };
    let (uv_bv, uv_off) = ch.write_uvs(appearance.uvs);
    let uv_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: uv_bv,
        byte_offset: uv_off,
        component_type: 5126, // FLOAT
        count: (appearance.uvs.len() / 2) as u32,
        ty: "VEC2",
        normalized: None,
        min: None,
        max: None,
    });
    let primitive = &mut mesh.primitives[0];
    primitive.attributes.texcoord_0 = Some(uv_acc);
    primitive.material = Some(material);
}
