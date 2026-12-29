// SPDX-License-Identifier: MPL-2.0

//! Surface sources for indexed triangle maps. These maps exist only in
//! IFC4 and later. Use that layout even for a missing or inconsistent
//! header, as before. IFC2X3 lacks the Parameter field before the payload.

use super::raster::{decode_raster_image, MAX_TEX_DIM};
use super::{texture_binary, ImageTextureRef, MeshTexture, TextureSource};
use ifc_lite_core::slot::{IfcBlobTexture, IfcImageTexture, IfcPixelTexture};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcType, SchemaVersion};
use rustc_hash::FxHashMap;
use std::sync::Arc;

const INDEXED_LAYOUT: SchemaVersion = SchemaVersion::Ifc4;

// NOTE: `IfcSurfaceTexture.TextureTransform` (IfcCartesianTransformationOperator2D)
// is intentionally NOT applied. The authored `IfcTextureVertexList` coordinates
// already map the image as intended (the buildingSMART annex-E reference renders
// them ~1:1); applying the operator's Scale (e.g. 48 in the blob fixture)
// over-tiles the texture into noise. If a future file genuinely needs a UV
// rotation/offset we can revisit, but no test fixture requires it.

/// Decode `IfcBlobTexture.RasterCode` to RGBA8.
fn decode_blob_texture(entity: &DecodedEntity) -> Option<MeshTexture> {
    let bytes = texture_binary(entity.attr(IfcBlobTexture::RASTER_CODE.at(INDEXED_LAYOUT)?)?)?;
    if bytes.len() < 8 {
        return None;
    }
    // Dispatch on the image's magic bytes (PNG or JPEG) rather than trusting the
    // RasterFormat string spelling ('PNG' / 'JPG' / 'JPEG' all occur).
    let (rgba, width, height) = decode_raster_image(&bytes)?;
    Some(MeshTexture {
        rgba: Arc::new(rgba),
        width,
        height,
        repeat_s: entity.logical_at(IfcBlobTexture::REPEAT_S).unwrap_or(true),
        repeat_t: entity.logical_at(IfcBlobTexture::REPEAT_T).unwrap_or(true),
    })
}

/// Expand the binary pixels of an `IfcPixelTexture` to RGBA8, top row first
/// like a decoded PNG or JPEG. The file lists them "from left to right, bottom
/// to top", so its rows are read from the last to the first.
fn decode_pixel_texture(entity: &DecodedEntity) -> Option<MeshTexture> {
    // Validate the signed values BEFORE casting — a malformed `-1` would become
    // u32::MAX and try to reserve absurd memory. Bound the dimensions
    // (16384² RGBA ≈ 1 GiB) so a hostile/garbage file is rejected cleanly.
    let width = entity.int_at(IfcPixelTexture::WIDTH.at(INDEXED_LAYOUT)?)?;
    let height = entity.int_at(IfcPixelTexture::HEIGHT.at(INDEXED_LAYOUT)?)?;
    let components = entity.int_at(IfcPixelTexture::COLOUR_COMPONENTS.at(INDEXED_LAYOUT)?)?;
    let max_dim = MAX_TEX_DIM as i64;
    if width <= 0
        || height <= 0
        || width > max_dim
        || height > max_dim
        || !(1..=4).contains(&components)
    {
        return None;
    }
    let width = width as u32;
    let height = height as u32;
    let components = components as usize;
    let pixels = entity.list_at(IfcPixelTexture::PIXEL.at(INDEXED_LAYOUT)?)?;
    let expected = (width as usize) * (height as usize);
    // Reject a cardinality mismatch BEFORE decoding: a hostile file declaring
    // tiny dimensions but carrying a huge Pixel list would otherwise decode
    // (and allocate) the whole list just to fail the length check at the end.
    if pixels.len() != expected {
        return None;
    }
    let mut rgba = Vec::with_capacity(expected * 4);
    for px in pixels.chunks_exact(width as usize).rev().flatten() {
        let comp = texture_binary(px)?;
        if comp.len() < components {
            return None;
        }
        // Expand 1..=4 colour components to RGBA8.
        let (r, g, b, a) = match components {
            1 => (comp[0], comp[0], comp[0], 255),
            2 => (comp[0], comp[0], comp[0], comp[1]),
            3 => (comp[0], comp[1], comp[2], 255),
            _ => (comp[0], comp[1], comp[2], comp[3]),
        };
        rgba.extend_from_slice(&[r, g, b, a]);
    }
    if rgba.len() != expected * 4 {
        return None;
    }
    Some(MeshTexture {
        rgba: Arc::new(rgba),
        width,
        height,
        repeat_s: entity.logical_at(IfcPixelTexture::REPEAT_S).unwrap_or(true),
        repeat_t: entity.logical_at(IfcPixelTexture::REPEAT_T).unwrap_or(true),
    })
}

/// The host resolves the external image reference (#1781).
fn read_image_texture(entity: &DecodedEntity) -> Option<ImageTextureRef> {
    let url = entity
        .string_at(IfcImageTexture::URL_REFERENCE.at(INDEXED_LAYOUT)?)?
        .trim()
        .to_string();
    if url.is_empty() {
        return None;
    }
    Some(ImageTextureRef {
        url,
        repeat_s: entity.logical_at(IfcImageTexture::REPEAT_S).unwrap_or(true),
        repeat_t: entity.logical_at(IfcImageTexture::REPEAT_T).unwrap_or(true),
    })
}

/// Resolve an `IfcSurfaceTexture` subtype reference to a pixel source. Decoded
/// results are cached per `build_texture_index` run: real files map ONE texture
/// entity from dozens of `IfcIndexedTriangleTextureMap`s (one per face set), so
/// without the cache the same image would decode once per face set.
pub(super) fn resolve_surface_texture(
    texture_id: u32,
    decoder: &mut EntityDecoder,
    cache: &mut FxHashMap<u32, Option<TextureSource>>,
) -> Option<TextureSource> {
    if let Some(cached) = cache.get(&texture_id) {
        return cached.clone();
    }
    let resolved = decoder
        .decode_by_id(texture_id)
        .ok()
        .and_then(|entity| match entity.ifc_type {
            IfcType::IfcBlobTexture => {
                decode_blob_texture(&entity).map(|t| TextureSource::Decoded(Arc::new(t)))
            }
            IfcType::IfcPixelTexture => {
                decode_pixel_texture(&entity).map(|t| TextureSource::Decoded(Arc::new(t)))
            }
            IfcType::IfcImageTexture => read_image_texture(&entity).map(TextureSource::Image),
            _ => None,
        });
    cache.insert(texture_id, resolved.clone());
    resolved
}
