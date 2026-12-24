// SPDX-License-Identifier: MPL-2.0
//! glTF 2.0 / **GLB** exporter — triangulated render geometry as a binary glTF container.
//!
//! Source: the unified Rust mesh pipeline of `ifc_lite_processing`. One material per
//! colour and finish, one node per placed item. A shape is stored once, relative to
//! its own origin, and nodes place it, so georef-scale models keep their f32 precision.
//!
//! There is one way to a GLB: the model is meshed once, whatever its size, and each
//! shape turns into file bytes on the thread that made it (`route`, `scene`).

use std::io::{self, Write};
use std::sync::Arc;

// The exporter's own maps are all `FxHashMap`.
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

use crate::error::ExportError;
use ifc_lite_core::EntityIndex;
#[cfg(test)]
use ifc_lite_processing::MeshData;
#[cfg(all(test, feature = "gltf-textures"))]
use ifc_lite_processing::TessellationQuality;
#[cfg(test)]
use serde_json::Value;

// Child modules reach each other and the errors below via `super`.
// `route` and `from_meshes` fill a `scene`, `container` writes it. `streaming`
// (multi-buffer glTF) still has an assembler of its own.
mod blocks;
mod chunker;
mod container;
mod element_nodes;
mod emit_mesh;
mod finish;
mod from_meshes;
mod index16;
mod json_text;
mod material;
mod matrix;
mod nodes;
mod options;
mod pack;
mod place;
mod route;
mod scene;
mod schema;
mod shared;
mod streaming;
mod texture;
mod view;

pub(crate) use nodes::frame_parts;
#[cfg(test)]
use options::mesh_visible;
pub use options::{GltfOptions, GltfStats};
use scene::Scene;
pub use streaming::{export_gltf_streaming, export_gltf_streaming_with_index, GltfBuffer};

// The infallible assembler is crate-private (#7675); only its tests name it.
#[cfg(test)]
use from_meshes::export_glb_from_meshes;
pub use from_meshes::{try_export_glb_from_meshes, try_export_glb_from_meshes_with_finishes};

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

/// Like [`try_export_glb`] but also returns coverage stats.
///
/// The model is meshed once at every size, and no more than one batch of meshes
/// is held: a finished shape waits as the bytes the file will carry. Peak memory
/// is about one GLB on top of what meshing itself needs; [`write_glb`] saves the
/// output buffer's address space as well.
///
/// Beyond the [`ExportError::NoRenderGeometry`] guard, a GLB past glTF's 4 GiB
/// returns [`ExportError::TooLarge`] with its size, so a caller can fall back to
/// [`export_gltf_streaming`] (#1516).
///
/// A document that would carry a non-finite number (an accessor bound or node
/// transform past the f32 range, from placements about 1e39 m apart) is refused:
/// JSON writes it as `null`, so it is [`ExportError::Serialization`], not a GLB
/// the glTF schema rejects.
pub fn try_export_glb_with_stats(
    content: &[u8],
    opts: &GltfOptions,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    glb(content, opts, None)
}

/// Like [`try_export_glb_with_stats`] but reuses a pre-built entity index — for a
/// caller that also runs the attribute pass ([`crate::stream_export_model_with_index`])
/// over the same bytes, `build_entity_index` once and share it across both. `index`
/// MUST be built from the same `content`; output is byte-identical to
/// [`try_export_glb_with_stats`].
pub fn try_export_glb_with_stats_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    glb(content, opts, Some(index))
}

fn glb(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    let document = route::document(content, opts, index, Scene::default())?;
    let stats = document.stats;
    Ok((container::to_vec(document)?, stats))
}

/// Write the GLB of `content` to a file or stream, with the bytes
/// [`try_export_glb_with_stats`] returns.
///
/// `open` is called once, with the file's size, after everything that can refuse
/// the export; it returns where to write. The geometry is given back while it is
/// written, so no second copy of it ever exists. Give a writer that takes whole
/// blocks: the calls are few and large. `index`: see
/// [`try_export_glb_with_stats_with_index`].
pub fn write_glb<W: Write>(
    content: &[u8],
    opts: &GltfOptions,
    index: Option<Arc<EntityIndex>>,
    open: impl FnOnce(u32) -> io::Result<W>,
) -> Result<(W, GltfStats), ExportError> {
    let document = route::document(content, opts, index, Scene::default())?;
    let (size, stats) = (container::file_size(&document)?, document.stats);
    let failed = |e: io::Error| ExportError::Serialization { stage: "GLB file", detail: e.to_string() };
    let mut out = open(size).map_err(failed)?;
    container::write(document, size, &mut out).map_err(failed)?;
    out.flush().map_err(failed)?;
    Ok((out, stats))
}

/// The same as [`try_export_glb_with_stats`], which has bounded memory itself.
#[deprecated(note = "every GLB export has bounded memory now: use `try_export_glb_with_stats`")]
pub fn try_export_glb_streaming_bounded(
    content: &[u8],
    opts: &GltfOptions,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    glb(content, opts, None)
}

/// The same as [`try_export_glb_with_stats_with_index`], which has bounded
/// memory itself.
#[deprecated(note = "every GLB export has bounded memory now: use `try_export_glb_with_stats_with_index`")]
pub fn try_export_glb_streaming_bounded_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    glb(content, opts, Some(index))
}

/// Projected size of the single-GLB export of a model: what
/// [`try_export_glb_with_stats`] would write, without holding the geometry.
#[derive(Debug, Clone, Copy)]
pub struct GlbSizeProjection {
    /// Projected total GLB container size in bytes (header + JSON + BIN, incl.
    /// chunk headers). Exact when it fits; a lower bound once oversize (the
    /// truncated buffer numbers in the discarded JSON make it marginally short).
    /// 0 for a model whose export is refused for another reason than its size.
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

/// Project the single-GLB size for `content` without holding its geometry or
/// allocating the output (#1516). Lets a caller pick single GLB vs multi-buffer
/// glTF up front. Meshes the model once (the price of an exact size).
pub fn project_glb_size(content: &[u8], opts: &GltfOptions) -> GlbSizeProjection {
    projection(content, opts, None)
}

/// Shared-index [`project_glb_size`] (see [`try_export_glb_with_stats_with_index`]).
pub fn project_glb_size_with_index(
    content: &[u8],
    opts: &GltfOptions,
    index: Arc<EntityIndex>,
) -> GlbSizeProjection {
    projection(content, opts, Some(index))
}

fn projection(content: &[u8], opts: &GltfOptions, index: Option<Arc<EntityIndex>>) -> GlbSizeProjection {
    match route::document(content, opts, index, Scene::measuring()) {
        Ok(document) => GlbSizeProjection {
            total_bytes: container::projected_size(&document),
            bin_bytes: document.bin_len,
            fits_single_glb: container::file_size(&document).is_ok(),
            stats: document.stats,
        },
        // Nothing to export, or refused; size is not what stands in the way.
        Err(_) => GlbSizeProjection {
            total_bytes: 0,
            bin_bytes: 0,
            fits_single_glb: true,
            stats: GltfStats::default(),
        },
    }
}

/// The error every from-bytes assembler returns for a document whose `part`
/// (see [`schema::non_finite_part`]) is not finite (#14048, after #14098).
fn non_finite_error(part: &'static str) -> ExportError {
    ExportError::Serialization {
        stage: "glTF JSON",
        detail: format!(
            "{part} exceed the 32-bit float range (geometry placed too far apart); \
             JSON would write them as null"
        ),
    }
}

/// [`non_finite_error`] if `gltf` carries a non-finite number.
fn refuse_non_finite(gltf: &schema::Gltf<'_>) -> Result<(), ExportError> {
    schema::non_finite_part(gltf).map_or(Ok(()), |part| Err(non_finite_error(part)))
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
mod site_placement_tests;
