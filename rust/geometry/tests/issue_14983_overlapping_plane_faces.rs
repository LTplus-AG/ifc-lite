// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14983: some exporters write a plane face with a round opening as two
//! filled faces on top of each other. Were such a solid closed at its round
//! seams, the per-element pass would turn the two against each other and they
//! would flicker, so the solid keeps its even steps and its open seams.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{orient_mesh_outward, GeometryRouter, Mesh};
use std::fmt::Write;

/// How the top of the plate and the opening of its round recess are written.
#[derive(Clone, Copy, PartialEq)]
enum Top {
    /// One face with a hole.
    Hole,
    /// Two filled faces.
    Filled,
}

/// A plate 0.4 x 0.4 x 0.1 m with a round recess of radius 0.1 m, 0.05 m deep.
/// `round` is the recess's surface.
fn plate(top: Top, round: &str) -> String {
    let mut s = String::from(
        "#4=IFCCARTESIANPOINT((0.,0.,0.));#5=IFCDIRECTION((0.,0.,1.));#6=IFCDIRECTION((1.,0.,0.));\n\
         #7=IFCAXIS2PLACEMENT3D(#4,#5,#6);#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#7,$);\n\
         #9=IFCPLANE(#7);#10=IFCCYLINDRICALSURFACE(#7,0.1);#11=IFCAXIS1PLACEMENT(#4,#5);\n\
         #12=IFCCARTESIANPOINT((0.1,0.,0.05));#13=IFCCARTESIANPOINT((0.1,0.,0.1));\n\
         #14=IFCPOLYLINE((#12,#13));#15=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#14);\n\
         #16=IFCSURFACEOFREVOLUTION(#15,$,#11);\n\
         #17=IFCCARTESIANPOINT((0.,0.,0.05));#18=IFCAXIS2PLACEMENT3D(#17,#5,#6);#19=IFCCIRCLE(#18,0.1);\n\
         #20=IFCCARTESIANPOINT((0.,0.,0.1));#31=IFCAXIS2PLACEMENT3D(#20,#5,#6);#32=IFCCIRCLE(#31,0.1);\n\
         #33=IFCVERTEXPOINT(#12);#34=IFCVERTEXPOINT(#13);\n\
         #35=IFCEDGECURVE(#33,#33,#19,.T.);#36=IFCEDGECURVE(#34,#34,#32,.T.);#37=IFCEDGECURVE(#33,#34,$,.T.);\n",
    );
    let corner = |i: usize| [(-0.2, -0.2), (0.2, -0.2), (0.2, 0.2), (-0.2, 0.2)][i % 4];
    for i in 0..4 {
        let ((x, y), next) = (corner(i), (i + 1) % 4);
        writeln!(
            s,
            "#{}=IFCCARTESIANPOINT(({x:?},{y:?},0.));#{}=IFCVERTEXPOINT(#{});\n\
             #{}=IFCCARTESIANPOINT(({x:?},{y:?},0.1));#{}=IFCVERTEXPOINT(#{});\n\
             #{}=IFCEDGECURVE(#{},#{},$,.T.);#{}=IFCEDGECURVE(#{},#{},$,.T.);#{}=IFCEDGECURVE(#{},#{},$,.T.);",
            40 + i, 50 + i, 40 + i, 60 + i, 70 + i, 60 + i,
            80 + i, 50 + i, 50 + next, 90 + i, 70 + i, 70 + next, 100 + i, 50 + i, 70 + i,
        )
        .unwrap();
    }
    let mut next = 200;
    let mut bound = |s: &mut String, kind: &str, edges: &[(usize, bool)]| {
        let mut list = Vec::new();
        for (edge, forward) in edges {
            let sense = if *forward { "T" } else { "F" };
            writeln!(s, "#{next}=IFCORIENTEDEDGE(*,*,#{edge},.{sense}.);").unwrap();
            list.push(format!("#{next}"));
            next += 1;
        }
        writeln!(s, "#{next}=IFCEDGELOOP(({}));#{}={kind}(#{next},.T.);", list.join(","), next + 1).unwrap();
        next += 2;
        next - 1
    };
    let mut faces = Vec::new();
    let outer = "IFCFACEOUTERBOUND";
    faces.push((vec![bound(&mut s, outer, &[(83, false), (82, false), (81, false), (80, false)])], "#9"));
    for i in 0..4 {
        let sides = [(80 + i, true), (100 + (i + 1) % 4, true), (90 + i, false), (100 + i, false)];
        faces.push((vec![bound(&mut s, outer, &sides)], "#9"));
    }
    let mut lid = vec![bound(&mut s, outer, &[(90, true), (91, true), (92, true), (93, true)])];
    if top == Top::Hole {
        lid.push(bound(&mut s, "IFCFACEBOUND", &[(36, false)]));
    } else {
        faces.push((vec![bound(&mut s, "IFCFACEBOUND", &[(36, true)])], "#9"));
    }
    faces.push((lid, "#9"));
    faces.push((vec![bound(&mut s, outer, &[(35, true)])], "#9"));
    let wall = [(35, false), (37, true), (36, true), (37, false)];
    faces.push((vec![bound(&mut s, outer, &wall)], round));

    let mut ids = Vec::new();
    for (i, (bounds, surface)) in faces.iter().enumerate() {
        let bounds: Vec<_> = bounds.iter().map(|id| format!("#{id}")).collect();
        let sense = if *surface == "#9" { "T" } else { "F" };
        writeln!(s, "#{}=IFCADVANCEDFACE(({}),{surface},.{sense}.);", 900 + i, bounds.join(",")).unwrap();
        ids.push(format!("#{}", 900 + i));
    }
    writeln!(
        s,
        "#21=IFCCLOSEDSHELL(({}));#22=IFCADVANCEDBREP(#21);\n\
         #23=IFCSHAPEREPRESENTATION(#8,'Body','AdvancedBrep',(#22));#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n\
         #25=IFCLOCALPLACEMENT($,#7);#26=IFCMEMBER('0000000000000000000002',$,'plate',$,$,#25,#24,$,$);",
        ids.join(",")
    )
    .unwrap();
    s
}

/// The plate as the viewer gets it: read, then turned outward.
fn mesh(top: Top, round: &str) -> Mesh {
    let source = plate(top, round);
    let mut decoder = EntityDecoder::new(&source);
    decoder.seed_unit_scales(1.0, 1.0);
    let member = decoder.decode_by_id(26).unwrap();
    let mut mesh = GeometryRouter::new().process_element(&member, &mut decoder).expect("the plate meshes");
    orient_mesh_outward(&mut mesh);
    mesh
}

/// Upward and downward area in the plane of the plate's top, and the number
/// of triangles of the round wall.
fn measure(mesh: &Mesh) -> (f64, f64, usize) {
    let (mut up, mut down, mut wall) = (0.0, 0.0, 0);
    for t in mesh.indices.chunks_exact(3) {
        let p = [0, 1, 2].map(|k| {
            let at = 3 * t[k] as usize;
            [0, 1, 2].map(|a| f64::from(mesh.positions[at + a]) + mesh.origin[a])
        });
        let twice = (p[1][0] - p[0][0]) * (p[2][1] - p[0][1]) - (p[1][1] - p[0][1]) * (p[2][0] - p[0][0]);
        if p.iter().all(|q| (q[2] - 0.1).abs() < 1e-5) {
            if twice > 0.0 { up += 0.5 * twice } else { down -= 0.5 * twice }
        } else if twice.abs() < 1e-9 && p.iter().all(|q| (q[0].hypot(q[1]) - 0.1).abs() < 1e-4) {
            wall += 1;
        }
    }
    (up, down, wall)
}

#[test]
fn issue_14983_faces_filled_on_top_of_each_other_keep_their_facing() {
    for (what, round, triangles) in [("cylinder", "#10", 64), ("revolution", "#16", 72)] {
        let (up, down, wall) = measure(&mesh(Top::Filled, round));
        assert!(up > 0.16 + 0.03 && down < 1e-6, "{what}: {up} m2 up and {down} m2 down in the top plane");
        assert_eq!(wall, triangles, "{what}: the wall keeps its even steps");
    }
}

#[test]
fn issue_14983_the_same_plate_with_a_real_hole_closes() {
    for (what, round) in [("cylinder", "#10"), ("revolution", "#16")] {
        let mesh = mesh(Top::Hole, round);
        let edges = EdgeLedger::build(&mesh, VertexKey::GridMul(1e5), Degenerate::Reject);
        assert!(!edges.rejected() && !edges.is_empty() && edges.strictly_paired(), "{what}: the plate closes");
        let (up, down, wall) = measure(&mesh);
        assert!((0.12..0.16 - 0.03).contains(&up) && down < 1e-6, "{what}: {up} m2 up, {down} m2 down");
        assert_eq!(wall, 60, "{what}: the wall steps with its rims");
    }
}
