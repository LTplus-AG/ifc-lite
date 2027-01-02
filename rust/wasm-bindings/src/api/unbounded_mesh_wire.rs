// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! JS marshalling for [`super::unbounded_mesh`].

use super::unbounded_mesh_pack::{Bounds3, PackedPage, PackedPrototype};
use wasm_bindgen::prelude::*;

pub(super) struct PackedInstancedGroup {
    pub rep_map_id: u32,
    pub content_hash_lo: u32,
    pub content_hash_hi: u32,
    pub instances: Vec<u8>,
}

pub(super) struct PackedTileMesh {
    pub opaque_pages: Vec<PackedPage>,
    pub trans_pages: Vec<PackedPage>,
    pub product_ids: Vec<u32>,
    pub product_colors: Vec<u32>,
    pub missing_product_ids: Vec<u32>,
    pub failed_product_ids: Vec<u32>,
    pub new_protos: Vec<PackedPrototype>,
    pub inst_groups: Vec<PackedInstancedGroup>,
    pub bounds: Bounds3,
    pub flat_triangles: u32,
    pub instance_count: u32,
}

#[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn tile_mesh_to_js(mesh: &PackedTileMesh) -> JsValue {
    let pack_pages = |pages: &[PackedPage]| -> js_sys::Array {
        let arr = js_sys::Array::new_with_length(pages.len() as u32);
        for (i, p) in pages.iter().enumerate() {
            let o = js_sys::Object::new();
            crate::api::set_js_prop(&o, "vertices", &js_sys::Uint8Array::from(p.vertices.as_slice()));
            crate::api::set_js_prop(&o, "indices", &js_sys::Uint16Array::from(p.indices.as_slice()));
            crate::api::set_js_prop(&o, "vertexCount", &JsValue::from(p.vertex_count as u32));
            arr.set(i as u32, o.into());
        }
        arr
    };
    let protos_arr = js_sys::Array::new_with_length(mesh.new_protos.len() as u32);
    for (i, p) in mesh.new_protos.iter().enumerate() {
        let o = js_sys::Object::new();
        crate::api::set_js_prop(&o, "repMapId", &JsValue::from(p.rep_map_id));
        crate::api::set_js_prop(&o, "hashLo", &JsValue::from(p.content_hash_lo));
        crate::api::set_js_prop(&o, "hashHi", &JsValue::from(p.content_hash_hi));
        crate::api::set_js_prop(&o, "vertices", &js_sys::Uint8Array::from(p.vertices.as_slice()));
        crate::api::set_js_prop(&o, "indices", &js_sys::Uint32Array::from(p.indices.as_slice()));
        let lb = [
            p.local_min[0], p.local_min[1], p.local_min[2],
            p.local_max[0], p.local_max[1], p.local_max[2],
        ];
        crate::api::set_js_prop(&o, "localBounds", &js_sys::Float32Array::from(lb.as_slice()));
        protos_arr.set(i as u32, o.into());
    }
    let inst_arr = js_sys::Array::new_with_length(mesh.inst_groups.len() as u32);
    for (i, grp) in mesh.inst_groups.iter().enumerate() {
        let o = js_sys::Object::new();
        crate::api::set_js_prop(&o, "repMapId", &JsValue::from(grp.rep_map_id));
        crate::api::set_js_prop(&o, "hashLo", &JsValue::from(grp.content_hash_lo));
        crate::api::set_js_prop(&o, "hashHi", &JsValue::from(grp.content_hash_hi));
        crate::api::set_js_prop(&o, "instances", &js_sys::Uint8Array::from(grp.instances.as_slice()));
        inst_arr.set(i as u32, o.into());
    }
    let root = js_sys::Object::new();
    crate::api::set_js_prop(&root, "opaquePages", &pack_pages(&mesh.opaque_pages));
    crate::api::set_js_prop(&root, "transparentPages", &pack_pages(&mesh.trans_pages));
    crate::api::set_js_prop(&root, "productIds", &js_sys::Uint32Array::from(mesh.product_ids.as_slice()));
    crate::api::set_js_prop(&root, "productColors", &js_sys::Uint32Array::from(mesh.product_colors.as_slice()));
    crate::api::set_js_prop(&root, "missingProductIds", &js_sys::Uint32Array::from(mesh.missing_product_ids.as_slice()));
    crate::api::set_js_prop(&root, "failedProductIds", &js_sys::Uint32Array::from(mesh.failed_product_ids.as_slice()));
    crate::api::set_js_prop(&root, "prototypes", &protos_arr);
    crate::api::set_js_prop(&root, "instancedGroups", &inst_arr);
    let b = if mesh.bounds.valid {
        [
            mesh.bounds.min[0], mesh.bounds.min[1], mesh.bounds.min[2],
            mesh.bounds.max[0], mesh.bounds.max[1], mesh.bounds.max[2],
        ]
    } else {
        [0.0; 6]
    };
    crate::api::set_js_prop(&root, "bounds", &js_sys::Float64Array::from(b.as_slice()));
    crate::api::set_js_prop(&root, "hasBounds", &JsValue::from(mesh.bounds.valid));
    crate::api::set_js_prop(&root, "flatTriangles", &JsValue::from(mesh.flat_triangles));
    crate::api::set_js_prop(&root, "instanceCount", &JsValue::from(mesh.instance_count));
    root.into()
}
