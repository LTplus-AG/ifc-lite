// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! IFC surface-texture resolution (issues #961, #1781).
//!
//! Decodes `IfcBlobTexture` (embedded PNG) and `IfcPixelTexture` (raw pixels)
//! to RGBA8, and resolves `IfcIndexedTriangleTextureMap` per-triangle texture
//! coordinates aligned with the tessellated face set. All texture logic lives
//! in Rust so the server, CLI, SDK and the browser (wasm) path share one
//! implementation — no Rust/TS drift. The browser layer only uploads the
//! decoded RGBA to a GPU texture; it performs no IFC or image decoding.
//!
//! `IfcImageTexture` (#1781) resolves to an [`ImageTextureRef`] — the
//! `URLReference` plus repeat flags — NOT decoded pixels: the image bytes live
//! outside the model (typically a sibling file inside the `.ifcZIP` container),
//! and the real-world files reference multi-megapixel JPEGs shared by dozens of
//! face sets, so shipping decoded RGBA through every worker/mesh would multiply
//! hundreds of MB. The host layer (browser: `createImageBitmap` on the zip
//! sibling; native consumers: the file next to the .ifc) resolves the reference
//! ONCE per `texture_id` and shares the GPU upload.

use ifc_lite_core::slot::{IfcIndexedTriangleTextureMap as TriangleMap, IfcTextureVertexList};
use ifc_lite_core::{DecodedEntity, EntityDecoder, EntityScanner};

pub(crate) mod raster;
mod raster_header;
#[cfg(any(not(target_arch = "wasm32"), feature = "raster-decode"))]
mod raster_size;
mod source;
pub use raster::{embedded_raster_dimensions, MAX_TEX_DIM as MAX_TEXTURE_DIMENSION};
use source::resolve_surface_texture;
use rustc_hash::FxHashMap;
use std::sync::Arc;

/// Embedded binaries (`IfcBlobTexture.RasterCode`, `IfcPixelTexture.Pixel`)
/// refused because they do not decode exactly: a non-zero unused-bits
/// indicator (not byte-aligned), an odd digit count or a non-hex byte (D18,
/// F4-1). The texture is dropped, not read as a truncated prefix.
static REFUSED_BINARIES: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// How many embedded texture binaries were refused so far (D18), process-wide.
pub fn binary_textures_refused() -> u64 {
    REFUSED_BINARIES.load(std::sync::atomic::Ordering::Relaxed)
}

/// The bytes of a texture attribute that holds a STEP binary, or `None` and
/// one count when it holds a binary that does not decode exactly, or holds
/// anything else but `$`/`*`: a single-quoted `'0FF0000'` is a string, no
/// binary, and was dropped uncounted (F4-1 follow-up, #7776).
fn texture_binary(attr: &ifc_lite_core::AttributeValue) -> Option<Vec<u8>> {
    let decoded = match attr.as_binary_hex() {
        Some(hex) => ifc_lite_core::decode_step_binary(hex.as_bytes()),
        None if attr.is_null() => return None,
        None => None,
    };
    if decoded.is_none() {
        REFUSED_BINARIES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    }
    decoded
}

/// A decoded RGBA8 image ready for GPU upload.
#[derive(Debug, Clone)]
pub struct MeshTexture {
    /// `width * height * 4` bytes, row-major, top-down, straight alpha.
    /// `Arc`-shared so every mesh/attachment referencing this texture reuses
    /// ONE pixel allocation (#1781 — real files share a multi-megapixel image
    /// across dozens of face sets).
    pub rgba: std::sync::Arc<Vec<u8>>,
    pub width: u32,
    pub height: u32,
    /// `IfcSurfaceTexture.RepeatS/RepeatT` → sampler wrap (repeat vs clamp).
    pub repeat_s: bool,
    pub repeat_t: bool,
}

/// Where a resolved surface texture's pixels come from.
#[derive(Debug, Clone)]
pub enum TextureSource {
    /// Decoded RGBA8 (`IfcBlobTexture` / `IfcPixelTexture`), shared via `Arc`
    /// across every face set that maps the same texture entity.
    Decoded(Arc<MeshTexture>),
    /// `IfcImageTexture` (#1781): an external image reference the host layer
    /// resolves (e.g. a sibling file inside the `.ifcZIP` container).
    Image(ImageTextureRef),
}

/// An unresolved `IfcImageTexture` reference (#1781).
#[derive(Debug, Clone)]
pub struct ImageTextureRef {
    /// `IfcImageTexture.URLReference` verbatim (usually a relative filename).
    pub url: String,
    pub repeat_s: bool,
    pub repeat_t: bool,
}

/// A surface texture attached to an output mesh: the stable dedup key plus the
/// pixel source. `texture_id` is the `IfcSurfaceTexture` express id — every
/// mesh sampling the same image carries the same id, so consumers create one
/// GPU texture per id instead of one per mesh.
#[derive(Debug, Clone)]
pub struct TextureAttachment {
    pub texture_id: u32,
    pub source: TextureSource,
}

/// A fully resolved `IfcIndexedTriangleTextureMap` for one face set.
#[derive(Debug, Clone)]
pub struct ResolvedTextureMap {
    /// Express id of the source `IfcSurfaceTexture` (dedup key).
    pub texture_id: u32,
    pub texture: TextureSource,
    /// `IfcTextureVertexList.TexCoordsList` as `[u, v]` (0-based storage).
    pub tex_coords: Vec<[f32; 2]>,
    /// `TexCoordIndex`: per-triangle 1-based indices into `tex_coords`,
    /// parallel to the face set's `CoordIndex`. `None` when the attribute is
    /// `$` — the spec default, meaning texture vertices pair 1:1 with the face
    /// set's `Coordinates`, so its `CoordIndex` doubles as the UV index (the
    /// SketchUp IFC Manager export path authors exactly this shape, #1781).
    pub tex_coord_index: Option<Vec<[u32; 3]>>,
}

impl ResolvedTextureMap {
    /// The attachment consumers stamp on meshes produced from this map.
    pub fn attachment(&self) -> TextureAttachment {
        TextureAttachment {
            texture_id: self.texture_id,
            source: self.texture.clone(),
        }
    }
}

/// Resolve a single `IfcIndexedTriangleTextureMap` entity into a
/// [`ResolvedTextureMap`] keyed by the face set it maps to.
fn resolve_triangle_texture_map(
    entity: &DecodedEntity,
    decoder: &mut EntityDecoder,
    texture_cache: &mut FxHashMap<u32, Option<TextureSource>>,
) -> Option<(u32, u32, ResolvedTextureMap)> {
    // The caller supplies the scan buffer and decoder independently.
    // Use generated indices here without assuming their records match.
    let face_set_id = entity.ref_at(TriangleMap::MAPPED_TO.index())?;

    // Use the first reference in Maps.
    let maps = entity.attr(TriangleMap::MAPS.index())?.as_list()?;
    let texture_id = maps.iter().find_map(|m| m.as_entity_ref())?;
    let texture = resolve_surface_texture(texture_id, decoder, texture_cache)?;

    // TexCoords → IfcTextureVertexList.TexCoordsList (attr 0). Use `map` +
    // `collect::<Option<_>>` (NOT filter_map): a malformed entry must reject the
    // whole map, not silently drop a row. Dropping one shifts every later row
    // left, and `tex_coord_index[n]` must stay parallel to triangle `n` in
    // build_flat_shaded_mesh_with_uvs — a compressed list scrambles all UVs.
    let tvl_id = entity.ref_at(TriangleMap::TEX_COORDS.index())?;
    let tvl = decoder.decode_by_id(tvl_id).ok()?;
    // A reference can name a different record. Keep accepting the same
    // list shape without asserting its owner in debug builds.
    let coord_list = tvl.list_at(IfcTextureVertexList::TEX_COORDS_LIST.index())?;
    let tex_coords: Vec<[f32; 2]> = coord_list
        .iter()
        .map(|c| {
            let [u, v, ..] = c.as_list()? else { return None };
            Some([u.as_float()? as f32, v.as_float()? as f32])
        })
        .collect::<Option<Vec<_>>>()?;
    if tex_coords.is_empty() {
        return None;
    }

    // TexCoordIndex (attr 3) → per-triangle [i, j, k]. Same all-or-nothing rule
    // so the index stays 1:1 with the triangle list. `$` (null) is VALID per
    // spec — texture vertices then pair 1:1 with the face set's Coordinates and
    // its CoordIndex doubles as the UV index (`None` here; the mesher derives
    // the per-triangle index from the face set itself, #1781).
    let tex_coord_index: Option<Vec<[u32; 3]>> = match entity.attr(TriangleMap::TEX_COORD_INDEX.index()) {
        Some(attr) if !attr.is_null() => {
            let index_attr = attr.as_list()?;
            let idx: Vec<[u32; 3]> = index_attr
                .iter()
                .map(|tri| {
                    let [a, b, c] = tri.as_list()? else { return None };
                    // Keep invalid INTEGER corners aligned for the mesher's
                    // zero-UV fallback. Non-integer rows cannot describe a map.
                    let corner = |value: &ifc_lite_core::AttributeValue| {
                        let ifc_lite_core::AttributeValue::Integer(_) = value else { return None };
                        Some(value.as_ifc_index().map_or(0, |index| index + 1))
                    };
                    Some([corner(a)?, corner(b)?, corner(c)?])
                })
                .collect::<Option<Vec<_>>>()?;
            if idx.is_empty() {
                return None;
            }
            Some(idx)
        }
        _ => None,
    };

    Some((
        face_set_id,
        tvl_id,
        ResolvedTextureMap {
            texture_id,
            texture,
            tex_coords,
            tex_coord_index,
        },
    ))
}

/// Scan the model for `IfcIndexedTriangleTextureMap` entities and build an index
/// keyed by the face set id each one maps to (issue #961). Cheap substring
/// bail-out keeps untextured files (the overwhelming majority) off the scan.
pub fn build_texture_index(
    content: &[u8],
    decoder: &mut EntityDecoder,
) -> FxHashMap<u32, ResolvedTextureMap> {
    let mut index = FxHashMap::default();
    scan_texture_maps(content, decoder, |face_set_id, _, resolved| {
        index.entry(face_set_id).or_insert(resolved);
    });
    index
}

/// [`build_texture_index`], plus the express id of the `IfcTextureVertexList`
/// each indexed map read, by the same face set id, for f64 source readers: the
/// index itself stores `f32`. One scan, so both maps agree on the winning map.
pub fn build_texture_index_with_vertex_lists(
    content: &[u8],
    decoder: &mut EntityDecoder,
) -> (FxHashMap<u32, ResolvedTextureMap>, FxHashMap<u32, u32>) {
    let (mut index, mut vertex_lists) = (FxHashMap::default(), FxHashMap::default());
    scan_texture_maps(content, decoder, |face_set_id, tvl_id, resolved| {
        index.entry(face_set_id).or_insert(resolved);
        vertex_lists.entry(face_set_id).or_insert(tvl_id);
    });
    (index, vertex_lists)
}

/// Every resolvable map in file order, as `(face set, vertex list, map)`.
fn scan_texture_maps(
    content: &[u8],
    decoder: &mut EntityDecoder,
    mut visit: impl FnMut(u32, u32, ResolvedTextureMap),
) {
    if ifc_lite_core::find_keyword(content, b"IFCINDEXEDTRIANGLETEXTUREMAP").is_none() {
        return;
    }
    let mut texture_cache: FxHashMap<u32, Option<TextureSource>> = FxHashMap::default();
    let mut scanner = EntityScanner::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        if !ifc_lite_core::keyword_eq(type_name, "IFCINDEXEDTRIANGLETEXTUREMAP") {
            continue;
        }
        if let Ok(entity) = decoder.decode_at_with_id(id, start, end) {
            if let Some((face_set_id, tvl_id, resolved)) =
                resolve_triangle_texture_map(&entity, decoder, &mut texture_cache)
            {
                visit(face_set_id, tvl_id, resolved);
            }
        }
    }
}
