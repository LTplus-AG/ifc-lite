// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::MeshDataJs;
use wasm_bindgen::prelude::*;

/// Collection of mesh data for returning multiple meshes
#[wasm_bindgen]
pub struct MeshCollection {
    pub(super) meshes: Vec<MeshDataJs>,
    /// RTC (Relative-to-Center) offset applied to all positions
    /// This is subtracted from world coordinates to improve Float32 precision
    pub(super) rtc_offset_x: f64,
    pub(super) rtc_offset_y: f64,
    pub(super) rtc_offset_z: f64,
    /// Building rotation angle in radians (from IfcSite's top-level placement)
    /// This is the rotation of the building's principal axes relative to world X/Y/Z
    pub(super) building_rotation: Option<f64>,
    /// Per-entity geometry fingerprints for revision diffing, populated only
    /// when `IfcAPI::set_compute_geometry_hashes` is enabled. Parallel arrays:
    /// `geometry_hash_ids[i]` is the entity express id, `geometry_hash_values[i]`
    /// its fingerprint (see `ifc_lite_geometry::geom_hash`). Empty otherwise.
    pub(super) geometry_hash_ids: Vec<u32>,
    pub(super) geometry_hash_values: Vec<u64>,
    /// World-space AABBs from the SAME pass, 6 `f64` per entry
    /// (minx,miny,minz,maxx,maxy,maxz) in `geometry_hash_ids` order. Populated
    /// and emptied in lockstep with the two arrays above.
    ///
    /// Stored in the producer's IFC **Z-up** frame, the frame the hasher
    /// reconstructed them in. The Z-up→Y-up swap happens once, in the
    /// `geometryAabbValues` getter — the single point where these reach JS.
    pub(super) geometry_aabb_values: Vec<f64>,
    /// Enclosed volume in m³ from the SAME pass, one `f64` per entry, `NaN`
    /// where the geometry was not provably a single closed orientable solid
    /// (#1891). Same NaN-means-absent convention as `geometry_aabb_values`.
    pub(super) geometry_volume_values: Vec<f64>,
    /// Packed `GeometryClosure` verdict, one `u8` per entry: which clause of
    /// the volume gate held. Lets a consumer name the reason a volume is
    /// absent instead of guessing.
    pub(super) geometry_closure_flags: Vec<u8>,
    /// Typed CSG / opening diagnostics for the batch that produced this collection
    /// (the public `GeometryDiagnostics` contract). The worker merges these across
    /// batches and the loader across workers, surfacing one per-load `diagnostics`
    /// object on the streaming `complete` event. Both the flat and partitioned
    /// batch paths set it; `None` when no diagnostics were recorded.
    pub(super) diagnostics: Option<ifc_lite_geometry::GeometryDiagnostics>,
    pub(super) gpu_parametric: Vec<u8>,
}

#[wasm_bindgen]
impl MeshCollection {
    /// Get number of meshes
    #[wasm_bindgen(getter)]
    pub fn length(&self) -> usize {
        self.meshes.len()
    }

    /// Get mesh at index (clones — non-destructive). Prefer `takeMesh` on the
    /// hot streaming path; this stays for callers that read meshes more than once.
    #[wasm_bindgen]
    pub fn get(&self, index: usize) -> Option<MeshDataJs> {
        self.meshes.get(index).cloned()
    }

    /// #1097 perf: MOVE the mesh at `index` out of the collection (the Vec
    /// buffers are `std::mem::take`-n, leaving an empty stub). The streaming
    /// worker reads each mesh exactly once, so moving avoids the full vertex-
    /// data clone `get` pays — one fewer copy of positions/normals/indices/uvs/
    /// texture per mesh (the JS getters still do the single Rust→JS copy). Calling
    /// it twice for the same index yields the second call a DEFAULT mesh:
    /// `expressId` 0 and every buffer empty, rather than the metadata-bearing
    /// husk the hand-written copy used to leave. The method is read-once by
    /// contract and the wasm-contract test pins this.
    #[wasm_bindgen(js_name = takeMesh)]
    pub fn take_mesh(&mut self, index: usize) -> Option<MeshDataJs> {
        self.meshes.get_mut(index).map(std::mem::take)
    }

    /// Get total vertex count across all meshes
    #[wasm_bindgen(getter, js_name = totalVertices)]
    pub fn total_vertices(&self) -> usize {
        self.meshes.iter().map(|m| m.positions.len() / 3).sum()
    }

    /// Get total triangle count across all meshes
    #[wasm_bindgen(getter, js_name = totalTriangles)]
    pub fn total_triangles(&self) -> usize {
        self.meshes.iter().map(|m| m.indices.len() / 3).sum()
    }

    /// Get RTC offset X (for converting local coords back to world coords)
    /// Add this to local X coordinates to get world X coordinates
    #[wasm_bindgen(getter, js_name = rtcOffsetX)]
    pub fn rtc_offset_x(&self) -> f64 {
        self.rtc_offset_x
    }

    /// Get RTC offset Y
    #[wasm_bindgen(getter, js_name = rtcOffsetY)]
    pub fn rtc_offset_y(&self) -> f64 {
        self.rtc_offset_y
    }

    /// Get RTC offset Z
    #[wasm_bindgen(getter, js_name = rtcOffsetZ)]
    pub fn rtc_offset_z(&self) -> f64 {
        self.rtc_offset_z
    }

    /// Check if an RTC offset was applied to these meshes (any non-zero
    /// component). It can be inside 10 km: the placement-bounds fallback
    /// re-bases on the bbox centre when a corner is past 10 km (#4643).
    #[wasm_bindgen(js_name = hasRtcOffset)]
    pub fn has_rtc_offset(&self) -> bool {
        self.rtc_offset_x != 0.0 || self.rtc_offset_y != 0.0 || self.rtc_offset_z != 0.0
    }

    /// Get building rotation angle in radians (from IfcSite placement)
    /// Returns None if no rotation was detected
    #[wasm_bindgen(getter, js_name = buildingRotation)]
    pub fn building_rotation(&self) -> Option<f64> {
        self.building_rotation
    }

    /// Number of per-entity geometry fingerprints recorded.
    #[wasm_bindgen(getter, js_name = geometryHashCount)]
    pub fn geometry_hash_count(&self) -> usize {
        self.geometry_hash_ids.len()
    }

    /// The batch's typed CSG / opening diagnostics as a JS object (the
    /// `GeometryDiagnostics` contract), or `undefined` if none were recorded. The
    /// worker merges these across batches. One serialized value keeps the rich
    /// nested shape as a single FFI crossing instead of dozens of getters.
    #[wasm_bindgen(getter, js_name = diagnostics)]
    pub fn diagnostics(&self) -> JsValue {
        match self.diagnostics.as_ref() {
            Some(d) => crate::js_serialize::geometry_diagnostics_to_js(d),
            None => JsValue::UNDEFINED,
        }
    }
}

impl MeshCollection {
    /// Create new empty collection
    pub fn new() -> Self {
        Self::from_vec(Vec::new())
    }

    /// Create new collection with capacity hint
    pub fn with_capacity(capacity: usize) -> Self {
        Self::from_vec(Vec::with_capacity(capacity))
    }

    /// Add a mesh to the collection
    #[inline]
    pub fn add(&mut self, mesh: MeshDataJs) {
        self.meshes.push(mesh);
    }

    /// Attach the batch's typed CSG / opening diagnostics (the public
    /// `GeometryDiagnostics` contract).
    #[inline]
    pub fn set_diagnostics(&mut self, diagnostics: ifc_lite_geometry::GeometryDiagnostics) {
        // Skip all-zero diagnostics so the `diagnostics` getter stays `undefined`
        // when no opening / CSG activity happened — lets a consumer gate on
        // presence (`if event.diagnostics`) as well as on counts.
        if !diagnostics.is_empty() {
            self.diagnostics = Some(diagnostics);
        }
    }

    /// Create from vec of meshes
    pub fn from_vec(meshes: Vec<MeshDataJs>) -> Self {
        Self {
            meshes,
            rtc_offset_x: 0.0,
            rtc_offset_y: 0.0,
            rtc_offset_z: 0.0,
            building_rotation: None,
            geometry_hash_ids: Vec::new(),
            geometry_hash_values: Vec::new(),
            geometry_aabb_values: Vec::new(),
            geometry_volume_values: Vec::new(),
            geometry_closure_flags: Vec::new(),
            diagnostics: None,
            gpu_parametric: Vec::new(),
        }
    }

    /// Get number of meshes (internal)
    pub fn len(&self) -> usize {
        self.meshes.len()
    }

    /// Check if collection is empty
    pub fn is_empty(&self) -> bool {
        self.meshes.is_empty()
    }

    /// Set the RTC offset (called during parsing when large coordinates are detected)
    pub fn set_rtc_offset(&mut self, x: f64, y: f64, z: f64) {
        self.rtc_offset_x = x;
        self.rtc_offset_y = y;
        self.rtc_offset_z = z;
    }

    /// Set the building rotation angle in radians
    pub fn set_building_rotation(&mut self, rotation: Option<f64>) {
        self.building_rotation = rotation;
    }
}

impl Clone for MeshCollection {
    fn clone(&self) -> Self {
        Self {
            meshes: self.meshes.clone(),
            rtc_offset_x: self.rtc_offset_x,
            rtc_offset_y: self.rtc_offset_y,
            rtc_offset_z: self.rtc_offset_z,
            building_rotation: self.building_rotation,
            geometry_hash_ids: self.geometry_hash_ids.clone(),
            geometry_hash_values: self.geometry_hash_values.clone(),
            geometry_aabb_values: self.geometry_aabb_values.clone(),
            geometry_volume_values: self.geometry_volume_values.clone(),
            geometry_closure_flags: self.geometry_closure_flags.clone(),
            diagnostics: self.diagnostics.clone(),
            gpu_parametric: self.gpu_parametric.clone(),
        }
    }
}

impl Default for MeshCollection {
    fn default() -> Self {
        Self::new()
    }
}
