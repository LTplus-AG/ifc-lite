// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The cut cache's key, grouping, rigid check and move.

use super::key::{coarse_key, host_roots, same_structure, Scratch};
use super::map::{is_rigid, move_mesh, pair_ids, record_refs, RigidMap, RIGID_TOLERANCE};
use super::CutCache;
use crate::Mesh;
use ifc_lite_core::EntityDecoder;
use nalgebra::{Matrix4, Rotation3, Translation3, Vector3};

/// A plate with a hole, numbered from `base`: the plate's own placement
/// (`base+4`) at `location`, the hole's placement relative to it at `hole`.
/// `rel_to` overrides what the hole's placement is relative to; `depth` is
/// the plate's extrusion depth.
fn plate(base: u32, location: &str, hole: &str, rel_to: Option<u32>, depth: &str) -> String {
    let n = |offset: u32| base + offset;
    let rel_to = rel_to.unwrap_or(n(4));
    format!(
        "#{}=IFCCARTESIANPOINT({location});
#{}=IFCAXIS2PLACEMENT3D(#{},$,$);
#{}=IFCLOCALPLACEMENT(#9,#{});
#{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,2.,0.3);
#{}=IFCEXTRUDEDAREASOLID(#{},$,#3,{depth});
#{}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#{}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));
#{}=IFCPLATE('g{base}',$,'Plate',$,$,#{},#{},$,$);
#{}=IFCCARTESIANPOINT({hole});
#{}=IFCAXIS2PLACEMENT3D(#{},$,$);
#{}=IFCLOCALPLACEMENT(#{rel_to},#{});
#{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.2,0.1);
#{}=IFCEXTRUDEDAREASOLID(#{},$,#3,1.2);
#{}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#{}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));
#{}=IFCOPENINGELEMENT('o{base}',$,'Hole',$,$,#{},#{},$,.OPENING.);
",
        n(0), n(3), n(0), n(4), n(3), n(5), n(6), n(5), n(8), n(6), n(9), n(8), n(10), n(4), n(9),
        n(11), n(12), n(11), n(13), n(12), n(14), n(15), n(14), n(16), n(15), n(17), n(16), n(18), n(13), n(17),
    )
}

const PREAMBLE: &str = "#1=IFCCARTESIANPOINT((0.,0.,0.));
#3=IFCDIRECTION((0.,0.,1.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#9=IFCLOCALPLACEMENT($,#4);
";

/// Whether two hosts would share a cut: the same coarse and finer keys and
/// the same structure. `None` when either host cannot share its cut.
fn equal(decoder: &mut EntityDecoder, a: (u32, &[u32]), b: (u32, &[u32])) -> Option<bool> {
    let scratch = &mut Scratch::default();
    if coarse_key(decoder, a.0, a.1)? != coarse_key(decoder, b.0, b.1)? {
        return Some(false);
    }
    let (key_a, roots_a) = host_roots(decoder, a.0, a.1)?;
    let (key_b, roots_b) = host_roots(decoder, b.0, b.1)?;
    Some(key_a == key_b && same_structure(decoder, &roots_a, &roots_b, scratch))
}

/// [`equal`] for plates numbered from each base (host id `base+10`, opening
/// id `base+18`), all in one file.
fn plates_equal(plates: &[String], a: u32, b: u32) -> Option<bool> {
    let content = format!("{PREAMBLE}{}", plates.concat());
    let mut decoder = EntityDecoder::new(content.as_bytes());
    equal(&mut decoder, (a + 10, &[a + 18]), (b + 10, &[b + 18]))
}

/// Whether the plate numbered from `base` can share its cut at all.
fn keyed(plate: String, base: u32) -> bool {
    let content = format!("{PREAMBLE}{plate}");
    host_roots(&mut EntityDecoder::new(content.as_bytes()), base + 10, &[base + 18]).is_some()
}

#[test]
fn copies_share_a_key_wherever_they_are_placed() {
    let plates = [
        plate(100, "(0.,0.,0.)", "(0.5,0.,-0.5)", None, "0.2"),
        plate(200, "(10.,5.,0.)", "(0.5,0.,-0.5)", None, "0.2"),
    ];
    assert_eq!(plates_equal(&plates, 100, 200), Some(true), "renumbered, moved copies are equal");
}

#[test]
fn a_moved_cutter_or_another_body_changes_the_key() {
    let plates = [
        plate(100, "(0.,0.,0.)", "(0.5,0.,-0.5)", None, "0.2"),
        plate(200, "(0.,0.,0.)", "(0.6,0.,-0.5)", None, "0.2"),
        plate(300, "(0.,0.,0.)", "(0.5,0.,-0.5)", None, "0.25"),
    ];
    assert_eq!(plates_equal(&plates, 100, 200), Some(false), "a cutter moved within the host");
    assert_eq!(plates_equal(&plates, 100, 300), Some(false), "a different host body");
}

#[test]
fn an_opening_not_placed_relative_to_its_host_has_no_key() {
    // The hole's placement is relative to the world, not to the plate.
    assert!(!keyed(plate(100, "(0.,0.,0.)", "(0.5,0.,-0.5)", Some(9), "0.2"), 100));
}

#[test]
fn the_order_the_openings_are_cut_in_is_part_of_the_key() {
    // Holes A and B; the even plates' holes are placed relative to the plate
    // before them, so hosts 110, 310 and 510 each have two openings.
    let (a, b) = ("(0.5,0.,-0.5)", "(-0.4,0.,-0.5)");
    let plates = [
        plate(100, "(0.,0.,0.)", a, None, "0.2"),
        plate(200, "(0.,0.,0.)", b, Some(104), "0.2"),
        plate(300, "(5.,0.,0.)", b, None, "0.2"),
        plate(400, "(0.,0.,0.)", a, Some(304), "0.2"),
        plate(500, "(9.,0.,0.)", a, None, "0.2"),
        plate(600, "(0.,0.,0.)", b, Some(504), "0.2"),
    ];
    let content = format!("{PREAMBLE}{}", plates.concat());
    let mut decoder = EntityDecoder::new(content.as_bytes());
    let ab: (u32, &[u32]) = (110, &[118, 218]);
    assert_eq!(equal(&mut decoder, ab, (510, &[518, 618])), Some(true), "the same openings in the same order");
    assert_eq!(equal(&mut decoder, ab, (310, &[318, 418])), Some(false), "the same openings cut in the other order");
}

/// Two hosts whose coarse keys match but whose bodies differ only deep in
/// their shapes are told apart by the structural comparison.
#[test]
fn a_difference_deep_in_the_body_separates_hosts() {
    let plates = [
        plate(100, "(0.,0.,0.)", "(0.5,0.,-0.5)", None, "0.2"),
        plate(200, "(0.,0.,0.)", "(0.5,0.,-0.5)", None, "0.2").replace("(.AREA.,$,$,2.,0.3)", "(.AREA.,$,$,2.,0.31)"),
    ];
    assert_eq!(plates_equal(&plates, 100, 200), Some(false));
}

/// A `#` that starts no reference (in a name, or bare) neither panics nor
/// stops copies from matching; a differing name still tells hosts apart.
#[test]
fn a_hash_sign_in_a_string_is_text() {
    let named = |base: u32, name: &str| {
        plate(base, "(0.,0.,0.)", "(0.5,0.,-0.5)", None, "0.2").replace("(.AREA.,$,$,2.,0.3)", &format!("(.AREA.,'{name}',$,2.,0.3)"))
    };
    let plates = [named(100, "HEA #A"), named(200, "HEA #A"), named(300, "HEA #12")];
    assert_eq!(plates_equal(&plates, 100, 200), Some(true));
    assert_eq!(plates_equal(&plates, 100, 300), Some(false));
}

/// Two identical plates are no group: a pair is cut twice ([`super::key`]'s
/// `MIN_GROUP`), a third copy makes one.
#[test]
fn a_pair_of_copies_is_not_grouped() {
    use rustc_hash::FxHashMap;
    let plates = [100, 200, 300].map(|base| plate(base, &format!("({}.,0.,0.)", base / 10), "(0.5,0.,-0.5)", None, "0.2"));
    let content = format!("{PREAMBLE}{}", plates.concat());
    let build = |hosts: &[u32]| {
        let void_index: FxHashMap<u32, Vec<u32>> = hosts.iter().map(|&h| (h, vec![h + 8])).collect();
        CutCache::build(&void_index, || EntityDecoder::new(content.as_bytes()), |_| false)
    };
    assert!(build(&[110, 210]).is_none(), "a pair is cut separately");
    // A pair beside a look-alike (same coarse key, a deeper body): the three
    // are compared, and the pair they leave still does not group.
    let odd = plate(400, "(40.,0.,0.)", "(0.5,0.,-0.5)", None, "0.25");
    let content_odd = format!("{content}{odd}");
    let void_index: FxHashMap<u32, Vec<u32>> = [(110, vec![118]), (210, vec![218]), (410, vec![418])].into_iter().collect();
    assert!(CutCache::build(&void_index, || EntityDecoder::new(content_odd.as_bytes()), |_| false).is_none(),
        "a pair beside a different host is cut separately");
    assert_eq!(build(&[110, 210, 310]).map(|cache| cache.group_count()), Some(1), "three copies share a cut");
}

#[test]
fn groups_take_their_lowest_id_as_representative() {
    let cache = CutCache::from_groups(vec![vec![20, 21], vec![3, 8, 12]]);
    assert_eq!(cache.group_count(), 2);
    assert_eq!([3, 8, 12].map(|id| cache.representative(id)), [Some(3); 3]);
    assert_eq!(cache.representative(21), Some(20));
    assert_eq!(cache.representative(5), None);
}

fn rotation(axis: Vector3<f64>, angle: f64) -> Matrix4<f64> {
    Rotation3::from_axis_angle(&nalgebra::Unit::new_normalize(axis), angle).to_homogeneous()
}

#[test]
fn rigid_motions_pass_and_mirrors_and_scales_do_not() {
    let motion = Translation3::new(12.0, -3.5, 40.0).to_homogeneous() * rotation(Vector3::new(1.0, 2.0, 3.0), 0.7);
    assert!(is_rigid(&motion));
    assert!(is_rigid(&Matrix4::identity()));
    let mirror = Matrix4::new_nonuniform_scaling(&Vector3::new(-1.0, 1.0, 1.0));
    assert!(!is_rigid(&(motion * mirror)), "a mirror has det < 0");
    assert!(!is_rigid(&(motion * Matrix4::new_scaling(1.001))), "a scale");
    let mut shear = Matrix4::identity();
    shear[(0, 1)] = 10.0 * RIGID_TOLERANCE;
    assert!(!is_rigid(&shear), "a shear above the tolerance");
    shear[(0, 1)] = 0.1 * RIGID_TOLERANCE;
    assert!(is_rigid(&shear), "rounding below the tolerance");
    let mut projective = Matrix4::identity();
    projective[(3, 0)] = 0.5;
    assert!(!is_rigid(&projective));
}

#[test]
fn a_mirrored_copy_is_not_moved() {
    let rep = Translation3::new(1.0, 2.0, 3.0).to_homogeneous();
    let mirrored = rep * Matrix4::new_nonuniform_scaling(&Vector3::new(1.0, -1.0, 1.0));
    assert!(RigidMap::between(&rep, &mirrored, (0.0, 0.0, 0.0), false).is_none());
    assert!(RigidMap::between(&rep, &(rep * Matrix4::new_scaling(2.0)), (0.0, 0.0, 0.0), false).is_none());
}

fn triangle(origin: [f64; 3], points: [[f32; 3]; 3]) -> Mesh {
    Mesh {
        positions: points.concat(),
        normals: [[0.0, 0.0, 1.0f32]; 3].concat(),
        indices: vec![0, 1, 2],
        origin,
        ..Mesh::default()
    }
}

fn world(mesh: &Mesh) -> Vec<Vector3<f64>> {
    mesh.positions
        .chunks_exact(3)
        .map(|p| Vector3::new(mesh.origin[0] + p[0] as f64, mesh.origin[1] + p[1] as f64, mesh.origin[2] + p[2] as f64))
        .collect()
}

/// The move reproduces `P_E·P_R⁻¹` in the RTC frame, for absolute and
/// origin-relative meshes, and turns normals by the rotation.
#[test]
fn the_move_matches_placing_the_copy_directly() {
    let rtc = (100.0, -50.0, 2.0);
    let rep = Translation3::new(103.0, -48.0, 5.0).to_homogeneous() * rotation(Vector3::z(), 0.3);
    let element = Translation3::new(90.0, -40.0, 7.0).to_homogeneous() * rotation(Vector3::new(0.2, 1.0, 0.4), 1.9);
    let map = RigidMap::between(&rep, &element, rtc, false).expect("rigid");
    let object = [Vector3::new(0.0, 0.0, 0.0), Vector3::new(1.5, 0.0, 0.0), Vector3::new(0.0, 0.25, 0.0)];
    let rtc_v = Vector3::new(rtc.0, rtc.1, rtc.2);
    let output = |placement: &Matrix4<f64>, x: &Vector3<f64>| placement.transform_point(&(*x).into()).coords - rtc_v;
    let rep_out: Vec<Vector3<f64>> = object.iter().map(|x| output(&rep, x)).collect();
    let expected: Vec<Vector3<f64>> = object.iter().map(|x| output(&element, x)).collect();
    for origin in [[0.0; 3], [3.0, 2.0, 3.0]] {
        let o = Vector3::new(origin[0], origin[1], origin[2]);
        let points = [0, 1, 2].map(|i| {
            let p = rep_out[i] - o;
            [p.x as f32, p.y as f32, p.z as f32]
        });
        let moved = move_mesh(&triangle(origin, points), &map).expect("moved");
        for (got, want) in world(&moved).iter().zip(&expected) {
            assert!((got - want).norm() < 1e-5, "origin {origin:?}: {got:?} vs {want:?}");
        }
        let normal = Vector3::new(moved.normals[0] as f64, moved.normals[1] as f64, moved.normals[2] as f64);
        let want = element.fixed_view::<3, 3>(0, 0) * rep.fixed_view::<3, 3>(0, 0).transpose() * Vector3::z();
        assert!((normal - want).norm() < 1e-6);
        if origin != [0.0; 3] {
            assert!(moved.origin.iter().all(|v| (v * 65536.0).fract() == 0.0), "origin on the snap grid");
        }
    }
}

#[test]
fn the_move_keeps_the_copys_own_placement_exactly() {
    let rep = Translation3::new(1.0, 2.0, 3.0).to_homogeneous();
    let element = Translation3::new(-4.0, 8.0, 1.0).to_homogeneous() * rotation(Vector3::z(), 1.0);
    let map = RigidMap::between(&rep, &element, (0.0, 0.0, 0.0), false).expect("rigid");
    let mut mesh = triangle([0.0; 3], [[1.0, 2.0, 3.0], [2.0, 2.0, 3.0], [1.0, 3.0, 3.0]]);
    mesh.local_to_world = Some(crate::math::mat4::from_na(&rep));
    let moved = move_mesh(&mesh, &map).expect("moved");
    assert_eq!(moved.local_to_world, Some(crate::math::mat4::from_na(&element)));
}

#[test]
fn record_refs_skip_the_own_id_and_strings() {
    assert_eq!(record_refs(b"#12=IFCSHAPEREPRESENTATION(#5,'Body #9','x',(#7,#8));"), vec![5, 7, 8]);
}

#[test]
fn item_ids_pair_through_equal_structure() {
    let plates = [
        plate(100, "(0.,0.,0.)", "(0.5,0.,-0.5)", None, "0.2"),
        plate(200, "(10.,5.,0.)", "(0.5,0.,-0.5)", None, "0.2"),
    ];
    let content = format!("{PREAMBLE}{}", plates.concat());
    let mut decoder = EntityDecoder::new(content.as_bytes());
    // Shape #109 holds representation #108 holding item #106.
    let pairs = pair_ids(&mut decoder, 109, 209, &[106]).expect("paired");
    assert_eq!(pairs.get(&106), Some(&206));
    assert!(pair_ids(&mut decoder, 109, 209, &[999]).is_none(), "an id outside the shape");
}

/// A plate numbered from `base` whose body is mapped item `base+20` over a
/// map (`base+19`) holding extrusion `base+6`, with the hole of [`plate`].
fn mapped_plate(base: u32, location: &str) -> String {
    let n = |offset: u32| base + offset;
    plate(base, location, "(0.5,0.,-0.5)", None, "0.2")
        .replace(
            &format!("#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\n#{}=IFCPLATE", n(9), n(8), n(10)),
            &format!(
                "#{}=IFCREPRESENTATIONMAP(#4,#{});
#{}=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);
#{}=IFCMAPPEDITEM(#{},#{});
#{}=IFCSHAPEREPRESENTATION(#5,'Body','MappedRepresentation',(#{}));
#{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\n#{}=IFCPLATE",
                n(19), n(8), n(21), n(20), n(19), n(21), n(22), n(20), n(9), n(22), n(10)
            ),
        )
}

/// #10698 through the cache: a copy served from the representative's cut
/// names its own mapped item in its occurrence chain and its own extrusion as
/// its item id, as its fresh cut does.
#[test]
fn a_served_copy_names_its_own_mapped_items() {
    use crate::styled_parts::StyledParts;
    use crate::GeometryRouter;
    use rustc_hash::FxHashMap;

    let content = format!("{PREAMBLE}{}{}{}", mapped_plate(100, "(0.,0.,0.)"), mapped_plate(200, "(10.,5.,0.)"),
        mapped_plate(300, "(20.,5.,0.)"));
    assert!(content.contains("#120=IFCMAPPEDITEM(#119,#121)") && content.contains("#209=IFCPRODUCTDEFINITIONSHAPE($,$,(#222))"));
    let void_index: FxHashMap<u32, Vec<u32>> =
        [(110, vec![118]), (210, vec![218]), (310, vec![318])].into_iter().collect();
    let mut decoder = EntityDecoder::new(content.as_bytes());
    let chains = |parts: &StyledParts| -> Vec<(u32, Vec<u32>)> {
        parts.parts.iter().map(|part| (part.sub.geometry_id, part.occurrences.clone())).collect()
    };
    let fresh = |id: u32, decoder: &mut EntityDecoder| {
        let host = decoder.decode_by_id(id).unwrap();
        GeometryRouter::new().styled_submeshes_and_voids_uncached(&host, decoder, &void_index).unwrap()
    };
    assert_eq!(chains(&fresh(110, &mut decoder)), [(106, vec![120])], "the fixture is a cut mapped body");
    assert_eq!(chains(&fresh(210, &mut decoder)), [(206, vec![220])]);

    let cache = CutCache::build(&void_index, || EntityDecoder::new(content.as_bytes()), |_| false)
        .expect("the three plates are one group");
    assert_eq!(cache.representative(210), Some(110));
    let mut router = GeometryRouter::new();
    router.enable_cut_cache(cache);
    let rep = decoder.decode_by_id(110).unwrap();
    let rep_cut = router.cached_cut::<StyledParts>(&rep, &mut decoder, &void_index).expect("cut once").unwrap();
    assert_eq!(chains(&rep_cut), [(106, vec![120])]);
    let copy = decoder.decode_by_id(210).unwrap();
    let served = router.cached_cut::<StyledParts>(&copy, &mut decoder, &void_index).expect("served, not declined").unwrap();
    assert_eq!(chains(&served), [(206, vec![220])]);
}

/// Under a local-frame router, a representative stored absolute (its snapped
/// AABB centre fell on the RTC origin) is not moved as absolute f32: the
/// copy, 100 km away, gets its own snapped AABB-centre origin and keeps a
/// 2 mm section.
#[test]
fn an_absolute_representative_is_reframed_under_the_local_frame() {
    let rep = Matrix4::identity();
    let element = Translation3::new(100_000.0, 0.0, 0.0).to_homogeneous();
    let points = [[-0.001, 0.0, 0.0], [0.001, 0.0, 0.0], [0.0, 0.5, 0.0]];
    let absolute = triangle([0.0; 3], points);
    let framed = RigidMap::between(&rep, &element, (0.0, 0.0, 0.0), true).expect("rigid");
    let moved = move_mesh(&absolute, &framed).expect("moved");
    assert!((moved.origin[0] - 100_000.0).abs() < 1e-3, "framed at the copy: {:?}", moved.origin);
    let w = world(&moved);
    assert!(((w[1].x - w[0].x) - 0.002).abs() < 1e-7, "the 2 mm section survives: {:?}", w);
    // Without the local frame the router frames a mesh 1 km out, and stores a
    // nearer one absolute; so does the move.
    let plain = RigidMap::between(&rep, &element, (0.0, 0.0, 0.0), false).expect("rigid");
    assert_eq!(move_mesh(&absolute, &plain).expect("moved").origin, moved.origin);
    let near = Translation3::new(900.0, 0.0, 0.0).to_homogeneous();
    let near = RigidMap::between(&rep, &near, (0.0, 0.0, 0.0), false).expect("rigid");
    assert_eq!(move_mesh(&absolute, &near).expect("moved").origin, [0.0; 3]);
    // An empty placeholder stays absolute and is still moved.
    assert_eq!(move_mesh(&Mesh::default(), &framed).expect("moved").origin, [0.0; 3]);
}

#[test]
fn record_refs_skip_comments() {
    assert_eq!(record_refs(b"#12=IFCSHAPEREPRESENTATION(#5,/* was #99 */'Body',(#7));"), vec![5, 7]);
}

/// A `#` without digits names no entity. It was read as #0, which no file
/// holds, so equal copies did not pair.
#[test]
fn a_bare_hash_is_no_reference() {
    assert_eq!(record_refs(b"#12=IFCSHAPEREPRESENTATION(#5,#,(#7,#));"), vec![5, 7]);

    let shape = |base: u32| {
        plate(base, "(0.,0.,0.)", "(0.5,0.,-0.5)", None, "0.2").replace(
            &format!("#{}=IFCPRODUCTDEFINITIONSHAPE($,", base + 9),
            &format!("#{}=IFCPRODUCTDEFINITIONSHAPE(#,", base + 9),
        )
    };
    let content = format!("{PREAMBLE}{}{}", shape(100), shape(200));
    assert_eq!(content.matches("IFCPRODUCTDEFINITIONSHAPE(#,").count(), 2);
    let mut decoder = EntityDecoder::new(content.as_bytes());
    let pairs = pair_ids(&mut decoder, 109, 209, &[106]).expect("paired");
    assert_eq!(pairs.get(&106), Some(&206));
}

/// A structural member's body reads the member's own `Thickness`, outside
/// the key: no key, so no group.
#[test]
fn a_structural_member_has_no_key() {
    let member = plate(100, "(0.,0.,0.)", "(0.5,0.,-0.5)", None, "0.2")
        .replace("IFCPLATE('g100',$,'Plate',$,$,#104,#109,$,$)", "IFCSTRUCTURALSURFACEMEMBER('g100',$,'M',$,$,#104,#109,.SHELL.,0.1)");
    assert!(member.contains("IFCSTRUCTURALSURFACEMEMBER"));
    assert!(!keyed(member, 100));
}

/// One host whose body places the same leaf through two occurrences: the
/// copy's two equal-structure leaves could be styled apart, and one pairing
/// cannot tell them apart, so the move is refused.
#[test]
fn an_item_reached_through_two_occurrences_is_not_moved() {
    use super::map::move_styled_parts;
    use crate::mesh::SubMesh;
    use crate::styled_parts::{StyledPart, StyledParts};
    use rustc_hash::FxHashMap;
    let part = |id: u32, chain: Vec<u32>| StyledPart {
        sub: SubMesh::new(id, triangle([0.0; 3], [[0.0; 3], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]])),
        occurrences: chain,
    };
    let map = RigidMap::between(&Matrix4::identity(), &Matrix4::identity(), (0.0, 0.0, 0.0), false).unwrap();
    let ids: FxHashMap<u32, u32> = [(10, 110), (13, 113), (15, 115), (22, 122)].into_iter().collect();
    let shared = StyledParts { parts: vec![part(10, vec![13]), part(10, vec![15])], ids_are_materials: false };
    assert!(move_styled_parts(&shared, &map, &ids).is_none());
    // One leaf under one nested chain, reached once each level, moves.
    let nested = StyledParts { parts: vec![part(10, vec![13, 22]), part(15, vec![22])], ids_are_materials: false };
    let moved = move_styled_parts(&nested, &map, &ids).expect("moved");
    assert_eq!(moved.parts[0].occurrences, [113, 122]);
}

/// Three copies of one plate (hosts 110, 210, 310) and their void index:
/// the smallest group the cache shares.
fn three_plates() -> (String, rustc_hash::FxHashMap<u32, Vec<u32>>) {
    let plates = [(100, "(0.,0.,0.)"), (200, "(10.,5.,0.)"), (300, "(20.,5.,0.)")]
        .map(|(base, location)| plate(base, location, "(0.5,0.,-0.5)", None, "0.2"));
    let void_index = [(110, vec![118]), (210, vec![218]), (310, vec![318])].into_iter().collect();
    (format!("{PREAMBLE}{}", plates.concat()), void_index)
}

/// A router whose RTC offset, quality or small-cut skip differs from the one that computed
/// the representative's cut does not reuse it.
#[test]
fn a_router_with_other_settings_does_not_reuse_the_cut() {
    use crate::{GeometryRouter, Mesh, TessellationQuality};

    let (content, void_index) = three_plates();
    let cache = CutCache::build(&void_index, || EntityDecoder::new(content.as_bytes()), |_| false).expect("one group");
    let mut decoder = EntityDecoder::new(content.as_bytes());
    let (rep, copy) = (decoder.decode_by_id(110).unwrap(), decoder.decode_by_id(210).unwrap());
    let router = |configure: &dyn Fn(&mut GeometryRouter)| {
        let mut router = GeometryRouter::new();
        configure(&mut router);
        router.enable_cut_cache(cache.clone());
        router
    };
    let computing = router(&|_| {});
    assert!(computing.cached_cut::<Vec<Mesh>>(&rep, &mut decoder, &void_index).is_some(), "the cut is computed");
    let moved = router(&|r| r.set_rtc_offset((100.0, 0.0, 0.0)));
    assert!(moved.cached_cut::<Vec<Mesh>>(&copy, &mut decoder, &void_index).is_none(), "another RTC offset");
    let finer = router(&|r| r.set_tessellation_quality(TessellationQuality::High));
    assert!(finer.cached_cut::<Vec<Mesh>>(&copy, &mut decoder, &void_index).is_none(), "another quality");
    let skipping = router(&|r| r.set_skip_small_cuts(true));
    assert!(skipping.cached_cut::<Vec<Mesh>>(&copy, &mut decoder, &void_index).is_none(), "small cuts skipped");
    let same = router(&|_| {});
    assert!(same.cached_cut::<Vec<Mesh>>(&copy, &mut decoder, &void_index).is_some(), "the same settings");
}

/// #12313: under an execution account (here a bounded one) the cache is
/// neither read nor filled: a shared cell's output is charged to no account,
/// so the uncached, charged path runs.
#[test]
fn bounded_execution_does_not_use_the_cut_cache() {
    use crate::resource::{ExecutionAccount, ExecutionPolicy, ResourceLimits};
    use crate::{GeometryRouter, Mesh};

    let (content, void_index) = three_plates();
    let cache = CutCache::build(&void_index, || EntityDecoder::new(content.as_bytes()), |_| false).expect("one group");
    let mut decoder = EntityDecoder::new(content.as_bytes());
    let (rep, copy) = (decoder.decode_by_id(110).unwrap(), decoder.decode_by_id(210).unwrap());
    let mut router = GeometryRouter::new();
    router.enable_cut_cache(cache.clone());
    let empty = || matches!(*cache.slot(110).unwrap().parts.state.lock().unwrap(), super::State::Empty);
    let account = ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits::default()));
    account.scope(|| {
        assert!(router.cached_cut::<Vec<Mesh>>(&rep, &mut decoder, &void_index).is_none(), "the representative");
    });
    assert!(empty(), "the bounded call left the cell empty");
    assert!(router.cached_cut::<Vec<Mesh>>(&copy, &mut decoder, &void_index).is_none(), "copy cannot publish");
    assert!(router.cached_cut::<Vec<Mesh>>(&rep, &mut decoder, &void_index).is_some(), "representative publishes");
    assert!(router.cached_cut::<Vec<Mesh>>(&copy, &mut decoder, &void_index).is_some(), "unbounded, cached");
    account.scope(|| {
        assert!(router.cached_cut::<Vec<Mesh>>(&copy, &mut decoder, &void_index).is_none(), "a copy");
    });
}

/// Three walls of 5.999988 m x 250 mm x 3 m with a window, 996 and 986 m apart. The first ends
/// 1 km out on the grid and 61 um before that on the planes of the file. The one on the grid
/// does not move, so neither may move: the copy came back on the grid, 34 um too long, where a
/// fresh one is at the file.
#[test]
fn a_wall_moves_only_if_it_also_may_on_the_grid() {
    use crate::{GeometryRouter, Mesh};

    let file = |site: f64| {
        let walls = [(100, 0.0), (200, -996.0), (300, -986.0)].map(|(base, x)| {
            plate(base, &format!("({x:?},0.,0.)"), "(0.,-0.5,1.5)", None, "3.")
                .replace("$,$,2.,0.3)", "$,$,5.999988,0.25)")
                .replace("$,$,0.2,0.1)", "$,$,1.,2.)")
                .replace(&format!("#{}=IFCAXIS2PLACEMENT3D(#{},$,$)", base + 12, base + 11),
                    &format!("#{}=IFCAXIS2PLACEMENT3D(#{},#6,#7)", base + 12, base + 11))
                .replace("$,#3,1.2)", "$,#3,1.)")
                .replace("IFCPLATE", "IFCWALL")
        });
        // The site, and the axes of a window that goes through the wall.
        format!(
            "{}#6=IFCDIRECTION((0.,1.,0.));#7=IFCDIRECTION((1.,0.,0.));#8=IFCCARTESIANPOINT(({site:?},0.,0.));\
             #10=IFCAXIS2PLACEMENT3D(#8,$,$);#11=IFCSITE('site',$,$,$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);\n{}",
            PREAMBLE.replace("#9=IFCLOCALPLACEMENT($,#4)", "#9=IFCLOCALPLACEMENT($,#10)"),
            walls.concat()
        )
    };
    let voids: rustc_hash::FxHashMap<u32, Vec<u32>> = [(110, vec![118]), (210, vec![218]), (310, vec![318])].into_iter().collect();
    for (site, moves) in [(996.999_972, false), (1_100.0, false), (990.0, true)] {
        let content = file(site);
        let mut decoder = EntityDecoder::new(content.as_bytes());
        let cache = CutCache::build(&voids, || EntityDecoder::new(content.as_bytes()), |_| false).expect("one group");
        let mut router = GeometryRouter::new();
        router.enable_cut_cache(cache);
        let (rep, copy) = (decoder.decode_by_id(110).unwrap(), decoder.decode_by_id(210).unwrap());
        router.cached_cut::<Vec<Mesh>>(&rep, &mut decoder, &voids).expect("cut once").unwrap();
        let served = router.cached_cut::<Vec<Mesh>>(&copy, &mut decoder, &voids);
        assert_eq!(served.is_some(), moves, "site at {site}: whether the cut moves");
        if moves {
            continue; // as exact as the first wall was stored, to 61 um
        }
        // Cut afresh, the right end of the copy is where the file has it, 6 um from the grid.
        let parts = router.process_element_with_voids_parts(&copy, &mut decoder, &voids).unwrap();
        let end = parts[0].positions.iter().step_by(3).fold(f32::MIN, |most, &x| most.max(x));
        let (end, wanted) = (parts[0].origin[0] + f64::from(end), site - 996.0 + 2.999_994);
        assert!((end - wanted).abs() < 4.0e-6, "site at {site}: the wall ends at {end}, not {wanted}");
    }
}

/// Three walls of 250 mm x 3 m, whose recess ends some um past their middle. The first leaves the
/// grid. The second gets the cut on the grid, moved as it is, and not one of its own: 4 m long, the
/// cut of the first would be 294 cm³ off there and the one on the grid is 72. 1,800 m long it
/// would be 2 cm³ worse, which is less than the sums of so long a wall tell apart.
#[test]
fn a_copy_that_would_be_worse_gets_the_moved_cut_on_the_grid() {
    use crate::{GeometryRouter, Mesh};

    for (length, depth, [y0, y1], file, moved) in [
        ("4.", "0.250006", [100.000_003, 511.875_016], 100.000_009, [511.875, 512.0]),
        ("1800.", "0.2500038145", [1.0, 100.000_002], 1.000_003_814_5, [100.0, 100.125]),
    ] {
        let walls = [(100, y0), (200, y1), (300, 200.0)].map(|(base, y)| {
            plate(base, &format!("(0.,{y:?},0.)"), "(0.,-0.25,1.5)", None, "3.")
                .replace("$,$,2.,0.3)", &format!("$,$,{length},0.25)"))
                .replace("$,$,0.2,0.1)", &format!("$,$,{length},3.)"))
                .replace(&format!("#{}=IFCAXIS2PLACEMENT3D(#{},$,$)", base + 12, base + 11),
                    &format!("#{}=IFCAXIS2PLACEMENT3D(#{},#6,#7)", base + 12, base + 11))
                .replace("$,#3,1.2)", &format!("$,#3,{depth})"))
                .replace("IFCPLATE", "IFCWALL")
        });
        let content = format!(
            "{}#6=IFCDIRECTION((0.,1.,0.));#7=IFCDIRECTION((1.,0.,0.));#8=IFCCARTESIANPOINT((1.,0.,0.));\
             #10=IFCAXIS2PLACEMENT3D(#8,$,$);#11=IFCSITE('site',$,$,$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);\n{}",
            PREAMBLE.replace("#9=IFCLOCALPLACEMENT($,#4)", "#9=IFCLOCALPLACEMENT($,#10)"),
            walls.concat()
        );
        let voids: rustc_hash::FxHashMap<u32, Vec<u32>> = [(110, vec![118]), (210, vec![218]), (310, vec![318])].into_iter().collect();
        let cache = CutCache::build(&voids, || EntityDecoder::new(content.as_bytes()), |_| false).expect("one group");
        let mut decoder = EntityDecoder::new(content.as_bytes());
        let mut router = GeometryRouter::new();
        router.enable_cut_cache(cache);
        let mut across = |id: u32| {
            let wall = decoder.decode_by_id(id).unwrap();
            let parts = router.cached_cut::<Vec<Mesh>>(&wall, &mut decoder, &voids).expect("cut once, then moved").unwrap();
            let y = parts[0].positions.chunks_exact(3).map(|p| parts[0].origin[1] + f64::from(p[1]));
            y.fold([f64::MAX, f64::MIN], |[low, high], y| [low.min(y), high.max(y)])
        };
        let first = across(110);
        assert!((first[0] - file).abs() < 1.5e-6, "{length}: the first leaves the grid: {first:?}");
        assert_eq!(across(210), moved, "{length}");
    }
}
