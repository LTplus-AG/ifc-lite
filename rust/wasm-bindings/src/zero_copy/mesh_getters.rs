// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::MeshDataJs;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl MeshDataJs {
    /// Get express ID
    #[wasm_bindgen(getter, js_name = expressId)]
    pub fn express_id(&self) -> u32 {
        self.express_id
    }

    /// Get IFC type name (e.g., "IfcWall", "IfcSpace")
    #[wasm_bindgen(getter, js_name = ifcType)]
    pub fn ifc_type(&self) -> String {
        self.ifc_type.clone()
    }

    /// Get positions as Float32Array (copy to JS)
    #[wasm_bindgen(getter)]
    pub fn positions(&self) -> js_sys::Float32Array {
        js_sys::Float32Array::from(&self.positions[..])
    }

    /// Get normals as Float32Array (copy to JS)
    #[wasm_bindgen(getter)]
    pub fn normals(&self) -> js_sys::Float32Array {
        js_sys::Float32Array::from(&self.normals[..])
    }

    /// Get indices as Uint32Array (copy to JS)
    #[wasm_bindgen(getter)]
    pub fn indices(&self) -> js_sys::Uint32Array {
        js_sys::Uint32Array::from(&self.indices[..])
    }

    /// Get color as [r, g, b, a] array
    #[wasm_bindgen(getter)]
    pub fn color(&self) -> Vec<f32> {
        self.color.to_vec()
    }

    /// Optional distinct DiffuseColour for the "Shading" GLB-export choice —
    /// only present when the file authored one as an `IfcColourRgb`. JS sees
    /// `undefined` when absent (most files).
    #[wasm_bindgen(getter, js_name = shadingColor)]
    pub fn shading_color(&self) -> Option<Vec<f32>> {
        self.shading_color.map(|c| c.to_vec())
    }

    /// IFC-authored metallic/roughness (#5582). `undefined` when unauthored.
    #[wasm_bindgen(getter)]
    pub fn metallic(&self) -> Option<f32> { self.metallic }
    #[wasm_bindgen(getter)]
    pub fn roughness(&self) -> Option<f32> { self.roughness }

    /// Get vertex count
    #[wasm_bindgen(getter, js_name = vertexCount)]
    pub fn vertex_count(&self) -> usize {
        self.positions.len() / 3
    }

    /// Get triangle count
    #[wasm_bindgen(getter, js_name = triangleCount)]
    pub fn triangle_count(&self) -> usize {
        self.indices.len() / 3
    }

    /// True when this mesh carries a surface texture (#961).
    #[wasm_bindgen(getter, js_name = hasTexture)]
    pub fn has_texture(&self) -> bool {
        !self.texture_rgba.is_empty()
    }

    /// Per-vertex texture coordinates as Float32Array (u, v pairs). Empty when
    /// the mesh is untextured.
    #[wasm_bindgen(getter)]
    pub fn uvs(&self) -> js_sys::Float32Array {
        js_sys::Float32Array::from(&self.uvs[..])
    }

    /// Decoded RGBA8 texture bytes (`width*height*4`). Empty when untextured.
    #[wasm_bindgen(getter, js_name = textureRgba)]
    pub fn texture_rgba(&self) -> js_sys::Uint8Array {
        js_sys::Uint8Array::from(&self.texture_rgba[..])
    }

    #[wasm_bindgen(getter, js_name = textureWidth)]
    pub fn texture_width(&self) -> u32 {
        self.texture_width
    }

    #[wasm_bindgen(getter, js_name = textureHeight)]
    pub fn texture_height(&self) -> u32 {
        self.texture_height
    }

    /// Sampler wrap for the S axis (`IfcSurfaceTexture.RepeatS`): true = repeat.
    #[wasm_bindgen(getter, js_name = textureRepeatS)]
    pub fn texture_repeat_s(&self) -> bool {
        self.texture_repeat_s
    }

    /// Sampler wrap for the T axis (`IfcSurfaceTexture.RepeatT`): true = repeat.
    #[wasm_bindgen(getter, js_name = textureRepeatT)]
    pub fn texture_repeat_t(&self) -> bool {
        self.texture_repeat_t
    }

    /// Stable texture dedup key (`IfcSurfaceTexture` express id, #1781).
    /// 0 when the mesh is untextured.
    #[wasm_bindgen(getter, js_name = textureId)]
    pub fn texture_id(&self) -> u32 {
        self.texture_id
    }

    /// External image reference (`IfcImageTexture.URLReference`, #1781) for the
    /// host to resolve — e.g. a sibling image inside the `.ifcZIP`. `undefined`
    /// for untextured meshes and Rust-decoded blob/pixel textures.
    #[wasm_bindgen(getter, js_name = textureUrl)]
    pub fn texture_url(&self) -> Option<String> {
        self.texture_url.clone()
    }

    /// Per-element local-frame origin (Float64Array[3], WebGL Y-up, metres):
    /// world position of vertex i = `origin + positions[3i..3i+3]`. Returns
    /// [0,0,0] when positions are absolute (legacy / local frame off).
    #[wasm_bindgen(getter)]
    pub fn origin(&self) -> js_sys::Float64Array {
        js_sys::Float64Array::from(&self.origin[..])
    }

    /// Local (pre-placement, object-space) AABB (issue #1474), WebGL Y-up,
    /// `[minX,minY,minZ,maxX,maxY,maxZ]`. `undefined` when not captured
    /// (wasm-bindgen maps `Option::None` to `undefined`, not `null`).
    #[wasm_bindgen(getter, js_name = localBounds)]
    pub fn local_bounds(&self) -> Option<Vec<f32>> {
        self.local_bounds.map(|b| b.to_vec())
    }

    /// The resolved `IfcLocalPlacement` chain for this mesh (issue #1474),
    /// row-major 4×4, WebGL Y-up. `undefined` when not captured (see
    /// `local_bounds` above).
    #[wasm_bindgen(getter, js_name = localToWorld)]
    pub fn local_to_world(&self) -> Option<Vec<f64>> {
        self.local_to_world.map(|m| m.to_vec())
    }
}
