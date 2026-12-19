// SPDX-License-Identifier: MPL-2.0
//! #14048: a textured item publishes only the pending fact. The texture payload
//! has no reader, so presenting it must neither copy nor bill the map.
use super::RetainedPresentation;
use crate::{GeometryRouter, ImageTextureRef, ResolvedTextureMap, TextureSource};

fn large_map() -> ResolvedTextureMap {
    ResolvedTextureMap {
        texture_id: 9,
        texture: TextureSource::Image(ImageTextureRef {
            url: "texture.png".repeat(64),
            repeat_s: true,
            repeat_t: true,
        }),
        tex_coords: vec![[0.5, 0.5]; 4096],
        tex_coord_index: Some(vec![[1, 2, 3]; 4096]),
    }
}

#[test]
fn textured_item_presentation_charges_no_texture_storage() {
    let router = GeometryRouter::new();
    let map = large_map();
    let account = crate::resource::ExecutionAccount::new(crate::resource::ExecutionPolicy::Bounded(
        crate::resource::ResourceLimits::default()));
    account.scope(|| {
        let presentation = RetainedPresentation::item(7, &router, Some(&map));
        let usage = account.usage();
        assert_eq!((usage.copy_bytes, usage.live_bytes, usage.work), (0, 0, 0));
        assert!(presentation.texture_pending && presentation.template && !presentation.placeholder);
        assert_eq!((presentation.geometry_id, presentation.style_source_id), (7, 7));
    });
}

#[test]
fn untextured_item_presentation_is_not_pending() {
    let presentation = RetainedPresentation::item(7, &GeometryRouter::new(), None);
    assert!(!presentation.texture_pending);
}

#[test]
fn textured_item_presentation_survives_a_zero_storage_budget() {
    let router = GeometryRouter::new();
    let map = large_map();
    let account = crate::resource::ExecutionAccount::new(crate::resource::ExecutionPolicy::Bounded(
        crate::resource::ResourceLimits { copy_bytes: Some(0), live_bytes: Some(0), ..Default::default() }));
    account.scope(|| {
        let presentation = RetainedPresentation::item(7, &router, Some(&map));
        assert!(presentation.texture_pending);
        assert_eq!(account.usage().live_bytes, 0);
    });
}
