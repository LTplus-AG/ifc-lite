// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The projects of one file can declare different units (#14634). A mesh cached
//! in one project's units must not be served in another's: the same item is
//! another shape there. The length unit was already part of the item cache's key,
//! and is fixed for a router. The angle unit comes with the decoder.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Mesh};

/// #30 is a mapped solid revolved by 5 angle units. #40 is a plain extrusion of a
/// circle segment that spans 5 angle units. Neither is empty, whether the unit is a
/// radian (286 degrees) or a degree. The file names no unit, which means radians.
const MODEL: &str = include_str!("fixtures/issue_14634_units.ifc");
const MAPPED: u32 = 30;
const EXTRUDED: u32 = 40;
const DEGREE: f64 = std::f64::consts::PI / 180.0;

/// The angle seeded on the decoder of the first product and on that of the second.
const ORDERS: [[Option<f64>; 2]; 4] =
    [[Some(1.0), Some(DEGREE)], [Some(DEGREE), Some(1.0)], [None, Some(DEGREE)], [Some(DEGREE), None]];

/// Mesh `product` with `router`, through a fresh decoder seeded with `angle`.
fn mesh(router: &GeometryRouter, product: u32, angle: Option<f64>) -> Mesh {
    let mut decoder = EntityDecoder::new(MODEL);
    if let Some(angle) = angle {
        decoder.seed_unit_scales(1.0, angle);
    }
    let entity = decoder.decode_by_id(product).expect("decode the product");
    router.process_element(&entity, &mut decoder).expect("mesh the product")
}

type Geometry = (Vec<u32>, Vec<u32>, Vec<u32>, [u64; 3]);

fn geometry(mesh: &Mesh) -> Geometry {
    let bits = |values: &[f32]| values.iter().map(|value| value.to_bits()).collect();
    (bits(&mesh.positions), bits(&mesh.normals), mesh.indices.clone(), mesh.origin.map(f64::to_bits))
}

/// The product meshed with a router of its own per angle. The premise: these are two
/// different solids.
fn alone(product: u32, angles: [Option<f64>; 2]) -> [Geometry; 2] {
    let alone = angles.map(|angle| mesh(&GeometryRouter::with_scale(1.0), product, angle));
    assert!(alone.iter().all(|mesh| !mesh.indices.is_empty()), "both units give a solid");
    let alone = alone.each_ref().map(geometry);
    assert_ne!(alone[0], alone[1], "the units make a difference");
    alone
}

#[test]
fn a_deduplicated_item_is_not_shared_between_angle_units() {
    for angles in ORDERS {
        let expected = alone(EXTRUDED, angles);
        let cache = GeometryRouter::new_dedup_cache();
        for (angle, expected) in angles.into_iter().zip(&expected) {
            let mut router = GeometryRouter::with_scale(1.0);
            router.enable_content_dedup_shared(cache.clone());
            assert_eq!(&geometry(&mesh(&router, EXTRUDED, angle)), expected, "{angles:?}, at {angle:?}");
        }
    }
}

/// One router without a shared cache keeps mapped sources for itself.
#[test]
fn a_routers_own_mapped_source_is_not_reused_in_another_angle_unit() {
    for angles in ORDERS {
        let expected = alone(MAPPED, angles);
        let router = GeometryRouter::with_scale(1.0);
        for (angle, expected) in angles.into_iter().zip(&expected) {
            assert_eq!(&geometry(&mesh(&router, MAPPED, angle)), expected, "{angles:?}, at {angle:?}");
        }
    }
}

/// One set of units: the second router still reuses the item of the first.
#[test]
fn an_item_is_shared_within_one_angle_unit() {
    let cache = GeometryRouter::new_dedup_cache();
    let meshes = [(); 2].map(|()| {
        let mut router = GeometryRouter::with_scale(1.0);
        router.enable_content_dedup_shared(cache.clone());
        let mesh = mesh(&router, EXTRUDED, Some(DEGREE));
        assert_eq!(router.dedup_unique_count(), 1);
        geometry(&mesh)
    });
    assert_eq!(meshes[0], meshes[1]);
}
