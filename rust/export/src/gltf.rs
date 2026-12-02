// SPDX-License-Identifier: MPL-2.0
//! glTF 2.0 / **GLB** exporter — triangulated render geometry as a binary glTF container.
//!
//! Source = `ifc_lite_processing::process_geometry` (the unified Rust mesh pipeline).
//! Mirrors the structure of the prior `packages/export/src/gltf-exporter.ts`:
//! KHR_materials_unlit, RGBA-deduped materials, one mesh+node per element, three
//! bufferViews (positions / normals / indices) packed into a single binary buffer.
//!
//! Improvement over the TS exporter: the per-mesh `origin` (RTC offset) is emitted as a
//! glTF **node translation** and positions stay LOCAL, so building/georef-scale placements
//! keep f32 vertex precision (node translation carries the large offset). When `origin` is
//! zero (local-frame feature off) the output is byte-equivalent to the old TS path.

use std::sync::Arc;

use rustc_hash::{FxHashMap, FxHashSet};
// Only the test module uses std's SipHash-keyed `HashMap` (its own scratch maps); the
// exporter's own dedup/material maps are all `FxHashMap`.
#[cfg(test)]
use std::collections::HashMap;

// The GLB binary layout is little-endian, and several hot paths reinterpret f32/u32
// slices as raw bytes via `bytemuck::cast_slice` (vertex/normal/index encoding and the
// content-dedup hash) — only byte-equivalent to `to_le_bytes` on a LE target. Every
// target this crate ships for (wasm32, x86_64, aarch64) is LE; make a big-endian build
// fail HERE rather than silently emit corrupt GLBs.
const _: () = assert!(
    cfg!(target_endian = "little"),
    "ifc-lite-export assumes a little-endian target (GLB is LE; cast_slice byte reinterpretation)",
);

use crate::color_space::{material_key as color_key, srgba_to_linear};
use crate::error::ExportError;
use ifc_lite_core::EntityIndex;
use ifc_lite_geometry::{
    collate_refs_in_basis, InstanceMeshRef, InstanceMeta, InstanceTemplate, Matrix4,
};
use ifc_lite_processing::{
    build_entity_index_parallel, process, MeshCoordinateSpace, MeshData, MeshFrame, OnBatch,
    ProcessingRequest, ProcessingResult, TessellationQuality,
};
use serde::Serialize;
use serde_json::{json, Value};

// Split-out submodules (kept child modules so they can reach this module's private
// assembler internals via `super`; the code moved verbatim, so output is unchanged).
mod element_nodes;
mod from_meshes;
mod matrix;
mod finish;
use finish::{CollectFinishes, OnFinishedBatch};
use crate::material_key::MaterialKey;
use ifc_lite_processing::style::SpecularMaterial;

type FlatKey = (u128, [u32; 2]);
mod texture;
use element_nodes::SceneNodes;
use texture::{GltfTextures, TextureInfo, TextureTable, ViewTexture};

// The infallible assembler is crate-private (#7675); only its tests name it.
#[cfg(test)]
use from_meshes::export_glb_from_meshes;
pub use from_meshes::{try_export_glb_from_meshes, try_export_glb_from_meshes_with_finishes};
use matrix::{
    affine_inverse, compose_world_meta, occurrence_node_matrix, occurrence_node_matrix_composed,
};

/// Options for glTF/GLB export.
///
/// ```
/// # use ifc_lite_export::{GltfOptions, TessellationQuality};
/// let opts = GltfOptions::default().with_tessellation_quality(TessellationQuality::Low);
/// ```
///
/// `#[non_exhaustive]` plus builders, for the reason [`ModelOptions`] gives:
/// this will grow, and `non_exhaustive` forbids EVERY struct expression from
/// outside this crate, `..Default::default()` included. Builders are the shape
/// that keeps an external caller compiling when a field is added. The fields
/// stay public, so reading one or assigning to one still works.
///
/// [`ModelOptions`]: crate::ModelOptions
#[non_exhaustive]
pub struct GltfOptions {
    /// Attach `asset.extras` (counts) and per-node `extras.expressId`.
    pub include_metadata: bool,
    /// Restrict to these express ids (isolation allowlist). `None` ⇒ no filter,
    /// every mesh is a candidate; `Some(empty)` ⇒ the filter is ACTIVE and
    /// matched nothing, so every mesh is excluded. Do not collapse the two —
    /// an active isolation that matches zero elements must export nothing, not
    /// silently fall back to the whole model (matches the null-vs-empty
    /// convention already used by `packages/export/src/reference-collector.ts`
    /// and `packages/renderer/src/entity-visibility.ts` on the TS side).
    pub isolated: Option<Vec<u32>>,
    /// Exclude these express ids (hidden in the viewer).
    pub hidden: Vec<u32>,
    /// Exclude meshes whose IFC type is in this set (class-level visibility toggle).
    pub hidden_types: Vec<String>,
    /// Emit standard (lit) PBR materials so external viewers shade the model from
    /// its normals. When `false`, materials are tagged `KHR_materials_unlit` and
    /// render flat with just the apparent base colour (the historical behaviour,
    /// kept for colour-accurate exports). Default `true`. (#1321)
    pub lit: bool,
    /// Make every material self-illuminating by setting `emissiveFactor` to its
    /// base colour. Targets renderers with no ambient/IBL and a single hard sun —
    /// notably **Google Earth**, which ignores `KHR_materials_unlit` and lit the
    /// model so dark that shadow-side faces went black (#1427). `emissiveFactor`
    /// is core glTF 2.0 (not an extension), so every compliant renderer honours
    /// it; the base colour is kept too, so a viewer that ignores emissive is no
    /// worse than today (never blacker than the lit result). Default `false`.
    pub emissive: bool,
    /// Per-model id stamped into every node's `extras.modelId` (federation: lets a
    /// host distinguish elements from different models that share express-id space).
    /// `None` ⇒ single model, no `modelId` emitted. Requires `include_metadata`.
    pub model_id: Option<String>,
    /// Quantize geometry with `KHR_mesh_quantization`: 16-bit SHORT positions +
    /// normals per-mesh over each mesh's own bbox, with the dequant on a node transform.
    /// ~2x smaller, precision-safe (sub-2 mm per-mesh on the measured corpus). Default
    /// `false` — the unquantized f32 output is byte-identical to before. three.js
    /// `GLTFLoader` decodes it natively, but a loader without the extension cannot open
    /// the file (it is `extensionsRequired`), so only enable when the consumer supports it.
    pub quantize: bool,
    /// Tessellation density. `Medium` is the golden-output identity; coarser
    /// levels trade curve fidelity for vertex count on tube-heavy models.
    pub tessellation_quality: TessellationQuality,
    /// Opt into material-layer wall slicing; default false.
    pub layer_slicing: bool,
    /// Bytes the bounded single-GLB assembler may spend keeping the distinct
    /// shapes of its first pass, so the second pass writes them from memory
    /// instead of meshing the model again. Past the budget it keeps nothing and
    /// meshes twice. The output is identical either way, and peak memory adds
    /// up to about the budget to the output. Default `0`: never keep, so the bounded
    /// assembler's peak stays the output plus one batch.
    pub single_pass_budget_bytes: u64,
    /// Export IFC surface textures (#7955 J5): `TEXCOORD_0` from the canonical
    /// UVs plus `images`/`samplers`/`textures`, with the style colour kept as
    /// `baseColorFactor` and `MASK` at the viewer's 0.004 texel-alpha discard
    /// (hidden, as in the viewer, when the tint alpha is at most 0.01). A
    /// decoded texture is embedded as a PNG bufferView in the binary chunk; an
    /// `IfcImageTexture` keeps its `URLReference` as a relative `uri` (an
    /// absolute, scheme or `..`-escaping reference is refused). Textured
    /// meshes are never deduped or instanced. Default `false`: output is
    /// byte-identical to an export without the option. Supported by the
    /// in-memory GLB assembler only: combined with `quantize`, or on an input
    /// that routes to the bounded or multi-buffer assemblers, or in a build
    /// without the `gltf-textures` Cargo feature, the export is refused with
    /// [`ExportError::UnsupportedOption`] rather than silently dropping it.
    pub textures: bool,
    /// Group each element's part nodes under one node per IFC element, named
    /// by its `GlobalId` (#9011), so a tool that identifies objects by node
    /// name can map a picked or loaded object back to its element. Each element
    /// node sits directly under the scene and carries a copy of the scene
    /// root's translation and site rotation (f64 translation, unit quaternion),
    /// so every part keeps its exact world pose; geometry, accessors, materials
    /// and the binary chunk are unchanged. An element without a usable
    /// `GlobalId` keeps its own node, unnamed. Applies to every from-bytes
    /// assembler (in-memory GLB, bounded GLB, multi-buffer glTF). Default
    /// `false`: one unnamed root over every part, byte-identical to before.
    pub name_by_global_id: bool,
}

impl Default for GltfOptions {
    fn default() -> Self {
        Self {
            include_metadata: false,
            isolated: None,
            hidden: Vec::new(),
            hidden_types: Vec::new(),
            lit: true,
            emissive: false,
            model_id: None,
            quantize: false,
            tessellation_quality: TessellationQuality::Medium,
            layer_slicing: false,
            single_pass_budget_bytes: 0,
            textures: false,
            name_by_global_id: false,
        }
    }
}

impl GltfOptions {
    /// Opt into the native material-layer wall slicing path.
    #[must_use]
    pub fn with_layer_slicing(mut self, on: bool) -> Self {
        self.layer_slicing = on;
        self
    }

    /// See [`GltfOptions::single_pass_budget_bytes`].
    #[must_use]
    pub fn with_single_pass_budget_bytes(mut self, bytes: u64) -> Self {
        self.single_pass_budget_bytes = bytes;
        self
    }

    /// See [`GltfOptions::include_metadata`].
    #[must_use]
    pub fn with_include_metadata(mut self, yes: bool) -> Self {
        self.include_metadata = yes;
        self
    }

    /// See [`GltfOptions::isolated`]. `None` ⇒ no filter; `Some(ids)` (empty or
    /// not) ⇒ an active allowlist — pass `Some(vec![])` deliberately to export
    /// nothing, never as a stand-in for "no filter".
    #[must_use]
    pub fn with_isolated(mut self, ids: Option<Vec<u32>>) -> Self {
        self.isolated = ids;
        self
    }

    /// See [`GltfOptions::hidden`].
    #[must_use]
    pub fn with_hidden(mut self, ids: Vec<u32>) -> Self {
        self.hidden = ids;
        self
    }

    /// See [`GltfOptions::hidden_types`].
    #[must_use]
    pub fn with_hidden_types(mut self, types: Vec<String>) -> Self {
        self.hidden_types = types;
        self
    }

    /// See [`GltfOptions::lit`].
    #[must_use]
    pub fn with_lit(mut self, yes: bool) -> Self {
        self.lit = yes;
        self
    }

    /// See [`GltfOptions::emissive`].
    #[must_use]
    pub fn with_emissive(mut self, yes: bool) -> Self {
        self.emissive = yes;
        self
    }

    /// See [`GltfOptions::model_id`].
    #[must_use]
    pub fn with_model_id(mut self, id: Option<String>) -> Self {
        self.model_id = id;
        self
    }

    /// See [`GltfOptions::quantize`].
    #[must_use]
    pub fn with_quantize(mut self, yes: bool) -> Self {
        self.quantize = yes;
        self
    }

    /// See [`GltfOptions::tessellation_quality`].
    #[must_use]
    pub fn with_tessellation_quality(mut self, quality: TessellationQuality) -> Self {
        self.tessellation_quality = quality;
        self
    }

    /// See [`GltfOptions::textures`].
    #[must_use]
    pub fn with_textures(mut self, yes: bool) -> Self {
        self.textures = yes;
        self
    }

    /// See [`GltfOptions::name_by_global_id`].
    #[must_use]
    pub fn with_name_by_global_id(mut self, yes: bool) -> Self {
        self.name_by_global_id = yes;
        self
    }

    /// The assemblers other than the in-memory GLB one cannot carry textures.
    fn refuse_textures(&self, assembler: &'static str) -> Result<(), ExportError> {
        match self.textures {
            true => Err(ExportError::UnsupportedOption { option: "textures", detail: assembler }),
            false => Ok(()),
        }
    }
}

/// Coverage stats for a GLB export.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GltfStats {
    pub meshes: usize,
    pub vertices: usize,
    pub triangles: usize,
    pub materials: usize,
    /// Rep-identity groups that were instanced WITHOUT the #3666 reconstruction
    /// check: the shared template's geometry is substituted at each occurrence's
    /// pose on the strength of the identity hash alone, which a merged
    /// multi-model file has been measured to collide (the occurrence still
    /// renders, up to 2m from where it belongs).
    ///
    /// Always 0 from the in-memory assembler, which verifies every exact-tier
    /// pairing. Non-zero only from [`try_export_glb_streaming_bounded`], which holds
    /// a PLAN and not geometry (`retain_emitted_meshes: false` is the whole
    /// reason it bounds memory), so it has no occurrence vertices to compare and
    /// cannot run the check as written. That gap was a comment inside the
    /// bounded assembler and invisible to its callers; this is it at the seam,
    /// where a caller choosing between the two paths can read it.
    pub unverified_instance_groups: usize,
}

// ── glTF 2.0 JSON schema (subset) ──────────────────────────────────────────

#[derive(Serialize)]
struct Gltf {
    asset: Asset,
    scene: u32,
    scenes: Vec<Scene>,
    nodes: Vec<Node>,
    meshes: Vec<Mesh>,
    #[serde(skip_serializing_if = "Option::is_none")]
    materials: Option<Vec<Material>>,
    accessors: Vec<Accessor>,
    #[serde(rename = "bufferViews")]
    buffer_views: Vec<BufferView>,
    buffers: Vec<Buffer>,
    #[serde(rename = "extensionsUsed", skip_serializing_if = "Option::is_none")]
    extensions_used: Option<Vec<&'static str>>,
    #[serde(rename = "extensionsRequired", skip_serializing_if = "Option::is_none")]
    extensions_required: Option<Vec<&'static str>>,
    /// Opt-in texture arrays (#7955 J5); empty, and so absent, by default.
    #[serde(flatten)]
    textures: GltfTextures,
}

#[derive(Serialize)]
struct Asset {
    version: &'static str,
    generator: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    extras: Option<Value>,
}

#[derive(Serialize)]
struct Scene {
    nodes: Vec<u32>,
}

#[derive(Serialize)]
struct Node {
    // The element's `GlobalId` on an element node (#9011); absent otherwise.
    #[serde(skip_serializing_if = "Option::is_none")]
    name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    mesh: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    children: Option<Vec<u32>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    translation: Option<[f64; 3]>,
    // Unit quaternion (x, y, z, w), glTF order. Carries a rotated `IfcSite`
    // placement on the scene root. TRS rather than `matrix` because `matrix` is
    // f32 here, and a megametre site translation in f32 lands on a 0.125 m
    // grid, coarser than the defect it would be fixing. A unit quaternion's
    // components are all within one, so f32 costs nothing there.
    #[serde(skip_serializing_if = "Option::is_none")]
    rotation: Option<[f32; 4]>,
    // Per-mesh dequantization scale for the `KHR_mesh_quantization` path: maps the
    // normalized SHORT positions back to the mesh's local bbox half-extent. Combined with
    // `translation` it forms the dequant TRS; absent (and thus identity) on the f32 path.
    #[serde(skip_serializing_if = "Option::is_none")]
    scale: Option<[f64; 3]>,
    // Column-major 4x4 (glTF convention) placing an instanced occurrence's shared
    // template geometry at its world pose. Mutually exclusive with `translation`
    // (glTF forbids both on one node); instanced occurrence nodes use `matrix`,
    // flat/root nodes use `translation`.
    #[serde(skip_serializing_if = "Option::is_none")]
    matrix: Option<[f32; 16]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    extras: Option<Value>,
}

#[derive(Serialize)]
struct Mesh {
    primitives: Vec<Primitive>,
}

#[derive(Serialize)]
struct Primitive {
    attributes: Attributes,
    indices: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    material: Option<u32>,
}

#[derive(Serialize)]
struct Attributes {
    #[serde(rename = "POSITION")]
    position: u32,
    #[serde(rename = "NORMAL")]
    normal: u32,
    #[serde(rename = "TEXCOORD_0", skip_serializing_if = "Option::is_none")]
    texcoord_0: Option<u32>,
}

#[derive(Serialize)]
struct Material {
    #[serde(rename = "pbrMetallicRoughness")]
    pbr: Pbr,
    // `Some` only for emissive exports (#1427): RGB self-illumination equal to the
    // base colour, so renderers without ambient/IBL (Google Earth) still show the
    // true colour instead of a sun-shaded near-black. Core glTF 2.0, so universal.
    #[serde(rename = "emissiveFactor", skip_serializing_if = "Option::is_none")]
    emissive_factor: Option<[f32; 3]>,
    // `Some` only for unlit exports (#1321); a lit material omits it entirely so
    // the viewer applies standard PBR lighting from the mesh normals.
    #[serde(skip_serializing_if = "Option::is_none")]
    extensions: Option<Extensions>,
    #[serde(rename = "alphaMode", skip_serializing_if = "Option::is_none")]
    alpha_mode: Option<&'static str>,
    /// `Some` only for a textured `MASK` material (#7955 J5).
    #[serde(rename = "alphaCutoff", skip_serializing_if = "Option::is_none")]
    alpha_cutoff: Option<f32>,
    // IFC face winding isn't reliably outward (the viewer renders cull-none /
    // double-sided), so single-sided glTF consumers would cull inward-wound or
    // coplanar faces → "missing geometry". Match the viewer: always double-sided.
    #[serde(rename = "doubleSided")]
    double_sided: bool,
}

#[derive(Serialize)]
struct Pbr {
    #[serde(rename = "baseColorFactor")]
    base_color_factor: [f32; 4],
    #[serde(rename = "metallicFactor")]
    metallic_factor: f32,
    #[serde(rename = "roughnessFactor")]
    roughness_factor: f32,
    #[serde(rename = "baseColorTexture", skip_serializing_if = "Option::is_none")]
    base_color_texture: Option<TextureInfo>,
}

#[derive(Serialize)]
struct Extensions {
    #[serde(rename = "KHR_materials_unlit")]
    khr_materials_unlit: EmptyObj,
}

#[derive(Serialize)]
struct EmptyObj {}

#[derive(Serialize)]
struct Accessor {
    #[serde(rename = "bufferView")]
    buffer_view: u32,
    #[serde(rename = "byteOffset")]
    byte_offset: u32,
    #[serde(rename = "componentType")]
    component_type: u32,
    count: u32,
    #[serde(rename = "type")]
    ty: &'static str,
    // `KHR_mesh_quantization`: marks SHORT/BYTE position+normal accessors as normalized
    // (the renderer maps the integer range to [-1,1]). Omitted (None) on the f32 path.
    #[serde(skip_serializing_if = "Option::is_none")]
    normalized: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    min: Option<[f32; 3]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    max: Option<[f32; 3]>,
}

#[derive(Serialize)]
struct BufferView {
    buffer: u32,
    #[serde(rename = "byteOffset")]
    byte_offset: u32,
    #[serde(rename = "byteLength")]
    byte_length: u32,
    #[serde(rename = "byteStride", skip_serializing_if = "Option::is_none")]
    byte_stride: Option<u32>,
    /// `None` only for an embedded image's view (#7955 J5), which has no target.
    #[serde(skip_serializing_if = "Option::is_none")]
    target: Option<u32>,
}

#[derive(Serialize)]
struct Buffer {
    #[serde(rename = "byteLength")]
    byte_length: u32,
    // Relative path to an external `.bin` (multi-buffer glTF). `None` for the embedded
    // GLB binary chunk (buffer 0, uri-less by spec) — omitted, so GLB output is unchanged.
    #[serde(skip_serializing_if = "Option::is_none")]
    uri: Option<String>,
}

// ── Build ───────────────────────────────────────────────────────────────────

/// Precomputed visibility filter: the shared id/type filters
/// ([`crate::visibility::ElementFilter`], hashed once per export) plus glTF's
/// geometry sanity gate.
struct VisibilityFilter {
    ids: crate::visibility::ElementFilter,
}

impl VisibilityFilter {
    fn new(opts: &GltfOptions) -> Self {
        Self { ids: crate::visibility::ElementFilter::new(&opts.hidden, opts.isolated.as_deref(), &opts.hidden_types) }
    }

    fn visible(&self, mesh: &MeshData) -> bool {
        if mesh.geometry_class == crate::mesh_input::GEOM_CLASS_INSTANCED_TYPE {
            return false; // instanced type library duplicates occurrence geometry
        }
        if !self.ids.keeps(mesh.express_id, &mesh.ifc_type) {
            return false;
        }
        // Geometry sanity: matching, non-empty, triangulated.
        !mesh.indices.is_empty()
            && mesh.positions.len() >= 9
            && mesh.positions.len().is_multiple_of(3)
            && mesh.normals.len() == mesh.positions.len()
    }
}

/// Convenience wrapper that builds a one-shot [`VisibilityFilter`] — used by tests that
/// check a single mesh. Production hot loops build the filter once and call
/// [`VisibilityFilter::visible`] directly, so this is test-only.
#[cfg(test)]
fn mesh_visible(mesh: &MeshData, opts: &GltfOptions) -> bool {
    VisibilityFilter::new(opts).visible(mesh)
}


/// One material for a mesh colour: the single source of the lit / unlit / emissive
/// rules, shared by every assembler so the paths cannot drift. `emissive` takes
/// precedence over `unlit` because the KHR_materials_unlit spec mandates
/// `emissiveFactor = 0`, making the two mutually exclusive; never emit a
/// spec-violating material that declares unlit AND a non-zero emissiveFactor (#1427).
fn make_material(color: [f32; 4], key: MaterialKey, lit: bool, emissive: bool) -> Material {
    let linear_rgb = srgba_to_linear(color);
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
        alpha_mode: if color[3] < 1.0 { Some("BLEND") } else { None },
        alpha_cutoff: None,
        double_sided: true,
    }
}

/// 128-bit content key for the flat-remainder dedup: the mesh's LOCAL geometry
/// (positions / normals / indices, hashed as raw bit patterns) folded with its
/// colour. Two meshes the rep-identity collator did NOT flag instanceable but whose
/// BAKED local buffers are nonetheless bit-identical (same shape, same orientation,
/// same colour) share one emitted glTF mesh placed by a node translation. Colour is
/// in the key because the glTF material rides the primitive, not the node.
///
/// One single-pass `xxh3_128` over the three attribute runs (reinterpreted as bytes,
/// which is a no-op on the LE-only targets this crate builds for — the exact same bit
/// patterns the old per-`f32::to_bits` fold hashed) plus a `u64` length frame before
/// each run so concatenated buffers can't alias. The digest only ever gates key
/// EQUALITY (dedup grouping) and never appears in the output, so bit-identical meshes
/// still collapse together and the emitted GLB is byte-for-byte unchanged; the win is
/// ~20-50x less hashing on large models (xxh3 bulk vs element-wise SipHash-1-3).
///
/// Because the digest never leaves this function, the IMPLEMENTATION is free: any
/// sound 128-bit hash groups the same meshes. The algorithm lives in
/// `ifc_lite_core::hash::ContentHash` (MIT `twox-hash`).
fn geom_color_key(positions: &[f32], normals: &[f32], indices: &[u32], color: [f32; 4]) -> u128 {
    let (r, g, b, a) = color_key(color);
    let mut h = ifc_lite_core::hash::ContentHash::new();
    h.write_f32s(positions).write_f32s(normals).write_u32s(indices);
    h.write(&r.to_le_bytes()).write(&g.to_le_bytes()).write(&b.to_le_bytes()).write(&a.to_le_bytes());
    h.finish()
}

/// Streams geometry into one or more glTF buffers. Each buffer holds three bufferViews
/// (positions | normals | indices); a buffer is flushed when adding the next mesh would
/// push it over `cap`. With `cap = usize::MAX` and no `sink` it is a single embedded
/// buffer (the GLB path) and produces byte-identical output to writing the three Vecs
/// directly. With a `cap` and a `sink` it is multi-buffer glTF: each finished buffer's
/// `.bin` goes to the sink (kept out of memory) and gets an external `uri`.
struct Chunker<'s> {
    pos: Vec<u8>,
    norm: Vec<u8>,
    idx: Vec<u8>,
    /// Opt-in `TEXCOORD_0` run (#7955 J5). Empty unless a textured mesh was
    /// pushed; a chunk with UVs gets a fourth bufferView after the indices.
    uv: Vec<u8>,
    /// Opt-in embedded images (#7955 J5), appended after the single GLB
    /// buffer's runs by [`Self::embed_image`]. Empty by default.
    img: Vec<u8>,
    buffer_views: Vec<BufferView>,
    buffers: Vec<Buffer>,
    vec3_stride: u32, // 8 quantized SHORT (6 tight + 2 pad), 12 f32
    cap: usize,
    next_buffer: u32,
    sink: Option<&'s mut dyn FnMut(String, Vec<u8>)>,
}

impl<'s> Chunker<'s> {
    fn new(vec3_stride: u32, cap: usize, sink: Option<&'s mut dyn FnMut(String, Vec<u8>)>) -> Self {
        Self {
            pos: Vec::new(),
            norm: Vec::new(),
            idx: Vec::new(),
            uv: Vec::new(),
            img: Vec::new(),
            buffer_views: Vec::new(),
            buffers: Vec::new(),
            vec3_stride,
            cap,
            next_buffer: 0,
            sink,
        }
    }

    /// The bufferView index the current (not-yet-flushed) chunk's POSITION will take.
    /// Normals are `+ 1`, indices `+ 2`, UVs (when any) `+ 3`. Stable until the next `flush`.
    fn bv_base(&self) -> u32 {
        self.buffer_views.len() as u32
    }

    /// Flush before pushing a mesh of `next_bytes` if it would overflow the current
    /// (non-empty) chunk. No-op at `cap = usize::MAX`.
    fn maybe_flush(&mut self, next_bytes: usize) {
        let used = self.pos.len() + self.norm.len() + self.idx.len() + self.uv.len();
        if used > 0 && used.saturating_add(next_bytes) > self.cap {
            self.flush();
        }
    }

    fn flush(&mut self) {
        if self.pos.is_empty() {
            // The single-buffer GLB path keeps exactly one (possibly empty) buffer to
            // match the legacy output byte-for-byte; multi-buffer skips empty chunks.
            if self.sink.is_none() && self.next_buffer == 0 {
                self.buffers.push(Buffer { byte_length: 0, uri: None });
                self.next_buffer += 1;
            }
            return;
        }
        // Lengths in usize; assert the 4 GiB limit BEFORE narrowing to u32, so an
        // over-limit single buffer (GLB path, cap = usize::MAX) fails loudly with the
        // message the worker's `OutputTooLarge` classifier matches, rather than silently
        // wrapping `as u32` into a corrupt glTF (release builds set overflow-checks off).
        // Multi-buffer chunks are < cap, so they never approach this.
        let (pl, nl, il, ul) = (self.pos.len(), self.norm.len(), self.idx.len(), self.uv.len());
        let total = pl + nl + il + ul;
        assert!(
            total <= u32::MAX as usize,
            "GLB binary buffer is {total} bytes, over the glTF 32-bit buffer limit \
             (4 GiB); the model is too large for a single GLB",
        );
        let buf = self.next_buffer;
        self.buffer_views.push(BufferView {
            buffer: buf, byte_offset: 0, byte_length: pl as u32,
            byte_stride: Some(self.vec3_stride), target: Some(34962),
        });
        self.buffer_views.push(BufferView {
            buffer: buf, byte_offset: pl as u32, byte_length: nl as u32,
            byte_stride: Some(self.vec3_stride), target: Some(34962),
        });
        self.buffer_views.push(BufferView {
            buffer: buf, byte_offset: (pl + nl) as u32, byte_length: il as u32,
            byte_stride: None, target: Some(34963),
        });
        if ul > 0 {
            self.buffer_views.push(BufferView {
                buffer: buf, byte_offset: (pl + nl + il) as u32, byte_length: ul as u32,
                byte_stride: Some(8), target: Some(34962),
            });
        }
        match self.sink.as_mut() {
            Some(sink) => {
                // Multi-buffer: concatenate this chunk's three runs, hand it to the sink,
                // and reset the runs for the next chunk.
                let mut bin = Vec::with_capacity(total);
                bin.extend_from_slice(&self.pos);
                bin.extend_from_slice(&self.norm);
                bin.extend_from_slice(&self.idx);
                bin.extend_from_slice(&self.uv);
                self.pos.clear();
                self.norm.clear();
                self.idx.clear();
                self.uv.clear();
                let name = format!("buffer{buf}.bin");
                self.buffers.push(Buffer { byte_length: total as u32, uri: Some(name.clone()) });
                sink(name, bin);
            }
            None => {
                // Single embedded GLB buffer: leave pos/norm/idx in place so the packer
                // writes them straight into the container — no intermediate concatenated
                // copy. `cap == usize::MAX` on this path, so `flush` runs exactly once and
                // the runs are never reset mid-stream. Pin that load-bearing invariant: a
                // second non-empty flush here would push a duplicate buffer AND leave the
                // now-unreset runs to be written twice.
                debug_assert!(
                    self.next_buffer == 0,
                    "single-buffer GLB path must flush exactly once (cap == usize::MAX)",
                );
                self.buffers.push(Buffer { byte_length: total as u32, uri: None });
            }
        }
        self.next_buffer += 1;
    }

    /// Embed one encoded image in the single GLB buffer after its flushed
    /// runs (#7955 J5) and return its bufferView. An image view has no
    /// accessor; align each start so a following image view also starts on a
    /// four-byte boundary. Only the in-memory GLB path calls this, after flush.
    fn embed_image(&mut self, bytes: &[u8]) -> u32 {
        debug_assert!(self.sink.is_none() && self.buffers.len() == 1, "embedded images need the single GLB buffer");
        let runs = self.pos.len() + self.norm.len() + self.idx.len() + self.uv.len();
        let padding = (4 - (runs + self.img.len()) % 4) % 4;
        self.img.resize(self.img.len() + padding, 0);
        let offset = runs + self.img.len();
        self.img.extend_from_slice(bytes);
        let total = runs + self.img.len();
        assert!(
            total <= u32::MAX as usize,
            "GLB binary buffer is {total} bytes, over the glTF 32-bit buffer limit \
             (4 GiB); the model is too large for a single GLB",
        );
        self.buffers[0].byte_length = total as u32;
        self.buffer_views.push(BufferView {
            buffer: 0, byte_offset: offset as u32, byte_length: bytes.len() as u32,
            byte_stride: None, target: None,
        });
        self.buffer_views.len() as u32 - 1
    }
}

/// Emit one mesh's geometry (positions/normals/indices baked by `vertex_offset`),
/// its three accessors, deduped material, and a glTF `Mesh`; returns the mesh
/// index. `vertex_offset` is added to each local position before the f32 downcast:
/// for a UNIQUE mesh it is `origin - scene_center` (the self-contained
/// world-minus-center bake), for a SHARED mesh it is zero (pure local geometry,
/// placed via the occurrence node's translation). Bumps the deduped `stats`.
#[allow(clippy::too_many_arguments)]
fn push_mesh(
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
    // f32: 24 bytes/vertex (pos+normal) + 4/index. Flush before writing if needed.
    ch.maybe_flush(mesh.positions.len() * 8 + mesh.indices.len() * 4);
    let bv = ch.bv_base();
    let pos_off = ch.pos.len() as u32;
    let norm_off = ch.norm.len() as u32;
    let idx_off = ch.idx.len() as u32;

    // One reservation per run instead of amortized regrowth on every 4-byte push.
    ch.pos.reserve(mesh.positions.len() * 4);
    ch.norm.reserve(mesh.normals.len() * 4);
    ch.idx.reserve(mesh.indices.len() * 4);

    let mut min = [f32::INFINITY; 3];
    let mut max = [f32::NEG_INFINITY; 3];
    for p in mesh.positions.chunks_exact(3) {
        // Bake each component (f64 add, monotone f32 downcast) into a 12-byte vertex
        // and write it in one extend; the bytes equal three back-to-back
        // `f32::to_le_bytes`, so the buffer is unchanged.
        let mut vbuf = [0u8; 12];
        for k in 0..3 {
            let baked = (p[k] as f64 + vertex_offset[k]) as f32;
            vbuf[k * 4..k * 4 + 4].copy_from_slice(&baked.to_le_bytes());
            if baked < min[k] {
                min[k] = baked;
            }
            if baked > max[k] {
                max[k] = baked;
            }
        }
        ch.pos.extend_from_slice(&vbuf);
    }
    // Normals + indices are copied verbatim (no per-element transform), so reinterpret
    // each whole slice as LE bytes in one memcpy — byte-identical on LE targets (the
    // only ones this crate builds for) to the per-element `to_le_bytes` loop.
    ch.norm.extend_from_slice(bytemuck::cast_slice::<f32, u8>(mesh.normals));
    ch.idx.extend_from_slice(bytemuck::cast_slice::<u32, u8>(mesh.indices));

    let pos_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: bv,
        byte_offset: pos_off,
        component_type: 5126, // FLOAT
        count: nverts,
        ty: "VEC3",
        normalized: None,
        min: Some(min),
        max: Some(max),
    });
    let norm_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: bv + 1,
        byte_offset: norm_off,
        component_type: 5126,
        count: nverts,
        ty: "VEC3",
        normalized: None,
        min: None,
        max: None,
    });
    let idx_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: bv + 2,
        byte_offset: idx_off,
        component_type: 5125, // UNSIGNED_INT
        count: mesh.indices.len() as u32,
        ty: "SCALAR",
        normalized: None,
        min: None,
        max: None,
    });

    // A textured view gets its textured material from `attach_texture`, next;
    // interning its colour material too would leave an unused material.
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

/// Like [`push_mesh`] but emits `KHR_mesh_quantization` geometry: positions and
/// normals as **normalized SHORT**, indices as **u16** when the mesh has <= 65535 verts
/// (else u32). Positions are quantized per-mesh over the mesh's LOCAL bbox (no
/// `vertex_offset` bake) — the returned `(center, half_extent)` is the dequant the caller
/// folds onto the mesh's node (`local = center + half_extent * normalized`). Normals stay
/// unit directions in local space; the renderer's normal matrix (inverse-transpose of the
/// node's non-uniform dequant scale) restores world normals. Bumps the deduped `stats`.
#[allow(clippy::too_many_arguments)]
fn push_mesh_quantized(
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
    // 16 bytes/vertex: SHORT pos + SHORT normal, each padded to an 8-byte stride; plus up
    // to 4 B/index. Used to decide whether to flush the chunk before writing this mesh.
    ch.maybe_flush(nverts as usize * 16 + mesh.indices.len() * 4);
    let bv = ch.bv_base();

    // Per-mesh bbox -> center + half-extent. Guard degenerate (flat/zero) axes so the
    // dequant scale is never zero (that axis quantizes to a constant 0).
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for p in mesh.positions.chunks_exact(3) {
        for k in 0..3 {
            let v = p[k] as f64;
            lo[k] = lo[k].min(v);
            hi[k] = hi[k].max(v);
        }
    }
    let mut center = [0.0f64; 3];
    let mut half = [1.0f64; 3];
    for k in 0..3 {
        center[k] = (lo[k] + hi[k]) * 0.5;
        let h = (hi[k] - lo[k]) * 0.5;
        if h > 0.0 {
            half[k] = h;
        }
    }

    // Positions: SHORT normalized, per-axis to [-32767, 32767], then a 4th SHORT of
    // padding. The pad makes the per-vertex stride 8 bytes: a bufferView shared by
    // multiple accessors must declare a `byteStride`, which glTF requires to be a
    // multiple of 4 (a tight SHORT VEC3 is 6).
    ch.pos.reserve(nverts as usize * 8);
    let pos_off = ch.pos.len() as u32;
    let mut qmin = [i16::MAX; 3];
    let mut qmax = [i16::MIN; 3];
    for p in mesh.positions.chunks_exact(3) {
        // 3 SHORT + 1 SHORT pad, built in a stack buffer and written once; the trailing
        // two bytes stay zero (== `0i16` LE pad), so the stream is byte-identical.
        let mut vbuf = [0u8; 8];
        for k in 0..3 {
            let n = ((p[k] as f64 - center[k]) / half[k]).clamp(-1.0, 1.0);
            let q = (n * 32767.0).round() as i16;
            vbuf[k * 2..k * 2 + 2].copy_from_slice(&q.to_le_bytes());
            qmin[k] = qmin[k].min(q);
            qmax[k] = qmax[k].max(q);
        }
        ch.pos.extend_from_slice(&vbuf);
    }

    // Normals: SHORT normalized. The mesh node carries the non-uniform dequant scale
    // `half`, so the renderer applies its inverse-transpose `S(1/half)` to each stored
    // normal. Pre-multiply by `half` and renormalize so that cancels and the rendered
    // direction is the true normal. Padded to the same 8-byte stride as positions.
    ch.norm.reserve(nverts as usize * 8);
    let norm_off = ch.norm.len() as u32;
    for nrm in mesh.normals.chunks_exact(3) {
        let mut v = [
            nrm[0] as f64 * half[0],
            nrm[1] as f64 * half[1],
            nrm[2] as f64 * half[2],
        ];
        let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
        if len > 0.0 {
            v = [v[0] / len, v[1] / len, v[2] / len];
        }
        // 3 SHORT + 1 SHORT pad in a stack buffer; trailing zero pad unchanged.
        let mut vbuf = [0u8; 8];
        for (k, c) in v.into_iter().enumerate() {
            let q = (c.clamp(-1.0, 1.0) * 32767.0).round() as i16;
            vbuf[k * 2..k * 2 + 2].copy_from_slice(&q.to_le_bytes());
        }
        ch.norm.extend_from_slice(&vbuf);
    }

    // Indices: u16 when every index fits (max index = nverts - 1 <= 65535, i.e.
    // nverts <= 65536), else u32. Pad the section to 4 bytes so a following u32-index
    // mesh stays 4-aligned regardless of this mesh's index width.
    let small = nverts <= u16::MAX as u32 + 1;
    let idx_off = ch.idx.len() as u32;
    ch.idx.reserve(mesh.indices.len() * if small { 2 } else { 4 } + 3);
    if small {
        for &i in mesh.indices {
            ch.idx.extend_from_slice(&(i as u16).to_le_bytes());
        }
    } else {
        // u32 indices are copied verbatim — one memcpy of the whole run (LE targets).
        ch.idx.extend_from_slice(bytemuck::cast_slice::<u32, u8>(mesh.indices));
    }
    while !ch.idx.len().is_multiple_of(4) {
        ch.idx.push(0);
    }

    let qf = |a: [i16; 3]| [a[0] as f32, a[1] as f32, a[2] as f32];
    let pos_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: bv,
        byte_offset: pos_off,
        component_type: 5122, // SHORT
        count: nverts,
        ty: "VEC3",
        normalized: Some(true),
        min: Some(qf(qmin)),
        max: Some(qf(qmax)),
    });
    let norm_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: bv + 1,
        byte_offset: norm_off,
        component_type: 5122,
        count: nverts,
        ty: "VEC3",
        normalized: Some(true),
        min: None,
        max: None,
    });
    let idx_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: bv + 2,
        byte_offset: idx_off,
        component_type: if small { 5123 } else { 5125 }, // UNSIGNED_SHORT / UNSIGNED_INT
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
    (mesh_idx, center, half)
}

/// Per-node `extras` (`expressId` / `ifcType`, plus `GlobalId` / `modelId` when
/// available) when metadata is requested. `GlobalId` is the IFC EXPRESS attribute
/// (PascalCase); the others are synthetic, hence camelCase.
fn node_extras(
    include_metadata: bool,
    express_id: u32,
    ifc_type: &str,
    global_id: Option<&str>,
    model_id: Option<&str>,
) -> Option<Value> {
    if !include_metadata {
        return None;
    }
    let mut extras = json!({ "expressId": express_id, "ifcType": ifc_type });
    let obj = extras.as_object_mut().expect("json! built an object");
    if let Some(g) = global_id {
        // EXPRESS PascalCase for the IFC attribute, per the export naming convention
        // (AGENTS.md). `expressId`/`ifcType`/`modelId` are synthetic, hence camelCase.
        obj.insert("GlobalId".to_string(), json!(g));
    }
    if let Some(m) = model_id {
        obj.insert("modelId".to_string(), json!(m));
    }
    Some(extras)
}

/// A quantized mesh's dequantization frame: local-bbox (center, half extent).
type Dequant = ([f64; 3], [f64; 3]);

/// Push the node(s) for one instanced occurrence placed by `matrix`; returns the
/// index its parent lists. With a quantized `dequant` (center, half), the dequant
/// is a non-uniform scale, and folding it into the matrix would make three.js
/// `Matrix4.decompose` mangle the rotation·scale. So the MESH node carries the
/// dequant TRS and `extras` (a raycast pick hits the mesh) under a parent that
/// carries the matrix. Both assemblers place occurrences through here.
fn push_occurrence_node(
    nodes: &mut Vec<Node>,
    mesh: u32,
    matrix: [f32; 16],
    dequant: Option<Dequant>,
    extras: Option<Value>,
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

/// Give the mesh [`push_mesh`] just wrote its `TEXCOORD_0` and textured
/// material (#7955 J5). Runs immediately after it, before any flush, so the
/// UV run lands in the same chunk as the geometry (`bv_base() + 3`).
/// `push_mesh` interned no colour material for it.
#[allow(clippy::too_many_arguments)]
fn attach_texture(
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
    let Some(material) = textures.material(materials, appearance.texture, color, key, (lit, emissive)) else {
        debug_assert!(false, "texture {} was not prepared", appearance.texture.texture_id);
        return;
    };
    let uv_off = ch.uv.len() as u32;
    ch.uv.extend_from_slice(bytemuck::cast_slice::<f32, u8>(appearance.uvs));
    let uv_acc = accessors.len() as u32;
    accessors.push(Accessor {
        buffer_view: ch.bv_base() + 3,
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

/// A minimal borrowed view of one renderable mesh for glTF assembly — lets the
/// from-bytes path (`process_geometry`) and the from-meshes path (the viewer's already
/// produced MeshData) share one assembler.
pub struct MeshView<'a> {
    pub express_id: u32,
    pub ifc_type: &'a str,
    /// IFC `GlobalId` (GUID) of this element, when known. `None` on the
    /// from-meshes path, which carries only numeric express ids.
    pub global_id: Option<&'a str>,
    pub positions: &'a [f32],
    pub normals: &'a [f32],
    pub indices: &'a [u32],
    pub color: [f32; 4],
    pub origin: [f64; 3],
    /// GPU-instancing side-channel (rep-identity + per-occurrence world transform),
    /// in the IFC **Z-up** frame. Present only on the from-bytes path (`process_geometry`);
    /// `None` on the from-meshes path (the viewer's MeshData drops it across the
    /// worker boundary) and for non-instanceable geometry. When two or more views
    /// share a `rep_identity`, the assembler emits the geometry once and places each
    /// occurrence with a node matrix. See [`assemble_glb`].
    pub instance: Option<&'a InstanceMeta>,
    /// Opt-in texture appearance (#7955 J5); `Some` only when
    /// [`GltfOptions::textures`] is set and the mesh carries a texture.
    pub appearance: Option<ViewTexture<'a>>,
    pub finish: Option<SpecularMaterial>,
}

impl MeshView<'_> {
    fn material_key(&self) -> MaterialKey {
        MaterialKey::new(self.color, self.finish)
    }
}


fn view_ok(v: &MeshView) -> bool {
    !v.indices.is_empty()
        && v.positions.len() >= 9
        && v.positions.len().is_multiple_of(3)
        && v.normals.len() == v.positions.len()
}

/// Core glTF/GLB assembler over pre-filtered mesh views.
///
/// Placement model (the fix for "all centre aligned"): each view's vertices are
/// LOCAL to its per-element `origin` (`world = origin + position`). We compute one
/// model-wide `scene_center`, bake `world - scene_center` into the f32 vertex
/// buffer, and ride the single large `scene_center` on ONE root-node translation
/// that parents every element node. This keeps vertices small (f32-precise even at
/// georef scale) AND self-contained: a consumer that ignores node transforms sees
/// the whole model uniformly offset, never each element collapsed onto the origin
/// (the failure mode of per-element `node.translation`).
///
/// `rtc_zup` is the model RTC / site-local offset (Z-up) that `process_geometry`
/// subtracted when baking vertices; the instancing path needs it to express each
/// occurrence's relative transform in the same POST-RTC frame the baked geometry
/// lives in. Pass `[0, 0, 0]` when geometry is already absolute (the from-meshes
/// path, which never instances anyway).
/// Build the glTF document, streaming geometry through `ch` (single embedded buffer for
/// GLB, or chunked external buffers for multi-buffer glTF). Returns the `Gltf` for the
/// caller to pack (GLB) or serialize (glTF); the binary lives in `ch` afterwards
/// (the `ch.pos`/`ch.norm`/`ch.idx` runs for the single-buffer case, which `pack_glb`
/// writes straight into the container, or already handed to the chunk sink).
// Cohesive builder: these are the orthogonal knobs of one glTF pass (metadata,
// model id, lit/emissive material, RTC origin, quantization) and packing them
// into a struct would not reduce the real coupling. #1427 added `emissive`.
/// The site placement to restore on a scene root, and the RTC offset that was
/// subtracted, read from a `ProcessingResult`.
///
/// Shared by all three export paths. They each build their own root, and fixing
/// only the plain one meant the same file came out kilometres apart depending
/// on whether it was large enough to stream. One reader is the cheapest way to
/// stop that recurring.
fn site_restore(result: &ProcessingResult) -> (MeshCoordinateSpace, [f64; 3], Option<Vec<f64>>) {
    frame_parts(result.frame)
}

/// [`site_restore`] for a frame that did not come off a `ProcessingResult`
/// (the from-meshes path, handed a restore matrix: #7734).
pub(super) fn frame_parts(frame: MeshFrame) -> (MeshCoordinateSpace, [f64; 3], Option<Vec<f64>>) {
    // All three read off the one frame the bake used (#7684), the same value
    // OBJ, USD and BOS restore through (`MeshFrame::to_world`). Only the
    // site-local tier removed a rotation, so only there is there one to put
    // back on the scene ROOT; `model_rtc` and `raw_ifc` still need the
    // translation restored, which is why `rtc_zup` returns unconditionally.
    let (x, y, z) = frame.rtc_offset();
    // The tag travels with them. `baked_basis_yup` used to re-derive it from
    // `site_zup.is_some()`, which is this same tier rule written a second time
    // in a second vocabulary (#4611); it now reads the tag itself.
    (frame.coordinate_space(), [x, y, z], frame.site_placement().map(|m| m.to_vec()))
}

/// Build the scene root: the model centre, plus the site placement the baker
/// removed, so the exported scene is in world coordinates.
///
/// glTF has no notion of an IFC site frame. A scene is in its own world, and
/// someone loading two georeferenced models expects them to line up.
fn scene_root(
    scene_center: [f64; 3],
    space: MeshCoordinateSpace,
    rtc_zup: [f64; 3],
    site_zup: Option<&[f64]>,
) -> (Option<[f64; 3]>, Option<[f32; 4]>) {
    // The restore is `MeshFrame::world_matrix`, the one inverse every writer
    // shares (#7734); here it is carried into the glTF axes and applied to the
    // centre the vertices were baked relative to, so the model lands rotated
    // about the right point.
    let world = crate::frame::yup_matrix4(&MeshFrame::from_parts(space, rtc_zup, site_zup).world_matrix());
    let rotated = !(0..3).all(|c| {
        (0..3).all(|r| world[c * 4 + r] == if r == c { 1.0 } else { 0.0 })
    });
    let rotation = rotated.then(|| quaternion_from_column_major(&world));
    let c = scene_center;
    let out = [
        world[0] * c[0] + world[4] * c[1] + world[8] * c[2] + world[12],
        world[1] * c[0] + world[5] * c[1] + world[9] * c[2] + world[13],
        world[2] * c[0] + world[6] * c[1] + world[10] * c[2] + world[14],
    ];
    let center_nonzero = c.iter().any(|v| v.abs() > ifc_lite_geometry::math::tol::IDENTITY_EPS);
    let translation = (center_nonzero || out.iter().any(|v| v.abs() > ifc_lite_geometry::math::tol::IDENTITY_EPS)).then_some(out);
    (translation, rotation)
}

/// Unit quaternion (x, y, z, w) from the rotation part of a column-major 4x4.
///
/// Shepperd's method: pick the largest of the four diagonal combinations so the
/// square root is never taken of something near zero, which is where the naive
/// trace formula loses precision and, at 180 degrees, its sign.
fn quaternion_from_column_major(m: &[f64; 16]) -> [f32; 4] {
    let at = |r: usize, c: usize| m[c * 4 + r];
    let (m00, m11, m22) = (at(0, 0), at(1, 1), at(2, 2));
    let trace = m00 + m11 + m22;
    let (x, y, z, w) = if trace > 0.0 {
        let s = (trace + 1.0).sqrt() * 2.0;
        ((at(2, 1) - at(1, 2)) / s, (at(0, 2) - at(2, 0)) / s, (at(1, 0) - at(0, 1)) / s, 0.25 * s)
    } else if m00 > m11 && m00 > m22 {
        let s = (1.0 + m00 - m11 - m22).sqrt() * 2.0;
        (0.25 * s, (at(0, 1) + at(1, 0)) / s, (at(0, 2) + at(2, 0)) / s, (at(2, 1) - at(1, 2)) / s)
    } else if m11 > m22 {
        let s = (1.0 + m11 - m00 - m22).sqrt() * 2.0;
        ((at(0, 1) + at(1, 0)) / s, 0.25 * s, (at(1, 2) + at(2, 1)) / s, (at(0, 2) - at(2, 0)) / s)
    } else {
        let s = (1.0 + m22 - m00 - m11).sqrt() * 2.0;
        ((at(0, 2) + at(2, 0)) / s, (at(1, 2) + at(2, 1)) / s, 0.25 * s, (at(1, 0) - at(0, 1)) / s)
    };
    let n = (x * x + y * y + z * z + w * w).sqrt();
    if n < 1e-12 {
        return [0.0, 0.0, 0.0, 1.0];
    }
    [(x / n) as f32, (y / n) as f32, (z / n) as f32, (w / n) as f32]
}

#[allow(clippy::too_many_arguments)]
fn build_gltf(
    views: &[MeshView],
    include_metadata: bool,
    model_id: Option<&str>,
    lit: bool,
    emissive: bool,
    space: MeshCoordinateSpace,
    rtc_zup: [f64; 3],
    site_zup: Option<&[f64]>,
    quantize: bool,
    ch: &mut Chunker,
) -> (Gltf, GltfStats) {
    let (lighting, frame) = ((lit, emissive), (space, rtc_zup, site_zup));
    build_gltf_with(views, include_metadata, model_id, lighting, frame, quantize, ch, TextureTable::default(), false)
}

/// Centre of the emitted geometry in world coordinates, before the root transform.
fn gltf_scene_center(visible: &[&MeshView<'_>]) -> [f64; 3] {
    let mut wmin = [f64::INFINITY; 3];
    let mut wmax = [f64::NEG_INFINITY; 3];
    for v in visible {
        let o = v.origin;
        for p in v.positions.chunks_exact(3) {
            for k in 0..3 {
                let w = p[k] as f64 + o[k];
                if w < wmin[k] {
                    wmin[k] = w;
                }
                if w > wmax[k] {
                    wmax[k] = w;
                }
            }
        }
    }
    if visible.is_empty() {
        [0.0, 0.0, 0.0]
    } else {
        [
            (wmin[0] + wmax[0]) * 0.5,
            (wmin[1] + wmax[1]) * 0.5,
            (wmin[2] + wmax[2]) * 0.5,
        ]
    }
}

/// One template, its exact occurrence indices, and its inverse world placement.
type InstancedGltfGroup<'a> = (&'a InstanceTemplate, Vec<usize>, [f64; 16]);

/// Keep exact-bit instance members; route other members through the flat path.
fn partition_gltf_instances<'a>(
    visible: &[&MeshView<'_>],
    collated: &'a ifc_lite_geometry::Collated,
) -> (Vec<usize>, Vec<InstancedGltfGroup<'a>>) {
    let mut flat: Vec<usize> = collated.flat_indices.clone();
    let mut instanced: Vec<InstancedGltfGroup<'_>> =
        Vec::with_capacity(collated.templates.len());
    for template in &collated.templates {
        // PER OCCURRENCE, matching the collator: a rigid-tier member is congruent
        // to the template but not bit-identical, so instancing it would change the
        // exported geometry — but one such member no longer costs its exact-tier
        // siblings their shared mesh. The template's own occurrence is exact
        // against itself whatever tier it was grouped under.
        let (keep, drop): (Vec<usize>, Vec<usize>) = (0..template.occurrences.len())
            .partition(|&oi| {
                let mi = template.occurrences[oi].mesh_index;
                mi == template.template_index
                    || visible[mi].instance.and_then(|m| m.canonical_transform).is_none()
            });
        // Precompute the template's inverse world placement (f64) ONCE per group;
        // every occurrence's node matrix reuses it. A missing instance side-channel
        // or a singular/degenerate template placement routes the whole group to the
        // flat path (still correct, just not instanced), as does a group left with
        // fewer than two occurrences to share.
        let m_ref_inv = (keep.len() >= 2)
            .then(|| visible[template.template_index].instance)
            .flatten()
            .filter(|_| {
                keep.iter().all(|&oi| visible[template.occurrences[oi].mesh_index].instance.is_some())
            })
            .and_then(|ti| affine_inverse(&compose_world_meta(ti)));
        match m_ref_inv {
            Some(inv) => {
                flat.extend(drop.iter().map(|&oi| template.occurrences[oi].mesh_index));
                instanced.push((template, keep, inv));
            }
            None => flat.extend(template.occurrences.iter().map(|o| o.mesh_index)),
        }
    }

    (flat, instanced)
}

/// Emit the flat remainder in its original order, sharing only safe untextured geometry.
#[allow(clippy::too_many_arguments)]
fn emit_flat_gltf(
    flat: &[usize], visible: &[&MeshView<'_>], scene_center: [f64; 3],
    quantize: bool, (lit, emissive): (bool, bool), include_metadata: bool,
    model_id: Option<&str>, ch: &mut Chunker<'_>, accessors: &mut Vec<Accessor>,
    meshes: &mut Vec<Mesh>, materials: &mut Vec<Material>,
    material_map: &mut FxHashMap<MaterialKey, u32>,
    textures: &mut TextureTable, stats: &mut GltfStats, nodes: &mut Vec<Node>,
    scene_parts: &mut SceneNodes,
) {
    // ── Pass 2: flat remainder, content-hash deduped ────────────────────────────
    // The rep-identity collator only groups geometry it can prove shareable. Many
    // models also have byte-identical BAKED meshes it does not flag (e.g. unmapped
    // repeated parts). Dedup those by local-geometry+colour content hash so they
    // still share one mesh placed by a node translation — this guarantees the
    // instanced output never regresses below the plain content-hash baseline.
    let flat_keys: Vec<FlatKey> = flat
        .iter()
        .map(|&i| {
            let mesh = visible[i];
            (geom_color_key(mesh.positions, mesh.normals, mesh.indices, mesh.color), mesh.material_key().finish_bits())
        })
        .collect();
    let mut flat_counts: FxHashMap<FlatKey, u32> = FxHashMap::default();
    for (&k, &i) in flat_keys.iter().zip(flat) {
        if visible[i].appearance.is_none() {
            *flat_counts.entry(k).or_insert(0) += 1;
        }
    }
    // Cache key -> (mesh_idx, dequant center, dequant half-extent). The dequant fields
    // are dummy on the f32 path (node scale stays `None`); on the quantized path they
    // are the per-mesh dequant the node folds in.
    let mut flat_cache: FxHashMap<FlatKey, (u32, [f64; 3], [f64; 3])> = FxHashMap::default();
    for (j, &idx) in flat.iter().enumerate() {
        let mesh = visible[idx];
        let placement = [
            mesh.origin[0] - scene_center[0],
            mesh.origin[1] - scene_center[1],
            mesh.origin[2] - scene_center[2],
        ];
        let key = flat_keys[j];
        let shared = mesh.appearance.is_none() && flat_counts.get(&key).copied().unwrap_or(1) >= 2;
        let mesh_idx;
        let translation;
        let scale;
        if quantize {
            // Quantized: never bake. Emit per-mesh-local SHORT geometry and place +
            // dequantize on the node. `placement` is pure translation, so it commutes
            // with the dequant translate: node = T(placement + center) · S(half).
            let (mi, center, half) = if shared {
                *flat_cache.entry(key).or_insert_with(|| {
                    push_mesh_quantized(
                        &mut *ch, &mut *accessors, &mut *meshes,
                        &mut *materials, &mut *material_map, mesh, lit, emissive, &mut *stats,
                    )
                })
            } else {
                push_mesh_quantized(
                    &mut *ch, &mut *accessors, &mut *meshes,
                    &mut *materials, &mut *material_map, mesh, lit, emissive, &mut *stats,
                )
            };
            mesh_idx = mi;
            translation = Some([
                placement[0] + center[0],
                placement[1] + center[1],
                placement[2] + center[2],
            ]);
            scale = Some(half);
        } else if shared {
            // Repeated baked geometry: emit LOCAL once, place via node translation.
            let (mi, _, _) = *flat_cache.entry(key).or_insert_with(|| {
                let mi = push_mesh(
                    &mut *ch, &mut *accessors, &mut *meshes,
                    &mut *materials, &mut *material_map, mesh, [0.0, 0.0, 0.0], lit, emissive, &mut *stats,
                );
                (mi, [0.0; 3], [0.0; 3])
            });
            mesh_idx = mi;
            translation = placement.iter().any(|c| c.abs() > ifc_lite_geometry::math::tol::IDENTITY_EPS).then_some(placement);
            scale = None;
        } else {
            // Singleton: bake world-minus-center into the vertices, identity node.
            mesh_idx = push_mesh(
                &mut *ch, &mut *accessors, &mut *meshes,
                &mut *materials, &mut *material_map, mesh, placement, lit, emissive, &mut *stats,
            );
            if let Some(appearance) = mesh.appearance {
                attach_texture(
                    &mut *ch, &mut *accessors, &mut meshes[mesh_idx as usize], &mut *materials, &mut *textures,
                    appearance, mesh.color, mesh.material_key(), (lit, emissive),
                );
            }
            translation = None;
            scale = None;
        }
        let node_idx = nodes.len() as u32;
        nodes.push(Node {
            name: None,
            rotation: None,
            mesh: Some(mesh_idx),
            children: None,
            translation,
            scale,
            matrix: None,
            extras: node_extras(include_metadata, mesh.express_id, mesh.ifc_type, mesh.global_id, model_id),
        });
        scene_parts.push(node_idx, mesh.express_id, mesh.global_id);
    }
}

/// Emit one mesh per exact geometry and material bucket, then place its occurrences.
#[allow(clippy::too_many_arguments)]
fn emit_instanced_gltf(
    instanced: Vec<InstancedGltfGroup<'_>>,
    visible: &[&MeshView<'_>], scene_center: [f64; 3],
    (space, rtc_zup, site_zup): (MeshCoordinateSpace, [f64; 3], Option<&[f64]>),
    quantize: bool, (lit, emissive): (bool, bool), include_metadata: bool,
    model_id: Option<&str>, ch: &mut Chunker<'_>, accessors: &mut Vec<Accessor>,
    meshes: &mut Vec<Mesh>, materials: &mut Vec<Material>,
    material_map: &mut FxHashMap<MaterialKey, u32>,
    stats: &mut GltfStats, nodes: &mut Vec<Node>, scene_parts: &mut SceneNodes,
) {
    // ── Pass 2: instanced templates ─────────────────────────────────────────────
    for (template, keep, m_ref_inv) in instanced {
        // glTF materials ride the mesh primitive, not the node, but the collator
        // groups by geometry only (`rep_identity` excludes colour). Split the
        // occurrences by material so each group shares the correct colour and finish.
        let t_view = visible[template.template_index];
        let t_origin_yup = t_view.origin;
        // First-seen material order keeps the emitted mesh/material/node
        // ordering deterministic (HashMap iteration order is not).
        let mut bucket_order: Vec<MaterialKey> = Vec::new();
        let mut by_material: FxHashMap<MaterialKey, Vec<usize>> = FxHashMap::default();
        for &oi in &keep {
            let key = visible[template.occurrences[oi].mesh_index].material_key();
            by_material
                .entry(key)
                .or_insert_with(|| {
                    bucket_order.push(key);
                    Vec::new()
                })
                .push(oi);
        }
        for key in &bucket_order {
            let bucket = &by_material[key];
            let bucket_view = visible[template.occurrences[bucket[0]].mesh_index];
            // The shared mesh: the template's LOCAL geometry (vertex_offset = 0,
            // relative to the template origin) with the bucket material.
            let tmpl_mesh = MeshView {
                express_id: t_view.express_id,
                ifc_type: t_view.ifc_type,
                global_id: t_view.global_id,
                positions: t_view.positions,
                normals: t_view.normals,
                indices: t_view.indices,
                color: bucket_view.color,
                finish: bucket_view.finish,
                origin: t_view.origin,
                instance: None,
                appearance: None,
            };
            // Push the shared template once. Quantized returns the per-mesh dequant the
            // occurrence nodes need; f32 bakes nothing (`vertex_offset = 0`).
            let (mesh_idx, dequant) = if quantize {
                let (mi, center, half) = push_mesh_quantized(
                    &mut *ch, &mut *accessors,
                    &mut *meshes, &mut *materials, &mut *material_map, &tmpl_mesh, lit, emissive, &mut *stats,
                );
                (mi, Some((center, half)))
            } else {
                let mi = push_mesh(
                    &mut *ch, &mut *accessors,
                    &mut *meshes, &mut *materials, &mut *material_map, &tmpl_mesh,
                    [0.0, 0.0, 0.0], lit, emissive, &mut *stats,
                );
                (mi, None)
            };
            for &oi in bucket {
                let occ = &template.occurrences[oi];
                let occ_view = visible[occ.mesh_index];
                // Safe: the partition only kept this group when every occurrence has
                // an instance side-channel and the template inverse exists.
                let occ_meta = occ_view.instance.expect("instanced occurrence has InstanceMeta");
                let matrix = occurrence_node_matrix(
                    occ_meta, &m_ref_inv, space, rtc_zup, site_zup, t_origin_yup, scene_center,
                );
                let extras = node_extras(include_metadata, occ_view.express_id, occ_view.ifc_type, occ_view.global_id, model_id);
                let node_idx = push_occurrence_node(&mut *nodes, mesh_idx, matrix, dequant, extras);
                scene_parts.push(node_idx, occ_view.express_id, occ_view.global_id);
            }
        }
    }
}

/// Collate renderable untextured occurrences in the baked Y-up frame.
fn collate_gltf_views(
    visible: &[&MeshView<'_>],
    space: MeshCoordinateSpace,
    rtc_zup: [f64; 3],
    site_zup: Option<&[f64]>,
) -> ifc_lite_geometry::Collated {
    // ── Pass 1.5: collate by representation identity ────────────────────────────
    // Group occurrences that share a representation (IfcMappedItem / repeated
    // geometry) so the geometry is emitted ONCE and each occurrence is placed with a
    // node matrix — the size win on repetitive models (50-85% fewer vertices). This
    // is the SAME rep-identity grouping the GPU/native instancing path uses;
    // content-hashing the BAKED f32 vertices cannot recover these repeats because
    // per-occurrence placement bakes distinct float positions. Meshes without usable
    // instance metadata (the from-meshes path, non-instanceable void-cut elements,
    // singletons) fall to `flat_indices` and keep the self-contained
    // world-minus-center bake above.
    let refs: Vec<InstanceMeshRef> = visible
        .iter()
        .map(|m| InstanceMeshRef {
            positions: m.positions,
            normals: m.normals,
            indices: m.indices,
            origin: m.origin,
            instance_meta: if m.appearance.is_some() { None } else { m.instance },
            entity_id: m.express_id,
            color: m.color,
            // Encoder-only field: this path calls `collate_refs`, never the IFNS
            // encoder, so nothing here reads it.
            item_id: None,
        })
        .collect();
    // rtc [0,0,0]: this path keeps the RAW pre-RTC relative transforms and applies
    // its own `T(-rtc)·rel·T(rtc)` conjugation per occurrence in
    // `occurrence_node_matrix` (it has the Z-up model rtc there). Passing the rtc
    // here too would conjugate twice. The wasm GPU-shard path, which consumes the
    // relative transform directly (no downstream conjugation), passes the real rtc.
    //
    // `baked_basis = S_YUP · Rᵀ · T(-rtc_zup)`: exactly the conjugation
    // `occurrence_node_matrix` applies to the same `rel` (see gltf/matrix.rs),
    // because the reconstruction check has to compare in the frame the BAKED
    // positions are actually in. Three conversions separate the two:
    //  • Y-up: `visible`'s positions/origin were already converted Z-up→Y-up before
    //    this function was entered — `with_result_views` (this file) runs
    //    `crate::frame::to_yup_in_place` over every visible mesh in `result` and only
    //    then hands the borrowed `MeshView`s here, so the conversion is NOT visible in
    //    `build_gltf` itself. `InstanceMeta.transform` (hence `rel`) stays Z-up.
    //  • RTC: `rel` is PRE-RTC here (this path passes `rtc = [0,0,0]` above), while
    //    the baked positions are POST-RTC. The residual that leaves is
    //    `(R_rel - I) · rtc` — zero for a translated-only sibling, but hundreds of
    //    kilometres for a ROTATED one at national-grid magnitude, so `S_YUP` alone
    //    rejected every rotated group on a georeferenced model.
    //  • Site rotation: in the `site_local` tier the baker ALSO applied the site
    //    placement's inverse rotation to every position (#4118). The residual that
    //    leaves is `(I - Rᵀ) · d` for a sibling `d` metres away — 3.5 m for a 6 m
    //    sibling under a 34 degree yaw, far over any tolerance — so a yawed site
    //    instanced nothing at all. `site_zup` is `Some` exactly in that tier;
    //    `baked_basis_yup` folds it in and is the identity's neighbour otherwise.
    // Without all three terms the check reads a frame mismatch as a #3666 collision
    // and drops the whole group to flat.
    let baked_basis = Matrix4::from_row_slice(&matrix::baked_basis_yup(space, rtc_zup, site_zup));
    collate_refs_in_basis(&refs, 2, [0.0, 0.0, 0.0], Some(&baked_basis))
}

/// [`build_gltf`] with the textures `TextureTable::prepare` validated and
/// encoded for `views` (#7955 J5). Textured views are emitted as singletons:
/// never collated into an instanced group and never content-deduped, so a
/// texture can neither be lost to nor leak into an untextured twin.
#[allow(clippy::too_many_arguments)]
fn build_gltf_with(
    views: &[MeshView],
    include_metadata: bool,
    model_id: Option<&str>,
    (lit, emissive): (bool, bool),
    (space, rtc_zup, site_zup): (MeshCoordinateSpace, [f64; 3], Option<&[f64]>),
    quantize: bool,
    ch: &mut Chunker,
    mut textures: TextureTable,
    name_by_global_id: bool,
) -> (Gltf, GltfStats) {
    // Pre-filter once so both passes (centre, then bake) see exactly the same set.
    let visible: Vec<&MeshView> = views.iter().filter(|v| view_ok(v)).collect();

    let scene_center = gltf_scene_center(&visible);

    // Binary blobs, concatenated as [positions | normals | indices].

    let mut materials: Vec<Material> = Vec::new();
    let mut material_map: FxHashMap<MaterialKey, u32> = FxHashMap::default();

    let mut accessors: Vec<Accessor> = Vec::new();
    let mut meshes: Vec<Mesh> = Vec::new();
    let mut nodes: Vec<Node> = Vec::new();
    let mut scene_parts = SceneNodes::new(name_by_global_id);

    let mut stats = GltfStats { meshes: 0, vertices: 0, triangles: 0, materials: 0, unverified_instance_groups: 0 };

    let collated = collate_gltf_views(&visible, space, rtc_zup, site_zup);

    let (flat, instanced) = partition_gltf_instances(&visible, &collated);

    emit_flat_gltf(
        &flat, &visible, scene_center, quantize, (lit, emissive), include_metadata,
        model_id, &mut *ch, &mut accessors, &mut meshes, &mut materials,
        &mut material_map, &mut textures, &mut stats, &mut nodes, &mut scene_parts,
    );
    emit_instanced_gltf(
        instanced, &visible, scene_center, (space, rtc_zup, site_zup), quantize,
        (lit, emissive), include_metadata, model_id, &mut *ch, &mut accessors,
        &mut meshes, &mut materials, &mut material_map, &mut stats, &mut nodes,
        &mut scene_parts,
    );
    stats.materials = materials.len();

    // Single root node carries the model-wide centre (omitted when ~zero) and
    // parents every part node, so the scene has exactly one top-level node;
    // or, opted in, one such node per element (#9011, `SceneNodes`).
    let (root_translation, site_rotation) = scene_root(scene_center, space, rtc_zup, site_zup);
    let scene_nodes = scene_parts.finish(&mut nodes, root_translation, site_rotation);

    // Flush the final (or only) chunk. The 4 GiB-per-buffer guard lives in `flush`; for
    // the single-buffer GLB path this is the same assert (and message) as before, so the
    // worker's `OutputTooLarge` classifier still matches. The container total (JSON +
    // framing) is guarded separately in `pack_glb`.
    ch.flush();
    textures.embed_images(ch);

    let asset_extras = if include_metadata {
        Some(json!({
            "meshCount": stats.meshes,
            "vertexCount": stats.vertices,
            "triangleCount": stats.triangles,
        }))
    } else {
        None
    };

    let gltf = Gltf {
        asset: Asset { version: "2.0", generator: "IFC-Lite", extras: asset_extras },
        scene: 0,
        scenes: vec![Scene { nodes: scene_nodes }],
        nodes,
        meshes,
        materials: if materials.is_empty() { None } else { Some(materials) },
        accessors,
        buffer_views: std::mem::take(&mut ch.buffer_views),
        buffers: std::mem::take(&mut ch.buffers),
        extensions_used: {
            let mut ext: Vec<&'static str> = Vec::new();
            // Emissive suppresses unlit (mutually exclusive; see make_material).
            if !lit && !emissive && stats.materials > 0 {
                ext.push("KHR_materials_unlit");
            }
            if quantize {
                ext.push("KHR_mesh_quantization");
            }
            (!ext.is_empty()).then_some(ext)
        },
        // `KHR_mesh_quantization` is hard-required: a loader without it cannot read the
        // SHORT-normalized attributes at all.
        extensions_required: quantize.then(|| vec!["KHR_mesh_quantization"]),
        textures: textures.into_json(),
    };

    (gltf, stats)
}

/// Export the render geometry in `content` as a binary **GLB**.
///
/// Fail-closed: an empty visible mesh set is [`ExportError::NoRenderGeometry`],
/// never a zero-mesh GLB. That GLB is not valid glTF (its `accessors`,
/// `bufferViews`, `meshes` and `nodes` are empty arrays where the schema says
/// `minItems: 1`, and `buffers[0].byteLength` is 0 where it says `minimum: 1`),
/// so success implies the artifact contains at least one mesh and every caller
/// (CLI, MCP, SDK, viewer, direct Rust) inherits the guard. Every from-bytes GLB
/// entry point refuses it the same way (#4685).
pub fn try_export_glb(content: &[u8], opts: &GltfOptions) -> Result<Vec<u8>, ExportError> {
    try_export_glb_with_stats(content, opts).map(|(glb, _)| glb)
}

/// Like [`try_export_glb`] but also returns coverage stats. Meshes the model from bytes.
///
/// Inputs at or above the streaming threshold (default 64 MB, native override
/// `IFC_LITE_GLB_STREAM_THRESHOLD_MB`, `0` disables) route to the bounded
/// two-pass assembler ([`try_export_glb_streaming_bounded`]) so a large model
/// never materializes all of its `MeshData` at once (the wasm-OOM fix). Small
/// models keep the in-memory instanced assembler.
///
/// Beyond the [`ExportError::NoRenderGeometry`] guard, a large input that would
/// exceed the glTF 4 GiB single-GLB limit returns [`ExportError::TooLarge`]
/// instead of panicking: the bounded path fails fast after pass 1, so a caller
/// can fall back to [`export_gltf_streaming`] without catching a panic (#1516).
///
/// A SUB-THRESHOLD input (default < 64 MB) keeps the in-memory instanced
/// assembler, which retains the historical 4 GiB `pack_glb` assert. That bound is
/// only reachable if such a small file meshed to over 4 GiB of GLB (a ~64x
/// expansion, not observed in practice); a caller that must be panic-proof even
/// then can force the checked bounded path with
/// `IFC_LITE_GLB_STREAM_THRESHOLD_MB=1`.
pub fn try_export_glb_with_stats(
    content: &[u8],
    opts: &GltfOptions,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    if content.len() >= glb_stream_threshold_bytes() {
        return try_export_glb_streaming_bounded(content, opts);
    }
    export_glb_in_memory(content, opts, None)
}

/// Like [`try_export_glb_with_stats`] but reuses a pre-built entity index — for a
/// caller that also runs the attribute pass ([`crate::stream_export_model_with_index`])
/// over the same bytes, `build_entity_index` once and share it across both. `index`
/// MUST be built from the same `content`; output is byte-identical to
/// `try_export_glb_with_stats` below the streaming threshold. NOTE: this path always
/// uses the in-memory assembler (the bounded two-pass path rebuilds its own index per
/// pass and cannot reuse this one); a native caller that needs bounded memory on a
/// large model should call [`try_export_glb_streaming_bounded_with_index`] directly.
pub fn try_export_glb_with_stats_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    export_glb_in_memory(content, opts, Some(index))
}

fn export_glb_in_memory(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    let req = ProcessingRequest::full_pass()
        .quality(opts.tessellation_quality)
        .layer_slicing(opts.layer_slicing);
    let req = match index {
        Some(index) => req.index(index),
        None => req,
    };
    let mut finishes = CollectFinishes::default();
    let features = req.features.finishes(true);
    let result = process(content, &req.features(features), &mut finishes);
    try_export_glb_from_result(result, opts, &finishes.0)
}


/// Build the Y-up `MeshView`s + RTC offset from a `ProcessingResult` and run `f` over
/// them. Shared by the GLB (`try_export_glb_from_result`) and multi-buffer
/// (`export_gltf_streaming_from_result`) paths; the views borrow scratch that lives only
/// for `f`'s duration.
fn with_result_views<R>(
    mut result: ProcessingResult,
    finishes: &[Option<SpecularMaterial>],
    opts: &GltfOptions,
    f: impl FnOnce(&[MeshView], MeshCoordinateSpace, [f64; 3], Option<&[f64]>) -> R,
) -> R {
    // `process_geometry` emits the producer-native IFC **Z-up** frame (the Z-up→Y-up
    // swap normally happens at the wasm FFI, which this path never crosses). glTF
    // mandates +Y-up, so convert each visible mesh to Y-up — positions/normals
    // rotated, winding preserved, origin rotated — matching the viewer/legacy output.
    //
    // The visible indices are collected first so the immutable visibility borrow ends
    // before the in-place mutation; then each visible mesh is converted to Y-up IN PLACE
    // (no allocation of a full second copy of the model's geometry — the old `Vec<YUpMesh>`
    // held +1× the whole model resident for the entire assembly). `result` is owned and
    // dropped after `f`, so the mutation is invisible to any other consumer.
    let filter = VisibilityFilter::new(opts);
    let vis_idx: Vec<usize> = result
        .meshes
        .iter()
        .enumerate()
        .filter(|(_, m)| filter.visible(m))
        .map(|(i, _)| i)
        .collect();
    for &i in &vis_idx {
        let m = &mut result.meshes[i];
        crate::frame::to_yup_in_place(&mut m.positions, &mut m.normals, &mut m.indices, &mut m.origin);
    }
    let views: Vec<MeshView> = vis_idx
        .iter()
        .map(|&i| {
            let m = &result.meshes[i];
            MeshView {
                express_id: m.express_id,
                ifc_type: &m.ifc_type,
                global_id: m.global_id.as_deref(),
                positions: &m.positions,
                normals: &m.normals,
                indices: &m.indices,
                color: m.color,
                finish: finishes.get(i).copied().flatten(),
                origin: m.origin,
                // Z-up instancing side-channel; rep-identity grouping is frame- and
                // bake-invariant (the assembler conjugates the transform into Y-up). Left
                // untouched by the in-place swap above, exactly as before.
                instance: m.instance.as_ref(),
                #[cfg(feature = "gltf-textures")]
                appearance: m.texture.as_ref().filter(|_| opts.textures).map(|texture| ViewTexture {
                    uvs: m.uvs.as_deref().unwrap_or_default(),
                    texture,
                }),
                #[cfg(not(feature = "gltf-textures"))]
                appearance: None,
            }
        })
        .collect();
    // RTC / site-local offset the baker subtracted (Z-up); the instancing path needs
    // it to place occurrences in the same POST-RTC frame the baked geometry lives in.
    let (space, rtc_zup, site_zup) = site_restore(&result);
    f(&views, space, rtc_zup, site_zup.as_deref())
}

/// Every glTF assembler (both GLB paths and the multi-buffer glTF) refuses
/// on the crate's one empty-export rule: a build with no mesh is not a valid
/// glTF (see [`try_export_glb`]), so it is an error rather than an artifact.
fn refuse_empty(stats: &GltfStats) -> Result<(), ExportError> {
    crate::error::require_render_geometry(stats.meshes)
}

/// The in-memory assembler behind both `try_export_glb_with_stats*` entry points.
/// The empty-set refusal is decided on the build's own stats, before packing.
fn try_export_glb_from_result(
    result: ProcessingResult,
    opts: &GltfOptions,
    finishes: &[Option<SpecularMaterial>],
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    #[cfg(not(feature = "gltf-textures"))]
    opts.refuse_textures("glTF texture support is disabled in this build")?;
    if opts.quantize {
        opts.refuse_textures("quantize")?;
    }
    with_result_views(result, finishes, opts, |views, space, rtc_zup, site_zup| {
        let textured = views.iter().filter_map(|v| v.appearance.map(|a| (v.express_id, v.positions.len(), a)));
        let textures = TextureTable::prepare(textured)?;
        let mut ch = Chunker::new(if opts.quantize { 8 } else { 12 }, usize::MAX, None);
        let (gltf, stats) = build_gltf_with(
            views, opts.include_metadata, opts.model_id.as_deref(), (opts.lit, opts.emissive),
            (space, rtc_zup, site_zup), opts.quantize, &mut ch, textures, opts.name_by_global_id,
        );
        refuse_empty(&stats)?;
        let json = serde_json::to_vec(&gltf).expect("glTF JSON serializes");
        Ok((pack_glb(&json, &[&ch.pos, &ch.norm, &ch.idx, &ch.uv, &ch.img]), stats))
    })
}

/// One finished external buffer of a multi-buffer glTF export.
pub struct GltfBuffer {
    /// The buffer's `uri` in the `.gltf` — write it as a sibling file / S3 object.
    pub name: String,
    /// The `.bin` payload. Dropped after the sink returns, so peak memory stays bounded.
    pub bytes: Vec<u8>,
}

/// Export a model as a **multi-buffer glTF**: the `.gltf` JSON (returned) plus one
/// or more external `.bin` buffers, each kept under `chunk_cap` bytes (well below the
/// 4 GiB glTF limit), so a model of ANY size loads as one logical model. Each finished
/// buffer is handed to `sink` and dropped, so peak memory is ~one chunk, not the whole
/// model — this is the path for models too large for a single GLB (`try_export_glb*` stays
/// the smaller-model path). Compose with `GltfOptions.quantize` to shrink first.
///
/// Fail-closed like every GLB entry point: an empty visible mesh set is
/// [`ExportError::NoRenderGeometry`], never a `.gltf` with empty `meshes`,
/// `nodes` and `buffers` (glTF schema `minItems: 1`). Nothing reaches `sink`
/// in that case, because an empty chunk is never flushed (#7695,
/// EXPORT-GEOM-9).
pub fn export_gltf_streaming(
    content: &[u8],
    opts: &GltfOptions,
    chunk_cap: usize,
    sink: impl FnMut(GltfBuffer),
) -> Result<Vec<u8>, ExportError> {
    export_gltf_streaming_impl(content, opts, None, chunk_cap, sink)
}

/// Like [`export_gltf_streaming`] but reuses a pre-built entity index instead of
/// scanning `content` again on EACH of its two passes. A caller that already
/// built the index — e.g. to share with the attribute pass
/// ([`crate::stream_export_model_with_index`]) — passes it here to remove the
/// redundant SIMD scans on the large models this path targets (#1516). `index`
/// MUST come from [`build_entity_index`](crate::build_entity_index) over the same
/// `content`; output is byte-identical to [`export_gltf_streaming`].
pub fn export_gltf_streaming_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
    chunk_cap: usize,
    sink: impl FnMut(GltfBuffer),
) -> Result<Vec<u8>, ExportError> {
    export_gltf_streaming_impl(content, opts, Some(index), chunk_cap, sink)
}

fn export_gltf_streaming_impl(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    chunk_cap: usize,
    mut sink: impl FnMut(GltfBuffer),
) -> Result<Vec<u8>, ExportError> {
    opts.refuse_textures("multi-buffer glTF")?;
    // Bounded memory: drive the streaming geometry API with `retain_emitted_meshes: false`
    // so meshes are never accumulated — peak input is one batch, not the whole model.
    // Two passes over the same (deterministic) mesh stream:
    //   pass 1 — the Y-up world AABB for `scene_center` (a precision-centering device, so
    //            any value is correct; the exact one keeps baked f32 magnitudes small);
    //   pass 2 — bake + encode each mesh as a flat node into the chunker, dropping it.
    // Instancing/content-dedup is skipped: this path pushes every mesh with no
    // cache. World geometry is identical either way (instancing is only a dedup
    // of repeated placements), so what it costs is size, not correctness.
    // `plan_bounded_glb` -- the single-GLB bounded path -- does both; the
    // decision needs a plan rather than co-resident vertices, and that path
    // keeps one. This one does not.
    // A shared `index` (when present) is injected into BOTH passes' request so
    // neither re-scans `content` for its entity index (#1516).
    let stream_request = || streamed_request(opts, &index);
    let finish_request = stream_request();
    let finish_features = finish_request.features.finishes(true);
    let filter = VisibilityFilter::new(opts);
    // One reusable Y-up scratch for BOTH passes (they run sequentially, so the mutable
    // borrow never overlaps) instead of 3 fresh allocations per mesh per pass.
    let mut yscratch = crate::frame::YUpScratch::new();

    let mut wmin = [f64::INFINITY; 3];
    let mut wmax = [f64::NEG_INFINITY; 3];
    // Pass 1's result carries `site_transform` and the RTC offset. Dropping it
    // is why this path kept emitting the site-local frame after the plain path
    // stopped, so the same file moved when it grew past the streaming
    // threshold.
    let meta_result = process(
        content,
        &stream_request(),
        &mut OnBatch::new(|batch, _, _| {
            for m in batch {
                if !filter.visible(m) {
                    continue;
                }
                crate::frame::to_yup_into(&mut yscratch, &m.positions, &m.normals, &m.indices, m.origin);
                let y = &yscratch;
                for p in y.positions.chunks_exact(3) {
                    for k in 0..3 {
                        let w = p[k] as f64 + y.origin[k];
                        wmin[k] = wmin[k].min(w);
                        wmax[k] = wmax[k].max(w);
                    }
                }
            }
        }),
    );
    let scene_center = if wmin[0].is_finite() {
        [
            (wmin[0] + wmax[0]) * 0.5,
            (wmin[1] + wmax[1]) * 0.5,
            (wmin[2] + wmax[2]) * 0.5,
        ]
    } else {
        [0.0; 3]
    };

    let mut accessors: Vec<Accessor> = Vec::new();
    let mut meshes: Vec<Mesh> = Vec::new();
    let mut nodes: Vec<Node> = Vec::new();
    let mut materials: Vec<Material> = Vec::new();
    let mut material_map: FxHashMap<MaterialKey, u32> = FxHashMap::default();
    let mut scene_parts = SceneNodes::new(opts.name_by_global_id);
    let mut stats = GltfStats { meshes: 0, vertices: 0, triangles: 0, materials: 0, unverified_instance_groups: 0 };
    let mut adapt = |name: String, bytes: Vec<u8>| sink(GltfBuffer { name, bytes });
    let mut ch = Chunker::new(if opts.quantize { 8 } else { 12 }, chunk_cap, Some(&mut adapt));

    process(
        content,
        &finish_request.features(finish_features),
        &mut OnFinishedBatch::new(|batch, finishes| {
            for (i, m) in batch.iter().enumerate() {
                if !filter.visible(m) {
                    continue;
                }
                crate::frame::to_yup_into(&mut yscratch, &m.positions, &m.normals, &m.indices, m.origin);
                let y = &yscratch;
                let view = MeshView {
                    express_id: m.express_id,
                    ifc_type: &m.ifc_type,
                    global_id: m.global_id.as_deref(),
                    positions: &y.positions,
                    normals: &y.normals,
                    indices: &y.indices,
                    color: m.color,
                    finish: finishes[i],
                    origin: y.origin,
                    instance: None,
                    appearance: None,
                };
                if !view_ok(&view) {
                    continue;
                }
                let placement = [
                    y.origin[0] - scene_center[0],
                    y.origin[1] - scene_center[1],
                    y.origin[2] - scene_center[2],
                ];
                let mesh_idx;
                let translation;
                let scale;
                if opts.quantize {
                    let (mi, center, half) = push_mesh_quantized(
                        &mut ch, &mut accessors, &mut meshes, &mut materials,
                        &mut material_map, &view, opts.lit, opts.emissive, &mut stats,
                    );
                    mesh_idx = mi;
                    translation = Some([
                        placement[0] + center[0],
                        placement[1] + center[1],
                        placement[2] + center[2],
                    ]);
                    scale = Some(half);
                } else {
                    mesh_idx = push_mesh(
                        &mut ch, &mut accessors, &mut meshes, &mut materials,
                        &mut material_map, &view, placement, opts.lit, opts.emissive, &mut stats,
                    );
                    translation = None;
                    scale = None;
                }
                let node_idx = nodes.len() as u32;
                nodes.push(Node {
                    name: None,
                    rotation: None,
                    mesh: Some(mesh_idx),
                    children: None,
                    translation,
                    scale,
                    matrix: None,
                    extras: node_extras(
                        opts.include_metadata, m.express_id, &m.ifc_type,
                        m.global_id.as_deref(), opts.model_id.as_deref(),
                    ),
                });
                scene_parts.push(node_idx, m.express_id, m.global_id.as_deref());
            }
        }),
    );
    stats.materials = materials.len();
    // Decided before the final flush, so a refused export hands `sink` nothing.
    refuse_empty(&stats)?;

    // Single root node carries the model-wide centre and parents every element node.
    let (root_translation, site_rotation) = {
        let (space, rtc_zup, site_zup) = site_restore(&meta_result);
        scene_root(scene_center, space, rtc_zup, site_zup.as_deref())
    };
    let scene_nodes = scene_parts.finish(&mut nodes, root_translation, site_rotation);
    ch.flush();

    let asset_extras = opts.include_metadata.then(|| {
        json!({
            "meshCount": stats.meshes,
            "vertexCount": stats.vertices,
            "triangleCount": stats.triangles,
        })
    });
    let gltf = Gltf {
        asset: Asset { version: "2.0", generator: "IFC-Lite", extras: asset_extras },
        scene: 0,
        scenes: vec![Scene { nodes: scene_nodes }],
        nodes,
        meshes,
        materials: if materials.is_empty() { None } else { Some(materials) },
        accessors,
        buffer_views: std::mem::take(&mut ch.buffer_views),
        buffers: std::mem::take(&mut ch.buffers),
        extensions_used: {
            let mut ext: Vec<&'static str> = Vec::new();
            // Emissive suppresses unlit (mutually exclusive; see make_material).
            if !opts.lit && !opts.emissive && stats.materials > 0 {
                ext.push("KHR_materials_unlit");
            }
            if opts.quantize {
                ext.push("KHR_mesh_quantization");
            }
            (!ext.is_empty()).then_some(ext)
        },
        extensions_required: opts.quantize.then(|| vec!["KHR_mesh_quantization"]),
        textures: GltfTextures::default(),
    };
    Ok(serde_json::to_vec(&gltf).expect("glTF JSON serializes"))
}

// ── Bounded-memory single-GLB export ─────────────────────────────────────────

/// Per-mesh record from the metadata streaming pass: everything the glTF JSON
/// needs, WITHOUT the vertex bytes (those are re-streamed and written directly
/// into the output on the second pass).
struct StreamedMeshMeta {
    express_id: u32,
    /// Interned per export (Arc<str>): IFC type names come from a tiny fixed set, so the
    /// bounded plan holds one shared allocation per distinct type instead of one String
    /// clone per mesh — the path that exists to bound memory keeps its metadata small.
    ifc_type: Arc<str>,
    global_id: Option<String>,
    color: [f32; 4],
    /// Y-up per-element origin (world = origin + position).
    origin: [f64; 3],
    nverts: u32,
    nidx: u32,
    /// Local (pre-bake) f32 position bbox. Because `x as f32` is monotonic, the
    /// baked accessor min/max equal `(local as f64 + vertex_offset) as f32`
    /// exactly — no second pass needed to fill the JSON.
    local_min: [f32; 3],
    local_max: [f32; 3],
    /// Content-dedup key (local geometry + colour), same as the in-memory flat path.
    key: u128,
    /// `Some(write)` when this occurrence emits geometry bytes on pass 2;
    /// `None` when it shares a previously emitted mesh (content-hash dedup).
    write: Option<StreamedWrite>,
}

/// Byte destinations (offsets WITHIN each run) + bake parameters for one emitted mesh.
struct StreamedWrite {
    pos_off: u64,
    norm_off: u64,
    idx_off: u64,
    /// f32 path: added to each position (f64) before the f32 downcast:
    /// `origin - scene_center` for singletons, zero for shared meshes.
    vertex_offset: [f64; 3],
    /// Quantized path: `(center, half, small_indices)` for the SHORT encoding
    /// (the node carries the dequant); `vertex_offset` is unused when set.
    quant: Option<([f64; 3], [f64; 3], bool)>,
}

/// Input-size threshold (bytes) above which `try_export_glb_with_stats` uses the
/// bounded streaming assembler instead of the in-memory instanced one.
/// `IFC_LITE_GLB_STREAM_THRESHOLD_MB` overrides on native (`0` disables
/// streaming entirely); wasm has no environment, so the default always applies
/// there — which is the point: the wasm path must never build the whole model
/// in memory for large inputs.
fn glb_stream_threshold_bytes() -> usize {
    // 64 MB: 2x under the smallest input reported to trap the wasm heap (131 MB).
    // The streaming path used to lose rep-identity dedup, which was a second
    // reason to keep mid-size models in memory; it no longer does.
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

/// GLB container size in bytes: the 12-byte file header + the JSON chunk (8-byte
/// chunk header + 4-aligned payload) + the BIN chunk (8-byte chunk header +
/// 4-aligned payload). Computed in u64 so an oversize model never truncates on
/// wasm32 (32-bit `usize`) — the projected size has to stay a reliable > 4 GiB
/// signal (#1516). Matches the layout `write_bounded_glb`/`pack_glb` emit.
fn glb_container_size(json_len: u64, bin_total: u64) -> u64 {
    let json_pad = (4 - (json_len % 4)) % 4;
    let bin_pad = (4 - (bin_total % 4)) % 4;
    12 + 8 + (json_len + json_pad) + 8 + (bin_total + bin_pad)
}

/// Projected size of the single-GLB export for a model, computed from pass 1
/// only (no output allocation) — issue #1516. A caller uses it to pick single
/// GLB vs multi-buffer glTF ([`export_gltf_streaming`]) WITHOUT the historical
/// "attempt the GLB, catch the 4 GiB panic, re-run as multi-buffer" dance.
#[derive(Debug, Clone, Copy)]
pub struct GlbSizeProjection {
    /// Projected total GLB container size in bytes (padded JSON + padded BIN +
    /// chunk headers). Exact when it fits; a lower bound once oversize (the
    /// truncated buffer numbers in the discarded JSON make it marginally short).
    pub total_bytes: u64,
    /// Projected BIN payload (positions + normals + indices), the value checked
    /// against the glTF 4 GiB per-buffer limit. Always exact (u64, no truncation).
    pub bin_bytes: u64,
    /// `false` when the projected GLB would exceed the glTF 32-bit (4 GiB) limit
    /// — route to [`export_gltf_streaming`] (multi-buffer) instead.
    pub fits_single_glb: bool,
    /// Coverage of the projected export (post content-dedup mesh/vertex/tri counts).
    pub stats: GltfStats,
}

/// Bounded-memory single-**GLB** export: two passes over the deterministic mesh
/// stream (`retain_emitted_meshes: false`, peak input = one batch).
///
/// Pass 1 ([`plan_bounded_glb`]) records per-mesh METADATA only (counts, local
/// bbox, colour, ids, content-hash) plus the world AABB; the complete glTF JSON
/// is then built and the final GLB `Vec` is preallocated at its exact container
/// size. Pass 2 ([`write_bounded_glb`]) re-streams the same meshes and bakes
/// their bytes straight into the output at precomputed offsets. Peak memory = the
/// final artifact + one batch + metadata — never the whole model's `MeshData`,
/// never a growing three-run scratch, and never a second full copy from a final
/// concatenation. With [`GltfOptions::single_pass_budget_bytes`] set, pass 1
/// also keeps each distinct shape it meshes, up to that budget; if every shape
/// fits, pass 2 writes from them instead of meshing again, and peak memory adds
/// the kept shapes.
///
/// Fail-closed on both ends, decided after pass 1 so neither costs the second
/// meshing pass or the output allocation: an empty visible set returns
/// [`ExportError::NoRenderGeometry`] (see [`try_export_glb`] for why a zero-mesh
/// GLB is not a valid artifact, #4685), and a projected GLB over the glTF 4 GiB
/// limit returns [`ExportError::TooLarge`] carrying the projected byte size
/// (#1516). [`project_glb_size`] decides the size question up front.
///
/// Tradeoffs vs the in-memory assembler (`build_gltf`):
/// - rep-identity instancing is done here too, under the same policy
///   `collate_refs` applies. The vertex data needs every occurrence
///   co-resident; the grouping decision does not, so it is made from the plan.
///   Quantized, the dequant rides a child node under the placement node, as in
///   `build_gltf`.
/// - content-hash dedup is kept (the hash is computed batch-locally on pass 1).
/// - the model is meshed twice (the price of bounded memory), or once when its
///   distinct shapes fit [`GltfOptions::single_pass_budget_bytes`].
/// - **the #3666 reconstruction check does not run here.** The in-memory
///   assembler reconstructs each exact-tier occurrence from its template and
///   relative transform and compares it against that occurrence's own baked
///   vertices, so a `rep_identity` COLLISION between unrelated geometry falls
///   back to flat. This path holds a plan, not geometry, so it has no
///   occurrence vertices to compare; its guard remains vertex/index counts,
///   which a same-shaped colliding pair passes. The returned
///   [`GltfStats::unverified_instance_groups`] counts the groups shipped on
///   that weaker guard (always 0 from the in-memory path).
///
/// Supports both the f32 and the `KHR_mesh_quantization` layouts; the quantized
/// accessor min/max come from the local bbox in closed form (the quantize map is
/// monotone per axis). Caveat: a NaN vertex coordinate quantizes to 0 in the
/// byte stream on both paths, but only the in-memory fold lets that 0 into the
/// accessor min/max hint; clean meshes are byte-identical.
pub fn try_export_glb_streaming_bounded(
    content: &[u8],
    opts: &GltfOptions,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    try_export_glb_streaming_bounded_impl(content, opts, None)
}

/// Like [`try_export_glb_streaming_bounded`] but reuses a pre-built entity index
/// instead of scanning `content` again on EACH of the two passes — for a caller
/// that already built it (e.g. to share with [`crate::stream_export_model_with_index`]),
/// removing the redundant SIMD scans on the large models this path targets
/// (#1516). `index` MUST come from [`build_entity_index`](crate::build_entity_index)
/// over the same `content`; output is byte-identical.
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
    // Build the index ONCE in parallel and share it across plan + write. This is
    // the fail-closed large-model path, exactly where the parallel scan pays off;
    // with `index=None` it otherwise paid two internal serial scans.
    let index = index.or_else(|| Some(Arc::new(build_entity_index_parallel(content))));
    let plan = plan_bounded_glb(content, opts, index.clone(), opts.single_pass_budget_bytes);
    refuse_empty(&plan.stats)?;
    if plan.bin_total > u32::MAX as u64 || plan.total > u32::MAX as u64 {
        return Err(ExportError::TooLarge { bytes: plan.total });
    }
    Ok(write_bounded_glb(content, opts, index, plan))
}

/// Project the single-GLB size for `content` from pass 1 only — the world AABB +
/// per-mesh byte sizes the bounded assembler already computes — WITHOUT meshing
/// twice or allocating the output (#1516). Lets a caller pick single GLB vs
/// multi-buffer glTF up front. Meshes the model once (the price of an exact size).
pub fn project_glb_size(content: &[u8], opts: &GltfOptions) -> GlbSizeProjection {
    project_glb_size_impl(content, opts, None)
}

/// Shared-index [`project_glb_size`] (see [`try_export_glb_streaming_bounded_with_index`]).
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

/// Everything pass 2 ([`write_bounded_glb`]) needs from pass 1: the finished glTF
/// JSON, the per-mesh write plan (`metas`, each carrying its byte offsets), the
/// three run lengths, and the projected sizes — WITHOUT the vertex bytes (those
/// re-stream on pass 2). Holding this between passes is what lets the caller
/// fail fast on an empty or oversize model before any output is allocated.
struct BoundedGlbPlan {
    metas: Vec<StreamedMeshMeta>,
    json: Vec<u8>,
    /// Positions / normals run lengths; the index run is `bin_total - pos - norm`
    /// (its base offset is `pos_len + norm_len`, so `idx_len` need not be carried).
    pos_len: u64,
    norm_len: u64,
    /// BIN payload size (pos + norm + idx), exact (u64).
    bin_total: u64,
    /// Projected GLB container size (headers + padded JSON + padded BIN). u64 so
    /// an oversize model does not truncate on wasm32 (32-bit `usize`).
    total: u64,
    stats: GltfStats,
    /// Pass 1's shapes by content key, when they fit the single-pass budget.
    /// `None` means pass 2 meshes the model again.
    retained: Option<FxHashMap<u128, RetainedMesh>>,
}

/// One distinct shape as pass 1 computed it, Y-up and before baking.
struct RetainedMesh {
    positions: Vec<f32>,
    normals: Vec<f32>,
    indices: Vec<u32>,
}

/// Pass 1's shapes by content key, kept while they fit a budget. The key
/// hashes the exact Y-up geometry and colour, and pass 2 already treats it as
/// a mesh's identity, so meshes sharing a key share one kept shape.
struct Retention {
    kept: Option<FxHashMap<u128, RetainedMesh>>,
    bytes: u64,
    budget: u64,
}

impl Retention {
    fn new(budget: u64) -> Self {
        Self { kept: (budget > 0).then(FxHashMap::default), bytes: 0, budget }
    }

    /// Keep the shape of a planned mesh unless its key is already kept. Each
    /// shape is charged its vertex data plus three map entries for the table;
    /// the first shape that would pass the budget drops everything instead of
    /// being copied. A resize of the table, and the move in `finish`, briefly
    /// hold more than that.
    fn keep(&mut self, key: u128, y: &crate::frame::YUpScratch) {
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

    /// The shapes writing meshes use, moved out so the rest are freed before
    /// pass 2 allocates the output. `None` when nothing was kept or a writing
    /// mesh has no shape, so pass 2 meshes again.
    fn finish(self, metas: &[StreamedMeshMeta]) -> Option<FxHashMap<u128, RetainedMesh>> {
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

/// The request each streamed pass of the bounded assemblers makes: batches are
/// consumed as they arrive and never retained, over the caller's shared entity
/// index when there is one (#1516).
fn streamed_request(opts: &GltfOptions, index: &Option<Arc<EntityIndex>>) -> ProcessingRequest {
    let request = ProcessingRequest::default()
        .quality(opts.tessellation_quality)
        .layer_slicing(opts.layer_slicing)
        .retain_meshes(false);
    match index {
        Some(index) => request.index(index.clone()),
        None => request,
    }
}

/// Pass 1 of the bounded assembler: mesh the model once to gather per-mesh
/// metadata + the world AABB, build the complete glTF JSON, and compute the exact
/// output sizes — returning a [`BoundedGlbPlan`] the caller either writes
/// ([`write_bounded_glb`]) or inspects for size ([`project_glb_size`]). Does NOT
/// assert the 4 GiB limits; the caller decides (panic vs typed error).
fn plan_bounded_glb(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    retain_budget: u64,
) -> BoundedGlbPlan {
    // A shared `index` (when present) is injected into BOTH passes' request
    // so neither re-scans `content` for its entity index (#1516).
    let finish_request = streamed_request(opts, &index);
    let finish_features = finish_request.features.finishes(true);

    // ── Pass 1: metadata + world AABB ────────────────────────────────────────
    let filter = VisibilityFilter::new(opts);
    let mut yscratch = crate::frame::YUpScratch::new();
    // Intern IFC type names so each distinct type is heap-allocated once, not per mesh.
    let mut type_intern: FxHashMap<String, Arc<str>> = FxHashMap::default();
    let mut metas: Vec<StreamedMeshMeta> = Vec::new();
    // Keep the hot per-mesh plan compact. Only non-default finishes need a row.
    let mut material_finishes = FxHashMap::default();
    let mut reps: Vec<(u128, [f64; 16])> = Vec::new();
    let mut rep_of: FxHashMap<u32, u32> = FxHashMap::default();
    let mut retention = Retention::new(retain_budget);
    let mut wmin = [f64::INFINITY; 3];
    let mut wmax = [f64::NEG_INFINITY; 3];
    // Pass 1's result carries `site_transform` and the RTC offset. Dropping it
    // is why this path kept emitting the site-local frame after the plain path
    // stopped, so the same file moved when it grew past the streaming
    // threshold.
    let meta_result = process(
        content,
        &finish_request.features(finish_features),
        &mut OnFinishedBatch::new(|batch, finishes| {
            for (i, m) in batch.iter().enumerate() {
                if !filter.visible(m) {
                    continue;
                }
                crate::frame::to_yup_into(&mut yscratch, &m.positions, &m.normals, &m.indices, m.origin);
                let y = &yscratch;
                // Same geometry-sanity gate as `view_ok` on the in-memory path.
                if y.indices.is_empty()
                    || y.positions.len() < 9
                    || !y.positions.len().is_multiple_of(3)
                    || y.normals.len() != y.positions.len()
                {
                    continue;
                }
                let mut lmin = [f32::INFINITY; 3];
                let mut lmax = [f32::NEG_INFINITY; 3];
                for p in y.positions.chunks_exact(3) {
                    for (k, &v) in p.iter().enumerate() {
                        if v < lmin[k] {
                            lmin[k] = v;
                        }
                        if v > lmax[k] {
                            lmax[k] = v;
                        }
                    }
                }
                // World AABB from the local bbox: `x as f64` is exact and the fold
                // is order-independent, so this equals the in-memory per-vertex fold.
                for k in 0..3 {
                    wmin[k] = wmin[k].min(lmin[k] as f64 + y.origin[k]);
                    wmax[k] = wmax[k].max(lmax[k] as f64 + y.origin[k]);
                }
                // Intern: clone the String key only the first time a type is seen; every
                // later mesh of that type just bumps the shared Arc<str> refcount.
                let ifc_type = match type_intern.get(m.ifc_type.as_str()) {
                    Some(a) => a.clone(),
                    None => {
                        let a: Arc<str> = Arc::from(m.ifc_type.as_str());
                        type_intern.insert(m.ifc_type.clone(), a.clone());
                        a
                    }
                };
                // Shape identity and this occurrence's composed world
                // placement, for meshes the geometry engine says are provably
                // shareable. `canonical_transform` marks the rotation-
                // normalized tier, where a template is congruent rather than
                // identical; the in-memory path refuses those groups and so
                // does this one.
                //
                // Beside `metas` rather than in it. An `InstanceMeta` is 424
                // bytes and one entry here is 160, which is what makes
                // rep-identity instancing affordable on the path that exists to
                // bound memory. Measured on a 1.05 GB model: about 30 MB of
                // plan against 680 MB of geometry not written (glTF 1.82 GB ->
                // 1.14 GB, peak RSS 6.02 GB -> 5.36 GB, same wall time).
                //
                // Out of the per-mesh struct for two reasons: only instanceable
                // meshes pay, and nothing reads it after planning, so it drops
                // instead of sitting beside the whole output buffer while pass
                // 2 writes it. (That 160 is this entry, not the per-mesh struct
                // -- `the_streamed_mesh_plan_stays_small` pins that separately
                // at 240, and it is 240 *because* this moved out.)
                let instanceable = m
                    .instance
                    .as_ref()
                    .filter(|i| i.instanceable && i.canonical_transform.is_none());
                if let Some(inst) = instanceable {
                    rep_of.insert(metas.len() as u32, reps.len() as u32);
                    reps.push((inst.rep_identity, compose_world_meta(inst)));
                }
                let key = geom_color_key(&y.positions, &y.normals, &y.indices, m.color);
                let finish = MaterialKey::new(m.color, finishes[i]).finish_bits();
                if finish != MaterialKey::DEFAULT_FINISH {
                    material_finishes.insert(metas.len(), finish);
                }
                metas.push(StreamedMeshMeta {
                    express_id: m.express_id,
                    ifc_type,
                    global_id: m.global_id.clone(),
                    color: m.color,
                    origin: y.origin,
                    nverts: (y.positions.len() / 3) as u32,
                    nidx: y.indices.len() as u32,
                    local_min: lmin,
                    local_max: lmax,
                    key,
                    write: None,
                });
                retention.keep(key, y);
            }
        }),
    );
    let scene_center = if metas.is_empty() {
        [0.0, 0.0, 0.0]
    } else {
        [
            (wmin[0] + wmax[0]) * 0.5,
            (wmin[1] + wmax[1]) * 0.5,
            (wmin[2] + wmax[2]) * 0.5,
        ]
    };

    // ── Build the glTF JSON (mirrors build_gltf's flat branch exactly) ──────

    // Rep-identity instancing, which this path used to give up on because it
    // "needs every occurrence co-resident". The vertex data does; the decision
    // does not. `collate_refs` reads nothing off a mesh's geometry but its
    // length, so what a group needs is an identity and a placement, and those
    // fit in the plan this path already keeps.
    //
    // Quantized too: the occurrence gets the nested dequant node
    // `push_occurrence_node` builds for both assemblers.
    let (space, rtc_zup, site_zup) = site_restore(&meta_result);
    // Rep identities whose occurrences disagree about shape size. Resolved
    // before any bucketing, because one disagreeing member refuses the whole
    // identity and it may be the last one seen.
    //
    // This is `collate_refs`' policy, arrived at the hard way. Keying the
    // bucket on size instead shares more -- on one 1 GB file, 532 rep groups of
    // 87,393 hold an occurrence clipped to a different vertex count, and
    // between them 22,343 of the 151,282 occurrences. But the collator's
    // refusal is a safety property rather than an oversight: `rep_identity` is
    // only the RepresentationMap entity id for a mapped item, so two
    // occurrences of one map clipped differently that land on the same vertex
    // and index counts are a group whose members are not one shape.
    // Sub-bucketing by size hands one of them the other's geometry, silently.
    // Refusing costs sharing; the other way costs correctness. What it costs,
    // measured on a 342 MB model: 34.5 MB of glTF instead of 25.0 MB, against
    // 108 MB with no instancing at all.
    //
    // This aligns the size rule with the collator, and it does not make the two
    // paths identical: the in-memory one refuses a whole group where any
    // occurrence has no instance side-channel, and this one drops that
    // occurrence and keeps the rest. See
    // `the_bounded_path_shares_at_least_as_much`, which pins that difference.
    //
    // The other difference, and it is a KNOWN GAP (#3666 follow-up): the
    // in-memory path additionally reconstructs each occurrence from
    // `(template, rel)` and compares it against that occurrence's own baked
    // vertices (`ifc_lite_geometry::instancing::verify_pairing`), so a
    // same-count rep_identity COLLISION is caught there and falls back to
    // flat. This path cannot run that check as written: it holds a plan, not
    // geometry — `retain_emitted_meshes: false` is the whole reason it bounds
    // memory — so nothing here has an occurrence's vertices to compare. Closing
    // it needs a streaming variant that retains one template's vertices per live
    // rep group and verifies each later occurrence as it streams past, which is
    // a memory-budget decision of its own, not a drop-in of the same call.
    let refused: FxHashSet<u128> = {
        let mut seen: FxHashMap<u128, (u32, u32)> = FxHashMap::default();
        let mut bad: FxHashSet<u128> = FxHashSet::default();
        for (i, meta) in metas.iter().enumerate() {
            let Some(&slot) = rep_of.get(&(i as u32)) else { continue };
            let rid = reps[slot as usize].0;
            match seen.get(&rid) {
                None => {
                    seen.insert(rid, (meta.nverts, meta.nidx));
                }
                Some(&size) if size != (meta.nverts, meta.nidx) => {
                    bad.insert(rid);
                }
                Some(_) => {}
            }
        }
        bad
    };
    /// Geometry identity and material. A glTF material belongs to the mesh primitive.
    type RepBucket = (u128, MaterialKey);
    let finish_of = |mi: usize| {
        material_finishes.get(&mi).copied().unwrap_or(MaterialKey::DEFAULT_FINISH)
    };
    let bucket_of = |mi: usize, m: &StreamedMeshMeta| -> Option<RepBucket> {
        let rid = reps[*rep_of.get(&(mi as u32))? as usize].0;
        if refused.contains(&rid) {
            return None;
        }
        Some((rid, MaterialKey::from_bits(m.color, finish_of(mi))))
    };
    /// What one shape does about being shared, decided before the emission loop
    /// so it can read the template's placement while holding the occurrence's
    /// mutably.
    ///
    /// Per bucket rather than per occurrence. The same plan indexed by mesh is
    /// 208 bytes on every member of every group: on the 1 GB file's 151,282
    /// occurrences that is 31 MB, which is what the whole plan costs in the
    /// first place, on the path that exists to bound memory. It also inverts
    /// the template's placement once per occurrence instead of once per shape.
    struct RepGroup {
        first: usize,
        /// `affine_inverse` of the template's world placement, which maps its
        /// baked geometry back into the shape's own frame.
        m_ref_inv: [f64; 16],
        template_origin: [f64; 3],
    }
    let rep_groups: FxHashMap<RepBucket, RepGroup> = {
        let mut counts: FxHashMap<RepBucket, (usize, u32)> = FxHashMap::default();
        for (i, meta) in metas.iter().enumerate() {
            let Some(bucket) = bucket_of(i, meta) else { continue };
            let e = counts.entry(bucket).or_insert((i, 0));
            e.1 += 1;
        }
        counts
            .into_iter()
            .filter(|&(_, (_, n))| n >= 2)
            .filter_map(|(bucket, (first, _))| {
                // A singular placement has no inverse, so the shape cannot be
                // recovered from its baked form and the bucket stays flat.
                let m_ref = reps[*rep_of.get(&(first as u32))? as usize].1;
                let m_ref_inv = affine_inverse(&m_ref)?;
                Some((
                    bucket,
                    RepGroup { first, m_ref_inv, template_origin: metas[first].origin },
                ))
            })
            .collect()
    };
    // Content-dedup over the flat remainder only. A rep-grouped mesh never
    // reads or writes `shared_cache`, so counting it here would make the sole
    // flat member of its key look shared: it would emit local geometry and a
    // node translation instead of the baked singleton, and write a cache entry
    // nothing reads. The in-memory twin counts the remainder, so this matches
    // rather than diverges from it.
    let mut key_counts: FxHashMap<FlatKey, u32> = FxHashMap::default();
    for (i, meta) in metas.iter().enumerate() {
        if bucket_of(i, meta).is_some_and(|b| rep_groups.contains_key(&b)) {
            continue;
        }
        *key_counts.entry((meta.key, finish_of(i))).or_insert(0) += 1;
    }
    // bucket -> (mesh_idx, dequant center, dequant half) of the TEMPLATE: every
    // occurrence dequantizes the template's bytes, not its own bbox.
    let mut rep_cache: FxHashMap<RepBucket, (u32, [f64; 3], [f64; 3])> = FxHashMap::default();
    let mut accessors: Vec<Accessor> = Vec::new();
    let mut meshes: Vec<Mesh> = Vec::new();
    let mut nodes: Vec<Node> = Vec::new();
    let mut materials: Vec<Material> = Vec::new();
    let mut material_map: FxHashMap<MaterialKey, u32> = FxHashMap::default();
    let mut scene_parts = SceneNodes::new(opts.name_by_global_id);
    let mut stats = GltfStats { meshes: 0, vertices: 0, triangles: 0, materials: 0, unverified_instance_groups: 0 };
    // key -> (mesh_idx, dequant center, dequant half). center/half are dummy
    // zeros/ones on the f32 path (node scale stays None), the per-mesh dequant
    // the node folds in on the quantized path (mirrors build_gltf's flat_cache).
    // Every group this path instances is instanced unverified; see the field's
    // docs and the KNOWN GAP note above `refused`. Counted per REP IDENTITY, not
    // per bucket: a bucket is (identity, material) because a glTF material rides
    // the primitive, so one shape in two colours is two buckets — but it is one
    // identity, and the identity is the thing the unverified substitution is
    // made on the strength of. Counting buckets reported the same unchecked
    // hash more than once and inflated the figure against its own doc comment.
    stats.unverified_instance_groups =
        rep_groups.keys().map(|&(rid, _)| rid).collect::<FxHashSet<u128>>().len();
    let mut shared_cache: FxHashMap<FlatKey, (u32, [f64; 3], [f64; 3])> = FxHashMap::default();
    let (mut pos_len, mut norm_len, mut idx_len) = (0u64, 0u64, 0u64);
    let quantize = opts.quantize;

    // First simulation pass computes run lengths so accessor emission below can
    // reference stable bufferView indices (0/1/2) with per-run byte offsets.
    // Emission order = stream order, geometry emitted on a shared key's FIRST
    // occurrence only — identical to the in-memory flat pass.
    struct Emitted {
        mesh_idx: u32,
        translation: Option<[f64; 3]>,
        scale: Option<[f64; 3]>,
        /// An instanced occurrence's placement, and its template's dequant when quantized.
        occurrence: Option<([f32; 16], Option<Dequant>)>,
    }
    let mut per_meta: Vec<Emitted> = Vec::with_capacity(metas.len());
    for (mi, meta) in metas.iter_mut().enumerate() {
        // The bucket is the shape's identity, and it is also what the mesh
        // cache is keyed on, so carry both rather than looking it up twice.
        let rep = bucket_of(mi, meta).and_then(|b| rep_groups.get(&b).map(|g| (b, g)));
        let placement = [
            meta.origin[0] - scene_center[0],
            meta.origin[1] - scene_center[1],
            meta.origin[2] - scene_center[2],
        ];
        let flat_key = (meta.key, finish_of(mi));
        let shared = key_counts.get(&flat_key).copied().unwrap_or(1) >= 2;
        // Per-mesh dequant frame (quantized layout): centre + half-extent of the
        // LOCAL bbox, degenerate axes guarded to 1, exactly as push_mesh_quantized.
        let (q_center, q_half) = {
            let mut c = [0.0f64; 3];
            let mut h = [1.0f64; 3];
            for k in 0..3 {
                let lo = meta.local_min[k] as f64;
                let hi = meta.local_max[k] as f64;
                c[k] = (lo + hi) * 0.5;
                let hh = (hi - lo) * 0.5;
                if hh > 0.0 {
                    h[k] = hh;
                }
            }
            (c, h)
        };
        // A shape's geometry goes out once, on its bucket's template. Every
        // other occurrence of it emits a node and no bytes.
        let emit = match rep {
            Some((_, group)) => mi == group.first,
            None => !(shared && shared_cache.contains_key(&flat_key)),
        };
        // f32 path only: singletons bake world-minus-centre into the vertices.
        // A shared shape stays in its own frame, because what places it is the
        // node, and for an instanced occurrence that node is a full matrix.
        let vertex_offset = if shared || quantize || rep.is_some() {
            [0.0, 0.0, 0.0]
        } else {
            placement
        };
        let (mesh_idx, center, half) = if emit {
            let (pos_acc, norm_acc, idx_acc) = if quantize {
                // Quantize is monotone per axis, so the accessor min/max are the
                // quantized local bbox corners in closed form.
                let q1 = |v: f32, k: usize| -> f32 {
                    let n = ((v as f64 - q_center[k]) / q_half[k]).clamp(-1.0, 1.0);
                    ((n * 32767.0).round() as i16) as f32
                };
                let qv = |v: [f32; 3]| [q1(v[0], 0), q1(v[1], 1), q1(v[2], 2)];
                let pos_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 0,
                    byte_offset: pos_len as u32,
                    component_type: 5122, // SHORT
                    count: meta.nverts,
                    ty: "VEC3",
                    normalized: Some(true),
                    min: Some(qv(meta.local_min)),
                    max: Some(qv(meta.local_max)),
                });
                let norm_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 1,
                    byte_offset: norm_len as u32,
                    component_type: 5122,
                    count: meta.nverts,
                    ty: "VEC3",
                    normalized: Some(true),
                    min: None,
                    max: None,
                });
                let small = meta.nverts <= u16::MAX as u32 + 1;
                let idx_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 2,
                    byte_offset: idx_len as u32,
                    component_type: if small { 5123 } else { 5125 },
                    count: meta.nidx,
                    ty: "SCALAR",
                    normalized: None,
                    min: None,
                    max: None,
                });
                (pos_acc, norm_acc, idx_acc)
            } else {
                let bake = |local: [f32; 3]| -> [f32; 3] {
                    [
                        (local[0] as f64 + vertex_offset[0]) as f32,
                        (local[1] as f64 + vertex_offset[1]) as f32,
                        (local[2] as f64 + vertex_offset[2]) as f32,
                    ]
                };
                let pos_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 0,
                    byte_offset: pos_len as u32,
                    component_type: 5126,
                    count: meta.nverts,
                    ty: "VEC3",
                    normalized: None,
                    min: Some(bake(meta.local_min)),
                    max: Some(bake(meta.local_max)),
                });
                let norm_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 1,
                    byte_offset: norm_len as u32,
                    component_type: 5126,
                    count: meta.nverts,
                    ty: "VEC3",
                    normalized: None,
                    min: None,
                    max: None,
                });
                let idx_acc = accessors.len() as u32;
                accessors.push(Accessor {
                    buffer_view: 2,
                    byte_offset: idx_len as u32,
                    component_type: 5125,
                    count: meta.nidx,
                    ty: "SCALAR",
                    normalized: None,
                    min: None,
                    max: None,
                });
                (pos_acc, norm_acc, idx_acc)
            };
            let key = MaterialKey::from_bits(meta.color, finish_of(mi));
            let material = *material_map.entry(key).or_insert_with(|| {
                let idx = materials.len() as u32;
                materials.push(make_material(meta.color, key, opts.lit, opts.emissive));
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
            stats.vertices += meta.nverts as usize;
            stats.triangles += meta.nidx as usize / 3;
            let small = meta.nverts <= u16::MAX as u32 + 1;
            meta.write = Some(StreamedWrite {
                pos_off: pos_len,
                norm_off: norm_len,
                idx_off: idx_len,
                vertex_offset,
                quant: quantize.then_some((q_center, q_half, small)),
            });
            if quantize {
                pos_len += meta.nverts as u64 * 8;
                norm_len += meta.nverts as u64 * 8;
                idx_len += meta.nidx as u64 * if small { 2 } else { 4 };
                // The in-memory chunker pads the index run to 4-byte alignment
                // after every mesh; mirror it so offsets and lengths agree.
                idx_len = idx_len.div_ceil(4) * 4;
            } else {
                pos_len += meta.nverts as u64 * 12;
                norm_len += meta.nverts as u64 * 12;
                idx_len += meta.nidx as u64 * 4;
            }
            if let Some((bucket, _)) = rep {
                rep_cache.insert(bucket, (mesh_idx, q_center, q_half));
            } else if shared {
                shared_cache.insert(flat_key, (mesh_idx, q_center, q_half));
            }
            (mesh_idx, q_center, q_half)
        } else if let Some((bucket, _)) = rep {
            rep_cache[&bucket]
        } else {
            shared_cache[&flat_key]
        };
        // An occurrence differs from its template by a rotation as often as by
        // a translation, so it needs the whole placement and not an offset.
        // `rep` is `Some` only where `bucket_of` was, which is only where
        // `meta.rep` was, so the placement is there by construction.
        let matrix = rep.map(|(_, group)| {
            // Indexed, not `?`. `emit` and `vertex_offset` above have already
            // committed to this mesh being in a group; falling back to `None`
            // here would place the template's geometry at this occurrence's
            // origin with no rotation, which is silent corruption. A miss is a
            // broken invariant and should say so.
            let slot = rep_of[&(mi as u32)] as usize;
            let (_, m_k) = reps[slot];
            occurrence_node_matrix_composed(
                m_k,
                &group.m_ref_inv,
                space,
                rtc_zup,
                site_zup.as_deref(),
                group.template_origin,
                scene_center,
            )
        });
        let occurrence = matrix.map(|m| (m, quantize.then_some((center, half))));
        let (translation, scale) = if matrix.is_some() {
            (None, None)
        } else if quantize {
            // Placement is pure translation, so it commutes with the dequant
            // translate: node = T(placement + center) · S(half).
            (
                Some([
                    placement[0] + center[0],
                    placement[1] + center[1],
                    placement[2] + center[2],
                ]),
                Some(half),
            )
        } else if shared {
            (
                placement.iter().any(|c| c.abs() > ifc_lite_geometry::math::tol::IDENTITY_EPS).then_some(placement),
                None,
            )
        } else {
            (None, None)
        };
        per_meta.push(Emitted { mesh_idx, translation, scale, occurrence });
    }
    for (meta, emitted) in metas.iter().zip(&per_meta) {
        let extras = node_extras(
            opts.include_metadata,
            meta.express_id,
            meta.ifc_type.as_ref(),
            meta.global_id.as_deref(),
            opts.model_id.as_deref(),
        );
        let node_idx = if let Some((matrix, dequant)) = emitted.occurrence {
            push_occurrence_node(&mut nodes, emitted.mesh_idx, matrix, dequant, extras)
        } else {
            nodes.push(Node {
                name: None,
                rotation: None,
                mesh: Some(emitted.mesh_idx),
                children: None,
                translation: emitted.translation,
                scale: emitted.scale,
                matrix: None,
                extras,
            });
            nodes.len() as u32 - 1
        };
        scene_parts.push(node_idx, meta.express_id, meta.global_id.as_deref());
    }
    stats.materials = materials.len();

    let bin_total = pos_len + norm_len + idx_len;
    // NOTE: the 4 GiB buffer/container limits are NOT asserted here — the caller
    // decides (typed `ExportError::TooLarge` in `try_export_glb_streaming_bounded*`,
    // a `fits_single_glb` verdict in `project_glb_size*`). The `bin_total as
    // u32` casts below therefore truncate on an oversize model, but that JSON is
    // only ever emitted when the size fits (an oversize plan is discarded), so
    // every path that actually produces bytes stays correct.
    let (buffers, buffer_views) = if bin_total == 0 && stats.meshes == 0 {
        (vec![Buffer { byte_length: 0, uri: None }], Vec::new())
    } else {
        (
            vec![Buffer { byte_length: bin_total as u32, uri: None }],
            vec![
                BufferView {
                    buffer: 0,
                    byte_offset: 0,
                    byte_length: pos_len as u32,
                    byte_stride: Some(if quantize { 8 } else { 12 }),
                    target: Some(34962),
                },
                BufferView {
                    buffer: 0,
                    byte_offset: pos_len as u32,
                    byte_length: norm_len as u32,
                    byte_stride: Some(if quantize { 8 } else { 12 }),
                    target: Some(34962),
                },
                BufferView {
                    buffer: 0,
                    byte_offset: (pos_len + norm_len) as u32,
                    byte_length: idx_len as u32,
                    byte_stride: None,
                    target: Some(34963),
                },
            ],
        )
    };

    let (root_translation, site_rotation) =
        scene_root(scene_center, space, rtc_zup, site_zup.as_deref());
    let scene_nodes = scene_parts.finish(&mut nodes, root_translation, site_rotation);

    let asset_extras = opts.include_metadata.then(|| {
        json!({
            "meshCount": stats.meshes,
            "vertexCount": stats.vertices,
            "triangleCount": stats.triangles,
        })
    });
    let gltf = Gltf {
        asset: Asset { version: "2.0", generator: "IFC-Lite", extras: asset_extras },
        scene: 0,
        scenes: vec![Scene { nodes: scene_nodes }],
        nodes,
        meshes,
        materials: if materials.is_empty() { None } else { Some(materials) },
        accessors,
        buffer_views,
        buffers,
        extensions_used: {
            let mut ext: Vec<&'static str> = Vec::new();
            // Emissive suppresses unlit (mutually exclusive; see make_material).
            if !opts.lit && !opts.emissive && stats.materials > 0 {
                ext.push("KHR_materials_unlit");
            }
            if quantize {
                ext.push("KHR_mesh_quantization");
            }
            (!ext.is_empty()).then_some(ext)
        },
        extensions_required: quantize.then(|| vec!["KHR_mesh_quantization"]),
        textures: GltfTextures::default(),
    };
    let json = serde_json::to_vec(&gltf).expect("glTF JSON serializes");

    // Projected container size in u64 (see `glb_container_size`): this crate also
    // compiles to wasm32 (32-bit `usize`), so an oversize model must NOT truncate
    // here — the size has to stay a reliable > 4 GiB fail-fast signal.
    let total = glb_container_size(json.len() as u64, bin_total);

    let retained = retention.finish(&metas);
    BoundedGlbPlan { metas, json, pos_len, norm_len, bin_total, total, stats, retained }
}

/// Pass 2 of the bounded assembler: preallocate the exact GLB container from
/// `plan`, write the header + JSON, then re-stream the (deterministic) meshes and
/// bake their bytes straight into the BIN region at the precomputed offsets.
/// Callers MUST have already validated `plan.total`/`plan.bin_total` fit the glTF
/// 4 GiB limits (panic or typed error) — this assumes they do.
fn write_bounded_glb(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    plan: BoundedGlbPlan,
) -> (Vec<u8>, GltfStats) {
    // Re-stream with the same (optionally shared) index so pass 2 never re-scans
    // for its entity index either (#1516).
    let stream_request = || streamed_request(opts, &index);
    let BoundedGlbPlan { metas, json, pos_len, norm_len, bin_total, total, stats, retained } = plan;

    // ── Preallocate the exact GLB container, then pass 2 writes into it ─────
    // Safe to narrow to usize here: the caller validated `total`/`bin_total` fit
    // the 4 GiB glTF limit, so every value below is < u32::MAX on any target.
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
    out.extend_from_slice(&json);
    out.extend(std::iter::repeat_n(0x20, json_pad));
    out.extend_from_slice(&(padded_bin as u32).to_le_bytes());
    out.extend_from_slice(b"BIN\0");
    let bin_base = out.len();
    // Zero-fill the BIN region (+ its padding); pass 2 overwrites every emitted byte.
    out.resize(total, 0);
    let pos_base = bin_base;
    let norm_base = bin_base + pos_len as usize;
    let idx_base = bin_base + (pos_len + norm_len) as usize;

    // Pass 1 kept every shape: write them from memory and skip meshing the
    // model a second time.
    if let Some(shapes) = retained {
        let mut ticks = 0u32;
        for meta in &metas {
            ifc_lite_geometry::progress::tick_strided(&mut ticks, 0x3FF);
            if let Some(w) = &meta.write {
                let mesh = &shapes[&meta.key];
                assert!(
                    meta.nverts as usize * 3 == mesh.positions.len()
                        && meta.nidx as usize == mesh.indices.len(),
                    "GLB single pass: kept shape for #{} does not match its plan",
                    meta.express_id,
                );
                bake_mesh(
                    &mut out,
                    [pos_base, norm_base, idx_base],
                    w,
                    &mesh.positions,
                    &mesh.normals,
                    &mesh.indices,
                );
            }
        }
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
                if !filter.visible(m) {
                    continue;
                }
                crate::frame::to_yup_into(&mut yscratch, &m.positions, &m.normals, &m.indices, m.origin);
                let y = &yscratch;
                if y.indices.is_empty()
                    || y.positions.len() < 9
                    || !y.positions.len().is_multiple_of(3)
                    || y.normals.len() != y.positions.len()
                {
                    continue;
                }
                let meta = metas.get(cursor).unwrap_or_else(|| {
                    panic!("GLB streaming pass 2 saw more meshes than pass 1 ({cursor}); the mesh stream is not deterministic")
                });
                assert!(
                    meta.express_id == m.express_id
                        && meta.nverts as usize * 3 == y.positions.len()
                        && meta.nidx as usize == y.indices.len()
                        // Content-exact: an element can emit multiple submeshes
                        // with identical counts, so id+counts alone could let a
                        // reordered stream write into the wrong offsets.
                        && meta.key == geom_color_key(&y.positions, &y.normals, &y.indices, m.color),
                    "GLB streaming pass 2 diverged from pass 1 at mesh {cursor} \
                     (expected #{} {}v/{}i, got #{} {}v/{}i); the mesh stream is not deterministic",
                    meta.express_id, meta.nverts, meta.nidx,
                    m.express_id, y.positions.len() / 3, y.indices.len(),
                );
                if let Some(w) = &meta.write {
                    bake_mesh(
                        &mut out,
                        [pos_base, norm_base, idx_base],
                        w,
                        &y.positions,
                        &y.normals,
                        &y.indices,
                    );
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
    if let Some((center, half, small)) = &w.quant {
        // SHORT-normalized encoding, identical to push_mesh_quantized;
        // the 2-byte stride pads and the index-run 4-alignment pads
        // are already zero from the container prefill.
        let mut po = pos_base + w.pos_off as usize;
        for p in positions.chunks_exact(3) {
            for (k, &v) in p.iter().enumerate() {
                let n = ((v as f64 - center[k]) / half[k]).clamp(-1.0, 1.0);
                let q = (n * 32767.0).round() as i16;
                out[po..po + 2].copy_from_slice(&q.to_le_bytes());
                po += 2;
            }
            po += 2; // 8-byte stride pad
        }
        let mut no = norm_base + w.norm_off as usize;
        for nrm in normals.chunks_exact(3) {
            let mut v = [
                nrm[0] as f64 * half[0],
                nrm[1] as f64 * half[1],
                nrm[2] as f64 * half[2],
            ];
            let len = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
            if len > 0.0 {
                v = [v[0] / len, v[1] / len, v[2] / len];
            }
            for c in v {
                let q = (c.clamp(-1.0, 1.0) * 32767.0).round() as i16;
                out[no..no + 2].copy_from_slice(&q.to_le_bytes());
                no += 2;
            }
            no += 2; // 8-byte stride pad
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


/// Pack a glTF JSON document and the binary buffer's three runs (positions | normals |
/// indices) into a GLB container (little-endian). The runs are appended straight into the
/// output — no intermediate concatenated `bin` copy — so the single-buffer GLB path holds
/// only one full copy of the geometry at pack time instead of two.
fn pack_glb(json_bytes: &[u8], runs: &[&[u8]]) -> Vec<u8> {
    let bin_len: usize = runs.iter().map(|run| run.len()).sum();
    let json_pad = (4 - (json_bytes.len() % 4)) % 4;
    let bin_pad = (4 - (bin_len % 4)) % 4;
    let padded_json = json_bytes.len() + json_pad;
    let padded_bin = bin_len + bin_pad;

    let total = 12 + 8 + padded_json + 8 + padded_bin;
    // The GLB container total and chunk lengths are u32 (little-endian). This is
    // the authoritative 4 GiB guard: it covers the JSON chunk + 28 bytes of
    // framing + padding on top of the binary buffer, which the assemble_glb check
    // (binary buffer only) does not. Fail loud instead of wrapping into a corrupt
    // container. (Reachable only for a ~4 GiB native export; wasm32 OOMs first.)
    assert!(
        total <= u32::MAX as usize,
        "GLB total size is {total} bytes, over the glTF 32-bit container limit (4 GiB)",
    );
    let mut out = Vec::with_capacity(total);

    // GLB header
    out.extend_from_slice(b"glTF"); // magic 0x46546C67 little-endian
    out.extend_from_slice(&2u32.to_le_bytes()); // version
    out.extend_from_slice(&(total as u32).to_le_bytes());

    // JSON chunk (space-padded)
    out.extend_from_slice(&(padded_json as u32).to_le_bytes());
    out.extend_from_slice(b"JSON");
    out.extend_from_slice(json_bytes);
    out.extend(std::iter::repeat_n(0x20, json_pad));

    // BIN chunk (zero-padded): the runs written back-to-back are byte-identical to
    // the old `positions ++ normals ++ indices` concatenation; the opt-in UV and
    // image runs (#7955 J5) are empty unless textures were exported.
    out.extend_from_slice(&(padded_bin as u32).to_le_bytes());
    out.extend_from_slice(b"BIN\0");
    for run in runs {
        out.extend_from_slice(run);
    }
    out.extend(std::iter::repeat_n(0x00, bin_pad));

    out
}

#[cfg(test)]
#[path = "gltf_tests.rs"]
pub(crate) mod tests;

#[cfg(test)]
#[path = "gltf_conformance_tests.rs"]
mod conformance_tests;

#[cfg(test)]
#[path = "gltf_texture_tests.rs"]
mod texture_tests;

#[cfg(test)]
mod site_placement_tests {
    use super::*;

    use crate::frame_fixtures::ROTATED_SITE;

    /// The scene root's TRS, read back out of a glTF JSON document.
    fn root_trs(json: &[u8]) -> (Option<Vec<f64>>, Option<Vec<f64>>) {
        let v: serde_json::Value = serde_json::from_slice(json).expect("glTF JSON");
        let scene = v["scenes"][0]["nodes"][0].as_u64().expect("a scene root") as usize;
        let node = &v["nodes"][scene];
        let read = |k: &str| {
            node.get(k).and_then(|a| a.as_array()).map(|a| {
                a.iter()
                    .map(|x| x.as_f64().expect("number"))
                    .collect::<Vec<_>>()
            })
        };
        (read("translation"), read("rotation"))
    }

    fn glb_json(glb: &[u8]) -> Vec<u8> {
        let len = u32::from_le_bytes(glb[12..16].try_into().expect("header")) as usize;
        glb[20..20 + len].to_vec()
    }

    /// Every export path has to put the model in the same place.
    ///
    /// They did not. The plain path was fixed first and the streaming and
    /// bounded paths kept emitting the site-local frame, so the same file came
    /// out kilometres apart depending only on whether it was large enough to
    /// stream — which is the worst of the three possible states, because each
    /// path looked self-consistent.
    #[test]
    fn every_export_path_agrees_where_the_model_is() {
        let opts = GltfOptions::default();
        let bytes = ROTATED_SITE.as_bytes();

        let plain = root_trs(&glb_json(&try_export_glb(bytes, &opts).expect("has geometry")));
        let bounded = root_trs(&glb_json(
            &try_export_glb_streaming_bounded(bytes, &opts).expect("has geometry").0,
        ));
        let streaming = root_trs(&export_gltf_streaming(bytes, &opts, usize::MAX, |_| {}).expect("the fixture has render geometry"));

        assert_eq!(plain, bounded, "bounded disagrees with plain");
        assert_eq!(plain, streaming, "streaming disagrees with plain");

        // And the placement is actually restored rather than all three being
        // uniformly wrong, which the equality above would also accept.
        let (t, r) = plain;
        let t = t.expect("the root carries the site translation");
        let r = r.expect("the root carries the site rotation");
        // Site at (1000, 2000, 0) in IFC Z-up is (1000, 0, -2000) in Y-up.
        assert!((t[0] - 1000.0).abs() < 1.0, "translation {t:?}");
        assert!((t[2] + 2000.0).abs() < 3.0, "translation {t:?}");
        // 90 degrees about the glTF up-axis.
        assert!(r[1].abs() > 0.7 && r[3].abs() > 0.7, "rotation {r:?}");
        assert!(r[0].abs() < 1e-6 && r[2].abs() < 1e-6, "rotation {r:?}");
    }
}
