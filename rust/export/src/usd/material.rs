// SPDX-License-Identifier: MPL-2.0
//! USD material identity and the finish side data collected by the native pass.

use ifc_lite_processing::style::SpecularMaterial;
use ifc_lite_processing::ProcessingSink;

pub(super) type MaterialKey = crate::material_key::Key<(i32, i32, i32, i32)>;

impl MaterialKey {
    pub(super) fn new(color: [f32; 4], finish: Option<SpecularMaterial>) -> Self {
        Self::with_finish(crate::color_space::material_key(color), finish)
    }

    pub(super) fn name(self) -> String {
        let (r, g, b, a) = self.color;
        let [metallic, roughness] = self.finish_bits();
        if self.finish_bits() == Self::DEFAULT_FINISH {
            format!("Mat_{r}_{g}_{b}_{a}")
        } else {
            format!("Mat_{r}_{g}_{b}_{a}_{metallic:08x}_{roughness:08x}")
        }
    }
}

#[derive(Default)]
pub(super) struct Finishes {
    pub(super) meshes: Vec<Option<SpecularMaterial>>,
    pub(super) instances: Vec<Option<SpecularMaterial>>,
}

impl ProcessingSink for Finishes {
    fn on_finishes(&mut self, finishes: &[Option<SpecularMaterial>]) {
        self.meshes.extend_from_slice(finishes);
    }

    fn on_instance_finishes(&mut self, finishes: &[Option<SpecularMaterial>]) {
        self.instances.extend_from_slice(finishes);
    }
}
