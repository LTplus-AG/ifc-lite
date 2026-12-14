// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Mesh-output determinism manifest - the pipeline-level companion to the
//! kernel's predicate sign manifest (`ifc_lite_geometry::kernel::manifest`).
//!
//! Runs the full `process_geometry` pipeline over a small synthetic fixture
//! and FNV-1a-hashes the emitted wire bytes: per-mesh, in emit order, as three
//! separate hashes - `positions_hash` (position f32 bits), `normals_hash`
//! (normal f32 bits), and `indices_origin_hash` (express id, geometry class,
//! indices, origin f64 bits) - so the cross-target guard can assert positions
//! and topology byte-identical on every target while exempting only the curved
//! mesh's normals for the libm trig gap. Plus the sorted `flat_voids`,
//! `flat_material_colors`
//! and `flat_styles_rgba8` wire arrays. The resulting [`MeshManifest`] is
//! pinned in `rust/processing/tests/manifests/mesh_determinism.json`
//! (asserted on x86_64 AND arm64) and in its wasm32 pair (identical except
//! the documented libm-trig gap). The native test and the `wasm-bindings`
//! wasm-bindgen-test leg both call [`compute_mesh_manifest`], so the fixture
//! and hashing cannot drift between targets.
//! Contract: `docs/architecture/mesh-determinism.md`.
//!
//! Shared library code (not a test util feature) for the same reason the
//! kernel manifest is: the wasm leg lives in a different crate and must run
//! the exact same battery.

use crate::prepass::{
    flat_material_colors, flat_styles_rgba8, flat_voids, resolve_prepass, PrepassSpans,
    ResolveOptions,
};
use crate::processor::{process, ProcessingRequest};
use ifc_lite_core::{build_entity_index, EntityDecoder, EntityScanner};
use ifc_lite_geometry::TessellationQuality;
use serde::{Deserialize, Serialize};

mod diff;
mod fixture;

pub use diff::diff_report;
pub use fixture::FIXTURE_IFC;

const FNV_OFFSET_BASIS: u64 = ifc_lite_core::hash::FNV64_OFFSET;

fn fnv1a_bytes(h: &mut u64, bytes: &[u8]) {
    *h = ifc_lite_core::hash::fnv1a64_extend(*h, bytes);
}

fn fnv1a_u32s(h: &mut u64, vals: &[u32]) {
    for v in vals {
        fnv1a_bytes(h, &v.to_le_bytes());
    }
}

fn fnv1a_f32_bits(h: &mut u64, vals: &[f32]) {
    for v in vals {
        fnv1a_bytes(h, &v.to_bits().to_le_bytes());
    }
}

fn hex(h: u64) -> String {
    format!("0x{h:016x}")
}

/// Per-mesh manifest entry: enough to identify WHICH mesh diverged and how big
/// it was, without committing the raw vertex data.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MeshManifestEntry {
    pub express_id: u32,
    pub geometry_class: u8,
    pub vertex_count: usize,
    pub triangle_count: usize,
    /// FNV-1a over the position f32 bits (little-endian). Split out from the
    /// normals so the cross-target guard can assert it byte-identical for EVERY
    /// mesh, including the curved-profile one: the circle-tessellation libm
    /// sin/cos gap lands in the near-zero radial-normal components, not here.
    pub positions_hash: String,
    /// FNV-1a over the normal f32 bits. The ONLY per-mesh surface allowed to
    /// differ across targets, and only for the curved-profile mesh (see the
    /// wasm leg's trig-gap guard).
    pub normals_hash: String,
    /// FNV-1a over (express_id, geometry_class, indices u32, origin f64 bits) -
    /// identity, topology and placement, byte-identical across all targets.
    pub indices_origin_hash: String,
}

/// The pinned mesh-output determinism fingerprint.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MeshManifest {
    /// FNV-1a over every per-mesh hash in emit order, then the labelled
    /// `flat_voids`, `flat_material_colors` and `flat_styles_rgba8` wire
    /// arrays.
    pub hash: String,
    pub mesh_count: usize,
    pub vertex_count: usize,
    pub triangle_count: usize,
    /// FNV-1a over the sorted `flat_voids` `(keys, counts, values)` arrays.
    pub voids_hash: String,
    /// Number of void hosts on the wire - must stay >= 2 or the sorted key
    /// order stops being load-bearing (a one-entry array pins no order).
    pub void_host_count: usize,
    /// FNV-1a over the sorted `flat_material_colors` `(ids, counts, rgba8)` arrays.
    pub material_colors_hash: String,
    /// Number of material-coloured elements on the wire - same >= 2 rationale.
    pub material_element_count: usize,
    /// FNV-1a over the sorted `flat_styles_rgba8` `(ids, rgba8)` arrays - the
    /// third flat wire surface, same cross-target contract as the other two.
    pub styles_hash: String,
    /// Number of style entries on the wire (geometry, material and element
    /// ids across the layered precedence) - same >= 2 rationale.
    pub style_entry_count: usize,
    pub meshes: Vec<MeshManifestEntry>,
}

impl MeshManifest {
    pub fn to_json(&self) -> String {
        let mut json = serde_json::to_string_pretty(self)
            .expect("MeshManifest serialization cannot fail");
        json.push('\n');
        json
    }

    pub fn from_json(json: &str) -> Result<Self, serde_json::Error> {
        serde_json::from_str(json)
    }
}

/// The three flat prepass wire surfaces the manifest pins, computed over the
/// fixture by [`resolve_fixture_wires`].
struct FixtureWires {
    void_keys: Vec<u32>,
    void_counts: Vec<u32>,
    void_values: Vec<u32>,
    mat_ids: Vec<u32>,
    mat_counts: Vec<u32>,
    mat_rgba: Vec<u8>,
    style_ids: Vec<u32>,
    style_rgba: Vec<u8>,
}

/// Scan the fixture's prepass spans, resolve them - the same mechanical
/// span-stash both production scan loops run (see the `crate::prepass` module
/// doc), feeding THE shared resolver - and flatten every wire surface the
/// manifest pins.
fn resolve_fixture_wires(content: &[u8]) -> FixtureWires {
    let entity_index = std::sync::Arc::new(build_entity_index(content));
    let mut decoder = EntityDecoder::with_arc_index(content, entity_index);
    let mut spans = PrepassSpans::default();
    let mut scanner = EntityScanner::new(content);
    while let Some((id, type_name, start, end)) = scanner.next_entity() {
        spans.stash(type_name, id, start, end);
    }
    let resolved = resolve_prepass(&spans, &mut decoder, ResolveOptions::default());
    let (void_keys, void_counts, void_values) = flat_voids(&resolved.void_index);
    let (mat_ids, mat_counts, mat_rgba) = flat_material_colors(&resolved.element_material_colors);
    let (style_ids, style_rgba) = flat_styles_rgba8(&resolved, &mut decoder);
    FixtureWires {
        void_keys,
        void_counts,
        void_values,
        mat_ids,
        mat_counts,
        mat_rgba,
        style_ids,
        style_rgba,
    }
}

/// Compute the mesh-output determinism manifest over [`FIXTURE_IFC`] at
/// `TessellationQuality::Medium` (the byte-identity density).
///
/// Pins the LOCAL-FRAME output (per-element f64 `origin` + element-local f32
/// positions - the shipping wasm viewer path) by forcing
/// `local_frame_set_enabled_override(Some(true))` for the REST OF THE PROCESS:
/// wasm already defaults ON, native defaults OFF, and equalizing the flag is
/// what makes the two targets' bytes comparable. The override is deliberately
/// not restored (a concurrent test restoring it mid-compute would race), so
/// only dedicated determinism test binaries should call this.
pub fn compute_mesh_manifest() -> MeshManifest {
    ifc_lite_geometry::local_frame_set_enabled_override(Some(true));

    let result = process(
        FIXTURE_IFC.as_bytes(),
        &ProcessingRequest::full_pass().quality(TessellationQuality::Medium),
        &mut (),
    );

    let wires = resolve_fixture_wires(FIXTURE_IFC.as_bytes());

    let mut meshes = Vec::with_capacity(result.meshes.len());
    let mut top = FNV_OFFSET_BASIS;
    let mut vertex_count = 0usize;
    let mut triangle_count = 0usize;
    for mesh in &result.meshes {
        // Positions alone: the surface asserted byte-identical on EVERY target.
        let mut hp = FNV_OFFSET_BASIS;
        fnv1a_f32_bits(&mut hp, &mesh.positions);
        // Normals alone: the only per-mesh surface with a documented trig gap.
        let mut hn = FNV_OFFSET_BASIS;
        fnv1a_f32_bits(&mut hn, &mesh.normals);
        // Identity + topology + placement: all cross-target byte-identical.
        let mut hio = FNV_OFFSET_BASIS;
        fnv1a_bytes(&mut hio, &mesh.express_id.to_le_bytes());
        fnv1a_bytes(&mut hio, &[mesh.geometry_class]);
        fnv1a_u32s(&mut hio, &mesh.indices);
        for c in mesh.origin {
            fnv1a_bytes(&mut hio, &c.to_bits().to_le_bytes());
        }
        // Fold all three into the top-level fingerprint in a fixed order.
        fnv1a_bytes(&mut top, &hp.to_le_bytes());
        fnv1a_bytes(&mut top, &hn.to_le_bytes());
        fnv1a_bytes(&mut top, &hio.to_le_bytes());
        vertex_count += mesh.positions.len() / 3;
        triangle_count += mesh.indices.len() / 3;
        meshes.push(MeshManifestEntry {
            express_id: mesh.express_id,
            geometry_class: mesh.geometry_class,
            vertex_count: mesh.positions.len() / 3,
            triangle_count: mesh.indices.len() / 3,
            positions_hash: hex(hp),
            normals_hash: hex(hn),
            indices_origin_hash: hex(hio),
        });
    }

    let mut voids_hash = FNV_OFFSET_BASIS;
    fnv1a_u32s(&mut voids_hash, &wires.void_keys);
    fnv1a_u32s(&mut voids_hash, &wires.void_counts);
    fnv1a_u32s(&mut voids_hash, &wires.void_values);

    let mut mat_hash = FNV_OFFSET_BASIS;
    fnv1a_u32s(&mut mat_hash, &wires.mat_ids);
    fnv1a_u32s(&mut mat_hash, &wires.mat_counts);
    fnv1a_bytes(&mut mat_hash, &wires.mat_rgba);

    let mut styles_hash = FNV_OFFSET_BASIS;
    fnv1a_u32s(&mut styles_hash, &wires.style_ids);
    fnv1a_bytes(&mut styles_hash, &wires.style_rgba);

    fnv1a_bytes(&mut top, b"voids");
    fnv1a_bytes(&mut top, &voids_hash.to_le_bytes());
    fnv1a_bytes(&mut top, b"material_colors");
    fnv1a_bytes(&mut top, &mat_hash.to_le_bytes());
    fnv1a_bytes(&mut top, b"styles");
    fnv1a_bytes(&mut top, &styles_hash.to_le_bytes());

    MeshManifest {
        hash: hex(top),
        mesh_count: result.meshes.len(),
        vertex_count,
        triangle_count,
        voids_hash: hex(voids_hash),
        void_host_count: wires.void_keys.len(),
        material_colors_hash: hex(mat_hash),
        material_element_count: wires.mat_ids.len(),
        styles_hash: hex(styles_hash),
        style_entry_count: wires.style_ids.len(),
        meshes,
    }
}
