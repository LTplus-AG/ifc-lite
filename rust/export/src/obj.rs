// SPDX-License-Identifier: MPL-2.0
//! Wavefront **OBJ** exporter — triangulated render geometry as a single `.obj` text.
//!
//! Source = `ifc_lite_processing::process_geometry` (the same per-element `MeshData`
//! the viewer renders, produced by the one unified Rust pipeline). Every vertex goes
//! back to IFC world through the frame the pipeline baked in (`MeshFrame::to_world`:
//! per-mesh `origin`, site rotation and RTC offset, all f64, #7684), so building /
//! georef-scale placements export without f32 collapse and land where the GLB puts
//! them. Vertices and normals are emitted once per mesh with a running global
//! index; each element becomes an OBJ `o`/`g` group (`IfcWall_1234`) so downstream DCC
//! tools keep per-element traceability.
//!
//! Instanced type-library meshes (`GEOM_CLASS_INSTANCED_TYPE`) are skipped — their geometry is
//! already drawn by the real occurrences, so emitting them would duplicate shapes at the
//! type origin (the Model/Types orphan-gate footgun).

use std::fmt::Write as _;
use std::sync::Arc;

use ifc_lite_processing::{process, ElementFilter, MeshData, MeshFrame, ProcessingRequest};

use crate::error::ExportError;
use ifc_lite_geometry::math::frame::zup_to_yup;

/// Options for OBJ export.
pub struct ObjOptions {
    /// Opt into material-layer wall slicing; default false.
    pub layer_slicing: bool,
    /// Emit per-vertex normals (`vn` + `f a//na`). Most DCC tools expect them.
    pub include_normals: bool,
    /// Restrict to these express ids (isolation allowlist). `None` ⇒ no filter,
    /// every mesh is a candidate; `Some(empty)` ⇒ the filter is ACTIVE and
    /// matched nothing, so every mesh is excluded. Do not collapse the two —
    /// an active isolation that matches zero elements must export nothing, not
    /// silently fall back to the whole model (matches the null-vs-empty
    /// convention used by `GltfOptions::isolated` and by
    /// `packages/export/src/reference-collector.ts` on the TS side).
    pub isolated: Option<Vec<u32>>,
    /// Exclude these express ids (hidden in the viewer).
    pub hidden: Vec<u32>,
}

impl Default for ObjOptions {
    fn default() -> Self {
        Self {
            layer_slicing: false,
            include_normals: true,
            isolated: None,
            hidden: Vec::new(),
        }
    }
}

impl ObjOptions {
    fn element_filter(&self) -> ElementFilter {
        ElementFilter::new(&self.hidden, self.isolated.as_deref(), &[])
    }
}

/// Coverage stats for an OBJ export.
pub struct ObjStats {
    /// Meshes written.
    pub meshes: usize,
    /// Vertices written.
    pub vertices: usize,
    /// Triangles written.
    pub triangles: usize,
}

/// True when `mesh` should be written given the isolation/hidden filters.
fn mesh_visible(mesh: &MeshData, ids: &ElementFilter) -> bool {
    // OBJ's `v`/`vn` tokens have no lexical form for a non-finite number, and
    // this exporter folds `mesh.origin` into every position, so the shared
    // from-bytes gate (instanced type-library shapes out, whole triangles, all
    // finite) is exactly what it needs. `ObjOptions` has no `hidden_types`.
    ids.keeps(mesh.express_id, &mesh.ifc_type) && crate::mesh_input::is_exportable(mesh)
}

/// Export the render geometry in `content` (raw IFC/STEP bytes) as a Wavefront OBJ string.
///
/// Fail-closed like the GLB exporters: when no mesh survives the filters and
/// the emittable-mesh gate, this is [`ExportError::NoRenderGeometry`] rather
/// than a header-only file reported as success (#7695, EXPORT-GEOM-15).
pub fn export_obj(content: &[u8], opts: &ObjOptions) -> Result<String, ExportError> {
    export_obj_with_stats(content, opts).map(|(obj, _)| obj)
}

/// Like [`export_obj`] but also returns coverage stats.
pub fn export_obj_with_stats(content: &[u8], opts: &ObjOptions) -> Result<(String, ObjStats), ExportError> {
    // An excluded element is not meshed; the writer still decides what is written.
    let filter = opts.element_filter();
    let result = process(
        content,
        &ProcessingRequest::full_pass()
            .layer_slicing(opts.layer_slicing)
            .element_filter((!filter.keeps_everything()).then(|| Arc::new(filter))),
        &mut (),
    );
    let (obj, stats) = write_obj_in(&result.meshes, result.frame, opts);
    crate::error::require_render_geometry(stats.meshes)?;
    Ok((obj, stats))
}

/// [`write_obj_in`] for meshes already in IFC world (nothing to restore).
#[cfg(test)]
fn write_obj(meshes: &[MeshData], opts: &ObjOptions) -> (String, ObjStats) {
    write_obj_in(meshes, MeshFrame::RawIfc, opts)
}

/// The OBJ text for already-meshed geometry baked in `frame`.
fn write_obj_in(meshes: &[MeshData], frame: MeshFrame, opts: &ObjOptions) -> (String, ObjStats) {
    let mut out = String::new();
    let _ = writeln!(out, "# ifc-lite OBJ export");
    let _ = writeln!(out, "# units: metres (renderer Y-up frame, origin-folded world coords)");

    let mut vert_base: usize = 0; // 0-based count of vertices written so far
    // `vn` lines written so far: a mesh without normals writes none, so this is
    // not `vert_base`.
    let mut norm_base: usize = 0;
    let mut stats = ObjStats { meshes: 0, vertices: 0, triangles: 0 };

    // The frame's rotation check is made once per export, not per vertex.
    let (to_world, direction) = (frame.world_mapper(), frame.direction_mapper());
    let ids = opts.element_filter();
    for mesh in meshes {
        if !mesh_visible(mesh, &ids) {
            continue;
        }
        let nverts = mesh.positions.len() / 3;
        let has_normals = opts.include_normals && mesh.normals.len() == mesh.positions.len();

        let group = format!("{}_{}", mesh.ifc_type, mesh.express_id);
        let _ = writeln!(out, "o {group}");
        let _ = writeln!(out, "g {group}");

        // Vertices — fold the per-mesh f64 origin, then restore the frame the
        // pipeline baked in (site rotation + RTC, f64) so a georeferenced model
        // lands at its world coordinates, then convert the producer-native IFC
        // Z-up world point to WebGL Y-up (`(x,y,z) -> (x,z,-y)`) so OBJ matches
        // the header's declared frame and the GLB exporter (`process_geometry`
        // itself is Z-up; the swap is normally done at the wasm FFI, which this
        // path never crosses).
        let [ox, oy, oz] = mesh.origin;
        for i in 0..nverts {
            let wx = mesh.positions[i * 3] as f64 + ox;
            let wy = mesh.positions[i * 3 + 1] as f64 + oy;
            let wz = mesh.positions[i * 3 + 2] as f64 + oz;
            let [x, y, z] = zup_to_yup(to_world([wx, wy, wz]));
            let _ = writeln!(out, "v {x:.6} {y:.6} {z:.6}");
        }
        if has_normals {
            // Directions take the frame's rotation, no translation.
            for i in 0..nverts {
                let n = [0, 1, 2].map(|k| mesh.normals[i * 3 + k] as f64);
                let [nx, ny, nz] = zup_to_yup(direction(n));
                let _ = writeln!(out, "vn {nx:.6} {ny:.6} {nz:.6}");
            }
        }

        // Faces — OBJ indices are 1-based and global; offset by vert_base. Winding is
        // preserved: (x,y,z) -> (x,z,-y) has determinant +1, so this frame
        // rotation does not change handedness.
        for tri in mesh.indices.chunks_exact(3) {
            let [a, b, c] = [0, 1, 2].map(|k| vert_base + tri[k] as usize + 1);
            if has_normals {
                let [na, nb, nc] = [0, 1, 2].map(|k| norm_base + tri[k] as usize + 1);
                let _ = writeln!(out, "f {a}//{na} {b}//{nb} {c}//{nc}");
            } else {
                let _ = writeln!(out, "f {a} {b} {c}");
            }
            stats.triangles += 1;
        }

        vert_base += nverts;
        if has_normals {
            norm_base += nverts;
        }
        stats.vertices += nverts;
        stats.meshes += 1;
    }

    (out, stats)
}

#[cfg(test)]
#[path = "obj_tests.rs"]
mod tests;
