// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Opt-in `IFGP` binary GPU parametric descriptor getters on `MeshCollection`.

use super::MeshCollection;
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
impl MeshCollection {
    /// Take the batch's compact `IFGP` binary GPU parametric descriptor blob (empty when disabled).
    #[wasm_bindgen(js_name = takeGpuParametric)]
    pub fn take_gpu_parametric(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.gpu_parametric)
    }
}

impl MeshCollection {
    pub(crate) fn set_gpu_parametric(&mut self, bytes: Vec<u8>) {
        self.gpu_parametric = bytes;
    }
}
