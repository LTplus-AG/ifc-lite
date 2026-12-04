// SPDX-License-Identifier: MPL-2.0

use ifc_lite_processing::style::SpecularMaterial;

/// The rounded colour key (shared with glTF) plus the exact emitted finish.
/// Store normalized floating-point bits for deterministic ordering and names.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct MaterialKey {
    pub(crate) color: (i32, i32, i32, i32),
    finish: [u32; 2],
}

impl MaterialKey {
    pub(crate) const DEFAULT_FINISH: [u32; 2] = [0.0_f32.to_bits(), 1.0_f32.to_bits()];

    pub(crate) fn new(color: [f32; 4], finish: Option<SpecularMaterial>) -> Self {
        let finish = finish.unwrap_or_default();
        let value = |authored: Option<f32>, default: f32| {
            // Canonicalize negative zero as well as clamping.
            let value = authored
                .filter(|v| v.is_finite())
                .unwrap_or(default)
                .clamp(0.0, 1.0);
            (value + 0.0).to_bits()
        };
        Self::from_bits(color, [value(finish.metallic, 0.0), value(finish.roughness, 1.0)])
    }

    pub(crate) fn from_bits(color: [f32; 4], finish: [u32; 2]) -> Self {
        Self { color: crate::color_space::material_key(color), finish }
    }

    pub(crate) fn finish_bits(self) -> [u32; 2] {
        self.finish
    }

    pub(crate) fn finish(self) -> [f32; 2] {
        self.finish.map(f32::from_bits)
    }
}
