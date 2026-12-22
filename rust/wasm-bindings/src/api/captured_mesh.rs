// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::{appearance::{plan_operation, AppearanceOperation}, IfcAPI};
use ifc_lite_processing::appearance::{plan_captured_mesh, CapturedMeshRequest};
use wasm_bindgen::prelude::*;

impl AppearanceOperation for CapturedMeshRequest {
    const NAME: &'static str = "captured mesh";
    // Captured meshes carry their vertices inline, so they keep a wider ceiling.
    const MAX_REQUEST_BYTES: usize = 64 * 1024 * 1024;
}

#[wasm_bindgen]
impl IfcAPI {
    /// Create a captured textured surface through canonical native geometry.
    /// Input is CapturedMeshRequest; output UTF-8 CapturedMeshPlan JSON.
    /// Does not mutate the IFC snapshot or decode the host-owned image.
    #[wasm_bindgen(js_name = planCapturedMesh)]
    pub fn plan_captured_mesh(&self, content: &[u8], request_json: &str) -> Result<Vec<u8>, JsError> {
        plan_operation(request_json, |request: &CapturedMeshRequest| plan_captured_mesh(content, request))
            .map_err(|message| JsError::new(&message))
    }
}
