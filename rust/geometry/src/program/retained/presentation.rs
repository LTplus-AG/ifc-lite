// SPDX-License-Identifier: MPL-2.0
//! Owned source/occurrence bindings, not final display material or mesh output.
use crate::{GeometryRouter, ResolvedTextureMap};
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct RetainedPresentation {
    pub(crate) geometry_id: u32,
    pub(crate) style_source_id: u32,
    pub(crate) representation_map: Option<u32>,
    pub(crate) type_product: Option<(u32, u8)>,
    pub(crate) fallback_color: Option<[f32; 4]>,
    pub(crate) template: bool,
    pub(crate) placeholder: bool,
    pub(crate) indexed_palette_pending: bool,
    /// The item has a resolved texture map. Only this fact is published: the
    /// consumer resolves texture payloads from its own index, so no copy of the
    /// map is retained or billed here (#14048).
    pub(crate) texture_pending: bool,
}
impl RetainedPresentation {
    pub(in crate::program) fn item(id: u32, router: &GeometryRouter,
        texture: Option<&ResolvedTextureMap>) -> Self {
        Self { geometry_id: id, style_source_id: id, representation_map: None,
            type_product: None, fallback_color: None, template: true, placeholder: false,
            indexed_palette_pending: router.retained_indexed_colour_pending(id),
            texture_pending: texture.is_some() }
    }
    pub(in crate::program) fn occurrence(item: u32, source: u32, solid: Option<u32>, template: bool) -> Self {
        Self { geometry_id: solid.unwrap_or(item), style_source_id: item, representation_map: Some(source),
            type_product: None, fallback_color: None, template, placeholder: solid.is_some() && !template,
            indexed_palette_pending: false, texture_pending: false }
    }
}

#[cfg(test)]
#[path = "presentation_tests.rs"]
mod tests;
