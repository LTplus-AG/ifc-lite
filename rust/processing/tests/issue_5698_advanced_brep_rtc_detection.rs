// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #5698: an identity-placed `IfcAdvancedBrep` at national-grid magnitude
//! must drive RTC detection like a faceted Brep does. Without a vote the
//! model is never rebased, the rebase hook never runs, and the 12 x 7 mm
//! patch below collapses onto one f32 value per axis (ULP 0.25 m at LV95).

use ifc_lite_processing::process_geometry;

const X: f64 = 2_600_000.4;
const Y: f64 = 1_200_000.3;
const DX: f64 = 0.012;
const DY: f64 = 0.007;

fn model() -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('','2026-01-01T00:00:00',(''),(''),'t','t','');\n\
         FILE_SCHEMA(('IFC4X3_ADD2'));\nENDSEC;\nDATA;\n\
         #1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#2=IFCUNITASSIGNMENT((#1));\n\
         #3=IFCCARTESIANPOINT((0.,0.,0.));\n#4=IFCAXIS2PLACEMENT3D(#3,$,$);\n\
         #5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);\n\
         #6=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);\n\
         #7=IFCPROJECT('01tEAnIV5BixApwp1YzpwS',$,'t',$,$,$,$,(#5),#2);\n\
         #10=IFCCARTESIANPOINT(({X:.6},{Y:.6},0.));\n\
         #11=IFCCARTESIANPOINT(({x1:.6},{Y:.6},0.));\n\
         #12=IFCCARTESIANPOINT(({x1:.6},{y1:.6},0.));\n\
         #13=IFCCARTESIANPOINT(({X:.6},{y1:.6},0.));\n\
         #20=IFCPOLYLOOP((#10,#11,#12,#13));\n#21=IFCFACEOUTERBOUND(#20,.T.);\n\
         #22=IFCBSPLINESURFACEWITHKNOTS(1,1,((#10,#13),(#11,#12)),.UNSPECIFIED.,\
         .F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);\n\
         #23=IFCADVANCEDFACE((#21),#22,.T.);\n#24=IFCCLOSEDSHELL((#23));\n\
         #25=IFCADVANCEDBREP(#24);\n\
         #26=IFCSHAPEREPRESENTATION(#6,'Body','AdvancedBrep',(#25));\n\
         #27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));\n\
         #28=IFCLOCALPLACEMENT($,#4);\n\
         #29=IFCBUILDINGELEMENTPROXY('11tEAnIV5BixApwp1YzpwS',$,'patch',$,$,#28,#27,$,$);\n\
         ENDSEC;\nEND-ISO-10303-21;\n",
        x1 = X + DX,
        y1 = Y + DY,
    )
}

/// Euclidean distance, in metres.
fn distance(a: [f64; 3], b: [f64; 3]) -> f64 {
    (0..3).map(|k| (a[k] - b[k]).powi(2)).sum::<f64>().sqrt()
}

/// The worst, over every corner, of its distance to the nearest vertex.
fn worst_lost_corner(corners: &[[f64; 3]], vertices: &[[f64; 3]]) -> f64 {
    corners
        .iter()
        .map(|c| {
            vertices
                .iter()
                .map(|v| distance(*c, *v))
                .fold(f64::INFINITY, f64::min)
        })
        .fold(0.0, f64::max)
}

/// The worst, over every vertex, of its distance to the authored patch (the
/// `[X, X + DX] x [Y, Y + DY]` rectangle at z = 0). Distance to the rectangle,
/// not to its corners, so a tessellation that samples the interior still
/// passes.
fn worst_stray_vertex(vertices: &[[f64; 3]]) -> f64 {
    let outside = |v: f64, lo: f64, hi: f64| (lo - v).max(v - hi).max(0.0);
    vertices
        .iter()
        .map(|v| {
            distance(
                [outside(v[0], X, X + DX), outside(v[1], Y, Y + DY), v[2]],
                [0.0; 3],
            )
        })
        .fold(0.0, f64::max)
}

#[test]
fn issue_5698_identity_placed_advanced_brep_is_rebased() {
    let result = process_geometry(&model());
    let rtc = result.frame.rtc_offset();
    assert!(
        (rtc.0 - X).abs() < 10.0 && (rtc.1 - Y).abs() < 10.0 && rtc.2.abs() < 10.0,
        "the AdvancedBrep's own vertices must drive RTC detection, got {rtc:?}"
    );
    let rtc = [rtc.0, rtc.1, rtc.2];
    let world: Vec<[f64; 3]> = result
        .meshes
        .iter()
        .flat_map(|mesh| {
            mesh.positions
                .chunks_exact(3)
                .map(move |p| [0, 1, 2].map(|axis| p[axis] as f64 + mesh.origin[axis] + rtc[axis]))
        })
        .collect();
    assert!(!world.is_empty(), "the patch must mesh");
    // Both distance checks below fold with `f64::min`/`f64::max`, which drop a
    // NaN operand: a NaN vertex would read as distance 0 and pass them. Reject
    // non-finite vertices first.
    let non_finite = world.iter().find(|v| v.iter().any(|c| !c.is_finite()));
    assert!(
        non_finite.is_none(),
        "a patch vertex is not finite: {non_finite:?}"
    );
    let corners = [
        [X, Y, 0.0],
        [X + DX, Y, 0.0],
        [X + DX, Y + DY, 0.0],
        [X, Y + DY, 0.0],
    ];
    // Both directions, in 3D: every corner is on a vertex (nothing lost), and
    // every vertex is on the patch (nothing collapsed onto a neighbouring f32
    // value or lifted off the z = 0 plane). A one-way "some vertex near each
    // corner" check passes a mesh with stray vertices, and an x/y-only check
    // a wrong z.
    let lost = worst_lost_corner(&corners, &world);
    assert!(
        lost < 1e-4,
        "a corner of the 12 x 7 mm patch is {lost} m from every vertex"
    );
    let stray = worst_stray_vertex(&world);
    assert!(
        stray < 1e-4,
        "a patch vertex is {stray} m off the authored patch"
    );
}
