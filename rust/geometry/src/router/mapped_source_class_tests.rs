// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::Mesh;
use ifc_lite_core::ProjectScopes;
use std::sync::Arc;

/// #18 maps a solid revolved by 5 angle units. Its map is #16.
const MODEL: &str = include_str!("../../tests/fixtures/issue_14634_units.ifc");
const DEGREE: f64 = std::f64::consts::PI / 180.0;

fn units(length_unit_scale: f64, plane_angle_to_radians: f64) -> UnitScales {
    UnitScales { length_unit_scale, plane_angle_to_radians, ..UnitScales::default() }
}

fn decoder(units: UnitScales) -> EntityDecoder<'static> {
    let mut decoder = EntityDecoder::new(MODEL);
    decoder.seed_unit_scales(units.length_unit_scale, units.plane_angle_to_radians);
    decoder
}

fn router(units: UnitScales, class: Option<&MappedSourceClass>) -> GeometryRouter {
    let mut router = GeometryRouter::with_scale(units.length_unit_scale);
    if let Some(class) = class {
        router.enable_mapped_source_class(class);
    }
    router
}

fn mesh(units: UnitScales, class: Option<&MappedSourceClass>) -> Mesh {
    let mut decoder = decoder(units);
    let item = decoder.decode_by_id(18).unwrap();
    router(units, class).process_mapped_item_cached(&item, &mut decoder).unwrap()
}

type Geometry = (Vec<u32>, Vec<u32>, Vec<u32>, [u64; 3]);

fn geometry(mesh: &Mesh) -> Geometry {
    let bits = |values: &[f32]| values.iter().map(|value| value.to_bits()).collect();
    (bits(&mesh.positions), bits(&mesh.normals), mesh.indices.clone(), mesh.origin.map(f64::to_bits))
}

/// Length and angle, each class first once: every occurrence is the mesh a router
/// without any shared cache gives, on a miss and on a hit.
#[test]
fn each_unit_class_has_its_own_source_and_identity() {
    for other in [units(0.001, 1.0), units(1.0, DEGREE)] {
        let scales = [units(1.0, 1.0), other];
        let alone = scales.map(|units| geometry(&mesh(units, None)));
        assert!(!alone[0].2.is_empty() && !alone[1].2.is_empty(), "premise: two solids");
        assert_ne!(alone[0], alone[1], "premise: two different ones");
        for order in [[0, 1, 0, 1], [1, 0, 1, 0]] {
            let classes = MappedSourceClass::register(&scales);
            for at in order {
                let shared = mesh(scales[at], Some(&classes[at]));
                assert_eq!(geometry(&shared), alone[at], "class {at} in {order:?}");
                let identity = shared.instance_meta.unwrap().rep_identity;
                assert_eq!(identity, [16, (1 << 96) | 16][at], "the order of use does not matter");
            }
            for class in &classes {
                assert_eq!(class.cache().lock().unwrap().keys().collect::<Vec<_>>(), [&16]);
            }
        }
    }
}

/// The map id keeps the low 32 bits, the 64 above it stay free for finalize's own
/// template slots, and a mapped identity never has a direct solid's top bit.
#[test]
fn the_class_stays_clear_of_the_id_and_the_bits_beside_it() {
    let scales = [units(1.0, 1.0), units(0.001, 1.0), units(1.0, DEGREE)];
    for (class, units) in MappedSourceClass::register(&scales).iter().zip(scales) {
        let identity = router(units, Some(class)).mapped_rep_identity(u32::MAX);
        assert_eq!(identity as u32, u32::MAX);
        assert_eq!((identity >> 32) as u64, 0);
        assert_eq!(identity >> 127, 0);
    }
    assert_eq!(GeometryRouter::new().mapped_rep_identity(7), 7, "no class is class 0");
}

#[test]
fn a_decoder_in_other_units_or_none_is_refused() {
    let scales = [units(1.0, 1.0), units(1.0, DEGREE)];
    let classes = MappedSourceClass::register(&scales);
    let refused = |router: &GeometryRouter, mut decoder: EntityDecoder| {
        let item = decoder.decode_by_id(18).unwrap();
        router.process_mapped_item_cached(&item, &mut decoder).is_err()
    };
    let in_degrees = router(scales[1], Some(&classes[1]));
    assert!(refused(&in_degrees, decoder(scales[0])), "another angle");
    assert!(refused(&in_degrees, EntityDecoder::new(MODEL)), "an unknown angle");
    assert!(refused(&router(units(0.001, 1.0), Some(&classes[0])), decoder(scales[0])), "another length");
    assert!(classes.iter().all(|class| class.cache().lock().unwrap().is_empty()), "nothing was cached");
    assert!(!refused(&in_degrees, decoder(scales[1])), "its own units");

    let mut plain = router(scales[1], Some(&classes[1]));
    plain.enable_shared_mapped_item_cache(GeometryRouter::new_mapped_item_cache());
    assert!(!refused(&plain, decoder(scales[0])), "a plain cache ends the class");
}

/// The router is in the class's units, but curves are sampled by the decoder's length.
/// Neither a miss nor a hit is served, on both ways to a source.
#[test]
fn a_decoder_in_another_length_is_refused_before_the_cache() {
    let scales = [units(1.0, 1.0), units(0.001, 1.0)];
    for (own, other) in [(0, 1), (1, 0)] {
        let classes = MappedSourceClass::register(&scales);
        let class = &classes[own];
        let router = router(scales[own], Some(class));
        let refused = || {
            let mut unseeded = EntityDecoder::new(MODEL);
            unseeded.length_unit_scale();
            unseeded.plane_angle_to_radians();
            for mut decoder in [decoder(scales[other]), unseeded] {
                let item = decoder.decode_by_id(18).unwrap();
                assert!(router.process_mapped_item_cached(&item, &mut decoder).is_err());
                assert!(router.admit_styled_occurrence(&item, false, None, &mut decoder).is_err());
            }
        };
        refused();
        assert!(class.cache().lock().unwrap().is_empty(), "a miss stores nothing");

        mesh(scales[own], Some(class));
        let source = class.cache().lock().unwrap()[&16].clone();
        refused();
        let cache = class.cache().lock().unwrap();
        assert_eq!(cache.len(), 1);
        assert!(Arc::ptr_eq(&cache[&16], &source), "the source is left as it was");
    }
}

/// Finalize recovers a placeholder's source by its bare map id, which names the first
/// class. So the occurrences of another class are not left as placeholders.
#[test]
fn only_the_first_class_leaves_placeholders() {
    let scales = [units(1.0, 1.0), units(1.0, DEGREE)];
    let classes = MappedSourceClass::register(&scales);
    let solid = |at: usize| {
        let mut router = router(scales[at], Some(&classes[at]));
        router.enable_output_instancing(Arc::new([(16, (2, 18))].into_iter().collect()));
        let mut decoder = decoder(scales[at]);
        let source = decoder.decode_by_id(15).unwrap();
        router.dont_bake_solid(16, &source, None, &mut decoder)
    };
    assert_eq!((solid(0), solid(1)), (Some(14), None));
}

/// The classes come from the file's projects, so an entity's class is its index.
#[test]
fn classes_are_registered_in_the_order_of_the_projects() {
    let file = "DATA;\n\
        #1=IFCPROJECT('p1',$,$,$,$,$,$,$,#10);\n\
        #2=IFCPROJECT('p2',$,$,$,$,$,$,$,#20);\n\
        #10=IFCUNITASSIGNMENT((#11));\n\
        #11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
        #20=IFCUNITASSIGNMENT((#21));\n\
        #21=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\nENDSEC;\n";
    let scopes = ProjectScopes::resolve(&mut EntityDecoder::new(file));
    let classes = MappedSourceClass::register(scopes.classes());
    let lengths: Vec<_> = classes.iter().map(|class| (class.number, f64::from_bits(class.length))).collect();
    assert_eq!(lengths, [(0, 0.001), (1, 1.0)]);
    assert_eq!(classes[scopes.class_of(2) as usize].number, 1);

    let none = MappedSourceClass::register(&[]);
    assert_eq!((none.len(), none[0].length, none[0].angle), (1, 1.0_f64.to_bits(), 1.0_f64.to_bits()));
}
