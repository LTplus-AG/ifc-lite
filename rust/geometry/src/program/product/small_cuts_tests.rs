// SPDX-License-Identifier: MPL-2.0
//! Small cuts are only left out of the one boolean item of a product, and never more than
//! the limits for it. Whoever else has the same item gets every cut (#16101).
use crate::kernel::budget::{element_count, enter_element, TestProfile};
use crate::mesh_check::{signed_volume_about, volume_reference};
use crate::processors::BooleanClippingProcessor;
use crate::{GeometryRouter, ItemDedupCache, Mesh, TessellationQuality};
use ifc_lite_core::EntityDecoder;
use rustc_hash::FxHashMap;
use std::fmt::Write;
use std::sync::Arc;

/// Millimetres, at the origin: an axis, a placement and the units.
const COMMON: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCAXIS2PLACEMENT3D(#1,$,$);#3=IFCDIRECTION((0.,0.,1.));\
    #4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.00001,#2,$);#5=IFCLOCALPLACEMENT($,#2);\
    #6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);#7=IFCUNITASSIGNMENT((#6));\
    #8=IFCPROJECT('0000000000000000000001',$,$,$,$,$,$,$,#7);";

/// A part `length` x 200 x `height` as `#70` with recesses of `side` x `side` and `deep`,
/// one after the other along its upper edge, the last of them `#70 + count`.
struct Recesses {
    length: f64,
    height: f64,
    side: f64,
    deep: f64,
    count: u32,
}

/// A wall of 6000 litres with this many recesses of 0.9 litres.
const fn wall(count: u32) -> Recesses {
    Recesses { length: 10_000.0, height: 3000.0, side: 100.0, deep: 90.0, count }
}

impl Recesses {
    fn file(&self) -> String {
        let Self { length, height, side, deep, count } = *self;
        let mut file = format!(
            "{COMMON}#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{length:?},200.);#70=IFCEXTRUDEDAREASOLID(#10,#2,#3,{height:?});\
             #11=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{side:?},{side:?});",
        );
        for i in 1..=count {
            let (at, x) = (100 + 10 * i, -length / 2.0 + 100.0 + 300.0 * f64::from(i - 1));
            write!(
                file,
                "#{at}=IFCCARTESIANPOINT(({x:?},50.,{:?}));#{}=IFCAXIS2PLACEMENT3D(#{at},$,$);\
                 #{}=IFCEXTRUDEDAREASOLID(#11,#{},#3,{deep:?});#{}=IFCBOOLEANRESULT(.DIFFERENCE.,#{},#{});",
                height - deep, at + 1, at + 2, at + 1, 70 + i, 69 + i, at + 2,
            ).unwrap();
        }
        file
    }

    /// The litres of it with every cut made.
    fn litres(&self) -> f64 {
        (self.length * self.height * 200.0 - self.side * self.side * self.deep * f64::from(self.count)) * 1e-6
    }
}

/// The product `#{id}` with these body items.
fn product(id: u32, items: &str) -> String {
    format!(
        "#{}=IFCSHAPEREPRESENTATION(#4,'Body','CSG',({items}));#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\
         #{id}=IFCWALL('{id:0>22}',$,'part',$,$,#5,#{},$,$);",
        id + 1, id + 2, id + 1, id + 2,
    )
}

fn router(file: &str, decoder: &mut EntityDecoder, cache: Option<&ItemDedupCache>) -> GeometryRouter {
    let mut router = GeometryRouter::with_units(file, decoder);
    router.set_skip_small_cuts(true);
    if let Some(cache) = cache {
        router.enable_content_dedup_shared(Arc::clone(cache));
    }
    router
}

/// The parts of a product may overlap nowhere, or this counts them twice.
fn litres_of(mesh: &Mesh) -> f64 {
    signed_volume_about(mesh, &volume_reference(mesh)) * 1000.0
}

/// The litres of product `id`, which has no opening, as `router` meshes it. No cut is refused.
fn litres_by(router: &GeometryRouter, decoder: &mut EntityDecoder, id: u32) -> f64 {
    let element = decoder.decode_by_id(id).unwrap();
    let mesh = router.process_element_with_voids(&element, decoder, &FxHashMap::default()).unwrap();
    assert!(!mesh.is_empty(), "#{id}");
    assert_eq!(router.csg_failure_total(), 0, "#{id}");
    litres_of(&mesh)
}

fn litres(file: &str, id: u32) -> f64 {
    let mut decoder = EntityDecoder::new(file);
    let router = router(file, &mut decoder, None);
    litres_by(&router, &mut decoder, id)
}

#[track_caller]
fn assert_litres(actual: f64, expected: f64, name: &str) {
    assert!((actual - expected).abs() < 0.005, "{name}: {actual} is not {expected} litres");
}

/// A few recesses of less than a litre stay filled. Once those of one part take more than
/// 3 litres or half a percent of it together, all of them are cut.
#[test]
fn small_recesses_that_add_up_in_one_part_are_all_cut() {
    for (name, part, missing) in [
        ("2.7 litres in a wall of 6000", wall(3), 2.7),
        ("3.6 litres in it", wall(4), 0.0),
        ("just under 3 litres in it", Recesses { deep: 99.9, ..wall(3) }, 2.997),
        ("3 litres in it", Recesses { deep: 75.0, ..wall(4) }, 0.0),
        ("one of just under a litre", Recesses { deep: 99.9, ..wall(1) }, 0.999),
        ("one of a litre", Recesses { deep: 100.0, ..wall(1) }, 0.0),
        ("27 litres in it", wall(30), 0.0),
        ("0.3 % of a part of 200 litres", Recesses { length: 1000.0, height: 1000.0, side: 90.0, deep: 70.0, count: 1 }, 0.567),
        ("0.6 % of it", Recesses { length: 1000.0, height: 1000.0, side: 90.0, deep: 70.0, count: 2 }, 0.0),
        ("1.8 litres of a beam", Recesses { height: 300.0, ..wall(2) }, 1.8),
        ("4.5 litres of it", Recesses { height: 300.0, ..wall(5) }, 0.0),
    ] {
        let file = part.file() + &product(1000, &format!("#{}", 70 + part.count));
        assert_litres(litres(&file, 1000), part.litres() + missing, name);
    }
}

/// Three recesses of 0.9 litres stay filled only where nothing else of the product can lose
/// something, and nobody else gets the mesh.
#[test]
fn only_the_one_boolean_item_of_a_product_leaves_cuts_out() {
    let part = wall(3);
    let (cut, filled) = (part.litres(), part.litres() + 2.7);
    // A block of 8 litres beside the wall, and that block with a hole of 2 litres.
    let more = "#20=IFCCARTESIANPOINT((0.,1000.,0.));#21=IFCAXIS2PLACEMENT3D(#20,$,$);\
        #22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,200.,200.);#23=IFCEXTRUDEDAREASOLID(#22,#21,#3,200.);\
        #24=IFCEXTRUDEDAREASOLID(#11,#21,#3,200.);#25=IFCBOOLEANRESULT(.DIFFERENCE.,#23,#24);\
        #30=IFCSHAPEREPRESENTATION(#4,'Body','CSG',(#73));#31=IFCREPRESENTATIONMAP(#2,#30);\
        #32=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);#33=IFCMAPPEDITEM(#31,#32);\
        #34=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,2.,$);#35=IFCMAPPEDITEM(#31,#34);\
        #36=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#23));#37=IFCREPRESENTATIONMAP(#2,#36);#38=IFCMAPPEDITEM(#37,#32);\
        #40=IFCBOOLEANRESULT(.UNION.,#73,#23);#41=IFCBOOLEANRESULT(.DIFFERENCE.,#40,#24);\
        #42=IFCCSGSOLID(#73);#43=IFCBOOLEANRESULT(.UNION.,#23,#73);";
    for (name, items, expected) in [
        ("alone", "#73", filled),
        ("as a CSG solid", "#42", filled),
        ("beside an extrusion", "#73,#23", filled + 8.0),
        ("beside another boolean", "#73,#25", cut + 6.0),
        ("after another boolean", "#25,#73", cut + 6.0),
        ("beside a mapped item", "#73,#38", cut + 8.0),
        ("after a mapped item", "#38,#73", cut + 8.0),
        ("mapped", "#33", cut),
        ("mapped at twice the size", "#35", cut * 8.0),
        ("before a union", "#40", cut + 8.0),
        ("before a union and a hole", "#41", cut + 6.0),
        ("as the second operand of a union", "#43", cut + 8.0),
    ] {
        let file = part.file() + more + &product(1000, items);
        assert_litres(litres(&file, 1000), expected, name);
    }
}

/// Two walls with three recesses each, 5.4 litres together, in one item.
#[test]
fn two_parts_joined_in_one_item_are_cut() {
    let part = wall(3);
    let more = "#20=IFCCARTESIANPOINT((0.,1000.,0.));#21=IFCAXIS2PLACEMENT3D(#20,$,$);#22=IFCEXTRUDEDAREASOLID(#10,#21,#3,3000.);\
        #30=IFCCARTESIANPOINT((-4000.,1050.,2910.));#31=IFCAXIS2PLACEMENT3D(#30,$,$);#32=IFCEXTRUDEDAREASOLID(#11,#31,#3,90.);\
        #40=IFCBOOLEANRESULT(.DIFFERENCE.,#22,#32);#50=IFCBOOLEANRESULT(.UNION.,#73,#40);#51=IFCBOOLEANRESULT(.UNION.,#40,#73);";
    for item in ["#50", "#51"] {
        let file = part.file() + more + &product(1000, item);
        assert_litres(litres(&file, 1000), part.litres() + 6000.0 - 0.9, item);
    }
}

/// An adjacent pair of 0.6 litres each is a recess of 1.2, also if a block is added in
/// between: then the first is cut where it stands. So is a pocket that a later cut opens
/// from behind.
#[test]
fn a_union_between_the_cuts_hides_nothing() {
    let more = "#20=IFCCARTESIANPOINT((4000.,100.,1000.));#21=IFCAXIS2PLACEMENT3D(#20,$,$);#22=IFCEXTRUDEDAREASOLID(#11,#21,#3,100.);\
        #30=IFCCARTESIANPOINT((0.,50.,2940.));#31=IFCAXIS2PLACEMENT3D(#30,$,$);#32=IFCEXTRUDEDAREASOLID(#11,#31,#3,60.);\
        #33=IFCCARTESIANPOINT((100.,50.,2940.));#34=IFCAXIS2PLACEMENT3D(#33,$,$);#35=IFCEXTRUDEDAREASOLID(#11,#34,#3,60.);\
        #40=IFCBOOLEANRESULT(.DIFFERENCE.,#70,#32);#41=IFCBOOLEANRESULT(.UNION.,#40,#22);#42=IFCBOOLEANRESULT(.DIFFERENCE.,#41,#35);\
        #50=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,20000.,200.);#51=IFCCARTESIANPOINT((0.,100.,-100.));#52=IFCAXIS2PLACEMENT3D(#51,$,$);\
        #53=IFCEXTRUDEDAREASOLID(#50,#52,#3,4000.);\
        #60=IFCCARTESIANPOINT((0.,-50.,1000.));#61=IFCAXIS2PLACEMENT3D(#60,$,$);#62=IFCEXTRUDEDAREASOLID(#11,#61,#3,50.);\
        #63=IFCBOOLEANRESULT(.DIFFERENCE.,#70,#62);#64=IFCBOOLEANRESULT(.DIFFERENCE.,#63,#53);";
    let file = wall(0).file() + more + &product(1000, "#42") + &product(1010, "#64");
    // The block of a litre sticks out of the wall with its outer half. The second recess
    // comes after it, so it may stay: 0.6 litres.
    assert_litres(litres(&file, 1000), 6000.0 + 0.5 - 0.6, "a block in between");
    // The trim takes the half of the wall behind the pocket, and then the pocket is a hole.
    assert_litres(litres(&file, 1010), 3000.0 - 0.5, "opened from behind");
}

/// The litres of product 1000 without and with an opening of `#26`, as fast loading meshes it.
fn litres_without_and_with(file: &str) -> [f64; 2] {
    [vec![], vec![26]].map(|openings| {
        let mut decoder = EntityDecoder::new(file);
        let router = router(file, &mut decoder, None);
        let element = decoder.decode_by_id(1000).unwrap();
        let index: FxHashMap<u32, Vec<u32>> = [(1000, openings)].into_iter().collect();
        let mesh = router.process_element_with_voids(&element, &mut decoder, &index).unwrap();
        assert_eq!(router.csg_failure_total(), 0);
        litres_of(&mesh)
    })
}

/// The block `#{id}` of this size on the middle of its lower side, with `#{id + 1}` to
/// `#{id + 3}` for it.
fn block(id: u32, [x, y, z]: [f64; 3], [length, width, height]: [f64; 3]) -> String {
    format!(
        "#{}=IFCCARTESIANPOINT(({x:?},{y:?},{z:?}));#{}=IFCAXIS2PLACEMENT3D(#{},$,$);\
         #{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{length:?},{width:?});#{id}=IFCEXTRUDEDAREASOLID(#{},#{},#3,{height:?});",
        id + 1, id + 2, id + 1, id + 3, id + 3, id + 2,
    )
}

/// The block of [`block`] as the opening `#26`.
fn opening(at: [f64; 3], size: [f64; 3]) -> String {
    block(20, at, size) + "#24=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#20));\
        #25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));#26=IFCOPENINGELEMENT('0000000000000000000026',$,$,$,$,#5,#25,$,$);"
}

/// A block that is added after a small recess fills it. Had the recess waited for the block,
/// it would be cut out of that as well.
#[test]
fn a_small_cut_does_not_wait_past_a_union() {
    let wall = wall(0);
    // Recesses of 0.6 litres in the upper edge. The block of 8 litres is in the wall with 2.
    let more = block(200, [0.0, 50.0, 2940.0], [100.0, 100.0, 80.0]) + &block(210, [0.0, 100.0, 2900.0], [200.0, 200.0, 200.0])
        + &block(220, [1000.0, 50.0, 2940.0], [100.0, 100.0, 80.0]) + &block(230, [0.0, 100.0, -100.0], [20_000.0, 200.0, 4000.0])
        + &opening([2000.0, 0.0, 500.0], [1000.0, 400.0, 1000.0])
        + "#40=IFCBOOLEANRESULT(.DIFFERENCE.,#70,#200);#41=IFCBOOLEANRESULT(.UNION.,#40,#210);\
           #42=IFCCSGSOLID(#40);#43=IFCBOOLEANRESULT(.UNION.,#42,#210);#44=IFCBOOLEANRESULT(.DIFFERENCE.,#41,#220);\
           #45=IFCBOOLEANRESULT(.DIFFERENCE.,#43,#220);#46=IFCBOOLEANRESULT(.INTERSECTION.,#40,#230);";
    for (name, item, expected, opened) in [
        ("(H - s) + X", 41, 6006.0, 5806.0),
        ("the same with H - s as a CSG solid", 43, 6006.0, 5806.0),
        // `t` is at the end and may stay filled, unless there are openings.
        ("((H - s) + X) - t", 44, 6006.0, 5805.4),
        ("the same with H - s as a CSG solid, and t", 45, 6006.0, 5805.4),
        ("(H - s) * Y", 46, 2999.4, 2899.4),
    ] {
        let [without, with] = litres_without_and_with(&(wall.file() + &more + &product(1000, &format!("#{item}"))));
        assert_litres(without, expected, name);
        assert_litres(with, opened, &format!("{name}, with an opening"));
    }
}

/// Two small cutters together take 250 mm off the end of a beam of 3 m. A recess between a
/// tenth of what is left and a tenth of the beam is made, and a shorter one stays filled,
/// in whichever order they are written.
#[test]
fn the_order_of_small_cuts_does_not_change_which_are_small() {
    let beam = Recesses { length: 3000.0, height: 250.0, ..wall(0) };
    for (long, missing) in [(280.0, 0.0), (270.0, 0.675)] {
        let more = block(200, [1380.0, -50.0, -20.0], [260.0, 120.0, 290.0]) + &block(210, [1380.0, 50.0, -20.0], [260.0, 120.0, 290.0])
            + &block(220, [0.0, 0.0, 200.0], [long, 50.0, 60.0]) + &opening([-1000.0, 0.0, 50.0], [100.0, 400.0, 100.0]);
        let cut = 137.5 - long * 50.0 * 50.0 * 1e-6;
        for [a, b, c] in [[200, 210, 220], [200, 220, 210], [210, 200, 220], [210, 220, 200], [220, 200, 210], [220, 210, 200]] {
            let item = format!(
                "#40=IFCBOOLEANRESULT(.DIFFERENCE.,#70,#{a});#41=IFCBOOLEANRESULT(.DIFFERENCE.,#40,#{b});\
                 #42=IFCBOOLEANRESULT(.DIFFERENCE.,#41,#{c});",
            );
            let [without, with] = litres_without_and_with(&(beam.file() + &more + &item + &product(1000, "#42")));
            assert_litres(without, cut + missing, &format!("{long} mm, {a} {b} {c}"));
            assert_litres(with, cut - 2.0, &format!("{long} mm, {a} {b} {c}, with an opening"));
        }
    }
}

/// The body of an element with an opening gets every cut, and so does the opening.
#[test]
fn an_element_with_an_opening_leaves_nothing_out() {
    let part = wall(3);
    let more = "#20=IFCCARTESIANPOINT((2000.,0.,500.));#21=IFCAXIS2PLACEMENT3D(#20,$,$);#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1000.,400.);\
        #23=IFCEXTRUDEDAREASOLID(#22,#21,#3,1000.);#24=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#23));\
        #25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));#26=IFCOPENINGELEMENT('0000000000000000000026',$,$,$,$,#5,#25,$,$);\
        #27=IFCRELVOIDSELEMENT('0000000000000000000027',$,$,$,#1000,#26);";
    let file = part.file() + more + &product(1000, "#73");
    for (openings, expected) in [(vec![], part.litres() + 2.7), (vec![26], part.litres() - 200.0)] {
        let mut decoder = EntityDecoder::new(&file);
        let router = router(&file, &mut decoder, None);
        let element = decoder.decode_by_id(1000).unwrap();
        let index: FxHashMap<u32, Vec<u32>> = [(1000, openings.clone())].into_iter().collect();
        let mesh = router.process_element_with_voids(&element, &mut decoder, &index).unwrap();
        assert_litres(litres_of(&mesh), expected, &format!("openings {openings:?}"));
    }
}

/// The ways of an element without openings leave cuts out, and the plain entries never do.
/// Both on one cache, so neither is given the shape of the other.
#[test]
fn the_plain_entries_make_every_cut() {
    let part = wall(3);
    let file = part.file() + &product(1000, "#73");
    let mut decoder = EntityDecoder::new(&file);
    let router = router(&file, &mut decoder, Some(&GeometryRouter::new_dedup_cache()));
    let element = decoder.decode_by_id(1000).unwrap();
    let (cut, filled) = (part.litres(), part.litres() + 2.7);
    for _ in 0..2 {
        assert_litres(litres_by(&router, &mut decoder, 1000), filled, "no opening in the index");
        let textured = router.process_element_with_submeshes_textured(&element, &mut decoder, &FxHashMap::default()).unwrap();
        assert_litres(textured.sub_meshes.iter().map(|sub| litres_of(&sub.mesh)).sum(), filled, "the way of an element without openings");
        assert_litres(litres_of(&router.process_element(&element, &mut decoder).unwrap()), cut, "plain");
        let plain = router.process_element_with_submeshes(&element, &mut decoder).unwrap();
        assert_litres(plain.sub_meshes.iter().map(|sub| litres_of(&sub.mesh)).sum(), cut, "plain, by item");
    }
}

/// Material layers alone change nothing. A wall with a second item is not sliced into them,
/// so it is treated like any other.
#[test]
fn a_wall_that_is_not_sliced_into_its_layers_leaves_cuts_out() {
    let part = wall(3);
    let more = "#20=IFCCARTESIANPOINT((0.,1000.,0.));#21=IFCAXIS2PLACEMENT3D(#20,$,$);\
        #22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,200.,200.);#23=IFCEXTRUDEDAREASOLID(#22,#21,#3,200.);";
    let file = part.file() + more + &product(1000, "#73,#23");
    let mut decoder = EntityDecoder::new(&file);
    let mut router = router(&file, &mut decoder, None);
    // Two layers of 100 mm from one face to the other.
    let layers = crate::MaterialLayerIndex::from_flat(&[1000], &[2], &[2], &[1.], &[-0.1], &[80, 81], &[0.1, 0.1]).unwrap();
    router.set_material_layer_index(Arc::new(layers));
    assert!(router.is_material_layer_sliceable(1000));
    let element = decoder.decode_by_id(1000).unwrap();
    let walls = router.process_element_with_submeshes_textured(&element, &mut decoder, &FxHashMap::default()).unwrap();
    assert!(walls.sub_meshes.iter().all(|sub| ![80, 81].contains(&sub.geometry_id)), "not sliced");
    assert_litres(walls.sub_meshes.iter().map(|sub| litres_of(&sub.mesh)).sum(), part.litres() + 2.7 + 8.0, "not sliced");
}

/// A mapped plate whose hole was refused for its work is not kept, not even by a router that
/// has its mappings to itself: the next element has its own work and gets the hole.
#[test]
fn a_mapping_with_a_refused_hole_is_not_used_again() {
    let file = format!(
        "{COMMON}#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4000.,3000.);#11=IFCEXTRUDEDAREASOLID(#10,#2,#3,20.);\
         #12=IFCCIRCLEPROFILEDEF(.AREA.,$,$,90.);#13=IFCEXTRUDEDAREASOLID(#12,#2,#3,40.);#14=IFCBOOLEANRESULT(.DIFFERENCE.,#11,#13);\
         #30=IFCSHAPEREPRESENTATION(#4,'Body','CSG',(#14));#31=IFCREPRESENTATIONMAP(#2,#30);\
         #32=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);#33=IFCMAPPEDITEM(#31,#32);#34=IFCMAPPEDITEM(#31,#32);",
    ) + &product(1000, "#33") + &product(1010, "#34");
    let mesh = |router: &GeometryRouter, id: u32| {
        let mut decoder = EntityDecoder::new(&file);
        let element = decoder.decode_by_id(id).unwrap();
        litres_of(&router.process_element(&element, &mut decoder).unwrap())
    };
    for fast in [false, true] {
        let mut router = router(&file, &mut EntityDecoder::new(&file), None);
        router.set_skip_small_cuts(fast);
        let profile = TestProfile::new();
        for (id, refused) in [(1000, true), (1010, false)] {
            profile.set_element_cap(refused.then_some(1));
            let _element = enter_element();
            let litres = mesh(&router, id);
            assert_eq!(router.take_csg_failures().is_empty(), !refused, "#{id}, fast {fast}");
            assert_eq!(litres > 239.9, refused, "#{id}, fast {fast}: {litres} of 240 litres");
            assert!(fast || element_count() > 0, "the hole has to cost work, or this says nothing");
        }
    }
}

/// Two products with one shape share it through the cache. One of them has a second
/// boolean item and needs every cut, so it gets its own, whoever comes first.
#[test]
fn a_shared_shape_is_what_each_product_may_have() {
    let part = wall(3);
    let more = "#20=IFCCARTESIANPOINT((0.,1000.,0.));#21=IFCAXIS2PLACEMENT3D(#20,$,$);#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,200.,200.);\
        #23=IFCEXTRUDEDAREASOLID(#22,#21,#3,200.);#24=IFCEXTRUDEDAREASOLID(#11,#21,#3,200.);#25=IFCBOOLEANRESULT(.DIFFERENCE.,#23,#24);";
    let file = part.file() + more + &product(1000, "#73") + &product(1010, "#73,#25") + &product(1020, "#73");
    for order in [[1000, 1010, 1020], [1010, 1000, 1020], [1020, 1000, 1010]] {
        let cache = GeometryRouter::new_dedup_cache();
        for id in order {
            let mut decoder = EntityDecoder::new(&file);
            let router = router(&file, &mut decoder, Some(&cache));
            let expected = if id == 1010 { part.litres() + 6.0 } else { part.litres() + 2.7 };
            assert_litres(litres_by(&router, &mut decoder, id), expected, &format!("#{id} of {order:?}"));
        }
    }
}

/// Fast, exact and fast again on one router. The preview levels leave cuts out like the
/// switch does, and so does a processor that was registered with it.
#[test]
fn what_is_asked_for_last_counts() {
    let part = wall(3);
    let file = part.file() + &product(1000, "#73");
    let mut decoder = EntityDecoder::new(&file);
    let mut router = GeometryRouter::with_units(&file, &mut decoder);
    router.enable_content_dedup_shared(GeometryRouter::new_dedup_cache());
    for fast in [true, false, true] {
        router.set_skip_small_cuts(fast);
        let missing = if fast { 2.7 } else { 0.0 };
        assert_litres(litres_by(&router, &mut decoder, 1000), part.litres() + missing, &format!("fast {fast}"));
    }
    router.set_skip_small_cuts(false);
    for (quality, missing) in [
        (TessellationQuality::Low, 2.7), (TessellationQuality::Medium, 0.0), (TessellationQuality::Lowest, 2.7),
    ] {
        router.set_tessellation_quality(quality);
        assert_litres(litres_by(&router, &mut decoder, 1000), part.litres() + missing, &format!("{quality:?}"));
    }
    let mut router = GeometryRouter::with_units(&file, &mut decoder);
    router.register(Box::new(BooleanClippingProcessor::with_skip_small_cuts(true)));
    assert_litres(litres_by(&router, &mut decoder, 1000), part.litres() + 2.7, "a processor of its own");
}
