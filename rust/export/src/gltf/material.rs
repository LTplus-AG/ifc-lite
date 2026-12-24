// SPDX-License-Identifier: MPL-2.0
//! glTF material construction and node helpers.

use std::borrow::Cow;

use crate::color_space::srgba_to_linear;
use crate::material_key::MaterialKey;

use super::schema::{EmptyObj, Extensions, Material, Node, NodeExtras, Pbr};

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

/// Per-node `extras` (`expressId` / `ifcType`, plus `GlobalId` / `modelId` when
/// available) when metadata is requested.
pub(super) fn node_extras<'a>(
    include_metadata: bool,
    express_id: u32,
    ifc_type: impl Into<Cow<'a, str>>,
    global_id: Option<impl Into<Cow<'a, str>>>,
    model_id: Option<&'a str>,
) -> Option<NodeExtras<'a>> {
    include_metadata.then(|| NodeExtras {
        global_id: global_id.map(Into::into),
        express_id,
        ifc_type: ifc_type.into(),
        model_id,
    })
}

/// Push the node(s) for one instanced occurrence placed by `matrix`; returns the
/// index its parent lists. With a quantized `dequant` (center, half), the MESH node
/// carries the dequant TRS + `extras` under a parent carrying `matrix`.
pub(super) fn push_occurrence_node<'a>(
    nodes: &mut Vec<Node<'a>>,
    mesh: u32,
    matrix: [f32; 16],
    dequant: Option<Dequant>,
    extras: Option<NodeExtras<'a>>,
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
