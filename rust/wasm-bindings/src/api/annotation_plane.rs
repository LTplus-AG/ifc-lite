// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::{appearance::{plan_operation, AppearanceOperation}, IfcAPI};
use ifc_lite_processing::appearance::{plan_annotation_plane, AnnotationPlaneRequest};
use wasm_bindgen::prelude::*;

impl AppearanceOperation for AnnotationPlaneRequest {
    const NAME: &'static str = "annotation plane";
}

#[wasm_bindgen]
impl IfcAPI {
    /// Create a calibrated image annotation through canonical native geometry.
    /// Input is AnnotationPlaneRequest; output UTF-8 AnnotationPlanePlan JSON.
    /// Does not mutate the IFC snapshot or decode the host-owned image.
    #[wasm_bindgen(js_name = planAnnotationPlane)]
    pub fn plan_annotation_plane(&self, content: &[u8], request_json: &str) -> Result<Vec<u8>, JsError> {
        plan_operation(request_json, |request: &AnnotationPlaneRequest| plan_annotation_plane(content, request))
            .map_err(|message| JsError::new(&message))
    }
}
