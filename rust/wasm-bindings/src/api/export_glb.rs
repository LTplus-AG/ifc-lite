// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! WASM API: export_glb — IFC render geometry → binary glTF (GLB) bytes.

use super::IfcAPI;
use wasm_bindgen::prelude::*;

/// Map the optional KML altitude-mode string from the JS boundary to the
/// exporter enum. `None` (or any unrecognised value) ⇒ `ClampToGround` so the
/// safe, non-floating default (#1427) is preserved and existing callers that
/// omit the argument are unchanged. The UI exposes only `"clampToGround"`
/// ("Rest on ground") and `"absolute"` ("True elevation (MSL)"); the literal
/// `"relativeToGround"` is accepted for completeness.
fn kmz_altitude_mode(mode: Option<String>) -> ifc_lite_export::AltitudeMode {
    use ifc_lite_export::AltitudeMode;
    match mode.as_deref() {
        Some("absolute") => AltitudeMode::Absolute,
        Some("relativeToGround") => AltitudeMode::RelativeToGround,
        _ => AltitudeMode::ClampToGround,
    }
}

/// A `Uint8Array` as the file being written. The geometry leaves WebAssembly
/// memory in blocks, so no second copy of it has to fit in there.
struct JsFile {
    bytes: js_sys::Uint8Array,
    at: u32,
}

impl std::io::Write for JsFile {
    fn write(&mut self, block: &[u8]) -> std::io::Result<usize> {
        let end = self.at + block.len() as u32;
        self.bytes.subarray(self.at, end).copy_from(block);
        self.at = end;
        Ok(block.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

fn js_error(e: ifc_lite_export::ExportError) -> JsValue {
    JsValue::from(js_sys::Error::new(&e.to_string()))
}

fn js_file(content: &[u8], opts: &ifc_lite_export::GltfOptions) -> Result<js_sys::Uint8Array, JsValue> {
    let open = |size| Ok(JsFile { bytes: js_sys::Uint8Array::new_with_length(size), at: 0 });
    ifc_lite_export::write_glb(content, opts, None, open).map(|(file, _)| file.bytes).map_err(js_error)
}

/// The options of [`IfcAPI::export_glb`] and
/// [`IfcAPI::export_glb_named_by_global_id`].
fn glb_options(
    include_metadata: bool,
    hidden: &[u32],
    isolated: Option<Vec<u32>>,
    hidden_types_csv: String,
    lit: Option<bool>,
    emissive: Option<bool>,
    name_by_global_id: bool,
) -> ifc_lite_export::GltfOptions {
    let hidden_types = hidden_types_csv
        .split(',')
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();
    ifc_lite_export::GltfOptions::default()
        .with_include_metadata(include_metadata)
        .with_hidden(hidden.to_vec())
        .with_isolated(isolated)
        .with_hidden_types(hidden_types)
        .with_lit(lit.unwrap_or(true))
        .with_emissive(emissive.unwrap_or(false))
        .with_name_by_global_id(name_by_global_id)
        // Federation (modelId stamping) is a server-side concern; the viewer's
        // wasm export path is single-model. Add a parameter here if/when the
        // browser needs to federate.
        .with_model_id(None)
        // The viewer loads the GLB directly; quantization is a server/export-pipeline
        // concern (KHR_mesh_quantization needs loader support the viewer doesn't wire).
        .with_quantize(false)
        // Stated rather than inherited from `setTessellationQuality`, so this
        // export keeps emitting exactly what it emitted before. Whether an
        // export should follow the density the viewer is displaying at is a
        // separate question from whether a caller can name one.
        .with_tessellation_quality(ifc_lite_export::TessellationQuality::Medium)
}

#[wasm_bindgen]
impl IfcAPI {
    /// Export the render geometry in `content` as a binary **GLB** (`Uint8Array`).
    ///
    /// `hidden` / `isolated` are express-id visibility filters; `hidden_types_csv` is a
    /// comma-separated list of IFC type names whose class toggle is off (e.g.
    /// `"IfcOpeningElement,IfcSpace"`). `isolated` carries the isolation allowlist's
    /// null-vs-empty distinction across the wasm boundary: omit it (`undefined`) for
    /// "no isolation filter" (every mesh is a candidate); pass an empty `Uint32Array`
    /// for "isolation is ACTIVE and currently matches nothing" (every mesh is
    /// excluded). Collapsing the two — as a bare `Uint32Array` parameter would force a
    /// caller to do — silently exports the whole model when a filter matches nothing
    /// (#4328 follow-up: reachable by filtering the Class tab to a type present only
    /// in a federated model's secondary member, then exporting "Visible Only"). A
    /// non-empty `Uint32Array` is the ordinary allowlist. `include_metadata` attaches
    /// counts + per-node `expressId`. Per-mesh RTC origin rides the node translation
    /// (precision-safe).
    /// `lit` emits standard PBR materials that shade from normals; omitted or
    /// `true` ⇒ lit (the default), `false` ⇒ flat `KHR_materials_unlit` (the
    /// historical look — #1321). Optional at the boundary so older 5-arg callers
    /// keep lit-by-default behaviour.
    /// `emissive` self-illuminates each material at its base colour (core glTF
    /// `emissiveFactor`) so renderers without ambient/IBL — Google Earth — don't
    /// render the model near-black (#1427); omitted or `false` ⇒ off.
    ///
    /// Fails CLOSED: when the visible mesh set is empty this throws an `Error`
    /// whose message starts with `NO_RENDER_GEOMETRY`, instead of returning a
    /// structurally valid but empty GLB. #1438 put that guard only in the TS
    /// CLI/MCP wrappers; making the boundary itself refuse means SDK/viewer/
    /// direct callers inherit it too (the TS guards stay as defense-in-depth).
    #[wasm_bindgen(js_name = exportGlb)]
    #[allow(clippy::too_many_arguments)]
    pub fn export_glb_file(
        &self,
        content: &[u8],
        include_metadata: bool,
        hidden: &[u32],
        isolated: Option<Vec<u32>>,
        hidden_types_csv: String,
        lit: Option<bool>,
        emissive: Option<bool>,
    ) -> Result<js_sys::Uint8Array, JsValue> {
        js_file(content, &glb_options(include_metadata, hidden, isolated, hidden_types_csv, lit, emissive, false))
    }

    /// `exportGlb`, with each IFC element as one node directly under
    /// the scene, named by its `GlobalId` and holding that element's part
    /// nodes (#9011): for tools that identify objects by node name. Each
    /// element node carries a copy of the scene root's translation and site
    /// rotation, so every part keeps its world pose, and geometry, accessors
    /// and materials are those `exportGlb` writes. An element without a usable
    /// `GlobalId` keeps its own node, unnamed. Same parameters and the same
    /// fail-closed `NO_RENDER_GEOMETRY` refusal as `exportGlb`.
    ///
    /// A sibling method rather than a trailing parameter on `exportGlb`: the
    /// crate is published, and a new positional argument would break every
    /// Rust caller of `export_glb`.
    #[wasm_bindgen(js_name = exportGlbNamedByGlobalId)]
    #[allow(clippy::too_many_arguments)]
    pub fn export_glb_file_named_by_global_id(
        &self,
        content: &[u8],
        include_metadata: bool,
        hidden: &[u32],
        isolated: Option<Vec<u32>>,
        hidden_types_csv: String,
        lit: Option<bool>,
        emissive: Option<bool>,
    ) -> Result<js_sys::Uint8Array, JsValue> {
        js_file(content, &glb_options(include_metadata, hidden, isolated, hidden_types_csv, lit, emissive, true))
    }

    /// Assemble a **GLB** from already-produced meshes (the viewer's `MeshData`, flattened)
    /// — no re-meshing. Per mesh `i`: `vertex_counts[i]` verts + `index_counts[i]` indices
    /// taken in order from the concatenated `positions`/`normals`/`indices`; `colors` is
    /// RGBA per mesh, `origins` xyz per mesh, `express_ids` labels each mesh (indices are
    /// per-mesh local). The caller passes exactly the meshes it wants emitted.
    ///
    /// Fails CLOSED: if the declared vertex/index counts run past the flattened
    /// `positions` / `indices`, there are fewer `index_counts` than meshes, `normals`
    /// is empty or too short to cover every vertex, a mesh's index block is not a
    /// whole number of triangles, or an index names a vertex its own mesh does not
    /// have (glTF 2.0 3.7.2.1), this throws an `Error` whose message starts with
    /// `MALFORMED_MESH_INPUT` — instead of silently emitting a GLB with those meshes
    /// dropped, a TRIANGLES primitive whose count is not a multiple of 3, or the
    /// out-of-range index copied into the BIN chunk. (The viewer always passes
    /// fully-backed, normal-covered, whole-triangle, in-range arrays, so this only
    /// fires on a caller bug.)
    ///
    /// `world_matrix` is the frame the meshes were baked in (#7734): 16 finite
    /// numbers, a column-major 4x4 in IFC Z-up metres with `world = M * baked`
    /// (the viewer builds it from `CoordinateInfo`). The GLB root carries it, so
    /// a georeferenced model exports where the from-bytes `exportGlb` puts it
    /// instead of in the render frame. Omit it (`undefined`) for an unshifted
    /// model; a matrix that is not 16 finite numbers throws
    /// `MALFORMED_MESH_INPUT`.
    /// Optional finish data is two floats per mesh: metallic and roughness.
    #[wasm_bindgen(js_name = exportGlbFromMeshes)]
    #[allow(clippy::too_many_arguments)]
    pub fn export_glb_from_meshes_with_finishes(
        &self,
        positions: &[f32],
        normals: &[f32],
        indices: &[u32],
        vertex_counts: &[u32],
        index_counts: &[u32],
        colors: &[f32],
        origins: &[f64],
        express_ids: &[u32],
        include_metadata: bool,
        lit: Option<bool>,
        emissive: Option<bool>,
        world_matrix: Option<Vec<f64>>,
        finishes: Option<Vec<f32>>,
    ) -> Result<Vec<u8>, JsValue> {
        ifc_lite_export::try_export_glb_from_meshes_with_finishes(
            positions,
            normals,
            indices,
            vertex_counts,
            index_counts,
            colors,
            origins,
            express_ids,
            include_metadata,
            lit.unwrap_or(true),
            emissive.unwrap_or(false),
            world_matrix.as_deref(),
            finishes.as_deref(),
        )
        .map(|(glb, _)| glb)
        .map_err(|e| JsValue::from(js_sys::Error::new(&e.to_string())))
    }

    /// Build a Google-Earth-ready **KMZ** (`Uint8Array`) straight from the viewer's
    /// already-produced meshes — the working path (#1427). The model is embedded as
    /// **COLLADA** (`model.dae`), the only `<Model>` format Google Earth loads (a GLB
    /// raises "Unsupported element: Model"), with emission-lit double-sided materials
    /// placement. Mesh arrays match `exportGlbFromMeshes`;
    /// `latitude`/`longitude`/`altitude` + `x_axis_abscissa`/`x_axis_ordinate`
    /// (grid-north, `undefined` ⇒ heading 0) place + orient the model.
    /// `altitude_mode` (`"clampToGround"` default ⇒ rest on terrain, ignoring
    /// `altitude`; `"absolute"` ⇒ place at `altitude` metres MSL) selects the
    /// KML vertical placement (#1427).
    ///
    /// Fails CLOSED: when no triangle survives (an empty visible set, or meshes
    /// whose only triangles are degenerate and collapse in the vertex dedup)
    /// this throws an `Error` whose message starts with `NO_RENDER_GEOMETRY`;
    /// a declared vertex/index count running past its buffer, an index block
    /// that is not whole triangles, or an index outside its mesh throws
    /// `MALFORMED_MESH_INPUT`, exactly as `exportGlbFromMeshes` does. These used
    /// to ship as a "successful" archive: an empty one around a COLLADA
    /// document the 1.4.1 schema rejects, or one with meshes or faces missing.
    #[wasm_bindgen(js_name = exportKmzFromMeshes)]
    #[allow(clippy::too_many_arguments)]
    pub fn export_kmz_from_meshes(
        &self,
        positions: &[f32],
        normals: &[f32],
        indices: &[u32],
        vertex_counts: &[u32],
        index_counts: &[u32],
        colors: &[f32],
        origins: &[f64],
        latitude: f64,
        longitude: f64,
        altitude: f64,
        x_axis_abscissa: Option<f64>,
        x_axis_ordinate: Option<f64>,
        name: String,
        altitude_mode: Option<String>,
    ) -> Result<Vec<u8>, JsValue> {
        let opts = ifc_lite_export::KmzOptions {
            latitude,
            longitude,
            altitude,
            altitude_mode: kmz_altitude_mode(altitude_mode),
            x_axis_abscissa,
            x_axis_ordinate,
            name: if name.is_empty() { None } else { Some(name) },
        };
        ifc_lite_export::try_export_kmz_collada_from_meshes(
            positions,
            normals,
            indices,
            vertex_counts,
            index_counts,
            colors,
            origins,
            &opts,
        )
        .map_err(|e| JsValue::from(js_sys::Error::new(&e.to_string())))
    }
}

// Keep the published Rust methods callable with their original signatures.
impl IfcAPI {
    /// [`Self::export_glb_file`] for Rust callers.
    #[allow(clippy::too_many_arguments)]
    pub fn export_glb(
        &self,
        content: &[u8],
        include_metadata: bool,
        hidden: &[u32],
        isolated: Option<Vec<u32>>,
        hidden_types_csv: String,
        lit: Option<bool>,
        emissive: Option<bool>,
    ) -> Result<Vec<u8>, JsValue> {
        let opts = glb_options(include_metadata, hidden, isolated, hidden_types_csv, lit, emissive, false);
        ifc_lite_export::try_export_glb(content, &opts).map_err(js_error)
    }

    /// [`Self::export_glb_file_named_by_global_id`] for Rust callers.
    #[allow(clippy::too_many_arguments)]
    pub fn export_glb_named_by_global_id(
        &self,
        content: &[u8],
        include_metadata: bool,
        hidden: &[u32],
        isolated: Option<Vec<u32>>,
        hidden_types_csv: String,
        lit: Option<bool>,
        emissive: Option<bool>,
    ) -> Result<Vec<u8>, JsValue> {
        let opts = glb_options(include_metadata, hidden, isolated, hidden_types_csv, lit, emissive, true);
        ifc_lite_export::try_export_glb(content, &opts).map_err(js_error)
    }

    /// Export a GLB from loaded meshes using the default material finish.
    #[allow(clippy::too_many_arguments)]
    pub fn export_glb_from_meshes(
        &self,
        positions: &[f32],
        normals: &[f32],
        indices: &[u32],
        vertex_counts: &[u32],
        index_counts: &[u32],
        colors: &[f32],
        origins: &[f64],
        express_ids: &[u32],
        include_metadata: bool,
        lit: Option<bool>,
        emissive: Option<bool>,
        world_matrix: Option<Vec<f64>>,
    ) -> Result<Vec<u8>, JsValue> {
        self.export_glb_from_meshes_with_finishes(
            positions, normals, indices, vertex_counts, index_counts, colors, origins,
            express_ids, include_metadata, lit, emissive, world_matrix, None,
        )
    }
}
