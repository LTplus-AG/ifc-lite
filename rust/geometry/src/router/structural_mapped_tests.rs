// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Structural members whose topology is reached through an `IfcMappedItem`
//! take the member rule too (#4206, #9668 follow-up to #12087): a curve
//! member's mapped edge is its tube, a surface member's mapped face its slab,
//! each placed by the mapping once.

use crate::GeometryRouter;
use ifc_lite_core::EntityDecoder;

/// One edge (0,0,0)→(4,0,0) in a map, placed by a MappingTarget turned 90°
/// about Z (so it runs along +Y), shared by two curve members with different
/// `Axis` and by a proxy. `#30` has Axis (1,0,1), `#31` Axis +Z, `#32` is the
/// proxy.
fn mapped_edges() -> String {
    "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCVERTEXPOINT(#1);\
     #3=IFCCARTESIANPOINT((4.,0.,0.));#4=IFCVERTEXPOINT(#3);#5=IFCEDGE(#2,#4);\
     #6=IFCTOPOLOGYREPRESENTATION($,'Reference','Edge',(#5));\
     #7=IFCAXIS2PLACEMENT3D(#1,$,$);#8=IFCREPRESENTATIONMAP(#7,#6);\
     #9=IFCDIRECTION((0.,1.,0.));#10=IFCDIRECTION((-1.,0.,0.));\
     #11=IFCCARTESIANTRANSFORMATIONOPERATOR3D(#9,#10,#1,$,$);\
     #12=IFCMAPPEDITEM(#8,#11);\
     #13=IFCSHAPEREPRESENTATION($,'Reference','MappedRepresentation',(#12));\
     #14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\
     #20=IFCDIRECTION((1.,0.,1.));#21=IFCDIRECTION((0.,0.,1.));\
     #30=IFCSTRUCTURALCURVEMEMBER('0000000000000000000000',$,'Tilted',$,$,$,#14,.RIGID_JOINED_MEMBER.,#20);\
     #31=IFCSTRUCTURALCURVEMEMBER('0000000000000000000001',$,'Upright',$,$,$,#14,.RIGID_JOINED_MEMBER.,#21);\
     #32=IFCBUILDINGELEMENTPROXY('0000000000000000000002',$,'Proxy',$,$,$,#14,$,$);"
        .to_string()
}

/// A 10×10 face at z = 0 in a map, lifted to z = 5 by its MappingTarget, on a
/// surface member 0.2 thick.
fn mapped_face() -> String {
    "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((10.,0.,0.));\
     #3=IFCCARTESIANPOINT((10.,10.,0.));#4=IFCCARTESIANPOINT((0.,10.,0.));\
     #5=IFCPOLYLOOP((#1,#2,#3,#4));#6=IFCFACEOUTERBOUND(#5,.T.);\
     #7=IFCAXIS2PLACEMENT3D(#1,$,$);#8=IFCPLANE(#7);#9=IFCFACESURFACE((#6),#8,.T.);\
     #10=IFCTOPOLOGYREPRESENTATION($,'Reference','Face',(#9));\
     #11=IFCREPRESENTATIONMAP(#7,#10);\
     #12=IFCCARTESIANPOINT((0.,0.,5.));\
     #13=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,$,$);\
     #14=IFCMAPPEDITEM(#11,#13);\
     #15=IFCSHAPEREPRESENTATION($,'Reference','MappedRepresentation',(#14));\
     #16=IFCPRODUCTDEFINITIONSHAPE($,$,(#15));\
     #17=IFCSTRUCTURALSURFACEMEMBER('0000000000000000000000',$,'Surface',$,$,$,#16,.SHELL.,0.2);"
        .to_string()
}

/// The distinct vertex normals of `mesh`, rounded to 1e-4.
fn normals(mesh: &crate::Mesh) -> std::collections::BTreeSet<[i64; 3]> {
    mesh.normals.chunks_exact(3).map(|n| [0, 1, 2].map(|axis| (n[axis] as f64 * 1e4).round() as i64)).collect()
}

fn merged(router: &GeometryRouter, source: &str, id: u32) -> crate::Mesh {
    let mut decoder = EntityDecoder::new(source);
    let entity = decoder.decode_by_id(id).unwrap();
    router.process_element(&entity, &mut decoder).unwrap()
}

fn styled(router: &GeometryRouter, source: &str, id: u32) -> crate::Mesh {
    let mut decoder = EntityDecoder::new(source);
    let entity = decoder.decode_by_id(id).unwrap();
    let mut mesh = crate::Mesh::new();
    for sub in router.process_element_with_submeshes(&entity, &mut decoder).unwrap().sub_meshes {
        mesh.merge(&sub.mesh);
    }
    mesh
}

/// The tube of the mapped edge: along +Y from 0 to 4, its +z side facing
/// `axis` (rounded), half-width 0.05 m around the line.
fn assert_tube_along_y(mesh: &crate::Mesh, axis: [i64; 3], what: &str) {
    assert!(!mesh.is_empty(), "{what}: the mapped edge must mesh as a tube");
    assert!(crate::mesh_check::directed_closed_exact(mesh), "{what}: tube must be closed");
    let (min, max) = mesh.bounds();
    assert!((min.y, max.y) == (0.0, 4.0), "{what}: mapping applied once: {min:?} {max:?}");
    assert!(min.x < 0.0 && max.x > 0.0 && max.x < 0.1, "{what}: tube centred on x = 0: {min:?} {max:?}");
    assert!(normals(mesh).contains(&axis), "{what}: a side faces the member Axis {axis:?}: {:?}", normals(mesh));
}

#[test]
fn mapped_curve_member_edge_is_a_tube_framed_by_its_object_space_axis() {
    // Axis (1,0,1) is in the member's object frame. The edge runs along X in
    // the map's frame, where that Axis unmapped would project to +Z; pulled
    // back through the 90° mapping it is (0,-1,1), which the mapping turns
    // back into (1,0,1).
    let r = (std::f64::consts::FRAC_1_SQRT_2 * 1e4).round() as i64;
    let source = mapped_edges();
    let router = GeometryRouter::new();
    assert_tube_along_y(&merged(&router, &source, 30), [r, 0, r], "merged");
    assert_tube_along_y(&styled(&router, &source, 30), [r, 0, r], "styled");
}

#[test]
fn members_sharing_one_map_keep_their_own_axis_through_the_mapped_caches() {
    // The mapped-source cache is keyed by the map alone: a member's tube
    // depends on the member, so it must neither read nor publish there.
    let r = (std::f64::consts::FRAC_1_SQRT_2 * 1e4).round() as i64;
    let source = mapped_edges();
    let mut router = GeometryRouter::new();
    router.enable_shared_mapped_item_cache(GeometryRouter::new_mapped_item_cache());
    router.enable_content_dedup_shared(GeometryRouter::new_dedup_cache());
    // The proxy meshes the map first, with the plain edge processor.
    let proxy = merged(&router, &source, 32);
    assert!(!normals(&proxy).contains(&[r, 0, r]), "the proxy takes no member rule");
    let tilted = merged(&router, &source, 30);
    let upright = merged(&router, &source, 31);
    assert_tube_along_y(&tilted, [r, 0, r], "tilted");
    assert_tube_along_y(&upright, [0, 0, 10_000], "upright");
    assert!(!normals(&upright).contains(&[r, 0, r]), "the upright member must not reuse the tilted tube");
    // And the proxy after them still gets its own mesh, not a member's.
    assert_eq!(normals(&merged(&router, &source, 32)), normals(&proxy));
}

#[test]
fn mapped_surface_member_face_is_a_slab_of_its_thickness_placed_once() {
    let source = mapped_face();
    let router = GeometryRouter::new();
    for (mesh, what) in [(merged(&router, &source, 17), "merged"), (styled(&router, &source, 17), "styled")] {
        assert!(!mesh.is_empty(), "{what}: the mapped face must mesh");
        assert!(crate::mesh_check::directed_closed_exact(&mesh), "{what}: slab must be closed");
        let (min, max) = mesh.bounds();
        assert_eq!((min.z, max.z), (4.9, 5.1), "{what}: slab of 0.2 lifted to z = 5 once");
        let volume = crate::mesh_check::signed_volume(&mesh);
        assert!((volume - 10.0 * 10.0 * 0.2).abs() < 1e-4, "{what}: volume {volume}");
    }
}

#[test]
fn scaled_mapping_scales_the_face_but_not_the_member_thickness() {
    // Thickness is the member's, in its own frame: a Scale 2 target doubles
    // the face but leaves the slab 0.2 thick.
    let source = mapped_face().replace("IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,$,$)", "IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,2.,$)");
    let mesh = merged(&GeometryRouter::new(), &source, 17);
    let (min, max) = mesh.bounds();
    assert_eq!((min.x, max.x, min.y, max.y), (0.0, 20.0, 0.0, 20.0), "the mapping scales the face");
    assert!(((max.z - min.z) - 0.2).abs() < 1e-6 && ((max.z + min.z) / 2.0 - 5.0).abs() < 1e-6, "{min:?} {max:?}");
}

/// [`mapped_face`] with its face at x = 5,000,000 inside the map, the map's
/// origin at 0 so the coordinates stay raw.
fn georeferenced_mapped_face() -> String {
    mapped_face().replace("#2=IFCCARTESIANPOINT((10.,0.,0.));", "#2=IFCCARTESIANPOINT((5000010.,0.,0.));")
        .replace("#1=IFCCARTESIANPOINT((0.,0.,0.));", "#1=IFCCARTESIANPOINT((5000000.,0.,0.));#18=IFCCARTESIANPOINT((0.,0.,0.));")
        .replace("#3=IFCCARTESIANPOINT((10.,10.,0.));#4=IFCCARTESIANPOINT((0.,10.,0.));",
            "#3=IFCCARTESIANPOINT((5000010.,10.,0.));#4=IFCCARTESIANPOINT((5000000.,10.,0.));")
        .replace("#11=IFCREPRESENTATIONMAP(#7,#10);", "#19=IFCAXIS2PLACEMENT3D(#18,$,$);#11=IFCREPRESENTATIONMAP(#19,#10);")
}

fn rtc_verdict(source: &str) -> Option<ifc_lite_core::RtcVerdict> {
    let content = format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{source}\nENDSEC;END-ISO-10303-21;");
    let mut decoder = EntityDecoder::with_index(&content, ifc_lite_core::build_entity_index(&content));
    let router = GeometryRouter::with_units(&content, &mut decoder);
    router.detect_rtc_offset_for_file(content.as_bytes(), &mut decoder)
}

#[test]
fn georeferenced_mapped_surface_member_votes_its_face_for_the_rtc_anchor() {
    // A mapped face far from the origin must anchor the model RTC as the
    // same face does when represented directly; otherwise its f32 mesh sits
    // millions of metres from the anchor. The face's first vertex, lifted to
    // z = 5 by the map.
    let verdict = rtc_verdict(&georeferenced_mapped_face());
    assert_eq!(verdict, Some(ifc_lite_core::RtcVerdict::Large { anchor: (5_000_000.0, 0.0, 5.0) }));
}

#[test]
fn georeferenced_mapped_bare_face_votes_its_vertex_not_the_origin() {
    // AxisVM's bare IfcFace (#9668), mapped: it meshes, so it must vote its
    // vertex rather than the member's (0,0,0) placement.
    let source = georeferenced_mapped_face().replace("#9=IFCFACESURFACE((#6),#8,.T.);", "#9=IFCFACE((#6));");
    assert_eq!(rtc_verdict(&source), Some(ifc_lite_core::RtcVerdict::Large { anchor: (5_000_000.0, 0.0, 5.0) }));
}

/// A mapped curve member at national-grid coordinates keeps its 10 cm tube
/// (#12087 review): the mapped source's edge is rebased in f64 before f32
/// narrowing, as a direct edge is. The MappingTarget only translates, as a
/// georeferenced map usually does.
#[test]
fn georeferenced_mapped_curve_member_tube_keeps_its_width() {
    let source = mapped_edges()
        .replace("#2=IFCVERTEXPOINT(#1);", "#40=IFCCARTESIANPOINT((5000000.,5000000.,0.));#2=IFCVERTEXPOINT(#40);")
        .replace("#3=IFCCARTESIANPOINT((4.,0.,0.));", "#3=IFCCARTESIANPOINT((5000004.,5000000.,0.));")
        .replace("IFCCARTESIANTRANSFORMATIONOPERATOR3D(#9,#10,#1,$,$)", "IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,$,$)");
    let router = GeometryRouter::with_rtc((5_000_000.0, 5_000_000.0, 0.0));
    for (mesh, what) in [(merged(&router, &source, 31), "merged"), (styled(&router, &source, 31), "styled")] {
        assert!(!mesh.is_empty(), "{what}");
        let (min, max) = mesh.bounds();
        assert!(min.x.abs() < 1e-3 && (max.x - 4.0).abs() < 1e-3, "{what}: along +X, rebased once: {min:?} {max:?}");
        assert!((max.y - min.y - 0.1).abs() < 1e-4, "{what}: tube width in y: {min:?} {max:?}");
        assert!((max.z - min.z - 0.1).abs() < 1e-4, "{what}: tube height: {min:?} {max:?}");
    }
}

/// A curve member's mapped topology votes its edge through the map when it
/// reads; an unreadable one abstains rather than voting (0,0,0) against
/// georeferenced bodies (#12087 review).
#[test]
fn mapped_curve_member_with_an_unreadable_edge_does_not_vote_the_origin() {
    // Whatever the topology rep's type spelling ('Undefined' is AxisVM's).
    for rep_type in ["MappedRepresentation", "Undefined"] {
        let topology_rep = mapped_edges()
            .replace("#2=IFCVERTEXPOINT(#1);", "#2=IFCVERTEXPOINT(#99);")
            .replace(
                "IFCSHAPEREPRESENTATION($,'Reference','MappedRepresentation',(#12))",
                &format!("IFCTOPOLOGYREPRESENTATION($,'Reference','{rep_type}',(#12))"),
            )
            .replace("#32=IFCBUILDINGELEMENTPROXY('0000000000000000000002',$,'Proxy',$,$,$,#14,$,$);", "");
        let mut decoder = EntityDecoder::new(&topology_rep);
        let anchor = GeometryRouter::new().detect_rtc_anchor_for_file(topology_rep.as_bytes(), &mut decoder);
        assert_eq!(anchor, None, "{rep_type}: no readable vertex, no vote");
    }
}

/// Under a rotating MappingTarget the source frame is not the model frame:
/// the model RTC is pulled into the source (#12201 review), so the tube keeps
/// its width and lands where the mapping puts it. The 90° target takes source
/// (5e6, 5e6) to world (-5e6, 5e6); the edge runs along +Y there.
#[test]
fn georeferenced_mapped_curve_member_under_a_rotating_target_keeps_its_width() {
    let source = mapped_edges()
        .replace("#2=IFCVERTEXPOINT(#1);", "#40=IFCCARTESIANPOINT((5000000.,5000000.,0.));#2=IFCVERTEXPOINT(#40);")
        .replace("#3=IFCCARTESIANPOINT((4.,0.,0.));", "#3=IFCCARTESIANPOINT((5000004.,5000000.,0.));");
    let router = GeometryRouter::with_rtc((-5_000_000.0, 5_000_000.0, 0.0));
    for (mesh, what) in [(merged(&router, &source, 31), "merged"), (styled(&router, &source, 31), "styled")] {
        assert!(!mesh.is_empty(), "{what}");
        let (low, high) = rtc_bounds(&mesh);
        assert!((low[1]).abs() < 1e-3 && (high[1] - 4.0).abs() < 1e-3, "{what}: along +Y from the RTC: {low:?} {high:?}");
        assert!((low[0] + 0.05).abs() < 1e-4 && (high[0] - 0.05).abs() < 1e-4, "{what}: 10 cm across x at x = 0: {low:?} {high:?}");
        assert!((high[2] - low[2] - 0.1).abs() < 1e-4, "{what}: tube height: {low:?} {high:?}");
    }
}

/// The readable case of the test above: a georeferenced curve member whose
/// topology rep holds a rotating map votes its edge's world position.
#[test]
fn georeferenced_mapped_curve_member_topology_votes_its_edge() {
    let source = mapped_edges()
        .replace("#2=IFCVERTEXPOINT(#1);", "#40=IFCCARTESIANPOINT((5000000.,5000000.,0.));#2=IFCVERTEXPOINT(#40);")
        .replace("#3=IFCCARTESIANPOINT((4.,0.,0.));", "#3=IFCCARTESIANPOINT((5000004.,5000000.,0.));")
        .replace(
            "IFCSHAPEREPRESENTATION($,'Reference','MappedRepresentation',(#12))",
            "IFCTOPOLOGYREPRESENTATION($,'Reference','MappedRepresentation',(#12))",
        )
        .replace("#32=IFCBUILDINGELEMENTPROXY('0000000000000000000002',$,'Proxy',$,$,$,#14,$,$);", "");
    let mut decoder = EntityDecoder::new(&source);
    let anchor = GeometryRouter::new().detect_rtc_anchor_for_file(source.as_bytes(), &mut decoder);
    assert_eq!(anchor, Some((-5_000_000.0, 5_000_000.0, 0.0)), "the 90° map takes source (5e6, 5e6) to world (-5e6, 5e6)");
}

/// [`mapped_edges`] with its edge at `source` (x, y) inside the map, running
/// 4 m along +X, under a MappingTarget that only translates by `target`.
fn translated_mapped_edge(source: (f64, f64), target: (f64, f64)) -> String {
    let (x, y) = source;
    mapped_edges()
        .replace("#2=IFCVERTEXPOINT(#1);", &format!("#40=IFCCARTESIANPOINT(({x:.1},{y:.1},0.));#2=IFCVERTEXPOINT(#40);"))
        .replace("#3=IFCCARTESIANPOINT((4.,0.,0.));", &format!("#3=IFCCARTESIANPOINT(({:.1},{y:.1},0.));", x + 4.0))
        .replace("IFCCARTESIANTRANSFORMATIONOPERATOR3D(#9,#10,#1,$,$)", "IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#41,$,$)")
        .replace("#1=IFCCARTESIANPOINT((0.,0.,0.));", &format!(
            "#1=IFCCARTESIANPOINT((0.,0.,0.));#41=IFCCARTESIANPOINT(({:.1},{:.1},0.));", target.0, target.1))
}

/// The world bounds of `mesh` relative to the model RTC: its f32 box carried
/// by its f64 origin.
fn rtc_bounds(mesh: &crate::Mesh) -> ([f64; 3], [f64; 3]) {
    let (min, max) = mesh.bounds();
    let world = |p: nalgebra::Point3<f32>| [0, 1, 2].map(|axis| p[axis] as f64 + mesh.origin[axis]);
    (world(min), world(max))
}

/// A MappingTarget with a large translation moves the source away from where
/// its raw coordinates sit, so the model RTC is not the source's offset: the
/// rebase takes the target's translation into account, once (#12201 follow-up).
/// Source at 1e7 moved back to 5e6, and source at 5e6 moved on to 1e7; the
/// source near the origin moved to 5e6 is the control (#5792 keeps it).
#[test]
fn georeferenced_mapped_curve_member_under_a_translating_target_keeps_its_width() {
    for (source, target, rtc) in [
        ((10_000_000.0, 10_000_000.0), (-5_000_000.0, -5_000_000.0), (5_000_000.0, 5_000_000.0, 0.0)),
        ((5_000_000.0, 5_000_000.0), (5_000_000.0, 5_000_000.0), (10_000_000.0, 10_000_000.0, 0.0)),
        ((0.0, 0.0), (5_000_000.0, 5_000_000.0), (5_000_000.0, 5_000_000.0, 0.0)),
    ] {
        let model = translated_mapped_edge(source, target);
        let router = GeometryRouter::with_rtc(rtc);
        for (mesh, what) in [(merged(&router, &model, 31), "merged"), (styled(&router, &model, 31), "styled")] {
            assert!(!mesh.is_empty(), "{source:?} {what}");
            let (low, high) = rtc_bounds(&mesh);
            assert!(low[0].abs() < 1e-3 && (high[0] - 4.0).abs() < 1e-3, "{source:?} {what}: along +X from the RTC: {low:?} {high:?}");
            assert!((low[1] + 0.05).abs() < 1e-4 && (high[1] - 0.05).abs() < 1e-4, "{source:?} {what}: 10 cm across y at y = 0: {low:?} {high:?}");
            assert!((high[2] - low[2] - 0.1).abs() < 1e-4, "{source:?} {what}: tube height: {low:?} {high:?}");
        }
    }
}

/// [`mapped_face`] grown to 10.25 m along x, with its corner at `corner`
/// inside the map, on a member with no thickness, under a MappingTarget with
/// `axes` (`$,$` or `#42,#43`, a 90° turn about Z) and `LocalOrigin` `target`.
fn transformed_mapped_face(corner: f64, axes: &str, target: (f64, f64)) -> String {
    let far = corner + 10.25;
    mapped_face()
        .replace("#1=IFCCARTESIANPOINT((0.,0.,0.));", &format!("#1=IFCCARTESIANPOINT(({corner:.1},0.,0.));#18=IFCCARTESIANPOINT((0.,0.,0.));"))
        .replace("#2=IFCCARTESIANPOINT((10.,0.,0.));", &format!("#2=IFCCARTESIANPOINT(({far:.2},0.,0.));"))
        .replace("#3=IFCCARTESIANPOINT((10.,10.,0.));", &format!("#3=IFCCARTESIANPOINT(({far:.2},10.,0.));"))
        .replace("#4=IFCCARTESIANPOINT((0.,10.,0.));", &format!("#4=IFCCARTESIANPOINT(({corner:.1},10.,0.));"))
        .replace("#11=IFCREPRESENTATIONMAP(#7,#10);", "#19=IFCAXIS2PLACEMENT3D(#18,$,$);#11=IFCREPRESENTATIONMAP(#19,#10);")
        .replace("#12=IFCCARTESIANPOINT((0.,0.,5.));", &format!(
            "#12=IFCCARTESIANPOINT(({:.1},{:.1},0.));#42=IFCDIRECTION((0.,1.,0.));#43=IFCDIRECTION((-1.,0.,0.));", target.0, target.1))
        .replace("IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#12,$,$)", &format!("IFCCARTESIANTRANSFORMATIONOPERATOR3D({axes},#12,$,$)"))
        .replace(",.SHELL.,0.2);", ",.SHELL.,$);")
}

/// A mapped face keeps its precision at 5e6 m under a translating or a
/// rotating MappingTarget: the rebase is taken in the source's frame, so the
/// face is meshed near zero in f64, not at its raw magnitude, where the f32
/// grid is 0.5 to 1 m and 10.25 m rounds away (#12201 follow-up).
#[test]
fn georeferenced_mapped_face_keeps_its_precision_under_a_moving_target() {
    // Each puts the face's corner on the RTC: (1e7, 0) moved back by 5e6, and
    // (5e6, 0) turned 90° about Z onto (0, 5e6), the face running along +Y
    // and -X from there.
    for (corner, axes, target, rtc, low_x, span) in [
        (10_000_000.0, "$,$", (-5_000_000.0, 0.0), (5_000_000.0, 0.0, 0.0), 0.0, [10.25, 10.0]),
        (5_000_000.0, "#42,#43", (0.0, 0.0), (0.0, 5_000_000.0, 0.0), -10.0, [10.0, 10.25]),
    ] {
        let model = transformed_mapped_face(corner, axes, target);
        let router = GeometryRouter::with_rtc(rtc);
        for (mesh, what) in [(merged(&router, &model, 17), "merged"), (styled(&router, &model, 17), "styled")] {
            assert!(!mesh.is_empty(), "{axes} {what}");
            let (low, high) = rtc_bounds(&mesh);
            assert!((low[0] - low_x).abs() < 1e-4 && (high[0] - low[0] - span[0]).abs() < 1e-4,
                "{axes} {what}: x span {span:?}: {low:?} {high:?}");
            assert!(low[1].abs() < 1e-4 && (high[1] - low[1] - span[1]).abs() < 1e-4,
                "{axes} {what}: y span {span:?}: {low:?} {high:?}");
        }
    }
}
