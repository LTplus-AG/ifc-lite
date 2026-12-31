// SPDX-License-Identifier: MPL-2.0

use ifc_lite_processing::style::SpecularMaterial;

/// Colour identity is format-specific. Both writers emit the same finish.
/// Store normalized floating-point bits for deterministic ordering and names.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub(crate) struct Key<C> {
    pub(crate) color: C,
    finish: [u32; 2],
}

impl<C> Key<C> {
    pub(crate) const DEFAULT_FINISH: [u32; 2] = [0.0_f32.to_bits(), 1.0_f32.to_bits()];

    pub(crate) fn with_finish(color: C, finish: Option<SpecularMaterial>) -> Self {
        let finish = finish.unwrap_or_default();
        let value = |authored: Option<f32>, default: f32| {
            // Canonicalize negative zero as well as clamping.
            let value = authored
                .filter(|v| v.is_finite())
                .unwrap_or(default)
                .clamp(0.0, 1.0);
            (value + 0.0).to_bits()
        };
        Self { color, finish: [value(finish.metallic, 0.0), value(finish.roughness, 1.0)] }
    }

    pub(crate) fn finish_bits(self) -> [u32; 2] {
        self.finish
    }

    pub(crate) fn finish(self) -> [f32; 2] {
        self.finish.map(f32::from_bits)
    }
}

pub(crate) type MaterialKey = Key<[u32; 4]>;

impl MaterialKey {
    pub(crate) fn new(color: [f32; 4], finish: Option<SpecularMaterial>) -> Self {
        Self::with_finish(Self::color_bits(color), finish)
    }

    pub(crate) fn from_bits(color: [f32; 4], finish: [u32; 2]) -> Self {
        Self { color: Self::color_bits(color), finish }
    }

    /// The glTF material table and the geometry cache must agree even for
    /// adjacent sRGB swatches and alpha just below the opaque boundary.
    pub(crate) fn color_bits(mut color: [f32; 4]) -> [u32; 4] {
        if !color[3].is_finite() {
            color[3] = 1.0;
        }
        color.map(|v| (v.clamp(0.0, 1.0) + 0.0).to_bits())
    }
}
