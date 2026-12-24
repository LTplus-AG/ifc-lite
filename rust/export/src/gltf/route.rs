// SPDX-License-Identifier: MPL-2.0
//! From IFC bytes to the finished document, meshing once at every size.
//!
//! The thread that finishes a job packs it: shapes become file bytes and the
//! mesh is freed right there. The pass hands the results over in job order,
//! and only that order decides where anything stands in the file.

use std::any::Any;
use std::sync::{Arc, Mutex};

use rustc_hash::FxHashMap;

use crate::error::ExportError;
use crate::material_key::MaterialKey;
use ifc_lite_core::EntityIndex;
use ifc_lite_geometry::{bake_source_at_world, Mesh};
use ifc_lite_processing::style::SpecularMaterial;
use ifc_lite_processing::{
    build_entity_index_parallel, process, FrameEvent, JobConverter, JobOutput, MeshData, MeshFrame,
    ProcessingRequest, ProcessingSink, RawInstanceOccurrence,
};

use super::nodes::frame_parts;
use super::options::{GltfOptions, VisibilityFilter};
use super::pack::{Packed, Source};
use super::place::{BakedFrame, Placement, Triangles};
use super::scene::{At, Document, Placed, Scene};
use super::shared::SharedShape;

/// Mesh `content` once and build the document of its visible products into
/// `scene`, which is empty.
pub(super) fn document(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    scene: Scene,
) -> Result<Document, ExportError> {
    refuse_options(opts)?;
    let index = index.unwrap_or_else(|| Arc::new(build_entity_index_parallel(content)));
    let request = opts.request(ProcessingRequest::default()).retain_meshes(false).instancing(true).index(index);
    let features = request.features.finishes(true);
    let mut sink = Collect { opts, frame: MeshFrame::RawIfc, scene, known: FxHashMap::default() };
    process(content, &request.features(features), &mut sink);
    sink.finish()
}

fn refuse_options(opts: &GltfOptions) -> Result<(), ExportError> {
    #[cfg(not(feature = "gltf-textures"))]
    opts.refuse_textures("glTF texture support is disabled in this build")?;
    if opts.quantize {
        opts.refuse_textures("quantize")?;
    }
    Ok(())
}

enum Shape {
    Own(u128, Box<Packed>),
    Shared(Arc<SharedShape>, Box<Placement>),
}

/// One visible item. The scene fills in `placed.shape` and `placed.at` once it
/// knows the shape's number.
struct Item {
    shape: Shape,
    placed: Placed,
}

/// What the workers share. Read-only but for the shapes.
struct Packer {
    filter: VisibilityFilter,
    frame: BakedFrame,
    rtc: [f64; 3],
    quantize: bool,
    textures: bool,
    /// By the address of the source, which its entry keeps alive.
    shapes: Mutex<FxHashMap<usize, Arc<SharedShape>>>,
}

impl Packer {
    fn convert(&self, job: JobOutput) -> Vec<Item> {
        let meshes = job.meshes.into_iter().filter_map(|m| self.mesh(m.mesh, m.finish, m.source.as_ref()));
        let copies = job.occurrences.into_iter().filter_map(|(o, source, finish)| self.copy(o, &source, finish));
        meshes.chain(copies).collect()
    }

    fn shared(&self, source: &Arc<Mesh>) -> Arc<SharedShape> {
        let mut shapes = self.shapes.lock().unwrap_or_else(|e| e.into_inner());
        shapes
            .entry(Arc::as_ptr(source) as usize)
            .or_insert_with(|| Arc::new(SharedShape::new(source.clone())))
            .clone()
    }

    fn mesh(
        &self,
        mut m: MeshData,
        finish: Option<SpecularMaterial>,
        source: Option<&Arc<Mesh>>,
    ) -> Option<Item> {
        if !self.filter.visible(&m) {
            return None;
        }
        let texture = m.texture.take().filter(|_| self.textures);
        let shared = match (&texture, &m.instance, source) {
            (None, Some(meta), Some(source)) => {
                self.frame.placement(meta).and_then(|at| self.if_copy(&m, source, at))
            }
            _ => None,
        };
        let shape = match shared {
            Some(shape) => shape,
            None => {
                let packed = Packed::new(
                    Source {
                        positions: &m.positions,
                        normals: &m.normals,
                        indices: &m.indices,
                        // A textured mesh without any is refused by the texture table.
                        uvs: texture.as_ref().and(m.uvs.as_deref()),
                        origin: m.origin,
                        zup: true,
                    },
                    self.quantize,
                )?;
                // A textured shape stays with its product: its UVs are not in the key.
                let key = if texture.is_none() { packed.content_key() } else { 0 };
                Shape::Own(key, Box::new(packed))
            }
        };
        let mut item = item(shape, (m.color, finish), m.express_id, m.ifc_type, m.global_id);
        item.placed.texture = texture.map(Box::new);
        Some(item)
    }

    fn if_copy(&self, m: &MeshData, source: &Arc<Mesh>, at: Placement) -> Option<Shape> {
        let placed =
            Triangles { positions: &m.positions, normals: &m.normals, indices: &m.indices, origin: m.origin };
        let shared = self.shared(source);
        (shared.fits(placed, &at) && shared.usable(self.quantize)).then(|| Shape::Shared(shared, Box::new(at)))
    }

    /// A copy that was never baked: its place is known, its triangles are the
    /// source's. Nothing is there to compare; the pass plans such copies only
    /// for maps with one uncut, untextured item.
    fn copy(&self, o: RawInstanceOccurrence, source: &Arc<Mesh>, finish: Option<SpecularMaterial>) -> Option<Item> {
        if !self.filter.keeps(o.express_id, &o.ifc_type) {
            return None;
        }
        let shared = self.shared(source);
        let shape = match self.frame.placement_of(&o.world_transform) {
            Some(at) => shared.usable(self.quantize).then(|| Shape::Shared(shared, Box::new(at)))?,
            // Sheared: triangles of its own.
            None => {
                let (positions, normals, indices) =
                    bake_source_at_world(shared.mesh(), &o.world_transform, self.rtc);
                let source = Source {
                    positions: &positions,
                    normals: &normals,
                    indices: &indices,
                    uvs: None,
                    origin: [0.0; 3],
                    zup: true,
                };
                let packed = Packed::new(source, self.quantize)?;
                Shape::Own(packed.content_key(), Box::new(packed))
            }
        };
        Some(item(shape, (o.color, finish), o.express_id, o.ifc_type, o.global_id))
    }
}

fn item(
    shape: Shape,
    (color, finish): ([f32; 4], Option<SpecularMaterial>),
    express_id: u32,
    ifc_type: String,
    global_id: Option<String>,
) -> Item {
    let key = MaterialKey::new(color, finish);
    let at = At::Origin([0.0; 3]);
    Item { shape, placed: Placed { shape: 0, at, color, key, express_id, ifc_type, global_id, texture: None } }
}

/// The pass's sink: gives each worker the packer, takes the items in job order.
struct Collect<'o> {
    opts: &'o GltfOptions,
    frame: MeshFrame,
    scene: Scene,
    /// Scene number of a shared shape, by the address of its entry.
    known: FxHashMap<usize, u32>,
}

impl Collect<'_> {
    fn packer(&self) -> Packer {
        let (space, rtc, site) = frame_parts(self.frame);
        Packer {
            filter: VisibilityFilter::new(self.opts),
            frame: BakedFrame::new(space, rtc, site.as_deref()),
            rtc,
            quantize: self.opts.quantize,
            textures: self.opts.textures,
            shapes: Mutex::default(),
        }
    }

    fn finish(self) -> Result<Document, ExportError> {
        let (space, rtc, site) = frame_parts(self.frame);
        self.scene.finish(self.opts, (space, rtc, site.as_deref()))
    }

    fn add(&mut self, item: Item) {
        let Item { shape, mut placed } = item;
        (placed.shape, placed.at) = match shape {
            Shape::Own(_, packed) if placed.texture.is_some() => {
                let at = At::Origin(packed.origin);
                (self.scene.add_shape(*packed), at)
            }
            Shape::Own(key, packed) => self.scene.add_own(key, *packed),
            Shape::Shared(shared, at) => {
                let number = match self.known.get(&(Arc::as_ptr(&shared) as usize)) {
                    Some(&number) => number,
                    None => {
                        let packed = shared.take().expect("a usable shape is taken once");
                        let number = self.scene.add_shape(packed);
                        self.known.insert(Arc::as_ptr(&shared) as usize, number);
                        number
                    }
                };
                (number, At::Matrix(Box::new(at.matrix)))
            }
        };
        self.scene.place(placed);
    }
}

impl ProcessingSink for Collect<'_> {
    fn on_frame(&mut self, event: &FrameEvent) {
        self.frame = event.frame;
    }

    /// Asked for after [`Self::on_frame`].
    fn job_converter(&self) -> Option<JobConverter> {
        let packer = self.packer();
        Some(Arc::new(move |job| Box::new(packer.convert(job)) as Box<dyn Any + Send>))
    }

    fn on_converted_batch(&mut self, jobs: Vec<Box<dyn Any + Send>>, _: usize, _: usize) {
        for job in jobs {
            let items = job.downcast::<Vec<Item>>().expect("the converter's own type");
            items.into_iter().for_each(|item| self.add(item));
        }
    }
}

#[cfg(test)]
#[path = "route_tests.rs"]
pub(super) mod tests;
