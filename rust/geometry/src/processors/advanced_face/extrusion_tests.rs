// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Faces on an `IfcSurfaceOfLinearExtrusion` follow the swept curve.

use super::super::plan::lower_face;
use crate::TessellationQuality;
use ifc_lite_core::EntityDecoder;
use nalgebra::Vector3;
use std::f64::consts::PI;

const MEDIUM: TessellationQuality = TessellationQuality::Medium;

/// A quarter cylinder of radius 1 and height 2: the arc from (1,0) to (0,1)
/// in the XY plane, extruded along +Z. `profile` is the swept profile's curve
/// entity `#30`; the face loop is the two arcs and the two vertical lines,
/// wound counter-clockwise seen from outside (along C' x d).
fn quarter_cylinder(profile: &str, same_sense: &str, position: &str) -> String {
    format!(
        "#1=IFCADVANCEDFACE((#2),#10,{same_sense});#2=IFCFACEOUTERBOUND(#3,.T.);\n\
        #10=IFCSURFACEOFLINEAREXTRUSION(#11,{position},#12,2.);\n\
        #11=IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#30);#12=IFCDIRECTION((0.,0.,1.));\n\
        {profile}\
        #3=IFCEDGELOOP((#21,#22,#23,#24));\n\
        #21=IFCORIENTEDEDGE(*,*,#51,.T.);#22=IFCORIENTEDEDGE(*,*,#52,.T.);\n\
        #23=IFCORIENTEDEDGE(*,*,#53,.F.);#24=IFCORIENTEDEDGE(*,*,#54,.T.);\n\
        #51=IFCEDGECURVE(#31,#32,#61,.T.);#52=IFCEDGECURVE(#32,#33,#62,.T.);\n\
        #53=IFCEDGECURVE(#34,#33,#63,.T.);#54=IFCEDGECURVE(#34,#31,#64,.T.);\n\
        #31=IFCVERTEXPOINT(#41);#32=IFCVERTEXPOINT(#42);#33=IFCVERTEXPOINT(#43);#34=IFCVERTEXPOINT(#44);\n\
        #41=IFCCARTESIANPOINT((1.,0.,0.));#42=IFCCARTESIANPOINT((0.,1.,0.));\n\
        #43=IFCCARTESIANPOINT((0.,1.,2.));#44=IFCCARTESIANPOINT((1.,0.,2.));\n\
        #61=IFCCIRCLE(#71,1.);#62=IFCPOLYLINE((#42,#43));#63=IFCCIRCLE(#72,1.);#64=IFCPOLYLINE((#44,#41));\n\
        #71=IFCAXIS2PLACEMENT3D(#81,$,$);#72=IFCAXIS2PLACEMENT3D(#82,$,$);\n\
        #81=IFCCARTESIANPOINT((0.,0.,0.));#82=IFCCARTESIANPOINT((0.,0.,2.));\n"
    )
}

/// The swept curve as a trimmed circle, Trim1 (1,0) to Trim2 (0,1).
const ARC: &str = "#30=IFCTRIMMEDCURVE(#90,(#91,IFCPARAMETERVALUE(0.)),(#92,IFCPARAMETERVALUE(90.)),.T.,.CARTESIAN.);\n\
    #90=IFCCIRCLE(#93,1.);#93=IFCAXIS2PLACEMENT2D(#94,$);#94=IFCCARTESIANPOINT((0.,0.));\n\
    #91=IFCCARTESIANPOINT((1.,0.));#92=IFCCARTESIANPOINT((0.,1.));\n";

pub(super) fn mesh(source: &str) -> (Vec<f32>, Vec<u32>) {
    let mut decoder = EntityDecoder::new(source);
    let face = decoder.decode_by_id(1).unwrap();
    lower_face(&face, &mut decoder, MEDIUM, None).unwrap().evaluate().unwrap()
}

fn vertex(positions: &[f32], i: u32) -> Vector3<f64> {
    let b = i as usize * 3;
    Vector3::new(positions[b] as f64, positions[b + 1] as f64, positions[b + 2] as f64)
}

/// Each triangle's centroid and its (unnormalised, twice-area) normal.
pub(super) fn triangles((positions, indices): &(Vec<f32>, Vec<u32>)) -> Vec<(Vector3<f64>, Vector3<f64>)> {
    indices
        .chunks_exact(3)
        .map(|t| {
            let (a, b, c) = (vertex(positions, t[0]), vertex(positions, t[1]), vertex(positions, t[2]));
            ((a + b + c) / 3.0, (b - a).cross(&(c - a)))
        })
        .collect()
}

pub(super) fn area(mesh: &(Vec<f32>, Vec<u32>)) -> f64 {
    triangles(mesh).iter().map(|(_, n)| n.norm() * 0.5).sum()
}

/// The probe: the quarter cylinder's area is (pi / 2) * r * h = pi. Lowered
/// as a plane, the face was its flat chord polygon (area 2 * sqrt(2) at
/// best), drawn up to 1 - sqrt(2) / 2 off the surface.
#[test]
fn extruded_arc_face_follows_the_cylinder() {
    let quarter = mesh(&quarter_cylinder(ARC, ".T.", "$"));
    let got = area(&quarter);
    assert!((got - PI).abs() < 0.01, "area {got}, expected pi");
    // Every vertex is on the cylinder and inside the face's extent.
    for p in quarter.0.chunks_exact(3) {
        let (x, y, z) = (p[0] as f64, p[1] as f64, p[2] as f64);
        assert!((x.hypot(y) - 1.0).abs() < 1e-5, "vertex {p:?} is off the cylinder");
        assert!(x > -1e-6 && y > -1e-6 && (-1e-6..=2.0 + 1e-6).contains(&z), "vertex {p:?} outside the face");
    }
    // Triangle centroids lie within the chord sagitta of a fine sampling.
    for (c, _) in triangles(&quarter) {
        assert!(1.0 - c.x.hypot(c.y) < 0.01, "triangle centroid {c:?} cuts across the cylinder");
    }
}

/// The loops' winding is the face's sense, as on a plane face. A valid face
/// (loop counter-clockwise about `C' x d` times SameSense) winds the same
/// either way; a face whose SameSense disagrees with its loop, as CATIA
/// writes some ramp faces (472_2222 #16773), follows the loop, which is what
/// agrees with its neighbours.
#[test]
fn extruded_face_winds_with_its_loop() {
    for (bound, sense, outward) in [(".T.", ".T.", true), (".F.", ".F.", false), (".T.", ".F.", true), (".F.", ".T.", false)] {
        let source = quarter_cylinder(ARC, sense, "$").replace("IFCFACEOUTERBOUND(#3,.T.)", &format!("IFCFACEOUTERBOUND(#3,{bound})"));
        let quarter = mesh(&source);
        assert!(!quarter.1.is_empty());
        assert!((area(&quarter) - PI).abs() < 0.01, "bound {bound}, SameSense {sense}: area {}", area(&quarter));
        for (c, n) in triangles(&quarter) {
            let radial = Vector3::new(c.x, c.y, 0.0);
            assert_eq!(n.dot(&radial) > 0.0, outward, "bound {bound}, SameSense {sense}: normal {n:?} at {c:?}");
        }
    }
}

/// The swept curve is given in the surface's Position frame. The same arc
/// authored about a centre at (-5, 0) and placed by Position at (5, 0) is
/// the same cylinder.
#[test]
fn extruded_face_reads_its_curve_in_the_position_frame() {
    let shifted = ARC.replace("#94=IFCCARTESIANPOINT((0.,0.))", "#94=IFCCARTESIANPOINT((-5.,0.))")
        .replace("#91=IFCCARTESIANPOINT((1.,0.))", "#91=IFCCARTESIANPOINT((-4.,0.))")
        .replace("#92=IFCCARTESIANPOINT((0.,1.))", "#92=IFCCARTESIANPOINT((-5.,1.))");
    let position = "#95=IFCAXIS2PLACEMENT3D(#96,$,$);#96=IFCCARTESIANPOINT((5.,0.,0.));\n";
    let quarter = mesh(&quarter_cylinder(&format!("{shifted}{position}"), ".T.", "#95"));
    assert!((area(&quarter) - PI).abs() < 0.01, "area {}", area(&quarter));
    for p in quarter.0.chunks_exact(3) {
        assert!(((p[0] as f64).hypot(p[1] as f64) - 1.0).abs() < 1e-5, "vertex {p:?} is off the cylinder");
    }
}

/// An oblique direction and a B-spline swept curve, as CATIA writes its ramp
/// faces: the parabola y = x(2 - x) for x in [0, 2], extruded along
/// (0, 0.6, 0.8) by 1. The face is the parallelogram strip, area = arc length
/// of the parabola times the strip's width perpendicular to the curve.
#[test]
fn oblique_extrusion_of_a_bspline_curve_lies_on_its_surface() {
    let profile = "#30=IFCBSPLINECURVEWITHKNOTS(2,(#97,#98,#99),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);\n\
        #97=IFCCARTESIANPOINT((0.,0.));#98=IFCCARTESIANPOINT((1.,2.));#99=IFCCARTESIANPOINT((2.,0.));\n";
    let mut source = quarter_cylinder(profile, ".T.", "$").replace("#12=IFCDIRECTION((0.,0.,1.))", "#12=IFCDIRECTION((0.,0.6,0.8))");
    // Loop: the parabola at w = 0 and at w = 1 (shifted by d), joined by
    // straight edges along d.
    for (from, to) in [
        ("#42=IFCCARTESIANPOINT((0.,1.,0.))", "#42=IFCCARTESIANPOINT((2.,0.,0.))"),
        ("#41=IFCCARTESIANPOINT((1.,0.,0.))", "#41=IFCCARTESIANPOINT((0.,0.,0.))"),
        ("#43=IFCCARTESIANPOINT((0.,1.,2.))", "#43=IFCCARTESIANPOINT((2.,0.6,0.8))"),
        ("#44=IFCCARTESIANPOINT((1.,0.,2.))", "#44=IFCCARTESIANPOINT((0.,0.6,0.8))"),
        ("#61=IFCCIRCLE(#71,1.)", "#61=IFCBSPLINECURVEWITHKNOTS(2,(#41,#101,#42),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)"),
        ("#63=IFCCIRCLE(#72,1.)", "#63=IFCBSPLINECURVEWITHKNOTS(2,(#44,#102,#43),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)"),
    ] {
        source = source.replace(from, to);
    }
    source.push_str("#101=IFCCARTESIANPOINT((1.,2.,0.));#102=IFCCARTESIANPOINT((1.,2.6,0.8));\n");
    let strip = mesh(&source);
    // Surface area of C(u) + w d, w in [0, 1]: integral of |C'(x) x d| dx.
    let d = Vector3::new(0.0, 0.6, 0.8);
    let n = 20_000;
    let expected: f64 = (0..n)
        .map(|i| {
            let x = 2.0 * (i as f64 + 0.5) / n as f64;
            Vector3::new(1.0, 2.0 - 2.0 * x, 0.0).cross(&d).norm() * 2.0 / n as f64
        })
        .sum();
    let got = area(&strip);
    assert!((got - expected).abs() < 0.01 * expected, "area {got}, expected {expected}");
    // Every vertex lies on the surface: back along d to z = 0 it is on the parabola.
    for p in strip.0.chunks_exact(3) {
        let (x, y, z) = (p[0] as f64, p[1] as f64, p[2] as f64);
        let w = z / 0.8;
        let (x0, y0) = (x, y - 0.6 * w);
        assert!((y0 - x0 * (2.0 - x0)).abs() < 1e-4, "vertex {p:?} is off the surface");
    }
}
