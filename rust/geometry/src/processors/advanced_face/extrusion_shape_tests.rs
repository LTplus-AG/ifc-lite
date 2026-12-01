// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Extruded-surface faces across a closed curve's seam, on composite and
//! indexed swept curves, thin and tall, and within the work budget.

use super::super::plan::lower_face;
use super::tests::{area, mesh, triangles};
use super::{mesh_on_surface, Sweep};
use crate::math::tol;
use crate::{Point3, TessellationQuality, Vector3};
use ifc_lite_core::EntityDecoder;
use std::collections::HashMap;
use std::f64::consts::PI;

/// A cylinder face of radius `r` from angle `a0` to `a1` (degrees) and
/// height `h`, swept from the curve entity `#30` given in `profile` by an
/// open or closed (`closed`) profile. The loop is the bottom arc, the line up
/// at `a1`, the top arc back and the line down at `a0`, counter-clockwise
/// seen from outside.
fn arc_face(r: f64, a0: f64, a1: f64, h: f64, profile: &str, closed: bool) -> String {
    let p = |a: f64, z: f64| format!("({:?},{:?},{z:?})", r * a.to_radians().cos(), r * a.to_radians().sin());
    let kind = if closed { "IFCARBITRARYCLOSEDPROFILEDEF" } else { "IFCARBITRARYOPENPROFILEDEF" };
    format!(
        "#1=IFCADVANCEDFACE((#2),#10,.T.);#2=IFCFACEOUTERBOUND(#3,.T.);\n\
        #10=IFCSURFACEOFLINEAREXTRUSION(#11,$,#12,{h:?});\n\
        #11={kind}(.CURVE.,$,#30);#12=IFCDIRECTION((0.,0.,1.));\n\
        {profile}\
        #3=IFCEDGELOOP((#21,#22,#23,#24));\n\
        #21=IFCORIENTEDEDGE(*,*,#51,.T.);#22=IFCORIENTEDEDGE(*,*,#52,.T.);\n\
        #23=IFCORIENTEDEDGE(*,*,#53,.F.);#24=IFCORIENTEDEDGE(*,*,#54,.T.);\n\
        #51=IFCEDGECURVE(#31,#32,#61,.T.);#52=IFCEDGECURVE(#32,#33,#62,.T.);\n\
        #53=IFCEDGECURVE(#34,#33,#63,.T.);#54=IFCEDGECURVE(#34,#31,#64,.T.);\n\
        #31=IFCVERTEXPOINT(#41);#32=IFCVERTEXPOINT(#42);#33=IFCVERTEXPOINT(#43);#34=IFCVERTEXPOINT(#44);\n\
        #41=IFCCARTESIANPOINT({});#42=IFCCARTESIANPOINT({});#43=IFCCARTESIANPOINT({});#44=IFCCARTESIANPOINT({});\n\
        #61=IFCCIRCLE(#71,{r:?});#62=IFCPOLYLINE((#42,#43));#63=IFCCIRCLE(#72,{r:?});#64=IFCPOLYLINE((#44,#41));\n\
        #71=IFCAXIS2PLACEMENT3D(#81,$,$);#72=IFCAXIS2PLACEMENT3D(#82,$,$);\n\
        #81=IFCCARTESIANPOINT((0.,0.,0.));#82=IFCCARTESIANPOINT((0.,0.,{h:?}));\n",
        p(a0, 0.0),
        p(a1, 0.0),
        p(a1, h),
        p(a0, h),
    )
}

/// The arc of radius `r` from 0 to `a1` degrees as a trimmed circle.
fn trimmed_arc(r: f64, a1: f64) -> String {
    format!(
        "#30=IFCTRIMMEDCURVE(#90,(#91),(#92),.T.,.CARTESIAN.);\n\
        #90=IFCCIRCLE(#93,{r:?});#93=IFCAXIS2PLACEMENT2D(#94,$);#94=IFCCARTESIANPOINT((0.,0.));\n\
        #91=IFCCARTESIANPOINT(({r:?},0.));#92=IFCCARTESIANPOINT(({:?},{:?}));\n",
        r * a1.to_radians().cos(),
        r * a1.to_radians().sin()
    )
}

/// The full unit circle, the closed swept curve of a cylinder.
const CIRCLE: &str = "#30=IFCCIRCLE(#93,1.);#93=IFCAXIS2PLACEMENT2D(#94,$);#94=IFCCARTESIANPOINT((0.,0.));\n";

/// Largest distance of a vertex or triangle centroid from the cylinder of
/// radius `r` about Z, and largest angle (degrees) between a triangle's
/// normal and the outward radial direction.
fn off_cylinder(mesh: &(Vec<f32>, Vec<u32>), r: f64) -> (f64, f64) {
    let off = triangles(mesh).iter().map(|(c, _)| (c.x.hypot(c.y) - r).abs()).fold(0.0, f64::max);
    let off = mesh.0.chunks_exact(3).map(|p| ((p[0] as f64).hypot(p[1] as f64) - r).abs()).fold(off, f64::max);
    let tilt = triangles(mesh)
        .iter()
        .map(|(c, n)| n.dot(&Vector3::new(c.x, c.y, 0.0)) / (n.norm() * c.x.hypot(c.y)))
        .map(|cos| cos.clamp(-1.0, 1.0).acos().to_degrees())
        .fold(0.0, f64::max);
    (off, tilt)
}

/// The face crosses the closed curve's seam (angle 0): -45 to 45 degrees.
/// It spans 90 degrees, not the 270 degrees the other way round, with area
/// (pi / 2) r h = pi and normals out along the radius.
#[test]
fn extruded_face_across_the_seam_keeps_its_extent() {
    let quarter = mesh(&arc_face(1.0, -45.0, 45.0, 2.0, CIRCLE, true));
    assert!((area(&quarter) - PI).abs() < 0.01, "area {}", area(&quarter));
    let angles: Vec<f64> = quarter.0.chunks_exact(3).map(|p| (p[1] as f64).atan2(p[0] as f64).to_degrees()).collect();
    let (lo, hi) = angles.iter().fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), &a| (lo.min(a), hi.max(a)));
    assert!((lo + 45.0).abs() < 1e-3 && (hi - 45.0).abs() < 1e-3, "angular extent {lo}..{hi}, expected -45..45");
    let (off, tilt) = off_cylinder(&quarter, 1.0);
    assert!(off < 0.01 && tilt < 10.0, "off the cylinder by {off}, normal tilt {tilt} deg");
}

/// The side of a full cylinder: a face bounded by the two circles at z = 0
/// and z = 2, each four quarter arcs. Its area is 2 pi r h = 4 pi, and with
/// its two plane caps it closes a shell: every edge is shared by exactly two
/// triangles, once in each direction.
#[test]
fn full_cylinder_side_closes_with_its_caps() {
    let p = |i: usize, z: f64| {
        let a = (i % 4) as f64 * PI / 2.0;
        format!("({:?},{:?},{z:?})", a.cos(), a.sin())
    };
    let mut source = String::from(
        "#1=IFCADVANCEDFACE((#2,#3),#10,.T.);#2=IFCFACEOUTERBOUND(#4,.T.);#3=IFCFACEBOUND(#5,.F.);\n\
        #4=IFCEDGELOOP((#21,#22,#23,#24));#5=IFCEDGELOOP((#25,#26,#27,#28));\n\
        #10=IFCSURFACEOFLINEAREXTRUSION(#11,$,#12,2.);#11=IFCARBITRARYCLOSEDPROFILEDEF(.CURVE.,$,#30);#12=IFCDIRECTION((0.,0.,1.));\n\
        #71=IFCAXIS2PLACEMENT3D(#81,$,$);#72=IFCAXIS2PLACEMENT3D(#82,$,$);\n\
        #81=IFCCARTESIANPOINT((0.,0.,0.));#82=IFCCARTESIANPOINT((0.,0.,2.));#83=IFCDIRECTION((0.,0.,1.));\n\
        #100=IFCADVANCEDFACE((#101),#102,.F.);#101=IFCFACEOUTERBOUND(#4,.F.);#102=IFCPLANE(#71);\n\
        #110=IFCADVANCEDFACE((#111),#112,.T.);#111=IFCFACEOUTERBOUND(#5,.T.);#112=IFCPLANE(#72);\n",
    );
    source.push_str(CIRCLE);
    for (ring, z, circle) in [(0, 0.0, 71), (4, 2.0, 72)] {
        for i in 0..4 {
            let (k, next) = (ring + i, ring + (i + 1) % 4);
            source.push_str(&format!(
                "#{}=IFCORIENTEDEDGE(*,*,#{},.T.);#{}=IFCEDGECURVE(#{},#{},#{},.T.);#{}=IFCCIRCLE(#{circle},1.);\
                #{}=IFCVERTEXPOINT(#{});#{}=IFCCARTESIANPOINT({});\n",
                21 + k,
                51 + k,
                51 + k,
                31 + k,
                31 + next,
                61 + k,
                61 + k,
                31 + k,
                41 + k,
                41 + k,
                p(i, z)
            ));
        }
    }
    let mut decoder = EntityDecoder::new(&source);
    let mut faces = Vec::new();
    for id in [1, 100, 110] {
        let face = decoder.decode_by_id(id).unwrap();
        faces.push(lower_face(&face, &mut decoder, TessellationQuality::Medium, None).unwrap().evaluate().unwrap());
    }
    let side = &faces[0];
    assert!((area(side) - 4.0 * PI).abs() < 0.05, "side area {}, expected 4 pi", area(side));
    let (off, tilt) = off_cylinder(side, 1.0);
    assert!(off < 0.01 && tilt < 10.0, "off the cylinder by {off}, normal tilt {tilt} deg");
    // Weld the three faces' vertices and count each directed edge.
    let mut ids: HashMap<[i64; 3], usize> = HashMap::new();
    let mut edges: HashMap<(usize, usize), i32> = HashMap::new();
    for (positions, indices) in &faces {
        let mut id = |i: u32| {
            let p = &positions[i as usize * 3..i as usize * 3 + 3];
            let key = [0, 1, 2].map(|c| (p[c] as f64 * 1e5).round() as i64);
            let next = ids.len();
            *ids.entry(key).or_insert(next)
        };
        let welded: Vec<usize> = indices.iter().map(|&i| id(i)).collect();
        for t in welded.chunks_exact(3) {
            for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
                *edges.entry((a, b)).or_default() += 1;
            }
        }
    }
    let unpaired = edges.iter().filter(|(&(a, b), &n)| n != 1 || edges.get(&(b, a)) != Some(&1)).count();
    assert_eq!(unpaired, 0, "{unpaired} directed edges of {} are not paired", edges.len());
}

/// The quarter arc as an `IfcCompositeCurve` of one trimmed circle, and as an
/// `IfcIndexedPolyCurve` with one `IfcArcIndex`, sweeps the same quarter
/// cylinder as the trimmed circle: area pi, every triangle on the cylinder.
#[test]
fn composite_and_indexed_swept_curves_follow_the_cylinder() {
    let composite = format!(
        "#30=IFCCOMPOSITECURVE((#95),.F.);#95=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#96);\n{}",
        trimmed_arc(1.0, 90.0).replace("#30=", "#96=")
    );
    let indexed = "#30=IFCINDEXEDPOLYCURVE(#95,(IFCARCINDEX((1,2,3))),.F.);\n\
        #95=IFCCARTESIANPOINTLIST2D(((1.,0.),(0.7071067811865476,0.7071067811865476),(0.,1.)));\n";
    for (name, profile) in [("composite", composite.as_str()), ("indexed", indexed)] {
        let quarter = mesh(&arc_face(1.0, 0.0, 90.0, 2.0, profile, false));
        assert!((area(&quarter) - PI).abs() < 0.01, "{name}: area {}, expected pi", area(&quarter));
        let (off, tilt) = off_cylinder(&quarter, 1.0);
        assert!(off < 0.01 && tilt < 10.0, "{name}: off the cylinder by {off}, normal tilt {tilt} deg");
    }
}

/// A face 3 mm high has no room for an interior row: its triangles join the
/// two sampled arcs directly and face out along the radius, area (pi / 2) h.
/// Swept from the full circle, its columns fall between the loop samples,
/// where an interior row folded the strip.
#[test]
fn thin_extruded_face_faces_outward() {
    let h = 0.003;
    let strip = mesh(&arc_face(1.0, 0.0, 90.0, h, CIRCLE, true));
    let exact = PI / 2.0 * h;
    assert!((area(&strip) / exact - 1.0).abs() < 0.01, "area {} of {exact}", area(&strip));
    let (off, tilt) = off_cylinder(&strip, 1.0);
    assert!(off < 0.01 && tilt < 10.0, "off the cylinder by {off}, normal tilt {tilt} deg");
}

/// A tall face keeps a column of surface points at every curve sample: half
/// a column of radius 0.2 and 3 m high stays within the sampling sagitta of
/// the cylinder instead of spanning it with long flat triangles.
#[test]
fn tall_extruded_face_keeps_its_columns() {
    let half = mesh(&arc_face(0.2, 0.0, 180.0, 3.0, &trimmed_arc(0.2, 180.0), false));
    let exact = PI * 0.2 * 3.0;
    assert!((area(&half) / exact - 1.0).abs() < 0.01, "area {} of {exact}", area(&half));
    let (off, tilt) = off_cylinder(&half, 0.2);
    assert!(off < 0.003 && tilt < 10.0, "off the cylinder by {off}, normal tilt {tilt} deg");
}

/// A face 0.5 mm wide and 2 m high (CATIA writes such slivers between ramp
/// faces, 472_2222 #16286) gets no interior column: one 0.1 mm from its edge
/// would be welded onto that edge downstream and split it from the
/// neighbouring face's.
#[test]
fn sliver_extruded_face_keeps_no_interior_column() {
    // -0.01 to 0.02 degrees round the unit circle: the circle's sample at 0
    // is inside the face, 0.17 mm from its edge.
    let sliver = mesh(&arc_face(1.0, -0.01, 0.02, 2.0, CIRCLE, true));
    assert!(!sliver.1.is_empty());
    for p in sliver.0.chunks_exact(3) {
        let z = p[2] as f64;
        assert!(z.abs() < 1e-6 || (z - 2.0).abs() < 1e-6, "interior vertex {p:?}");
    }
}

/// A straight swept segment is its own curve: a loop 1 m off a 10 m polyline
/// segment is not on the surface, and the face keeps its planar boundary.
#[test]
fn loop_off_a_straight_swept_segment_is_not_on_the_surface() {
    let sweep = Sweep { curve: vec![Point3::origin(), Point3::new(10.0, 0.0, 0.0)], direction: Vector3::z(), arc_chord: 0.0 };
    let ring = |y: f64| vec![Point3::origin(), Point3::new(10.0, 0.0, 0.0), Point3::new(10.0, y, 1.0), Point3::new(0.0, 0.0, 1.0)];
    assert!(mesh_on_surface(&sweep, &[ring(0.0)]).is_some());
    assert!(mesh_on_surface(&sweep, &[ring(1.0)]).is_none());
}

/// A face past the work budget keeps its planar boundary: one whose loop
/// mapping alone is too much, and one whose interior is. The same strip
/// smaller is meshed.
#[test]
fn extruded_face_past_the_work_budget_stays_planar() {
    // A sine strip 1 high: the curve's `n` samples, and a loop through every
    // `stride`-th of them at w = 0 and w = 1.
    let strip = |n: usize, stride: usize| {
        let curve: Vec<Point3<f64>> = (0..n).map(|i| 20.0 * i as f64 / (n - 1) as f64).map(|x| Point3::new(x, x.sin(), 0.0)).collect();
        let side: Vec<Point3<f64>> = curve.iter().copied().step_by(stride).collect();
        let ring: Vec<Point3<f64>> = side.iter().copied().chain(side.iter().rev().map(|p| p + Vector3::z())).collect();
        assert!(ring.len() <= crate::math::tol::FACE_MAX_LOOP_POINTS);
        (Sweep { curve, direction: Vector3::z(), arc_chord: 0.0 }, ring)
    };
    let (sweep, ring) = strip(200, 1);
    assert!(mesh_on_surface(&sweep, &[ring]).is_some());
    // Mapping: 4000 loop points times 19999 spans, about 8e7.
    let (sweep, ring) = strip(20_000, 10);
    assert!((ring.len() * (sweep.curve.len() - 1)) as u64 > tol::EXTRUSION_FACE_MAX_WORK);
    assert!(mesh_on_surface(&sweep, &[ring]).is_none());
    // Mapping 6000 times 2999, about 1.8e7, passes; the interior then tests
    // 6000 loop points against at least 12000 triangles, 7.2e7.
    let (sweep, ring) = strip(3000, 1);
    assert!((ring.len() * (sweep.curve.len() - 1)) as u64 <= tol::EXTRUSION_FACE_MAX_WORK);
    assert!(mesh_on_surface(&sweep, &[ring]).is_none());
}
