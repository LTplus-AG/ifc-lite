// SPDX-License-Identifier: MPL-2.0
//! Known sources change what is read, never what is drawn or refused. Every
//! occurrence gets a fresh decoder, as native jobs do.
use super::*;
use crate::processors::texture::{ImageTextureRef, ResolvedTextureMap, TextureSource};
use crate::{GeometryRouter, ItemDedupCache};
use std::fmt::Write as _;

type Textures = FxHashMap<u32, ResolvedTextureMap>;

const PRODUCTS: std::ops::Range<u32> = 0..5;

/// Five products that map #8 with different targets. #6 is a face set with
/// more index values than a kept record may have; #20 is a small block.
fn model(leaf: &str, items: &str) -> String {
    let mut content = format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((1.,2.,3.));\
         #3=IFCAXIS2PLACEMENT3D(#2,$,$);#4=IFCAXIS2PLACEMENT3D(#1,$,$);\
         #5=IFCCARTESIANPOINTLIST3D({POINTS},$);{leaf}\
         #7=IFCSHAPEREPRESENTATION($,'Body','Tessellation',({items}));\
         #8=IFCREPRESENTATIONMAP(#3,#7);#20=IFCBLOCK(#4,1.,2.,3.);\n"
    );
    for n in PRODUCTS {
        let id = 100 + n * 10;
        writeln!(
            content,
            "#{}=IFCCARTESIANPOINT(({n}.,0.,1.));\
             #{}=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#{},{}.,$);\
             #{}=IFCMAPPEDITEM(#8,#{});\
             #{}=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#{}));\
             #{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\
             #{id}=IFCFLOWSEGMENT('p{n}',$,$,$,$,$,#{},$);",
            id + 1, id + 2, id + 1, n + 1, id + 3, id + 2, id + 4, id + 3, id + 5, id + 4, id + 5,
        )
        .unwrap();
    }
    content
}

const POINTS: &str = "((0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.,0.,1.))";

/// A tetrahedron whose faces are written `repeat` times.
fn face_set(repeat: usize) -> String {
    let faces = vec!["(1,3,2),(1,2,4),(2,3,4),(1,4,3)"; repeat].join(",");
    format!("#6=IFCTRIANGULATEDFACESET(#5,$,.T.,({faces}),$);")
}

fn decoder(content: &str) -> EntityDecoder<'_> {
    let mut decoder = EntityDecoder::new(content).with_strict_reals();
    decoder.seed_unit_scales(1., 1.);
    decoder
}

fn router(cache: &ItemDedupCache) -> GeometryRouter {
    let mut router = GeometryRouter::new();
    router.enable_content_dedup_shared(Arc::clone(cache));
    router
}

/// Everything one product yields, comparable bit for bit.
fn outcome(router: &GeometryRouter, decoder: &mut EntityDecoder, textures: &Textures, n: u32) -> String {
    let product = decoder.decode_by_id(100 + n * 10).unwrap();
    let mut text = String::new();
    match router.process_element_with_submeshes_textured(&product, decoder, textures) {
        Ok(parts) => {
            for sub in parts.sub_meshes {
                let bits: Vec<u32> = sub.mesh.positions.iter().chain(&sub.mesh.normals).map(|v| v.to_bits()).collect();
                let meta = sub.mesh.instance_meta.as_ref().map(|meta| (meta.rep_identity, meta.local_transform));
                writeln!(text, "{} {bits:?} {:?} {:?} {meta:?} {:?}", sub.geometry_id, sub.mesh.indices, sub.mesh.origin, sub.uvs).unwrap();
            }
        }
        Err(error) => writeln!(text, "{error}").unwrap(),
    }
    let mut dropped: Vec<_> = router.take_unsupported_items().into_iter().collect();
    dropped.sort();
    writeln!(text, "dropped {dropped:?} refused {}", decoder.refused_records()).unwrap();
    text
}

/// The products of `content` over one shared cache, each compared with the same
/// product over a cache of its own. Returns which of `records` the last read.
fn assert_same(content: &str, records: &[u32]) -> Vec<u32> {
    assert_same_textured(content, &Textures::default(), records)
}

fn assert_same_textured(content: &str, textures: &Textures, records: &[u32]) -> Vec<u32> {
    let shared = GeometryRouter::new_dedup_cache();
    let mut read = Vec::new();
    for n in PRODUCTS {
        let mut warm = decoder(content);
        let with_facts = outcome(&router(&shared), &mut warm, textures, n);
        let alone = outcome(&router(&GeometryRouter::new_dedup_cache()), &mut decoder(content), textures, n);
        assert_eq!(with_facts, alone, "product {n}");
        read = records.iter().copied().filter(|&id| warm.get_cached(id).is_some()).collect();
    }
    read
}

#[test]
fn a_known_source_draws_the_same_without_being_read_again() {
    let content = model(&face_set(20), "#6,#20");
    // Neither the map (#8), its representation (#7), its origin (#3), the block
    // (#20) nor the long face set (#6). The product's own item is read.
    assert_eq!(assert_same(&content, &[8, 7, 3, 20, 6, 142]), [142]);
    let drawn = outcome(&router(&GeometryRouter::new_dedup_cache()), &mut decoder(&content), &Textures::default(), 0);
    assert!(drawn.starts_with("6 [") && drawn.contains("\n20 ["), "both items are drawn: {drawn}");
    assert!(drawn.ends_with("dropped [] refused 0\n"), "{drawn}");
}

#[test]
fn an_unread_textured_leaf_is_read_for_its_corners() {
    let content = model(&face_set(20), "#6");
    let url = "a.png".into();
    let map = ResolvedTextureMap {
        texture_id: 1,
        texture: TextureSource::Image(ImageTextureRef { url, repeat_s: true, repeat_t: true }),
        tex_coords: vec![[0., 0.], [1., 0.], [0., 1.], [1., 1.]],
        tex_coord_index: None,
    };
    let textures = Textures::from_iter([(6, map)]);
    assert_eq!(assert_same_textured(&content, &textures, &[7, 6]), [6]);
    let drawn = outcome(&router(&GeometryRouter::new_dedup_cache()), &mut decoder(&content), &textures, 0);
    assert!(drawn.contains("Some(["), "the texture coordinates are drawn: {drawn}");
}

#[test]
fn an_unread_leaf_is_read_when_no_cache_holds_its_mesh() {
    let content = model(&face_set(20), "#6");
    let shared = GeometryRouter::new_dedup_cache();
    for n in PRODUCTS {
        let _ = outcome(&router(&shared), &mut decoder(&content), &Textures::default(), n);
    }
    // Another scale misses the leaf cache. The facts hold no scale and stay.
    let mut scaled = GeometryRouter::with_scale(0.001);
    scaled.enable_content_dedup_shared(Arc::clone(&shared));
    let mut warm = decoder(&content);
    let mesh = outcome(&scaled, &mut warm, &Textures::default(), 4);
    assert!(warm.get_cached(6).is_some() && warm.get_cached(7).is_none(), "only the leaf is read");
    let mut cold = GeometryRouter::with_scale(0.001);
    cold.enable_content_dedup_shared(GeometryRouter::new_dedup_cache());
    assert_eq!(mesh, outcome(&cold, &mut decoder(&content), &Textures::default(), 4));
}

#[test]
fn a_nested_source_keeps_every_level() {
    let content = model(
        &format!("{}#30=IFCSHAPEREPRESENTATION($,'Body','Tessellation',(#6));#31=IFCREPRESENTATIONMAP(#3,#30);\
            #32=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#2,1.,$);#33=IFCMAPPEDITEM(#31,#32);", face_set(20)),
        "#33,#20",
    );
    assert_eq!(assert_same(&content, &[8, 7, 31, 30, 6]), []);
}

#[test]
fn a_broken_source_is_refused_by_every_occurrence() {
    // A leaf that does not resolve, one that is not finite, an origin that is
    // no placement and one whose point is not finite.
    let whole = model(&face_set(20), "#6");
    for content in [
        model("", "#6"),
        model("#6=IFCBLOCK(#4,1.E999,1.,1.);", "#20,#6"),
        whole.replace("#8=IFCREPRESENTATIONMAP(#3,", "#8=IFCREPRESENTATIONMAP(#1,"),
        whole.replace("#2=IFCCARTESIANPOINT((1.,", "#2=IFCCARTESIANPOINT((1.E999,"),
    ] {
        assert_same(&content, &[]);
    }
}

#[test]
fn a_known_source_pays_the_same_walk_allowance() {
    // Nine times the same member: the first read costs 8, the second one 9.
    let refs = vec!["#20"; 9].join(",");
    let content = format!(
        "{}#90=IFCSHAPEREPRESENTATION($,'Body','MappedRepresentation',(#103,#113));\
         #91=IFCPRODUCTDEFINITIONSHAPE($,$,(#90));#92=IFCFLOWSEGMENT('two',$,$,$,$,$,#91,$);",
        model(&face_set(1), &refs)
    );
    let shared = GeometryRouter::new_dedup_cache();
    for (allowance, admitted) in [(17, 2), (17, 2), (17, 2), (16, 1), (8, 1), (7, 0), (0, 0)] {
        let admit = |cache: &ItemDedupCache| {
            let mut decoder = decoder(&content);
            let product = decoder.decode_by_id(92).unwrap();
            let plan = crate::representation::product_budget::admit_product(
                &product, &mut decoder, allowance, &router(cache));
            let roots: usize = plan.representations.iter().map(|(_, items)| items.len()).sum();
            (roots, plan.refusal.map(|refusal| format!("#{} {:?}", refusal.0.id, refusal.1)))
        };
        let known = admit(&shared);
        assert_eq!(known, admit(&GeometryRouter::new_dedup_cache()), "{allowance}");
        assert_eq!(known.0, admitted, "{allowance}");
    }
}

#[test]
fn a_lenient_or_sparse_decoder_reads_the_source_itself() {
    let content = model(&face_set(20), "#6");
    let shared = GeometryRouter::new_dedup_cache();
    for n in PRODUCTS {
        let _ = outcome(&router(&shared), &mut decoder(&content), &Textures::default(), n);
    }
    let mut lenient = EntityDecoder::new(content.as_str());
    let source = ifc_lite_core::SparseSource::new(content.as_bytes().to_vec());
    let arena = source.bytes();
    let mut sparse = EntityDecoder::with_sparse_index(arena.as_slice(), source.index()).with_strict_reals();
    for decoder in [&mut lenient, &mut sparse] {
        decoder.seed_unit_scales(1., 1.);
        let _ = outcome(&router(&shared), decoder, &Textures::default(), 3);
        assert!(decoder.get_cached(7).is_some());
    }
}

#[test]
fn only_a_repeated_source_of_bounded_size_is_kept() {
    let store = SourceFactsStore::default();
    let entity = DecodedEntity::new;
    let map = entity(8, IfcType::IfcRepresentationMap, vec![AttributeValue::Null]);
    let rep = entity(7, IfcType::IfcShapeRepresentation, vec![AttributeValue::Null]);
    let list = |rows: usize| AttributeValue::List(vec![AttributeValue::List(vec![AttributeValue::Integer(1); 3]); rows]);
    // One list, `rows` rows and three values in each: 4 * rows + 1 values.
    let short = entity(5, IfcType::IfcTriangulatedFaceSet, vec![list(15)]);
    let long = entity(6, IfcType::IfcTriangulatedFaceSet, vec![list(16)]);
    let nested = entity(9, IfcType::IfcMappedItem, vec![list(16)]);
    let items = [short, long, nested];

    store.read(&store.known(8), &map, &rep, &items);
    assert!(store.facts(8).is_none(), "one occurrence keeps nothing");
    store.read(&store.known(8), &map, &rep, &items);
    let facts = store.facts(8).expect("the second occurrence keeps the source");
    assert_eq!(facts.items().iter().map(is_unread).collect::<Vec<_>>(), [false, true, false]);
    assert_eq!(facts.walked_items().len(), 3);

    let many = vec![items[0].clone(); MAX_ITEMS + 1];
    let other = entity(18, IfcType::IfcRepresentationMap, Vec::new());
    for _ in 0..3 {
        store.read(&store.known(18), &other, &rep, &many);
    }
    assert!(store.facts(18).is_none(), "a very long list is read each time");
}
