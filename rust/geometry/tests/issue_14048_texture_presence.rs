// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "retained-runtime")]
//! #14048: a textured retained item publishes only that a texture is bound.
//! The texture payload has no retained reader, so a textured walk must bill
//! exactly what the same untextured walk bills, and must fit the same budget.
use ifc_lite_core::SourceBundle;
use ifc_lite_geometry::program::transactions::{Program, TransactionError, Traversal};
use ifc_lite_geometry::resource::{ExecutionAccount, ExecutionPolicy, ResourceLimits, Usage};
use ifc_lite_geometry::{GeometryRouter, ImageTextureRef, ResolvedTextureMap, TextureSource};
use rustc_hash::FxHashMap;

const SOURCE: &str = include_str!("../../../tests/fixtures/synthetic-retained/f-c-extrusion.ifc");
const PRODUCT: u32 = 27;
const ITEM: u32 = 19;

fn textures(textured: bool) -> FxHashMap<u32, ResolvedTextureMap> {
    let mut map = FxHashMap::default();
    if textured {
        map.insert(ITEM, ResolvedTextureMap {
            texture_id: 900,
            texture: TextureSource::Image(ImageTextureRef {
                url: "texture.png".repeat(64),
                repeat_s: true,
                repeat_t: true,
            }),
            tex_coords: vec![[0.5, 0.5]; 4096],
            tex_coord_index: Some(vec![[1, 2, 3]; 4096]),
        });
    }
    map
}

fn drive(program: &mut Program<'_>, router: &GeometryRouter,
    decoder: &mut ifc_lite_core::EntityDecoder) -> Result<(), TransactionError> {
    while let Some(ticket) = program.request()? {
        let (reply, operations, _storage) = program.admit(ticket, router, decoder)?;
        for operation in operations {
            operation.bind_numerical_outcome(false).expect("fresh outcome");
        }
        program.accept(reply, router).map_err(|rejected| rejected.error)?;
    }
    Ok(())
}

/// Walk the product's styled submeshes under `limits`; report the account's
/// usage, whether the walk finished, and the published texture flags.
fn walk(textured: bool, limits: ResourceLimits) -> (Usage, bool, Vec<bool>) {
    let source = SourceBundle::new(SOURCE.as_bytes().to_vec());
    let mut decoder = source.decoder();
    let router = GeometryRouter::with_units(SOURCE, &mut decoder);
    let product = decoder.decode_by_id(PRODUCT).expect("product");
    let textures = textures(textured);
    let account = ExecutionAccount::new(ExecutionPolicy::Bounded(limits));
    let (finished, flags) = account.scope(|| {
        let mut program = Traversal::new(1, 1).product_submeshes(&product, &textures);
        if drive(&mut program, &router, &mut decoder).is_err() {
            return (false, Vec::new());
        }
        let Ok(plan) = program.finish() else { return (false, Vec::new()) };
        let flags = plan.values().flat_map(|value| value.presentation()).map(|facts| facts.texture_pending).collect();
        (true, flags)
    });
    (account.usage(), finished, flags)
}

#[test]
fn issue_14048_textured_walk_bills_no_texture_payload() {
    let unlimited = ResourceLimits::default();
    let (plain, plain_done, plain_flags) = walk(false, unlimited);
    let (textured, textured_done, textured_flags) = walk(true, unlimited);
    assert!(plain_done && textured_done, "both walks finish under an unlimited budget");
    assert_eq!(plain_flags, [false]);
    assert_eq!(textured_flags, [true], "the bound texture is still published as pending");
    assert_eq!(
        (textured.copy_bytes, textured.live_bytes, textured.peak_live_bytes),
        (plain.copy_bytes, plain.live_bytes, plain.peak_live_bytes),
        "a texture map of ~80 KiB must not be copied or retained by the retained walk",
    );
}

#[test]
fn issue_14048_textured_walk_fits_the_untextured_budget() {
    let (plain, plain_done, _) = walk(false, ResourceLimits::default());
    assert!(plain_done);
    let exact = ResourceLimits {
        copy_bytes: Some(plain.copy_bytes),
        live_bytes: Some(plain.peak_live_bytes),
        ..Default::default()
    };
    let (_, textured_done, flags) = walk(true, exact);
    assert!(textured_done, "the untextured walk's exact budget admits the textured walk");
    assert_eq!(flags, [true]);
}
