// SPDX-License-Identifier: MPL-2.0
//! The one glTF document builder: shapes once, products as nodes.
//!
//! Shapes and products arrive in job order, so the file does not depend on the
//! thread count. No vertex is touched here: the scene centre is taken from the
//! products' boxes, sits on the root node and is subtracted from the f64
//! placements, which are rounded once.

use rustc_hash::FxHashMap;

use crate::error::ExportError;
use crate::material_key::MaterialKey;
use ifc_lite_geometry::math::mat4;
use ifc_lite_processing::{MeshCoordinateSpace, MeshTextureData};

use super::blocks::Blocks;
use super::element_nodes::SceneNodes;
use super::material::{make_material, node_extras, push_occurrence_node};
use super::nodes::{bounds_midpoint, scene_root};
use super::options::{GltfOptions, GltfStats};
use super::pack::{on_grid, stride, Packed};
use super::schema::{
    assemble_gltf_document, Accessor, Attributes, Buffer, BufferView, Material, Mesh, Node, Primitive,
};
use super::texture::{TextureTable, ViewTexture};

const FLOAT: u32 = 5126;
const SHORT: u32 = 5122;
const UNSIGNED_SHORT: u32 = 5123;
const VERTEX_VIEW: u32 = 0;
const INDEX_VIEW: u32 = 1;
const UV_VIEW: u32 = 2;

/// Where a product shows its shape, in the baked frame (Y-up, f64).
pub(super) enum At {
    /// The shape's axes, moved to this origin.
    Origin([f64; 3]),
    /// Row-major, from the coordinates the shape was modelled in.
    Matrix(Box<[f64; 16]>),
}

/// One visible item of a product.
pub(super) struct Placed {
    pub(super) shape: u32,
    pub(super) at: At,
    pub(super) color: [f32; 4],
    pub(super) key: MaterialKey,
    pub(super) express_id: u32,
    pub(super) ifc_type: String,
    pub(super) global_id: Option<String>,
    pub(super) texture: Option<Box<MeshTextureData>>,
}

/// A stored shape: its bytes went into the runs, this is where they start.
struct Stored {
    shape: Packed,
    vertices: u64,
    indices: u64,
    uvs: u64,
}

#[derive(Default)]
pub(super) struct Scene {
    shapes: Vec<Stored>,
    vertices: Blocks,
    indices: Blocks,
    uvs: Blocks,
    by_content: FxHashMap<u128, u32>,
    placed: Vec<Placed>,
}

/// The finished document; [`super::container`] writes it.
pub(super) struct Document {
    pub(super) json: Vec<u8>,
    pub(super) vertices: Blocks,
    pub(super) indices: Blocks,
    pub(super) uvs: Blocks,
    /// Embedded images, already padded, after the shapes.
    pub(super) images: Vec<Vec<u8>>,
    pub(super) bin_len: u64,
    pub(super) stats: GltfStats,
}

pub(super) type Frame<'a> = (MeshCoordinateSpace, [f64; 3], Option<&'a [f64]>);

impl Scene {
    /// A scene that only finds out how big its file would be.
    pub(super) fn measuring() -> Self {
        Self { vertices: Blocks::counting(), indices: Blocks::counting(), uvs: Blocks::counting(), ..Self::default() }
    }

    pub(super) fn add_shape(&mut self, mut shape: Packed) -> u32 {
        let vertices = self.vertices.push(&std::mem::take(&mut shape.vertex));
        let indices = self.indices.push(&std::mem::take(&mut shape.index));
        // The texture table still checks the coordinates at the end.
        let uvs = self.uvs.push(bytemuck::cast_slice(&shape.uv));
        self.shapes.push(Stored { shape, vertices, indices, uvs });
        self.shapes.len() as u32 - 1
    }

    /// A shape known by its bytes only: equal bytes are stored once.
    /// Returns the shape and where this one stands.
    pub(super) fn add_own(&mut self, key: u128, shape: Packed) -> (u32, At) {
        let at = At::Origin(shape.origin);
        if let Some(&known) = self.by_content.get(&key) {
            return (known, at);
        }
        let index = self.add_shape(shape);
        self.by_content.insert(key, index);
        (index, at)
    }

    pub(super) fn place(&mut self, item: Placed) {
        self.placed.push(item);
    }

    /// Centre of the products' boxes, on the grid that keeps translations short.
    fn center(&self) -> [f64; 3] {
        let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
        for item in &self.placed {
            let shape = &self.shapes[item.shape as usize].shape;
            for corner in 0..8 {
                let end = |k: usize| if corner >> k & 1 == 0 { shape.min[k] } else { shape.max[k] };
                let p = match &item.at {
                    At::Origin(o) => std::array::from_fn(|k| o[k] + end(k)),
                    At::Matrix(m) => {
                        mat4::transform_point(m, std::array::from_fn(|k| shape.origin[k] + end(k)))
                    }
                };
                for k in 0..3 {
                    lo[k] = lo[k].min(p[k]);
                    hi[k] = hi[k].max(p[k]);
                }
            }
        }
        if self.placed.is_empty() { [0.0; 3] } else { on_grid(bounds_midpoint(lo, hi)) }
    }

    pub(super) fn finish(self, opts: &GltfOptions, frame: Frame<'_>) -> Result<Document, ExportError> {
        crate::error::require_render_geometry(self.placed.len())?;
        let center = self.center();
        let mut textures = self.textures()?;
        let runs = [self.vertices.len(), self.indices.len().next_multiple_of(4), self.uvs.len()];
        let mut at: u64 = runs.iter().sum();
        // Past 32 bits the document only tells its size; `container` refuses it.
        let (images, bin_len) = pad_images(textures.take_pngs(), at);
        let mut views = views(runs, opts.quantize);
        for (image, bytes, padded) in images.iter().map(|(i, b, n)| (*i, b, *n)) {
            textures.set_image_view(image, views.len() as u32);
            views.push(view(at, padded as u64, None, None));
            at += bytes.len() as u64;
        }

        let mut out = Parts { opts, accessors: Vec::new(), meshes: Vec::new(),
            materials: Vec::new(), by_material: FxHashMap::default(), stats: GltfStats::default(),
            of_shape: vec![None; self.shapes.len()], by_look: FxHashMap::default() };
        let mut nodes: Vec<Node<'_>> = Vec::with_capacity(self.placed.len() + 1);
        let mut top = SceneNodes::new(opts.name_by_global_id);
        for item in &self.placed {
            let stored = &self.shapes[item.shape as usize];
            let shape = &stored.shape;
            let mesh = out.mesh(item, stored, &mut textures);
            let extras = node_extras(opts.include_metadata, item.express_id, item.ifc_type.as_str(),
                item.global_id.as_deref(), opts.model_id.as_deref());
            let node = push_node(&mut nodes, mesh, item, shape, center, extras);
            top.push(node, item.express_id, item.global_id.as_deref());
        }
        // Readers keep node transforms in f32: past its range the part is lost.
        let reachable = |n: &Node<'_>| n.translation.iter().flatten().all(|c| (*c as f32).is_finite());
        if !nodes.iter().all(reachable) {
            return Err(super::non_finite_error("node transforms"));
        }
        let mut stats = out.stats;
        stats.materials = out.materials.len();
        let (space, rtc, site) = frame;
        let (translation, rotation) = scene_root(center, space, rtc, site);
        let scene_nodes = top.finish(&mut nodes, translation, rotation);
        let gltf = assemble_gltf_document(
            opts.include_metadata, (opts.lit, opts.emissive), opts.quantize, &stats, scene_nodes,
            nodes, out.meshes, out.materials, out.accessors, views,
            vec![Buffer { byte_length: bin_len as u32, uri: None }], textures.into_json(),
        );
        super::refuse_non_finite(&gltf)?;
        let json = super::json_text::document(&gltf);
        drop(gltf);
        let images = images.into_iter().map(|(_, bytes, _)| bytes).collect();
        let Self { vertices, indices, uvs, .. } = self;
        Ok(Document { json, vertices, indices, uvs, images, bin_len, stats })
    }

    fn textures(&self) -> Result<TextureTable, ExportError> {
        let uvs = |item: &Placed| self.shapes[item.shape as usize].shape.uv.as_slice();
        TextureTable::prepare(self.placed.iter().filter_map(|item| {
            let texture = item.texture.as_deref()?;
            let vertices = self.shapes[item.shape as usize].shape.vertices();
            Some((item.express_id, vertices * 3, ViewTexture { uvs: uvs(item), texture }))
        }))
    }
}

/// The node(s) of one placed item; returns the one its parent lists.
fn push_node<'a>(
    nodes: &mut Vec<Node<'a>>,
    mesh: u32,
    item: &Placed,
    shape: &Packed,
    center: [f64; 3],
    extras: Option<super::schema::NodeExtras<'a>>,
) -> u32 {
    let origin = match &item.at {
        At::Origin(origin) => *origin,
        At::Matrix(m) => {
            let m = mat4::mul(m, &mat4::translation(shape.origin));
            if !only_moves(&m) {
                let m = mat4::mul(&mat4::translation(center.map(|c| -c)), &m);
                return push_occurrence_node(nodes, mesh, mat4::to_col_major_f32(&m), shape.dequant, extras);
            }
            [m[3], m[7], m[11]]
        }
    };
    let (middle, scale) = match shape.dequant {
        Some((middle, half)) => (middle, Some(half)),
        None => ([0.0; 3], None),
    };
    let translation: [f64; 3] = std::array::from_fn(|k| origin[k] - center[k] + middle[k]);
    let still = translation.iter().all(|c| c.abs() <= ifc_lite_geometry::math::tol::IDENTITY_EPS);
    nodes.push(Node {
        name: None,
        mesh: Some(mesh),
        children: None,
        translation: (!still).then_some(translation),
        rotation: None,
        scale,
        matrix: None,
        extras,
    });
    nodes.len() as u32 - 1
}

fn only_moves(m: &[f64; 16]) -> bool {
    (0..3).all(|r| (0..3).all(|c| m[r * 4 + c] == if r == c { 1.0 } else { 0.0 }))
}

fn views([vertices, indices, uvs]: [u64; 3], quantized: bool) -> Vec<BufferView> {
    let mut out =
        vec![view(0, vertices, Some(stride(quantized)), Some(34962)), view(vertices, indices, None, Some(34963))];
    if uvs > 0 {
        out.push(view(vertices + indices, uvs, Some(8), Some(34962)));
    }
    out
}

fn view(offset: u64, length: u64, stride: Option<u32>, target: Option<u32>) -> BufferView {
    // `container` refuses a binary part past 32 bits.
    BufferView { buffer: 0, byte_offset: offset as u32, byte_length: length as u32, byte_stride: stride, target }
}

/// Each image starts on 4 bytes: (image, bytes with padding, length without).
#[allow(clippy::type_complexity)]
fn pad_images(pngs: Vec<(usize, Vec<u8>)>, start: u64) -> (Vec<(usize, Vec<u8>, usize)>, u64) {
    let mut end = start;
    let padded = pngs.into_iter().map(|(image, mut bytes)| {
        let len = bytes.len();
        bytes.resize(len.next_multiple_of(4), 0);
        end += bytes.len() as u64;
        (image, bytes, len)
    });
    let padded = padded.collect();
    (padded, end)
}

/// First accessor of each primitive of a shape: position, normal, index, uv.
struct Parts<'s> {
    opts: &'s GltfOptions,
    accessors: Vec<Accessor>,
    meshes: Vec<Mesh>,
    materials: Vec<Material>,
    by_material: FxHashMap<MaterialKey, u32>,
    stats: GltfStats,
    /// First accessor of a shape already described.
    of_shape: Vec<Option<u32>>,
    /// glTF mesh of a shape in one material.
    by_look: FxHashMap<(u32, u32), u32>,
}

impl Parts<'_> {
    fn mesh(&mut self, item: &Placed, stored: &Stored, textures: &mut TextureTable) -> u32 {
        let shape = &stored.shape;
        let look = (self.opts.lit, self.opts.emissive);
        let material = item
            .texture
            .as_deref()
            .and_then(|t| textures.material(&mut self.materials, t, item.color, item.key, look))
            .unwrap_or_else(|| {
                *self.by_material.entry(item.key).or_insert_with(|| {
                    self.materials.push(make_material(item.color, item.key, look.0, look.1));
                    self.materials.len() as u32 - 1
                })
            });
        if let Some(&mesh) = self.by_look.get(&(item.shape, material)) {
            return mesh;
        }
        let first = match self.of_shape[item.shape as usize] {
            Some(first) => first,
            None => self.describe(item.shape as usize, stored),
        };
        let per_part = if shape.uv.is_empty() { 3 } else { 4 };
        let primitives = (0..shape.parts.len() as u32).map(|p| {
            let at = first + p * per_part;
            Primitive {
                attributes: Attributes {
                    position: at,
                    normal: at + 1,
                    texcoord_0: (per_part == 4).then_some(at + 3),
                },
                indices: at + 2,
                material: Some(material),
            }
        });
        let primitives = primitives.collect();
        self.meshes.push(Mesh { primitives });
        self.stats.meshes += 1;
        let mesh = self.meshes.len() as u32 - 1;
        self.by_look.insert((item.shape, material), mesh);
        mesh
    }

    /// The accessors of a shape's primitives, once however many use them.
    fn describe(&mut self, index: usize, stored: &Stored) -> u32 {
        let first = self.accessors.len() as u32;
        let quantized = self.opts.quantize;
        let step = stride(quantized) as u64;
        let number = if quantized { SHORT } else { FLOAT };
        let normalized = quantized.then_some(true);
        let shape = &stored.shape;
        let (mut vertex, mut indices, mut uv) = (stored.vertices, stored.indices, stored.uvs);
        let accessor = |view: u32, offset: u64, component_type: u32, count: u32, ty: &'static str| Accessor {
            buffer_view: view, byte_offset: offset as u32, component_type, count, ty,
            normalized: None, min: None, max: None,
        };
        for part in &shape.parts {
            let run = part.vertices as u64 * step;
            self.accessors.push(Accessor { normalized, min: Some(part.min), max: Some(part.max),
                ..accessor(VERTEX_VIEW, vertex, number, part.vertices, "VEC3") });
            self.accessors.push(Accessor { normalized,
                ..accessor(VERTEX_VIEW, vertex + run, number, part.vertices, "VEC3") });
            self.accessors.push(accessor(INDEX_VIEW, indices, UNSIGNED_SHORT, part.indices, "SCALAR"));
            if !shape.uv.is_empty() {
                self.accessors.push(accessor(UV_VIEW, uv, FLOAT, part.vertices, "VEC2"));
            }
            vertex += 2 * run;
            indices += part.indices as u64 * 2;
            uv += part.vertices as u64 * 8;
        }
        self.stats.vertices += shape.vertices();
        self.stats.triangles += shape.triangles();
        self.of_shape[index] = Some(first);
        first
    }
}

#[cfg(test)]
#[path = "scene_tests.rs"]
pub(super) mod tests;
