// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_geometry::math::frame::{
    aabb_zup_to_yup, conjugate_zup_to_yup, zup_to_yup, zup_to_yup_in_place,
};
use ifc_lite_geometry::Mesh;
use wasm_bindgen::prelude::*;

/// Individual mesh data with express ID and color (matches MeshData interface)
///
/// `Clone` is derived so the three sites that used to enumerate all 21 fields
/// by hand -- `get`, `takeMesh` and `MeshCollection`'s own `Clone` -- reduce to
/// `.cloned()`, `mem::take` and `.clone()`. Adding a field to #3199 meant
/// editing three literals in lockstep; the allowlist row for this file records
/// exactly that cost.
///
/// To be precise about what this does and does not buy, because the obvious
/// claim is wrong: an exhaustive struct literal that OMITS a field is a compile
/// error, so those literals were never silently lossy. What they were is three
/// places to edit for one field, and `..Default::default()` is the shortcut a
/// hurried author reaches for when the compiler complains -- which WOULD be
/// silently lossy. `Default` is what makes `takeMesh` a one-liner, so the rule
/// is: TWO literals remain, `new` and `Default` below (both spelled
/// `Self { .. }`, which is why a grep for `MeshDataJs {` finds neither). Both
/// must stay exhaustive AND must agree on every field `new` does not take as an
/// argument. The compiler catches an omitted field in either; it cannot catch
/// the two DISAGREEING, which is the failure the pair exists to prevent, so
/// `default_agrees_with_new_on_the_fields_new_does_not_take` covers that.
/// Never spread `Default` into `new` -- `new` is the only place a field's
/// initial value is decided, so a field defaulted there is inert everywhere.
#[path = "mesh_provenance.rs"]
mod provenance;

#[wasm_bindgen]
#[derive(Clone)]
pub struct MeshDataJs {
    express_id: u32,
    ifc_type: String, // IFC type name (e.g., "IfcWall", "IfcSpace")
    positions: Vec<f32>,
    normals: Vec<f32>,
    indices: Vec<u32>,
    /// Apparent rendering colour: IfcSurfaceStyleRendering.SurfaceColour,
    /// modulated by DiffuseColour only when that is a normalised ratio factor
    /// (see `rendering_colours` in ifc-lite-processing, #859/#871).
    color: [f32; 4], // RGBA
    /// The distinct DiffuseColour (an `IfcColourRgb`), populated only when the
    /// file authored one (so the two would differ). Consumed by the GLB
    /// exporter's "Shading" colour-source option; renderers ignore it.
    shading_color: Option<[f32; 4]>,
    /// IFC-authored metallic/roughness (#5582, see the getters below).
    metallic: Option<f32>,
    roughness: Option<f32>,
    /// Per-vertex texture coordinates (u, v pairs, 1:1 with positions),
    /// present only for textured meshes (#961). Empty otherwise.
    uvs: Vec<f32>,
    /// Decoded RGBA8 texture (`width*height*4`), present only for textured
    /// meshes (#961). Empty otherwise. The browser uploads this verbatim to a
    /// GPU texture — no image decoding happens in JS.
    texture_rgba: Vec<u8>,
    texture_width: u32,
    texture_height: u32,
    texture_repeat_s: bool,
    texture_repeat_t: bool,
    /// Stable texture dedup key: the `IfcSurfaceTexture` express id (#1781).
    /// Every mesh sampling the same image carries the same id, so the consumer
    /// creates ONE GPU texture per id. 0 when the mesh is untextured.
    texture_id: u32,
    /// `IfcImageTexture.URLReference` (#1781): an external image reference the
    /// host resolves (typically a sibling file inside the `.ifcZIP`). `None`
    /// for untextured meshes and for Rust-decoded blob/pixel textures.
    texture_url: Option<String>,
    /// Geometry provenance for the viewer's Model/Types view switch:
    /// 0 = occurrence (a placed IfcProduct), 1 = orphan type geometry (an
    /// IfcTypeProduct RepresentationMap with NO occurrence — buildingSMART
    /// annex-E showcase files; part of "the model" since nothing else renders
    /// it), 2 = instanced type geometry (an IfcTypeProduct that IS instantiated
    /// via IfcRelDefinesByType — the type-library shape, hidden in Model mode to
    /// avoid double-rendering, shown in Types mode). See #957 follow-up.
    geometry_class: u8,
    /// Source ids, DISJOINT — never both. See `ifc_lite_processing::MeshData`
    /// for what each means and when each is absent (#3199).
    geometry_item_id: Option<u32>,
    material_id: Option<u32>,
    pub(crate) appearance_style_id: u32,
    /// Per-element local-frame origin (f64), in the SAME (WebGL Y-up) frame as
    /// `positions`: world position of vertex i = `origin + positions[3i..]`.
    /// Default `[0,0,0]` means positions are absolute (legacy). Carries the
    /// per-element AABB-centre relativization so building-scale coordinates stay
    /// f32-precise (no fan collapse). See `Mesh::origin`/transform_mesh_world_framed.
    origin: [f64; 3],
    /// Local (pre-placement, object-space) AABB, WebGL Y-up (issue #1474):
    /// `[minX,minY,minZ,maxX,maxY,maxZ]`. `None` when not captured (e.g. a
    /// synthetic/from-meshes mesh). See `Mesh::local_bounds`.
    local_bounds: Option<[f32; 6]>,
    /// The resolved placement (`local_to_world`), row-major, WebGL Y-up (issue
    /// #1474). `None` when not captured. See `Mesh::local_to_world`.
    local_to_world: Option<[f64; 16]>,
}

/// Hand-written rather than derived, and it must keep agreeing with `new`.
///
/// The derive gives `false` for the texture repeat flags while `new` sets them
/// `true`, so a `MeshDataJs::default()` plus setters would report
/// `textureRepeatS === false` and clamp a texture that should tile. Inert while
/// every texture path goes through `set_texture`, but that was enforced by
/// prose alone; this makes the two constructors agree structurally.
impl Default for MeshDataJs {
    fn default() -> Self {
        Self {
            express_id: 0,
            ifc_type: String::new(),
            positions: Vec::new(),
            normals: Vec::new(),
            indices: Vec::new(),
            color: [0.0; 4],
            shading_color: None,
            metallic: None,
            roughness: None,
            uvs: Vec::new(),
            texture_rgba: Vec::new(),
            texture_width: 0,
            texture_height: 0,
            texture_repeat_s: true,
            texture_repeat_t: true,
            texture_id: 0,
            texture_url: None,
            geometry_class: 0,
            geometry_item_id: None,
            appearance_style_id: 0,
            material_id: None,
            origin: [0.0; 3],
            local_bounds: None,
            local_to_world: None,
        }
    }
}
impl MeshDataJs {
    /// Create new mesh data with IFC Z-up to WebGL Y-up conversion.
    ///
    /// Performs coordinate conversion in Rust
    /// to avoid expensive per-vertex JS iteration (63.5M vertices for large files).
    /// IFC Z-up → WebGL Y-up: swap Y/Z, negate new Z for right-handedness.
    /// This rotation has determinant +1, so triangle winding is preserved (#4056).
    pub fn new(express_id: u32, ifc_type: String, mut mesh: Mesh, color: [f32; 4]) -> Self {
        // Convert positions and normals: IFC Z-up → WebGL Y-up
        zup_to_yup_in_place(&mut mesh.positions);
        zup_to_yup_in_place(&mut mesh.normals);

        // The per-element origin is a world-frame point and MUST undergo the
        // identical IFC Z-up → WebGL Y-up swap as the positions above, or
        // `world = origin + position` would mix axes (element renders mirrored
        // / displaced). Default [0,0,0] swaps to [0,0,0] (no-op for legacy).
        let origin = zup_to_yup(mesh.origin);

        // Local (pre-placement) AABB (issue #1474): same swap as positions, but
        // an AABB corner can't be swapped component-wise — negating an axis
        // flips which corner is min/max along it. See `aabb_zup_to_yup`.
        let local_bounds = mesh.local_bounds.map(aabb_zup_to_yup);
        // The placement transform (issue #1474) is conjugated by the same
        // swap, since it's expressed in the IFC frame the positions were in
        // before this conversion: M' = S · M · Sᵀ. See `conjugate_zup_to_yup`.
        let local_to_world = mesh.local_to_world.map(|m| conjugate_zup_to_yup(&m));

        Self {
            express_id,
            ifc_type,
            positions: mesh.positions,
            normals: mesh.normals,
            indices: mesh.indices,
            color,
            shading_color: None,
            metallic: None,
            roughness: None,
            uvs: Vec::new(),
            texture_rgba: Vec::new(),
            texture_width: 0,
            texture_height: 0,
            texture_repeat_s: true,
            texture_repeat_t: true,
            texture_id: 0,
            texture_url: None,
            geometry_class: 0,
            geometry_item_id: None,
            appearance_style_id: 0,
            material_id: None,
            origin,
            local_bounds,
            local_to_world,
        }
    }

    /// Attach an optional distinct DiffuseColour for the GLB exporter's "Shading"
    /// colour source. Callers that have a `geometry_shading_styles` entry
    /// for the mesh's source geometry id should invoke this after `new`.
    pub fn set_shading_color(&mut self, shading: Option<[f32; 4]>) {
        self.shading_color = shading;
    }

    /// Attach the IFC-authored metallic/roughness (#5582); the wasm batch stamps it
    /// from `setStyleFinishes` by `geometry_item_id` (`MeshData` carries none).
    pub fn set_material(&mut self, metallic: Option<f32>, roughness: Option<f32>) {
        self.metallic = metallic;
        self.roughness = roughness;
    }

    /// Attach per-vertex UVs + a decoded RGBA8 texture (#961). UVs are 1:1 with
    /// `positions` and need no coordinate flip (they are 2D). The rotation in
    /// `new` preserves vertex and index order, so per-vertex UVs stay aligned.
    /// Call after `new`.
    // Each arg is a distinct JS call parameter; a Rust struct would not reduce
    // arity for JS callers. Matches the 21 other sites in this crate.
    #[allow(clippy::too_many_arguments)]
    pub fn set_texture(
        &mut self,
        uvs: Vec<f32>,
        rgba: Vec<u8>,
        width: u32,
        height: u32,
        repeat_s: bool,
        repeat_t: bool,
        texture_id: u32,
    ) {
        self.uvs = uvs;
        self.texture_rgba = rgba;
        self.texture_width = width;
        self.texture_height = height;
        self.texture_repeat_s = repeat_s;
        self.texture_repeat_t = repeat_t;
        self.texture_id = texture_id;
    }

    /// Attach per-vertex UVs + an EXTERNAL image reference (#1781): the host
    /// resolves `url` (e.g. against the `.ifcZIP` siblings), decodes it once
    /// per `texture_id`, and shares the GPU texture. Call after `new`.
    pub fn set_texture_ref(
        &mut self,
        uvs: Vec<f32>,
        url: String,
        repeat_s: bool,
        repeat_t: bool,
        texture_id: u32,
    ) {
        self.uvs = uvs;
        self.texture_url = Some(url);
        self.texture_repeat_s = repeat_s;
        self.texture_repeat_t = repeat_t;
        self.texture_id = texture_id;
    }

    /// Build from the canonical per-element producer's [`MeshData`]
    /// (`ifc_lite_processing::element`): wraps [`MeshDataJs::new`] (IFC Z-up →
    /// WebGL Y-up rotation with preserved winding), copies the `geometry_class` tag and the
    /// optional texture/UVs. Element metadata the browser doesn't carry
    /// (global_id / name / presentation layer / material name / properties) is
    /// dropped — the viewer gets it from the parser worker instead.
    pub fn from_mesh_data(m: ifc_lite_processing::MeshData) -> Self {
        let mesh = Mesh {
            positions: m.positions,
            normals: m.normals,
            indices: m.indices,
            // Positions are final here (the canonical producer already applied
            // placement/RTC); the flag only guards upstream double-subtraction.
            rtc_applied: true,
            // Per-element local-frame origin from the producer (IFC frame); the
            // Z-up→Y-up swap is applied in `new`. [0,0,0] when local frame off.
            origin: m.origin,
            // Instancing side-channel is not used on this wasm zero-copy path.
            instance_meta: None,
            // Local bounds/placement (issue #1474), still in the IFC frame —
            // `new` applies the same Z-up→Y-up swap it applies to positions/origin.
            local_bounds: m.local_bounds,
            local_to_world: m.local_to_world,
            welded_in_object_frame: false,
            plane_tags: None,
            restored_needles: Vec::new(),
        };
        let mut js = Self::new(m.express_id, m.ifc_type, mesh, m.color);
        js.set_geometry_class(m.geometry_class);
        js.set_source_ids(m.geometry_item_id, m.material_id);
        if let (Some(uvs), Some(tex)) = (m.uvs, m.texture) {
            if let Some(rgba) = tex.rgba {
                // Rust-decoded blob/pixel texture (#961): the Arc is shared
                // across meshes in Rust; this boundary copy is per-mesh but
                // blob/pixel images are small by construction.
                js.set_texture(
                    uvs,
                    rgba.as_ref().clone(),
                    tex.width,
                    tex.height,
                    tex.repeat_s,
                    tex.repeat_t,
                    tex.texture_id,
                );
            } else if let Some(url) = tex.url {
                // External image reference (#1781): ship the URL + repeat
                // flags only; the host decodes once per texture_id.
                js.set_texture_ref(uvs, url, tex.repeat_s, tex.repeat_t, tex.texture_id);
            }
        }
        js
    }
}

/// Child modules, so they can touch this module's private/`pub(super)` items:
/// `MeshDataJs` JS getters, `MeshCollection`, per-entity geometry-fingerprint
/// arrays, compact GPU-record encoder, and opt-in `IFGP` GPU parametric transport.
#[path = "mesh_getters.rs"] mod getters;
#[path = "mesh_collection.rs"] mod collection;
#[path = "mesh_fingerprint.rs"] mod fingerprint;
#[path = "mesh_compact.rs"] mod compact;
#[path = "mesh_gpu_parametric.rs"] mod gpu_parametric;
pub use collection::MeshCollection;
pub use fingerprint::GeometryFingerprint;

#[cfg(test)]
#[path = "mesh_tests.rs"]
mod tests;
