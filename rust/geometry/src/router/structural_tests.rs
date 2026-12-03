// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Unit tests for #4206 structural reference geometry. Fixture-level tests in
//! `rust/processing/tests/issue_4206_structural_*_geometry.rs` cover exported
//! files; these synthetic entities isolate routing guards, face winding and
//! holes, plus edge degeneracy and perpendicular fallback behavior.

use super::{GeometryProcessor, GeometryRouter};
use crate::{Mesh, Result, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder, IfcSchema, IfcType};

#[path = "structural_mapped_tests.rs"]
mod mapped;

fn member(edge_start: &str, edge_end: &str, rep_type: &str) -> String {
    format!(
        "#1=IFCCARTESIANPOINT({edge_start});#2=IFCVERTEXPOINT(#1);\
         #3=IFCCARTESIANPOINT({edge_end});#4=IFCVERTEXPOINT(#3);\
         #5=IFCEDGE(#2,#4);\
         #6=IFCTOPOLOGYREPRESENTATION($,'Reference','{rep_type}',(#5));\
         #7=IFCPRODUCTDEFINITIONSHAPE($,$,(#6));\
         #8=IFCSTRUCTURALCURVEMEMBER('0000000000000000000000',$,'Member',$,$,$,#7,.RIGID_JOINED_MEMBER.,$);"
    )
}

pub(super) fn surface_member(same_sense: bool, with_hole: bool) -> String {
    let inner = if with_hole {
        "#7=IFCCARTESIANPOINT((4.,4.,0.));#8=IFCCARTESIANPOINT((6.,4.,0.));\
         #9=IFCCARTESIANPOINT((6.,6.,0.));#10=IFCCARTESIANPOINT((4.,6.,0.));\
         #11=IFCPOLYLOOP((#7,#8,#9,#10));#12=IFCFACEBOUND(#11,.T.);"
    } else {
        ""
    };
    let bounds = if with_hole { "(#6,#12)" } else { "(#6)" };
    let sense = if same_sense { ".T." } else { ".F." };
    format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCCARTESIANPOINT((10.,0.,0.));\
         #3=IFCCARTESIANPOINT((10.,10.,0.));#4=IFCCARTESIANPOINT((0.,10.,0.));\
         #5=IFCPOLYLOOP((#1,#2,#3,#4));#6=IFCFACEOUTERBOUND(#5,.T.);{inner}\
         #13=IFCAXIS2PLACEMENT3D(#1,$,$);#14=IFCPLANE(#13);\
         #15=IFCFACESURFACE({bounds},#14,{sense});\
         #16=IFCTOPOLOGYREPRESENTATION($,'Reference','Face',(#15));\
         #17=IFCPRODUCTDEFINITIONSHAPE($,$,(#16));\
         #18=IFCSTRUCTURALSURFACEMEMBER('0000000000000000000000',$,'Surface',$,$,$,#17,.SHELL.,$);"
    )
}

fn bspline_surface_member_with_hole() -> String {
    surface_member(true, true).replace(
        "#14=IFCPLANE(#13);",
        "#14=IFCBSPLINESURFACEWITHKNOTS(1,1,((#1,#2),(#4,#3)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);",
    )
}

fn advanced_surface_member() -> String {
    surface_member(true, false).replace(
        "#15=IFCFACESURFACE((#6),#14,.T.);",
        "#15=IFCADVANCEDFACE((#6),#14,.T.,.F.);",
    )
}

fn edge_loop_surface_member() -> String {
    "#1=IFCCARTESIANPOINT((5000000.,5000000.,0.));
     #2=IFCCARTESIANPOINT((5000000.125,5000000.,0.));
     #3=IFCCARTESIANPOINT((5000000.125,5000000.125,0.));
     #4=IFCCARTESIANPOINT((5000000.,5000000.125,0.));
     #5=IFCVERTEXPOINT(#1);#6=IFCVERTEXPOINT(#2);
     #7=IFCVERTEXPOINT(#3);#8=IFCVERTEXPOINT(#4);
     #9=IFCDIRECTION((0.,0.,1.));#10=IFCDIRECTION((1.,0.,0.));
     #11=IFCAXIS2PLACEMENT3D(#1,#9,#10);#12=IFCPLANE(#11);
     #13=IFCLINE(#1,#20);#14=IFCLINE(#2,#21);
     #15=IFCLINE(#3,#22);#16=IFCLINE(#4,#23);
     #20=IFCVECTOR(#24,1.);#21=IFCVECTOR(#25,1.);
     #22=IFCVECTOR(#26,1.);#23=IFCVECTOR(#27,1.);
     #24=IFCDIRECTION((1.,0.,0.));#25=IFCDIRECTION((0.,1.,0.));
     #26=IFCDIRECTION((-1.,0.,0.));#27=IFCDIRECTION((0.,-1.,0.));
     #30=IFCEDGECURVE(#5,#6,#13,.T.);#31=IFCEDGECURVE(#6,#7,#14,.T.);
     #32=IFCEDGECURVE(#7,#8,#15,.T.);#33=IFCEDGECURVE(#8,#5,#16,.T.);
     #40=IFCORIENTEDEDGE(*,*,#30,.T.);#41=IFCORIENTEDEDGE(*,*,#31,.T.);
     #42=IFCORIENTEDEDGE(*,*,#32,.T.);#43=IFCORIENTEDEDGE(*,*,#33,.T.);
     #50=IFCEDGELOOP((#40,#41,#42,#43));#51=IFCFACEOUTERBOUND(#50,.T.);
     #52=IFCFACESURFACE((#51),#12,.T.);
     #53=IFCTOPOLOGYREPRESENTATION($,'Reference','Face',(#52));
     #54=IFCPRODUCTDEFINITIONSHAPE($,$,(#53));
     #55=IFCSTRUCTURALSURFACEMEMBER('0000000000000000000000',$,'Surface',$,$,$,#54,.SHELL.,$);"
        .to_string()
}

fn signed_xy_area(mesh: &crate::Mesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|triangle| {
            let point = |index: u32| {
                let base = index as usize * 3;
                [mesh.positions[base] as f64, mesh.positions[base + 1] as f64]
            };
            let [a, b, c] = [point(triangle[0]), point(triangle[1]), point(triangle[2])];
            ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2.0
        })
        .sum()
}

/// Whether some triangle of the mesh contains the point (x, y) of the xy plane.
fn covers(mesh: &crate::Mesh, x: f64, y: f64) -> bool {
    mesh.indices.chunks_exact(3).any(|triangle| {
        let point = |index: u32| {
            let base = index as usize * 3;
            [mesh.positions[base] as f64, mesh.positions[base + 1] as f64]
        };
        let [a, b, c] = [point(triangle[0]), point(triangle[1]), point(triangle[2])];
        // A collapsed triangle covers nothing (all three side values would be zero for every point).
        if ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs() < 1e-12 {
            return false;
        }
        let side = |p: [f64; 2], q: [f64; 2]| (q[0] - p[0]) * (y - p[1]) - (q[1] - p[1]) * (x - p[0]);
        let (s1, s2, s3) = (side(a, b), side(b, c), side(c, a));
        (s1 >= -1e-9 && s2 >= -1e-9 && s3 >= -1e-9) || (s1 <= 1e-9 && s2 <= 1e-9 && s3 <= 1e-9)
    })
}

fn curved_member(orientation: bool) -> String {
    let oriented = if orientation {
        "#9=IFCORIENTEDEDGE(*,*,#8,.T.);"
    } else {
        "#9=IFCORIENTEDEDGE(*,*,#8,.F.);"
    };
    format!(
        "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCVERTEXPOINT(#1);\
         #3=IFCCARTESIANPOINT((10.,0.,0.));#4=IFCVERTEXPOINT(#3);\
         #5=IFCCARTESIANPOINT((5.,5.,0.));\
         #6=IFCPOLYLINE((#1,#5,#3));\
         #8=IFCEDGECURVE(#2,#4,#6,.T.);{oriented}\
         #10=IFCTOPOLOGYREPRESENTATION($,'Reference','Edge',(#9));\
         #11=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));\
         #12=IFCSTRUCTURALCURVEMEMBER('0000000000000000000000',$,'Curved member',$,$,$,#11,.RIGID_JOINED_MEMBER.,$);"
    )
}

fn world(mesh: &crate::Mesh, i: usize) -> [f64; 3] {
    let b = i * 3;
    [
        mesh.positions[b] as f64 + mesh.origin[0],
        mesh.positions[b + 1] as f64 + mesh.origin[1],
        mesh.positions[b + 2] as f64 + mesh.origin[2],
    ]
}

fn centre(mesh: &crate::Mesh, vertices: impl Iterator<Item = usize>) -> [f64; 3] {
    let (mut sum, mut count) = ([0.0; 3], 0.0);
    for vertex in vertices {
        let p = world(mesh, vertex);
        (0..3).for_each(|axis| sum[axis] += p[axis]);
        count += 1.0;
    }
    sum.map(|c| c / count)
}

/// The centres of an open tube's start and end caps, its last eight vertices:
/// the section is symmetric, so they recover the edge's endpoints whatever
/// its half-width.
fn midpoints(mesh: &crate::Mesh) -> ([f64; 3], [f64; 3]) {
    let caps = mesh.vertex_count() - 8;
    (centre(mesh, caps..caps + 4), centre(mesh, caps + 4..caps + 8))
}

fn assert_normals_match_tube_winding(mesh: &crate::Mesh) {
    let p = |i: u32| nalgebra::Vector3::from(world(mesh, i as usize));
    let n = |i: u32| {
        let b = i as usize * 3;
        nalgebra::Vector3::new(mesh.normals[b] as f64, mesh.normals[b + 1] as f64, mesh.normals[b + 2] as f64)
    };
    for triangle in mesh.indices.chunks_exact(3) {
        let face = (p(triangle[1]) - p(triangle[0])).cross(&(p(triangle[2]) - p(triangle[0]))).normalize();
        for &i in triangle {
            let normal = n(i);
            assert!(normal.iter().all(|v| v.is_finite()), "normal {i} is not finite: {normal:?}");
            assert!((normal.norm() - 1.0).abs() < 1e-6, "normal {i} is not unit length: {normal:?}");
            assert!(
                normal.dot(&face) > 1.0 - 1e-6,
                "normal {i} disagrees with triangle winding: normal={normal:?}, face={face:?}"
            );
        }
    }
}

#[test]
fn accepts_structural_curve_member_edge_representation() {
    let source = member("(0.,0.,0.)", "(10.,0.,0.)", "Edge");
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(8).unwrap();
    assert!(super::structural::accepts(&entity, "Edge"));
}

#[test]
fn rejects_vertex_representation_type() {
    // The fixture behind this feature also carries 'Vertex'-typed
    // IfcTopologyRepresentations, but those belong to
    // IfcStructuralPointConnection, not a curve member, and are out of
    // scope for this processor.
    let source = member("(0.,0.,0.)", "(10.,0.,0.)", "Vertex");
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(8).unwrap();
    assert!(!super::structural::accepts(&entity, "Vertex"));
}

#[test]
fn rejects_non_structural_element_type() {
    // Gated on element type, not just rep_type: an ordinary element with an
    // (unrelated, hypothetical) 'Edge'-typed representation must not match.
    let source = "#1=IFCCARTESIANPOINT((0.,0.,0.));#2=IFCVERTEXPOINT(#1);\
        #3=IFCCARTESIANPOINT((10.,0.,0.));#4=IFCVERTEXPOINT(#3);#5=IFCEDGE(#2,#4);\
        #6=IFCTOPOLOGYREPRESENTATION($,'Reference','Edge',(#5));\
        #7=IFCPRODUCTDEFINITIONSHAPE($,$,(#6));\
        #8=IFCBUILDINGELEMENTPROXY('0000000000000000000000',$,'Proxy',$,$,$,#7,$);";
    let mut decoder = EntityDecoder::new(source);
    let entity = decoder.decode_by_id(8).unwrap();
    assert_eq!(entity.ifc_type, IfcType::IfcBuildingElementProxy);
    assert!(!super::structural::accepts(&entity, "Edge"));
    assert!(!super::structural::accepts(&entity, "Face"));
}

#[test]
fn accepts_structural_surface_face_representation_only() {
    let source = surface_member(true, false);
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(18).unwrap();
    assert!(super::structural::accepts(&entity, "Face"));
    assert!(!super::structural::accepts(&entity, "Edge"));

    let curve_source = member("(0.,0.,0.)", "(10.,0.,0.)", "Face");
    let mut curve_decoder = EntityDecoder::new(&curve_source);
    let curve = curve_decoder.decode_by_id(8).unwrap();
    assert!(!super::structural::accepts(&curve, "Face"));
}

#[test]
fn structural_surface_polyloop_preserves_hole_and_face_normal() {
    let source = surface_member(true, true);
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(18).unwrap();
    let mesh = GeometryRouter::new()
        .process_element(&entity, &mut decoder)
        .unwrap();
    assert!(
        !mesh.is_empty(),
        "IfcFaceSurface must route to the standalone face processor"
    );
    assert!(
        (signed_xy_area(&mesh) - 96.0).abs() < 1e-5,
        "10x10 face with a 2x2 hole must retain 96 square units"
    );

    // A valid `SameSense=.F.` face: the plane axis is +Z, so the face normal
    // (the member's local z) is -Z and the loops wind clockwise about +Z
    // (ISO 10303-42). The mesh winds with the loops, about the face normal;
    // it is not flipped a second time (#7686, PROC-S16).
    let reversed_source = surface_member(false, true)
        .replace("IFCPOLYLOOP((#1,#2,#3,#4))", "IFCPOLYLOOP((#4,#3,#2,#1))")
        .replace("IFCPOLYLOOP((#7,#8,#9,#10))", "IFCPOLYLOOP((#10,#9,#8,#7))");
    let mut reversed_decoder = EntityDecoder::new(&reversed_source);
    let reversed = reversed_decoder.decode_by_id(18).unwrap();
    let reversed_mesh = GeometryRouter::new()
        .process_element(&reversed, &mut reversed_decoder)
        .unwrap();
    assert!(
        (signed_xy_area(&reversed_mesh) + 96.0).abs() < 1e-5,
        "a SameSense=.F. face winds about its face normal, -Z here"
    );
}

#[test]
fn structural_surface_infers_outer_bound_independent_of_set_order() {
    let source = surface_member(true, true)
        .replace("#6=IFCFACEOUTERBOUND", "#6=IFCFACEBOUND")
        .replace("((#6,#12),#14", "((#12,#6),#14");
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(18).unwrap();
    let mesh = GeometryRouter::new()
        .process_element(&entity, &mut decoder)
        .unwrap();

    assert!((signed_xy_area(&mesh) - 96.0).abs() < 1e-5);
}

#[test]
fn structural_surface_routes_planar_advanced_face_subtype() {
    let source = advanced_surface_member();
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(18).unwrap();
    let mesh = GeometryRouter::new()
        .process_element(&entity, &mut decoder)
        .unwrap();

    assert!(
        !mesh.is_empty(),
        "planar IfcAdvancedFace must use the face processor"
    );
    assert!(
        (signed_xy_area(&mesh) - 100.0).abs() < 1e-5,
        "the 10x10 advanced face must retain its complete planar boundary"
    );
}

#[test]
fn structural_surface_rebases_raw_coordinates_before_f32_conversion() {
    let face_surface = surface_member(true, false)
        .replace("(0.,0.,0.)", "(5000000.,5000000.,0.)")
        .replace("(10.,0.,0.)", "(5000000.125,5000000.,0.)")
        .replace("(10.,10.,0.)", "(5000000.125,5000000.125,0.)")
        .replace("(0.,10.,0.)", "(5000000.,5000000.125,0.)");
    let advanced_face = face_surface.replace(
        "#15=IFCFACESURFACE((#6),#14,.T.);",
        "#15=IFCADVANCEDFACE((#6),#14,.T.,.F.);",
    );
    // A bare IfcFace (GeometryGym) on a structural member rebases too (#9668).
    let bare_face = face_surface.replace("#15=IFCFACESURFACE((#6),#14,.T.);", "#15=IFCFACE((#6));");
    for source in [face_surface, advanced_face, bare_face] {
        let mut decoder = EntityDecoder::new(&source);
        let entity = decoder.decode_by_id(18).unwrap();
        let mut router = GeometryRouter::new();
        router.set_rtc_offset((5_000_000.0, 5_000_000.0, 0.0));
        let mesh = router.process_element(&entity, &mut decoder).unwrap();

        let (min_x, max_x) = mesh
            .positions
            .chunks_exact(3)
            .fold((f32::INFINITY, f32::NEG_INFINITY), |(min, max), point| {
                (min.min(point[0]), max.max(point[0]))
            });
        let (min_y, max_y) = mesh
            .positions
            .chunks_exact(3)
            .fold((f32::INFINITY, f32::NEG_INFINITY), |(min, max), point| {
                (min.min(point[1]), max.max(point[1]))
            });
        assert_eq!((min_x, max_x), (0.0, 0.125));
        assert_eq!((min_y, max_y), (0.0, 0.125));
        assert!((signed_xy_area(&mesh) - 0.015625).abs() < 1e-9);
    }
}

#[test]
fn structural_edge_loop_surface_rebases_before_f32_conversion() {
    let source = edge_loop_surface_member();
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(55).unwrap();
    let mut router = GeometryRouter::new();
    router.set_rtc_offset((5_000_000.0, 5_000_000.0, 0.0));
    let mesh = router.process_element(&entity, &mut decoder).unwrap();

    assert!(!mesh.is_empty());
    assert!((signed_xy_area(&mesh) - 0.015625).abs() < 1e-9);
    assert!(mesh
        .positions
        .iter()
        .all(|coordinate| coordinate.abs() <= 0.125));
}

#[test]
fn thick_surface_member_is_a_closed_slab_rebased_before_f32_conversion() {
    let source = edge_loop_surface_member().replace(".SHELL.,$);", ".SHELL.,0.0625);");
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(55).unwrap();
    let mut router = GeometryRouter::new();
    router.set_rtc_offset((5_000_000.0, 5_000_000.0, 0.0));
    let mesh = router.process_element(&entity, &mut decoder).unwrap();

    let (min, max) = mesh.bounds();
    assert_eq!((min.x, max.x, min.y, max.y), (0.0, 0.125, 0.0, 0.125));
    assert_eq!((min.z, max.z), (-0.03125, 0.03125), "centred on the face");
    assert!(crate::mesh_check::directed_closed_exact(&mesh), "slab must be closed");
    let volume = crate::mesh_check::signed_volume(&mesh);
    assert!((volume - 0.015625 * 0.0625).abs() < 1e-12, "outward slab volume {volume}");
}

#[test]
fn structural_face_rtc_path_drains_curve_cap_diagnostics() {
    let source = edge_loop_surface_member().replace(
        "#13=IFCLINE(#1,#20);",
        "#13=IFCBSPLINECURVEWITHKNOTS(999999,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.));",
    );
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(55).unwrap();
    let router = GeometryRouter::with_rtc((5_000_000.0, 5_000_000.0, 0.0));
    let _ = router.process_element(&entity, &mut decoder).unwrap();

    let diagnostics = router.take_unsupported_items();
    assert_eq!(
        diagnostics.get("IfcBSplineCurveWithKnots"),
        Some(&1),
        "the direct element-aware RTC path must report its own capped curve"
    );

    let plain_source = surface_member(true, false);
    let mut plain_decoder = EntityDecoder::new(&plain_source);
    let plain = plain_decoder.decode_by_id(18).unwrap();
    let _ = router.process_element(&plain, &mut plain_decoder).unwrap();
    assert!(
        router.take_unsupported_items().is_empty(),
        "the cap flag must not leak to the next item on this worker"
    );
}

#[test]
fn structural_topology_participates_in_mixed_rtc_sampling() {
    let near_body = "#100=IFCCARTESIANPOINT((0.,0.,0.));#101=IFCPOLYLOOP((#100,#100,#100));\
         #102=IFCFACEOUTERBOUND(#101,.T.);#103=IFCFACE((#102));\
         #104=IFCCLOSEDSHELL((#103));#105=IFCFACETEDBREP(#104);\
         #106=IFCSHAPEREPRESENTATION($,'Body','Brep',(#105));\
         #107=IFCPRODUCTDEFINITIONSHAPE($,$,(#106));\
         #108=IFCBUILDINGELEMENTPROXY('1111111111111111111111',$,'Near',$,$,$,#107,$);";
    let source = format!("{near_body}{}", edge_loop_surface_member());
    let mut decoder = EntityDecoder::new(&source);
    let anchor = GeometryRouter::new().detect_rtc_anchor_for_file(source.as_bytes(), &mut decoder);

    assert_eq!(anchor, Some((5_000_000.0, 5_000_000.0, 0.0)));
}

/// `#33`: a placement turned 90° about Z.
const ROTATED_PLACEMENT: &str = "#30=IFCCARTESIANPOINT((0.,0.,0.));#31=IFCDIRECTION((0.,0.,1.));\
     #32=IFCDIRECTION((0.,1.,0.));#34=IFCAXIS2PLACEMENT3D(#30,#31,#32);#33=IFCLOCALPLACEMENT($,#34);";

#[test]
fn rotated_structural_surface_rebases_in_world_frame() {
    let source = format!(
        "{}{}",
        surface_member(true, false)
            .replace("(0.,0.,0.)", "(5000000.,5000000.,0.)")
            .replace("(10.,0.,0.)", "(5000000.125,5000000.,0.)")
            .replace("(10.,10.,0.)", "(5000000.125,5000000.125,0.)")
            .replace("(0.,10.,0.)", "(5000000.,5000000.125,0.)")
            .replace("$,$,#17", "$,#33,#17"),
        ROTATED_PLACEMENT
    );
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(18).unwrap();
    let mut router = GeometryRouter::new();
    router.set_rtc_offset((-5_000_000.0, 5_000_000.0, 0.0));
    let mesh = router.process_element(&entity, &mut decoder).unwrap();

    let (min_x, max_x, min_y, max_y) = mesh.positions.chunks_exact(3).fold(
        (
            f32::INFINITY,
            f32::NEG_INFINITY,
            f32::INFINITY,
            f32::NEG_INFINITY,
        ),
        |(min_x, max_x, min_y, max_y), point| {
            (
                min_x.min(point[0]),
                max_x.max(point[0]),
                min_y.min(point[1]),
                max_y.max(point[1]),
            )
        },
    );
    assert_eq!((min_x, max_x), (-0.125, 0.0));
    assert_eq!((min_y, max_y), (0.0, 0.125));
    assert!((signed_xy_area(&mesh) - 0.015625).abs() < 1e-9);
    let local_bounds = mesh.local_bounds.expect("local bounds captured");
    assert_eq!(
        &local_bounds[..3],
        &[5_000_000.0, 5_000_000.0, 0.0],
        "RTC rendering must not move the public bounds out of object space"
    );
    // The f32 ULP at 5,000,000 m is 0.5 m, so the 0.125 m face cannot be
    // represented exactly; the published box must still ENCLOSE it rather
    // than collapse to a zero extent (#5026 review). Both maxima round up to
    // the next representable f32 above the minimum.
    for axis in 0..2 {
        assert!(
            local_bounds[axis + 3] > local_bounds[axis],
            "axis {axis} extent collapsed: {local_bounds:?}"
        );
        assert!(
            (local_bounds[axis + 3] as f64) >= 5_000_000.125
                && (local_bounds[axis + 3] as f64) <= 5_000_000.5,
            "axis {axis} maximum must be the enclosing f32: {local_bounds:?}"
        );
    }
    assert_eq!((local_bounds[2], local_bounds[5]), (0.0, 0.0));
}

pub(super) struct RegisteredFace;

impl GeometryProcessor for RegisteredFace {
    fn process(
        &self,
        _entity: &DecodedEntity,
        _decoder: &mut EntityDecoder,
        _schema: &IfcSchema,
        _quality: TessellationQuality,
    ) -> Result<Mesh> {
        let mut mesh = Mesh::new();
        mesh.positions = vec![
            5_000_000.0,
            5_000_000.0,
            0.0,
            5_000_001.0,
            5_000_000.0,
            0.0,
            5_000_000.0,
            5_000_001.0,
            0.0,
        ];
        mesh.indices = vec![0, 1, 2];
        Ok(mesh)
    }

    fn supported_types(&self) -> Vec<IfcType> {
        vec![IfcType::IfcFaceSurface, IfcType::IfcAdvancedFace]
    }
}

#[test]
fn structural_face_rtc_path_honors_registered_processor_in_element_frame() {
    let source = format!(
        "{}{}",
        surface_member(true, false)
            .replace("(0.,0.,0.)", "(5000000.,5000000.,0.)")
            .replace("(10.,0.,0.)", "(5000001.,5000000.,0.)")
            .replace("(10.,10.,0.)", "(5000001.,5000001.,0.)")
            .replace("(0.,10.,0.)", "(5000000.,5000001.,0.)")
            .replace("$,$,#17", "$,#33,#17"),
        ROTATED_PLACEMENT
    );
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(18).unwrap();
    let mut router = GeometryRouter::with_rtc((-5_000_000.0, 5_000_000.0, 0.0));
    router.register(Box::new(RegisteredFace));
    let mesh = router.process_element(&entity, &mut decoder).unwrap();

    assert_eq!(
        mesh.positions,
        vec![0.0, 0.0, 0.0, 0.0, 1.0, 0.0, -1.0, 0.0, 0.0]
    );
    assert_eq!(mesh.indices, vec![0, 1, 2]);
    assert_eq!(
        mesh.local_bounds,
        Some([5_000_000.0, 5_000_000.0, 0.0, 5_000_001.0, 5_000_001.0, 0.0,]),
        "local bounds stay in the original pre-RTC object frame"
    );
}

#[test]
fn structural_surface_rejects_non_planar_faces_until_bounds_are_clipped() {
    let source = bspline_surface_member_with_hole();
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(18).unwrap();
    let mesh = GeometryRouter::new()
        .process_element(&entity, &mut decoder)
        .unwrap();

    assert!(
        mesh.is_empty(),
        "an unclipped B-spline domain must not fill or extend past IfcFaceSurface bounds"
    );
}

#[test]
fn straight_edge_meshes_to_a_tube_with_correct_endpoints() {
    let source = member("(0.,0.,0.)", "(10.,0.,0.)", "Edge");
    let mut decoder = EntityDecoder::new(&source);
    let router = GeometryRouter::new();
    let entity = decoder.decode_by_id(8).unwrap();

    let mesh = router.process_element(&entity, &mut decoder).unwrap();
    assert!(
        !mesh.is_empty(),
        "structural curve member must mesh to a tube"
    );
    assert_eq!(mesh.vertex_count(), 4 * 2 * 2 + 2 * 4, "four sides and two caps");
    assert_eq!(mesh.indices.len(), 12 * 3, "two triangles per side and cap");
    assert_normals_match_tube_winding(&mesh);

    let (start, end) = midpoints(&mesh);
    for axis in 0..3 {
        assert!(
            (start[axis] - [0., 0., 0.][axis]).abs() < 1e-6,
            "start: {start:?}"
        );
        assert!(
            (end[axis] - [10., 0., 0.][axis]).abs() < 1e-6,
            "end: {end:?}"
        );
    }
}

#[test]
fn edge_parallel_to_up_axis_uses_the_fallback_perpendicular() {
    // Direction is +Z, parallel to the tube's default "up": rejecting Z from
    // it collapses to zero, so the processor must fall back to global X
    // rather than emitting a degenerate (zero-width) tube.
    let source = member("(0.,0.,0.)", "(0.,0.,10.)", "Edge");
    let mut decoder = EntityDecoder::new(&source);
    let router = GeometryRouter::new();
    let entity = decoder.decode_by_id(8).unwrap();

    let mesh = router.process_element(&entity, &mut decoder).unwrap();
    assert!(!mesh.is_empty());
    let (start, end) = midpoints(&mesh);
    assert!(
        (start[2] - 0.).abs() < 1e-6 && (end[2] - 10.).abs() < 1e-6,
        "{start:?} {end:?}"
    );

    // The tube must actually have width: a zero cross product would
    // collapse the section to the axis.
    let (min, max) = mesh.bounds();
    assert!(
        max.x - min.x > 1e-3 && max.y - min.y > 1e-3,
        "tube collapsed to a line: {min:?} {max:?}"
    );
    assert_normals_match_tube_winding(&mesh);
}

#[test]
fn sloped_edge_normals_match_the_triangle_winding() {
    let source = member("(1.,2.,3.)", "(8.,-4.,13.)", "Edge");
    let mut decoder = EntityDecoder::new(&source);
    let router = GeometryRouter::new();
    let entity = decoder.decode_by_id(8).unwrap();

    let mesh = router.process_element(&entity, &mut decoder).unwrap();
    assert!(!mesh.is_empty());
    assert_normals_match_tube_winding(&mesh);
}

#[test]
fn zero_length_edge_meshes_empty_instead_of_producing_nan_geometry() {
    let source = member("(5.,5.,5.)", "(5.,5.,5.)", "Edge");
    let mut decoder = EntityDecoder::new(&source);
    let router = GeometryRouter::new();
    let entity = decoder.decode_by_id(8).unwrap();

    let mesh = router.process_element(&entity, &mut decoder).unwrap();
    assert!(
        mesh.is_empty(),
        "a zero-length edge has no direction to build a tube from"
    );
}

#[test]
fn edge_curve_uses_its_authored_geometry_instead_of_collapsing_to_a_chord() {
    let source = curved_member(true).replace("(#9)", "(#8)");
    let mut decoder = EntityDecoder::new(&source);
    let router = GeometryRouter::new();
    let entity = decoder.decode_by_id(12).unwrap();

    let mesh = router.process_element(&entity, &mut decoder).unwrap();
    assert_eq!(
        mesh.indices.len(),
        (4 * 2 * 2 + 2 * 2) * 3,
        "the two authored polyline spans each need four tube sides"
    );
    assert_eq!(
        mesh.vertex_count(),
        4 * 3 * 2 + 2 * 4,
        "the two spans must share one vertex pair per side at their bend"
    );
    assert!(
        mesh.positions
            .chunks_exact(3)
            .any(|point| (point[1] - 5.0).abs() < 0.2),
        "the intermediate authored point must survive; a straight endpoint chord would stay at y=0"
    );
}

#[test]
fn oriented_edge_reverses_the_underlying_curve_walk() {
    let source = curved_member(false);
    let mut decoder = EntityDecoder::new(&source);
    let router = GeometryRouter::new();
    let entity = decoder.decode_by_id(12).unwrap();

    let mesh = router.process_element(&entity, &mut decoder).unwrap();
    assert_eq!(mesh.indices.len(), (4 * 2 * 2 + 2 * 2) * 3);
    let (first, _) = midpoints(&mesh);
    assert!(
        (first[0] - 10.0).abs() < 1e-6,
        "Orientation=.F. must begin at EdgeEnd: {first:?}"
    );
}

#[test]
fn bent_edge_is_one_continuous_indexed_tube() {
    let source = curved_member(true).replace("(#9)", "(#8)");
    let mut decoder = EntityDecoder::new(&source);
    let router = GeometryRouter::new();
    let entity = decoder.decode_by_id(12).unwrap();

    let mesh = router.process_element(&entity, &mut decoder).unwrap();
    assert_eq!(mesh.vertex_count(), 4 * 3 * 2 + 2 * 4);
    // Side 0: point pairs (0,1), (2,3), (4,5) share the bend pair (2,3).
    assert_eq!(&mesh.indices[..12], &[0, 1, 3, 0, 3, 2, 2, 3, 5, 2, 5, 4]);
    // The bend's pair on each of the four sides.
    let bend = centre(&mesh, (0..4).flat_map(|side| [side * 6 + 2, side * 6 + 3]));
    assert!(
        (bend[0] - 5.0).abs() < 1e-6 && (bend[1] - 5.0).abs() < 1e-6,
        "the shared indexed join must remain centred on the authored bend: {bend:?}"
    );
}

#[test]
fn oriented_edge_cycle_fails_loudly_instead_of_recursing() {
    let source = "#9=IFCORIENTEDEDGE(*,*,#9,.T.);\
        #10=IFCTOPOLOGYREPRESENTATION($,'Reference','Edge',(#9));\
        #11=IFCPRODUCTDEFINITIONSHAPE($,$,(#10));\
        #12=IFCSTRUCTURALCURVEMEMBER('0000000000000000000000',$,'Cyclic member',$,$,$,#11,.RIGID_JOINED_MEMBER.,$);";
    let mut decoder = EntityDecoder::new(source);
    let router = GeometryRouter::new();
    let entity = decoder.decode_by_id(12).unwrap();

    let error = router.process_element(&entity, &mut decoder).unwrap_err();
    assert!(error.to_string().contains("cycle"), "{error}");
}

fn meshed(source: &str, id: u32) -> crate::Mesh {
    let mut decoder = EntityDecoder::new(source);
    let entity = decoder.decode_by_id(id).unwrap();
    GeometryRouter::new().process_element(&entity, &mut decoder).unwrap()
}

#[test]
fn axisvm_undefined_topology_type_in_a_bare_product_representation_meshes_issue_9668() {
    // AxisVM (IFC2X3) types every member topology 'Undefined' and puts a curve
    // member's in the (then non-abstract) IfcProductRepresentation.
    let source = member("(0.,0.,0.)", "(10.,0.,0.)", "Undefined").replace("IFCPRODUCTDEFINITIONSHAPE", "IFCPRODUCTREPRESENTATION");
    let (start, end) = midpoints(&meshed(&source, 8));
    assert!(start[0].abs() < 1e-6 && (end[0] - 10.0).abs() < 1e-6, "{start:?} {end:?}");
    let surface = surface_member(true, false).replace("'Face'", "'Undefined'");
    assert!((signed_xy_area(&meshed(&surface, 18)) - 100.0).abs() < 1e-5);
}

#[test]
fn bare_face_and_curve_bounded_plane_surface_members_mesh_issue_9668() {
    // GeometryGym writes a bare IfcFace; AxisVM an IfcCurveBoundedPlane over an IfcPlane.
    let bare = surface_member(true, false).replace("#15=IFCFACESURFACE((#6),#14,.T.);", "#15=IFCFACE((#6));");
    assert!((signed_xy_area(&meshed(&bare, 18)) - 100.0).abs() < 1e-5);
    let bounded = surface_member(true, false).replace("#14=IFCPLANE(#13);", "#14=IFCCURVEBOUNDEDPLANE(#19,$,());#19=IFCPLANE(#13);");
    assert!((signed_xy_area(&meshed(&bounded, 18)) - 100.0).abs() < 1e-5);
}

#[test]
fn disjoint_outer_bounds_are_regions_not_holes_issue_9668() {
    // AxisVM writes a slab as one face of many outer-bound triangles: two
    // 10x10 halves of the square must mesh as 100, not as one minus the other.
    let source = surface_member(true, false).replace(
        "#5=IFCPOLYLOOP((#1,#2,#3,#4));#6=IFCFACEOUTERBOUND(#5,.T.);",
        "#5=IFCPOLYLOOP((#1,#2,#3));#6=IFCFACEOUTERBOUND(#5,.T.);#20=IFCPOLYLOOP((#1,#3,#4));#21=IFCFACEOUTERBOUND(#20,.T.);",
    ).replace("IFCFACESURFACE((#6),", "IFCFACESURFACE((#6,#21),");
    assert!((signed_xy_area(&meshed(&source, 18)) - 100.0).abs() < 1e-5);
}

/// `surface_member` items on an ordinary product: an IfcBuildingElementProxy
/// whose Body representation holds the face.
fn proxy_with(face_source: &str) -> String {
    face_source
        .replace("IFCTOPOLOGYREPRESENTATION($,'Reference','Face',", "IFCSHAPEREPRESENTATION($,'Body',$,")
        .replace(
            "#18=IFCSTRUCTURALSURFACEMEMBER('0000000000000000000000',$,'Surface',$,$,$,#17,.SHELL.,$);",
            "#18=IFCBUILDINGELEMENTPROXY('0000000000000000000000',$,'Proxy',$,$,$,#17,$,$);",
        )
}

#[test]
fn bare_face_on_another_product_stays_unsupported_issue_9668() {
    // A bare IfcFace has no processor outside a structural member (main: an error).
    let bare = proxy_with(&surface_member(true, false).replace("#15=IFCFACESURFACE((#6),#14,.T.);", "#15=IFCFACE((#6));"));
    let mut decoder = EntityDecoder::new(&bare);
    let proxy = decoder.decode_by_id(18).unwrap();
    assert_eq!(proxy.ifc_type, IfcType::IfcBuildingElementProxy);
    let error = GeometryRouter::new().process_element(&proxy, &mut decoder).unwrap_err();
    assert!(error.to_string().contains("Unsupported representation type"), "{error}");
}

#[test]
fn curve_bounded_plane_face_on_another_product_stays_empty_issue_9668() {
    // Main meshes nothing for a face surface on an IfcCurveBoundedPlane.
    let bounded = proxy_with(&surface_member(true, false).replace("#14=IFCPLANE(#13);", "#14=IFCCURVEBOUNDEDPLANE(#19,$,());#19=IFCPLANE(#13);"));
    assert!(meshed(&bounded, 18).is_empty());
}

#[test]
fn disjoint_outer_bounds_on_another_product_are_regions_issue_9945() {
    // The generic pipeline reads the same face the same way: two disjoint
    // outer-bound triangles of a square are two regions, 100, where main kept the
    // last as the ring and made the first a hole (one triangle, 50).
    let source = surface_member(true, false).replace(
        "#5=IFCPOLYLOOP((#1,#2,#3,#4));#6=IFCFACEOUTERBOUND(#5,.T.);",
        "#5=IFCPOLYLOOP((#1,#2,#3));#6=IFCFACEOUTERBOUND(#5,.T.);#20=IFCPOLYLOOP((#1,#3,#4));#21=IFCFACEOUTERBOUND(#20,.T.);",
    ).replace("IFCFACESURFACE((#6),", "IFCFACESURFACE((#6,#21),");
    assert!((signed_xy_area(&meshed(&proxy_with(&source), 18)) - 100.0).abs() < 1e-5);
}

#[test]
fn a_tile_across_a_slot_of_a_concave_loop_is_a_region_issue_9945() {
    // A 10 x 10 square with a thin slot cut in from the top (x 3 to 3.2, down to y 2), and a thin triangle whose
    // vertices and edge midpoints are all in the square but whose long edge (0,0)-(10,9) crosses the slot.
    // The triangle is a region of its own, not the square's opening, so the part of it inside the slot is drawn.
    let source = surface_member(true, false).replace(
        "#5=IFCPOLYLOOP((#1,#2,#3,#4));#6=IFCFACEOUTERBOUND(#5,.T.);",
        "#5=IFCPOLYLOOP((#31,#32,#33,#34,#35,#36,#37,#38));#6=IFCFACEOUTERBOUND(#5,.T.);#20=IFCPOLYLOOP((#31,#40,#41));#21=IFCFACEOUTERBOUND(#20,.T.);\
         #31=IFCCARTESIANPOINT((0.,0.,0.));#32=IFCCARTESIANPOINT((10.,0.,0.));#33=IFCCARTESIANPOINT((10.,10.,0.));\
         #34=IFCCARTESIANPOINT((3.2,10.,0.));#35=IFCCARTESIANPOINT((3.2,2.,0.));#36=IFCCARTESIANPOINT((3.,2.,0.));\
         #37=IFCCARTESIANPOINT((3.,10.,0.));#38=IFCCARTESIANPOINT((0.,10.,0.));\
         #40=IFCCARTESIANPOINT((10.,9.,0.));#41=IFCCARTESIANPOINT((10.,0.5,0.));",
    ).replace("IFCFACESURFACE((#6),", "IFCFACESURFACE((#6,#21),");
    let mesh = meshed(&proxy_with(&source), 18);
    assert!(covers(&mesh, 3.1, 2.4), "the triangle is a region: its part inside the slot is meshed");
    // (8, 9) is in the square but outside the thin triangle, so only the square covers it.
    assert!(covers(&mesh, 8.0, 9.0), "the square is meshed");
}

#[test]
fn an_opening_that_touches_the_outer_loop_is_still_an_opening_issue_9945() {
    // A 10 x 10 square and a triangle (base 4, height 3, area 6) with one vertex on the square's bottom edge.
    // Touching is no crossing, so the triangle is the square's opening: 100 - 6 = 94, not two regions (106).
    let source = surface_member(true, false).replace(
        "#5=IFCPOLYLOOP((#1,#2,#3,#4));#6=IFCFACEOUTERBOUND(#5,.T.);",
        "#5=IFCPOLYLOOP((#1,#2,#3,#4));#6=IFCFACEOUTERBOUND(#5,.T.);#20=IFCPOLYLOOP((#31,#32,#33));#21=IFCFACEOUTERBOUND(#20,.T.);\
         #31=IFCCARTESIANPOINT((5.,0.,0.));#32=IFCCARTESIANPOINT((7.,3.,0.));#33=IFCCARTESIANPOINT((3.,3.,0.));",
    ).replace("IFCFACESURFACE((#6),", "IFCFACESURFACE((#6,#21),");
    let mesh = meshed(&proxy_with(&source), 18);
    assert!((signed_xy_area(&mesh) - 94.0).abs() < 1e-5);
    assert!(!covers(&mesh, 5.0, 2.0), "the triangle's interior is the opening, empty");
    assert!(covers(&mesh, 1.0, 5.0), "the square around it is meshed");
}

#[test]
fn an_opening_tagged_as_an_outer_bound_is_an_opening_on_every_product_issue_9945() {
    // A 2 x 2 loop tagged IfcFaceOuterBound inside the 10 x 10 loop is that loop's
    // opening: 100 - 4 = 96, on a proxy and on a structural member alike. Main
    // meshed only the small square on a proxy (4), and the member counted the
    // overlap twice (104).
    let face = surface_member(true, true).replace("#12=IFCFACEBOUND(#11,.T.);", "#12=IFCFACEOUTERBOUND(#11,.T.);");
    for mesh in [meshed(&proxy_with(&face), 18), meshed(&face, 18)] {
        assert!((signed_xy_area(&mesh) - 96.0).abs() < 1e-5);
        // Area alone cannot tell an opening from a filled hole (a covering square plus a reverse-wound inner one also sums
        // to 96): the opening's centre (5, 5) must be empty while the ring around it is meshed.
        assert!(!covers(&mesh, 5.0, 5.0), "the opening is empty");
        assert!(covers(&mesh, 2.0, 2.0) && covers(&mesh, 8.0, 8.0), "the ring around it is meshed");
    }
}

#[test]
fn member_face_is_refused_with_the_length_unit_like_every_item_issue_9668() {
    // A refused length unit refuses every item (#7678); a structural member's
    // face, even one the member-face rule would mesh, is no exception.
    let face_surface = surface_member(true, false);
    let bare = face_surface.replace("#15=IFCFACESURFACE((#6),#14,.T.);", "#15=IFCFACE((#6));");
    for source in [face_surface, bare] {
        let mut decoder = EntityDecoder::new(&source);
        let member = decoder.decode_by_id(18).unwrap();
        let mut router = GeometryRouter::new();
        router.refuse_length_unit();
        assert!(router.process_element(&member, &mut decoder).is_err());
    }
}

#[test]
fn bare_face_of_a_member_votes_the_file_rtc_issue_9668() {
    // Detected through the live file detector, not a manual offset.
    let wrap = |data: &str| format!("ISO-10303-21;HEADER;FILE_SCHEMA(('IFC4'));ENDSEC;DATA;\n{data}\nENDSEC;END-ISO-10303-21;");
    let large = surface_member(true, false)
        .replace("#15=IFCFACESURFACE((#6),#14,.T.);", "#15=IFCFACE((#6));")
        .replace("(0.,0.,0.)", "(5000000.,5000000.,0.)")
        .replace("(10.,0.,0.)", "(5000000.125,5000000.,0.)")
        .replace("(10.,10.,0.)", "(5000000.125,5000000.125,0.)")
        .replace("(0.,10.,0.)", "(5000000.,5000000.125,0.)");
    let detect = |data: &str| {
        let content = wrap(data);
        let mut decoder = EntityDecoder::with_index(&content, ifc_lite_core::build_entity_index(&content));
        let router = GeometryRouter::with_units(&content, &mut decoder);
        router.detect_rtc_offset_for_file(content.as_bytes(), &mut decoder)
    };
    assert!(matches!(detect(&large), Some(ifc_lite_core::RtcVerdict::Large { .. })), "{:?}", detect(&large));
    // The same bare face on another product is not read, as on main.
    assert!(!matches!(detect(&proxy_with(&large)), Some(ifc_lite_core::RtcVerdict::Large { .. })));
}

/// The distinct vertex normals of `mesh`, rounded.
fn rounded_normals(mesh: &crate::Mesh) -> std::collections::BTreeSet<[i64; 3]> {
    mesh.normals.chunks_exact(3).map(|n| [0, 1, 2].map(|axis| (n[axis] as f64 * 1e4).round() as i64)).collect()
}

#[test]
fn members_sharing_one_topology_item_keep_their_own_axis_and_thickness() {
    // Two curve members and two surface members each share ONE representation
    // (one item id), with different Axis and Thickness, through one router
    // with the shared item-dedup cache armed: no cache may hand the second
    // member the first one's mesh. Today that cache keys no edge or face type
    // (`brep_signatures.rs`), so this guards a future change that adds them.
    let curves = member("(0.,0.,0.)", "(10.,0.,0.)", "Edge")
        .replace(".RIGID_JOINED_MEMBER.,$);", ".RIGID_JOINED_MEMBER.,#20);")
        + "#20=IFCDIRECTION((0.,0.,1.));#21=IFCDIRECTION((0.,1.,1.));\
           #22=IFCSTRUCTURALCURVEMEMBER('0000000000000000000001',$,'Twin',$,$,$,#7,.RIGID_JOINED_MEMBER.,#21);";
    let surfaces = surface_member(true, false).replace(".SHELL.,$);", ".SHELL.,0.2);")
        + "#19=IFCSTRUCTURALSURFACEMEMBER('0000000000000000000001',$,'Twin',$,$,$,#17,.SHELL.,0.25);";
    let mut router = GeometryRouter::new();
    router.enable_content_dedup_shared(GeometryRouter::new_dedup_cache());
    let mesh = |source: &str, id: u32| {
        let mut decoder = EntityDecoder::new(source);
        let entity = decoder.decode_by_id(id).unwrap();
        router.process_element(&entity, &mut decoder).unwrap()
    };
    let (upright, turned) = (mesh(&curves, 8), mesh(&curves, 22));
    let (thin, thick) = (mesh(&surfaces, 18), mesh(&surfaces, 19));

    let r = (std::f64::consts::FRAC_1_SQRT_2 * 1e4).round() as i64;
    assert!(rounded_normals(&upright).contains(&[0, 0, 10_000]), "Axis Z: a side faces +Z");
    assert!(rounded_normals(&turned).contains(&[0, r, r]), "Axis (0,1,1): a side faces it");
    assert!(!rounded_normals(&turned).contains(&[0, 0, 10_000]), "the twin must not reuse the upright tube");
    let z_extent = |mesh: &crate::Mesh| {
        let (min, max) = mesh.bounds();
        (min.z, max.z)
    };
    assert_eq!(z_extent(&thin), (-0.1, 0.1));
    assert_eq!(z_extent(&thick), (-0.125, 0.125));
}

#[test]
fn thick_member_face_with_a_non_finite_point_is_refused_not_meshed() {
    // A bound corner that overflows f64 never reaches the slab: the loop is
    // refused (D14), so no NaN wall or cap can be built from it.
    let source = surface_member(true, true)
        .replace("#7=IFCCARTESIANPOINT((4.,4.,0.));", "#7=IFCCARTESIANPOINT((1.E400,4.,0.));")
        .replace(".SHELL.,$);", ".SHELL.,0.2);");
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(18).unwrap();
    let error = GeometryRouter::new().process_element(&entity, &mut decoder).unwrap_err();
    assert!(error.to_string().contains("does not resolve"), "{error}");
}

#[test]
fn zero_area_hole_leaves_a_closed_slab_of_full_volume() {
    // A hole ring with no area (collinear, or a repeated corner) is not cut
    // by the triangulation, so the caps have no boundary there: the slab is
    // closed, and that ring gets no wall (one would be a zero-volume sliver
    // inside the slab). Only the outer bound's four sides are walls.
    for hole in [
        "#7=IFCCARTESIANPOINT((4.,4.,0.));#8=IFCCARTESIANPOINT((5.,4.,0.));#9=IFCCARTESIANPOINT((6.,4.,0.));#10=IFCCARTESIANPOINT((5.,4.,0.));",
        "#7=IFCCARTESIANPOINT((4.,4.,0.));#8=IFCCARTESIANPOINT((6.,4.,0.));#9=IFCCARTESIANPOINT((6.,4.,0.));#10=IFCCARTESIANPOINT((4.,4.,0.));",
    ] {
        let source = surface_member(true, true)
            .replace("#7=IFCCARTESIANPOINT((4.,4.,0.));#8=IFCCARTESIANPOINT((6.,4.,0.));", "")
            .replace("#9=IFCCARTESIANPOINT((6.,6.,0.));#10=IFCCARTESIANPOINT((4.,6.,0.));", hole)
            .replace(".SHELL.,$);", ".SHELL.,0.2);");
        let mesh = meshed(&source, 18);
        assert!(crate::mesh_check::directed_closed_exact(&mesh), "slab must stay closed: {hole}");
        let volume = crate::mesh_check::signed_volume(&mesh);
        assert!((volume - 10.0 * 10.0 * 0.2).abs() < 1e-5, "volume {volume}: {hole}");
        let wall_vertices = mesh.normals.chunks_exact(3).filter(|n| n[2].abs() < 1e-6).count();
        assert_eq!(wall_vertices, 4 * 4, "walls only along the outer bound: {hole}");
    }
}

#[test]
fn georeferenced_edge_keeps_its_member_axis_and_position_in_the_rtc_frame() {
    // With a model RTC the edge still takes the member rule and is rebased in
    // f64 before narrowing (#12087 review): Axis survives, the offset applies
    // once, and the 0.035 m y offsets no longer round away at 5e6.
    let source = member("(5000000.,5000000.,0.)", "(5000004.,5000000.,0.)", "Edge")
        .replace(".RIGID_JOINED_MEMBER.,$);", ".RIGID_JOINED_MEMBER.,#20);")
        + "#20=IFCDIRECTION((0.,1.,1.));";
    let mut decoder = EntityDecoder::new(&source);
    let entity = decoder.decode_by_id(8).unwrap();
    let mut router = GeometryRouter::new();
    router.set_rtc_offset((5_000_000.0, 5_000_000.0, 0.0));
    let mesh = router.process_element(&entity, &mut decoder).unwrap();

    let (min, max) = mesh.bounds();
    assert_eq!((min.x, max.x), (0.0, 4.0), "the RTC offset applies exactly once");
    let r = (std::f64::consts::FRAC_1_SQRT_2 * 1e4).round() as i64;
    assert!(rounded_normals(&mesh).contains(&[0, r, r]), "Axis (0,1,1) survives under a model RTC");
    // Axis (0,1,1) turns the 10 cm square by 45°: a corner on each of ±y, ±z.
    let corner = 0.05 * std::f32::consts::SQRT_2;
    for (low, high) in [(min.y, max.y), (min.z, max.z)] {
        assert!((high - corner).abs() < 1e-6 && (low + corner).abs() < 1e-6, "{min:?} {max:?}");
    }
}

#[test]
fn slab_with_collinear_mid_edge_nodes_stays_closed() {
    // FE exports put a node mid-edge; every cap edge along a collinear
    // corner must still meet its wall, with no T-junction.
    let source = surface_member(true, false)
        .replace(
            "#5=IFCPOLYLOOP((#1,#2,#3,#4));",
            "#30=IFCCARTESIANPOINT((5.,0.,0.));#31=IFCCARTESIANPOINT((10.,5.,0.));\
             #32=IFCCARTESIANPOINT((5.,10.,0.));#33=IFCCARTESIANPOINT((0.,5.,0.));\
             #5=IFCPOLYLOOP((#1,#30,#2,#31,#3,#32,#4,#33));",
        )
        .replace(".SHELL.,$);", ".SHELL.,0.2);");
    let mesh = meshed(&source, 18);
    assert!(crate::mesh_check::directed_closed_exact(&mesh), "T-junction at a mid-edge node");
    assert!((crate::mesh_check::signed_volume(&mesh) - 20.0).abs() < 1e-5);
}

#[test]
fn duplicated_inner_bound_gets_one_wall() {
    // The same opening listed twice: the triangulation cuts it once, so it
    // must be walled once (twice would leave coincident walls inside).
    let source = surface_member(true, true)
        .replace("IFCFACESURFACE((#6,#12),", "IFCFACESURFACE((#6,#12,#40),")
        .replace("#12=IFCFACEBOUND(#11,.T.);", "#12=IFCFACEBOUND(#11,.T.);#40=IFCFACEBOUND(#11,.T.);")
        .replace(".SHELL.,$);", ".SHELL.,0.2);");
    let mesh = meshed(&source, 18);
    assert!(crate::mesh_check::directed_closed_exact(&mesh), "slab must be closed");
    assert!((crate::mesh_check::signed_volume(&mesh) - (100.0 - 4.0) * 0.2).abs() < 1e-5);
    let wall_vertices = mesh.normals.chunks_exact(3).filter(|n| n[2].abs() < 1e-6).count();
    assert_eq!(wall_vertices, 2 * 4 * 4, "outer and one hole, four sides each");
}

/// A structural curve member's 10 cm tube at national-grid coordinates
/// (#12087 review): f32 spacing at 5,000,000 m is 0.5 m, so the tube must be
/// rebased in f64 before narrowing or its width collapses to zero.
#[test]
fn georeferenced_curve_member_tube_keeps_its_width() {
    let straight = member("(5000000.,5000000.,0.)", "(5000010.,5000000.,0.)", "Edge");
    let curved = curved_member(true)
        .replace("(0.,0.,0.)", "(5000000.,5000000.,0.)")
        .replace("(10.,0.,0.)", "(5000010.,5000000.,0.)")
        .replace("(5.,5.,0.)", "(5000005.,5000005.,0.)");
    for (source, id) in [(straight, 8), (curved, 12)] {
        let mut decoder = EntityDecoder::new(&source);
        let entity = decoder.decode_by_id(id).unwrap();
        let mut router = GeometryRouter::new();
        router.set_rtc_offset((5_000_000.0, 5_000_000.0, 0.0));
        let mesh = router.process_element(&entity, &mut decoder).unwrap();

        assert!(!mesh.is_empty(), "#{id}");
        let (min, max) = mesh.bounds();
        assert!((max.z - min.z - 0.1).abs() < 1e-4, "#{id} tube height {}", max.z - min.z);
        assert!(min.x.abs() < 0.1 && max.x < 10.1, "#{id} rebased: {min:?} {max:?}");
        // Both start along a span with a y component, so y collapsed first.
        let start_y = if id == 8 { 0.05 } else { 0.05 * std::f32::consts::FRAC_1_SQRT_2 };
        assert!((min.y + start_y).abs() < 1e-4, "#{id} tube width in y: {min:?}");
        // Each cap of the straight tube is a 10 cm square in y and z.
        if id == 8 {
            let (start, _) = midpoints(&mesh);
            let caps = mesh.vertex_count() - 8;
            for vertex in caps..caps + 4 {
                let p = world(&mesh, vertex);
                assert!((p[1] - start[1]).abs() > 0.049 && (p[2] - start[2]).abs() > 0.049, "#{id} cap corner {p:?}");
            }
            assert_normals_match_tube_winding(&mesh);
        }
    }
}

/// An analysis-only model has no body to vote with: its curve members' edges
/// must vote the RTC, or nothing rebases the tube (#12087 review).
#[test]
fn georeferenced_curve_member_votes_the_rtc_anchor() {
    let source = member("(5000000.,5000000.,0.)", "(5000010.,5000000.,0.)", "Edge");
    let mut decoder = EntityDecoder::new(&source);
    let anchor = GeometryRouter::new().detect_rtc_anchor_for_file(source.as_bytes(), &mut decoder);

    assert_eq!(anchor, Some((5_000_000.0, 5_000_000.0, 0.0)));
}

/// An origin-placed curve member whose edge the probe cannot read abstains
/// rather than voting (0,0,0) against georeferenced bodies (#12087 review).
#[test]
fn unreadable_curve_member_edge_does_not_vote_the_origin() {
    let source = member("(0.,0.,0.)", "(10.,0.,0.)", "Edge");
    let unreadable = source.replace("#2=IFCVERTEXPOINT(#1);", "#2=IFCVERTEXPOINT(#99);");
    // An edge type the probe has no arm for (IfcSubedge) abstains as well.
    let subedge = source.replace("#5=IFCEDGE(#2,#4);", "#9=IFCEDGE(#2,#4);#5=IFCSUBEDGE(#2,#4,#9);");
    for source in [unreadable, subedge] {
        let mut decoder = EntityDecoder::new(&source);
        let anchor = GeometryRouter::new().detect_rtc_anchor_for_file(source.as_bytes(), &mut decoder);
        assert_eq!(anchor, None, "no readable vertex, no vote: {source}");
    }
}

/// A curve member whose edge sits in a direct `IfcShapeRepresentation` typed
/// 'Edge' is meshed as a tube, so it votes the RTC as its topology rep does,
/// and abstains the same way when the edge does not read (#12201 follow-up).
#[test]
fn curve_member_edge_in_a_shape_rep_votes_like_its_topology() {
    let shape_rep = |source: String| source.replace("IFCTOPOLOGYREPRESENTATION($,'Reference','Edge'", "IFCSHAPEREPRESENTATION($,'Reference','Edge'");
    let georeferenced = shape_rep(member("(5000000.,5000000.,0.)", "(5000010.,5000000.,0.)", "Edge"));
    let near = shape_rep(member("(0.,0.,0.)", "(10.,0.,0.)", "Edge"));
    let unreadable = near.replace("#2=IFCVERTEXPOINT(#1);", "#2=IFCVERTEXPOINT(#99);");
    // Typed through the identifier (RepresentationType unset), as admission reads it.
    let by_identifier = unreadable.replace("IFCSHAPEREPRESENTATION($,'Reference','Edge'", "IFCSHAPEREPRESENTATION($,'Edge',$");
    // A curve item, not an edge: never meshed, so no (0,0,0) vote either.
    let polyline = near.replace("(#5));", "(#9));#9=IFCPOLYLINE((#1,#3));");
    for (source, expected) in [
        (georeferenced, Some((5_000_000.0, 5_000_000.0, 0.0))),
        (unreadable, None),
        (by_identifier, None),
        (polyline, None),
    ] {
        assert!(source.contains("IFCSHAPEREPRESENTATION"), "{source}");
        let mut decoder = EntityDecoder::new(&source);
        let anchor = GeometryRouter::new().detect_rtc_anchor_for_file(source.as_bytes(), &mut decoder);
        assert_eq!(anchor, expected, "{source}");
    }
}

/// The tube rebase goes through the element frame and the unit scale: a
/// member placed with a 90° turn about Z, and one in millimetres, keep their
/// 10 cm width at 5e6 m (#12087 review).
#[test]
fn georeferenced_curve_member_tube_rebases_in_element_frame_and_units() {
    let rotated = member("(5000000.,5000000.,0.)", "(5000010.,5000000.,0.)", "Edge").replace("$,$,#7", "$,#33,#7")
        + ROTATED_PLACEMENT;
    let millimetres = member("(5000000000.,5000000000.,0.)", "(5000010000.,5000000000.,0.)", "Edge");
    for (source, rtc, scale, spans) in [
        (rotated, (-5_000_000.0, 5_000_000.0, 0.0), 1.0, [0.1, 10.0, 0.1]),
        (millimetres, (5_000_000.0, 5_000_000.0, 0.0), 0.001, [10.0, 0.1, 0.1]),
    ] {
        let mut decoder = EntityDecoder::new(&source);
        let entity = decoder.decode_by_id(8).unwrap();
        let mut router = GeometryRouter::new();
        router.set_unit_scale(scale);
        router.set_rtc_offset(rtc);
        let mesh = router.process_element(&entity, &mut decoder).unwrap();

        let (min, max) = mesh.bounds();
        for (axis, span) in spans.into_iter().enumerate() {
            // Centred on the RTC origin: the offset applied exactly once.
            let low = if span > 1.0 { 0.0 } else { -span / 2.0 };
            assert!((min[axis] - low).abs() < 1e-3 && (max[axis] - min[axis] - span).abs() < 1e-4,
                "scale {scale}: axis {axis} {min:?} {max:?}");
        }
    }
}
