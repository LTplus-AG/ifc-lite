// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::MeshDataJs;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl MeshDataJs {
    /// Geometry provenance for the viewer's Model/Types switch (#957 follow-up):
    /// 0 = occurrence, 1 = orphan type geometry (no occurrence), 2 = instanced
    /// type geometry (hidden in Model mode, shown in Types mode).
    #[wasm_bindgen(getter, js_name = geometryClass)]
    pub fn geometry_class(&self) -> u8 {
        self.geometry_class
    }

    /// Model-local representation item that supplied the winning style.
    #[wasm_bindgen(getter, js_name = appearanceStyleId)]
    pub fn appearance_style_id(&self) -> Option<u32> {
        (self.appearance_style_id != 0).then_some(self.appearance_style_id)
    }

    /// Source `IfcRepresentationItem`, or `undefined` where identity is merged
    /// away. Never set alongside `materialId` (#3199).
    #[wasm_bindgen(getter, js_name = geometryItemId)]
    pub fn geometry_item_id(&self) -> Option<u32> {
        self.geometry_item_id
    }

    /// `IfcMaterial` layer sliced, or `undefined` (#3199).
    #[wasm_bindgen(getter, js_name = materialId)]
    pub fn material_id(&self) -> Option<u32> {
        self.material_id
    }
}

impl MeshDataJs {
    /// Tag this mesh's geometry provenance for the Model/Types view switch
    /// (0 = occurrence, 1 = orphan type, 2 = instanced type). Call after `new`.
    pub fn set_geometry_class(&mut self, class: u8) {
        self.geometry_class = class;
    }

    /// Both DISJOINT ids at once, so a caller cannot set one without
    /// considering the other (#3199).
    pub fn set_source_ids(&mut self, geometry_item_id: Option<u32>, material_id: Option<u32>) {
        debug_assert!(
            geometry_item_id.is_none() || material_id.is_none(),
            "disjoint; never both"
        );
        self.geometry_item_id = geometry_item_id;
        self.material_id = material_id;
    }
}
