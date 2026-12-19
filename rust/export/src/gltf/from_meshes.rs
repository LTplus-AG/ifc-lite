// SPDX-License-Identifier: MPL-2.0
//! The **from-meshes** GLB path: assemble a GLB from already-produced meshes (the
//! viewer's `MeshData`, flattened) with no re-meshing, plus its fail-closed wrapper.
//!
//! Split out of `gltf.rs` to keep that module under its size ratchet; the logic is
//! unchanged, so the emitted bytes are identical.

use super::{build_gltf, frame_parts, pack_glb, Chunker, GltfStats, MeshView};
use crate::error::ExportError;
use ifc_lite_processing::MeshFrame;

/// Fail-closed from-meshes GLB export: validates the per-mesh
/// `vertex_counts` / `index_counts` (and normals) against the flattened buffers, and
/// the index VALUES against the vertex counts, BEFORE assembling. Returns
/// [`ExportError::MalformedMeshInput`] when a declared vertex/index count runs past
/// the end of `positions` / `indices`, an `index_counts` entry is missing, `normals`
/// is empty or too short to cover every emitted vertex, or an index names a vertex
/// its own mesh does not have — instead of silently dropping the un-backed meshes
/// (which the crate-private infallible assembler does — a valid GLB missing part of the model,
/// reported as success) or copying the out-of-range index straight into the BIN
/// chunk. Prefer this at any boundary where the counts and buffers come from
/// separate sources (the wasm FFI).
///
/// `world_matrix` is the frame the meshes were baked in, as the column-major 4x4
/// (IFC Z-up, metres, f64) that carries a baked point back to IFC world:
/// `world = M · baked` (`MeshFrame::world_matrix`; the viewer builds it from its
/// `CoordinateInfo`). It rides the scene ROOT in the GLB's own Y-up axes, exactly
/// as the from-bytes exporters restore the RTC offset and site placement, so the
/// same file lands in the same place whichever path produced it (#7734). `None`
/// is a model that was not shifted. A matrix that is not 16 finite numbers is
/// refused as [`ExportError::MalformedMeshInput`].
///
/// This is the only public from-meshes GLB entry point (#7675, EXPORT-GEOM-14):
/// the infallible assembler behind it is crate-private, because it ships a
/// truncated GLB as success on malformed counts.
///
/// ```compile_fail
/// use ifc_lite_export::export_glb_from_meshes;
/// ```
#[allow(clippy::too_many_arguments)]
pub fn try_export_glb_from_meshes(
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
    vertex_counts: &[u32],
    index_counts: &[u32],
    colors: &[f32],
    origins: &[f64],
    express_ids: &[u32],
    include_metadata: bool,
    lit: bool,
    emissive: bool,
    world_matrix: Option<&[f64]>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    try_export_glb_from_meshes_with_finishes(
        positions, normals, indices, vertex_counts, index_counts, colors, origins,
        express_ids, include_metadata, lit, emissive, world_matrix, None,
    )
}

/// Export flat meshes with optional `[metallic, roughness]` pairs in mesh order.
/// A non-finite component represents an unauthored value.
#[allow(clippy::too_many_arguments)]
pub fn try_export_glb_from_meshes_with_finishes(
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
    vertex_counts: &[u32],
    index_counts: &[u32],
    colors: &[f32],
    origins: &[f64],
    express_ids: &[u32],
    include_metadata: bool,
    lit: bool,
    emissive: bool,
    world_matrix: Option<&[f64]>,
    finishes: Option<&[f32]>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    let frame = crate::frame::mesh_frame_from_world_matrix(world_matrix)?;
    // Sum the declared counts and check they fit the flattened buffers. `u64` sums so a
    // caller passing absurd counts can't overflow `usize` on wasm32 before the compare.
    let n = vertex_counts.len();
    if let Some(values) = finishes {
        if values.len() as u64 != n as u64 * 2 {
            return Err(ExportError::MalformedMeshInput {
                detail: format!("expected one finish pair per mesh ({n}), got {} values", values.len()),
            });
        }
    }
    let vsum: u64 = vertex_counts.iter().map(|&c| c as u64).sum();
    let isum: u64 = index_counts.iter().take(n).map(|&c| c as u64).sum();
    if vsum * 3 > positions.len() as u64 {
        return Err(ExportError::MalformedMeshInput {
            detail: format!(
                "vertex_counts sum to {vsum} vertices ({} position floats) but `positions` has {}",
                vsum * 3,
                positions.len()
            ),
        });
    }
    // Parallel-array contract: each declared mesh needs its own `index_counts` entry.
    // With fewer entries the assembler reads a missing count as 0 indices, so those
    // meshes fail `view_ok` and vanish from a "successful" GLB.
    if index_counts.len() < n {
        return Err(ExportError::MalformedMeshInput {
            detail: format!(
                "`index_counts` has {} entries but `vertex_counts` declares {n} meshes",
                index_counts.len()
            ),
        });
    }
    // Normals must cover EVERY emitted vertex. Empty (or short) normals make the
    // under-covered meshes fall back to an empty normal slice, silently failing the
    // `view_ok` `normals.len() == positions.len()` gate — with empty normals that drops
    // the WHOLE model into a valid-but-empty GLB.
    if (normals.len() as u64) < vsum * 3 {
        return Err(ExportError::MalformedMeshInput {
            detail: format!(
                "`normals` has {} floats but the meshes need {} (vertex_counts sum to {vsum})",
                normals.len(),
                vsum * 3
            ),
        });
    }
    if isum > indices.len() as u64 {
        return Err(ExportError::MalformedMeshInput {
            detail: format!(
                "index_counts sum to {isum} but `indices` has {}",
                indices.len()
            ),
        });
    }
    // Every check above is about a COUNT running past a buffer. A block that is
    // not whole triangles, or an index VALUE outside its mesh, passes all of
    // them; the assembler would write the first as a TRIANGLES primitive whose
    // count is not a multiple of 3 and copy the second into the BIN chunk. The
    // COLLADA writer refuses both through the same predicate.
    crate::mesh_input::check_index_blocks(indices, vertex_counts, index_counts)?;
    // Every count is backed and every mesh's normals/indices are present, so the
    // infallible assembler's malformed-input `break` is unreachable and no mesh is dropped.
    let (glb, stats) = export_glb_from_meshes_in_frame(
        positions, normals, indices, vertex_counts, index_counts, colors, origins,
        express_ids, include_metadata, lit, emissive, frame, finishes,
    )?;
    // Zero visible meshes (empty input, or every declared mesh failing `view_ok` —
    // e.g. a single-vertex/zero-index mesh) passes every count check above trivially
    // and would otherwise return a "successful" GLB that glTF-Validator rejects:
    // `accessors`/`bufferViews`/`meshes`/`nodes` are EMPTY_ENTITY (glTF schema
    // `minItems: 1` when present) and `buffers[0].byteLength` is 0 (schema
    // `minimum: 1`). `try_export_glb` (the from-bytes sibling, #1438/#1516) already
    // fails closed here with `NoRenderGeometry`; this from-meshes entry point —
    // reachable from the viewer's `exportGlbFromMeshes` — did not.
    crate::error::require_render_geometry(stats.meshes)?;
    Ok((glb, stats))
}

/// [`export_glb_from_meshes_in_frame`] for meshes that were not shifted
/// (`MeshFrame::RawIfc`): no root transform.
#[allow(clippy::too_many_arguments)]
#[cfg(test)]
pub(crate) fn export_glb_from_meshes(
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
    vertex_counts: &[u32],
    index_counts: &[u32],
    colors: &[f32],
    origins: &[f64],
    express_ids: &[u32],
    include_metadata: bool,
    lit: bool,
    emissive: bool,
) -> (Vec<u8>, GltfStats) {
    export_glb_from_meshes_in_frame(
        positions, normals, indices, vertex_counts, index_counts, colors, origins,
        express_ids, include_metadata, lit, emissive, MeshFrame::RawIfc, None,
    )
    .expect("test fixtures fit a GLB with f32-representable positions")
}

/// Assemble a GLB from already-produced meshes (the viewer's MeshData — **no re-meshing**).
/// Per mesh `i`: `vertex_counts[i]` vertices + `index_counts[i]` indices, taken in order
/// from the concatenated `positions`/`normals`/`indices`; `colors` is RGBA per mesh,
/// `origins` is xyz per mesh, `express_ids` labels each mesh. Indices are per-mesh LOCAL.
/// Callers pass exactly the meshes they want emitted (visibility filtering is theirs).
///
/// NOTE: on malformed input — a `vertex_counts`/`index_counts` entry that runs past the
/// end of the flattened buffers — this stops at the first un-backed mesh and returns the
/// valid prefix, so a caller bug would ship a GLB missing the model's tail as "success".
/// That is why it is crate-private: [`try_export_glb_from_meshes`] validates first and
/// turns it into [`ExportError::MalformedMeshInput`] (#7675, EXPORT-GEOM-14).
///
/// Errors: [`ExportError::MalformedMeshInput`] when finite but far-apart `origins`
/// bake a vertex past the `f32` range glTF positions are stored in (its accessor
/// bound would serialize as `null`), and [`ExportError::TooLarge`] past the GLB
/// container's 4 GiB limit.
#[allow(clippy::too_many_arguments)]
// The index `i` walks several parallel count/offset arrays in lockstep; a
// range loop is the clearest expression and avoids zipping ragged slices.
#[allow(clippy::needless_range_loop)]
pub(crate) fn export_glb_from_meshes_in_frame(
    positions: &[f32],
    normals: &[f32],
    indices: &[u32],
    vertex_counts: &[u32],
    index_counts: &[u32],
    colors: &[f32],
    origins: &[f64],
    express_ids: &[u32],
    include_metadata: bool,
    lit: bool,
    emissive: bool,
    frame: MeshFrame,
    finishes: Option<&[f32]>,
) -> Result<(Vec<u8>, GltfStats), ExportError> {
    // Gate every float BEFORE any of it is read: a non-finite coordinate has no
    // representation in glTF JSON (`serde_json` writes `null`, which is
    // schema-invalid) and, left alone, propagates through the scene-centre
    // subtraction into vertices that were fine. See `crate::mesh_input`.
    let scrubbed = crate::mesh_input::scrub_nonfinite(positions, normals, colors, origins);
    let (positions, normals, colors, origins) = (
        &*scrubbed.positions,
        &*scrubbed.normals,
        &*scrubbed.colors,
        &*scrubbed.origins,
    );
    let n = vertex_counts.len();
    // The viewer's `MeshData` arrives pre-welded from the mesh source
    // (`ifc_lite_geometry::mesh_weld`, run in the object frame for shared
    // geometry and at `element::build_mesh_data` for the rest), so this path no
    // longer re-welds — it slices each mesh's block straight into a borrowing
    // `MeshView`. Views borrow the caller's buffers, which outlive the call.
    let mut views: Vec<MeshView> = Vec::with_capacity(n);
    let mut vbase = 0usize; // running vertex offset
    let mut ibase = 0usize; // running index offset
    for i in 0..n {
        let vc = vertex_counts[i] as usize;
        let ic = index_counts.get(i).copied().unwrap_or(0) as usize;
        // Checked: on wasm32 a `u32` count times 3 wraps `usize`, so an
        // unchecked bound could pass and then slice start > end (a panic).
        let vend = vbase.checked_add(vc);
        let pend = vend.and_then(|v| v.checked_mul(3)).filter(|&p| p <= positions.len());
        let iend = ibase.checked_add(ic).filter(|&e| e <= indices.len());
        let (Some(vend), Some(pend), Some(iend)) = (vend, pend, iend) else {
            break; // malformed counts — stop rather than panic
        };
        let pslice = &positions[vbase * 3..pend];
        let nslice: &[f32] = normals.get(vbase * 3..pend).unwrap_or(&[]);
        let islice = &indices[ibase..iend];
        let color = crate::color_space::rgba_at(colors, i);
        let origin = [
            origins.get(i * 3).copied().unwrap_or(0.0),
            origins.get(i * 3 + 1).copied().unwrap_or(0.0),
            origins.get(i * 3 + 2).copied().unwrap_or(0.0),
        ];
        views.push(MeshView {
            express_id: express_ids.get(i).copied().unwrap_or(0),
            ifc_type: "",
            global_id: None,
            positions: pslice,
            normals: nslice,
            indices: islice,
            color,
            origin,
            // The viewer's MeshData drops the instancing side-channel across the
            // worker boundary (it is `#[serde(skip)]`), so this path is always flat.
            instance: None,
            appearance: None,
            finish: finishes.and_then(|values| {
                ifc_lite_processing::prepass::finish_from_wire([values[i * 2], values[i * 2 + 1]])
            }),
        });
        vbase = vend;
        ibase = iend;
    }
    // From-meshes geometry is Y-up and never instances (no side-channel), so
    // the only frame work is putting the baked frame back on the root.
    // Quantization is a from-bytes feature; the viewer path stays f32.
    let mut ch = Chunker::new(12, usize::MAX, None);
    let (space, rtc_zup, site_zup) = frame_parts(frame);
    let (gltf, stats) = build_gltf(
        &views,
        include_metadata,
        None,
        lit,
        emissive,
        space,
        rtc_zup,
        site_zup.as_deref(),
        false,
        &mut ch,
    );
    ch.refuse_oversize()?;
    // The scrub above makes every INPUT finite; their SUM need not be. Two meshes
    // whose origins sit ~1e39 apart bake (f64 -> f32) to an infinite position,
    // and the accessor bound for it would serialize as `null`.
    if let Some(part) = super::schema::non_finite_part(&gltf) {
        return Err(ExportError::MalformedMeshInput {
            detail: format!("`origins` put the {part} outside the f32 range of glTF"),
        });
    }
    let json = serde_json::to_vec(&gltf).expect("glTF JSON serializes");
    Ok((pack_glb(&json, &ch.runs())?, stats))
}
