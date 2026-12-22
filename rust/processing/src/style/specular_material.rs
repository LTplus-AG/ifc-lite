/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

/// Metallic/roughness evidence read from one `IfcSurfaceStyleRendering`.
/// Either field is `None` when the file carries no evidence for it; the
/// renderer's `packMeshMaterial` then falls back to its own default
/// (`DEFAULT_MATERIAL_METALLIC` / `DEFAULT_MATERIAL_ROUGHNESS`).
#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct SpecularMaterial {
    pub metallic: Option<f32>,
    pub roughness: Option<f32>,
}

impl SpecularMaterial {
    /// A zero in either channel is evidence, even when the other is absent.
    pub(super) fn has_finish(&self) -> bool {
        self.metallic.is_some() || self.roughness.is_some()
    }
}
