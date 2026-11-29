// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Curved B-spline faces trimmed by their bounds.

use super::super::bspline_plan::lower_bspline;
use super::super::plan::lower_face;
use super::super::take_face_refused;
use crate::TessellationQuality;
use ifc_lite_core::EntityDecoder;
use nalgebra::Vector3;

const MEDIUM: TessellationQuality = TessellationQuality::Medium;

/// The arch `z = 2x - x^2` over `0 <= x <= 2`, `0 <= y <= 2` (degree 2 in u
/// along x, degree 1 in v along y), Su x Sv pointing up. `#100` onwards is
/// free for the face and its loops.
const ARCH: &str = "#10=IFCBSPLINESURFACEWITHKNOTS(2,1,((#11,#12),(#13,#14),(#15,#16)),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);\n\
    #11=IFCCARTESIANPOINT((0.,0.,0.));#12=IFCCARTESIANPOINT((0.,2.,0.));\n\
    #13=IFCCARTESIANPOINT((1.,0.,2.));#14=IFCCARTESIANPOINT((1.,2.,2.));\n\
    #15=IFCCARTESIANPOINT((2.,0.,0.));#16=IFCCARTESIANPOINT((2.,2.,0.));\n";

/// The arch's face bounded by its loop at `0 <= y <= 1`: two parabola edges
/// as B-spline curves and two straight polyline edges, as
/// `tools/ifcopenshell_reference/spec_probes/curved_bspline_trim.ifc` writes it.
fn half_arch(same_sense: &str) -> String {
    format!(
        "{ARCH}#1=IFCADVANCEDFACE((#2),#10,{same_sense});#2=IFCFACEOUTERBOUND(#3,.T.);\n\
        #3=IFCEDGELOOP((#21,#22,#23,#24));\n\
        #21=IFCORIENTEDEDGE(*,*,#51,.T.);#22=IFCORIENTEDEDGE(*,*,#52,.T.);\n\
        #23=IFCORIENTEDEDGE(*,*,#53,.T.);#24=IFCORIENTEDEDGE(*,*,#54,.T.);\n\
        #51=IFCEDGECURVE(#31,#32,#61,.T.);#52=IFCEDGECURVE(#32,#33,#62,.T.);\n\
        #53=IFCEDGECURVE(#33,#34,#63,.T.);#54=IFCEDGECURVE(#34,#31,#64,.T.);\n\
        #31=IFCVERTEXPOINT(#41);#32=IFCVERTEXPOINT(#42);#33=IFCVERTEXPOINT(#43);#34=IFCVERTEXPOINT(#44);\n\
        #41=IFCCARTESIANPOINT((0.,0.,0.));#42=IFCCARTESIANPOINT((2.,0.,0.));\n\
        #43=IFCCARTESIANPOINT((2.,1.,0.));#44=IFCCARTESIANPOINT((0.,1.,0.));\n\
        #61=IFCBSPLINECURVEWITHKNOTS(2,(#41,#71,#42),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);\n\
        #62=IFCPOLYLINE((#42,#43));\n\
        #63=IFCBSPLINECURVEWITHKNOTS(2,(#43,#72,#44),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);\n\
        #64=IFCPOLYLINE((#44,#41));\n\
        #71=IFCCARTESIANPOINT((1.,0.,2.));#72=IFCCARTESIANPOINT((1.,1.,2.));\n"
    )
}

/// A face on the surface `#10` of `surface` bounded by polyloops of the
/// given points, the first an outer bound and the rest holes.
fn polyloop_face(surface: &str, rings: &[Vec<[f64; 3]>]) -> String {
    let mut out = String::from(surface);
    let mut next = 1000;
    let mut bounds = Vec::new();
    for (k, ring) in rings.iter().enumerate() {
        let mut ids = Vec::new();
        for p in ring {
            out.push_str(&format!("#{next}=IFCCARTESIANPOINT(({:?},{:?},{:?}));\n", p[0], p[1], p[2]));
            ids.push(format!("#{next}"));
            next += 1;
        }
        let (loop_id, bound_id) = (next, next + 1);
        next += 2;
        let kind = if k == 0 { "IFCFACEOUTERBOUND" } else { "IFCFACEBOUND" };
        out.push_str(&format!("#{loop_id}=IFCPOLYLOOP(({}));\n#{bound_id}={kind}(#{loop_id},.T.);\n", ids.join(",")));
        bounds.push(format!("#{bound_id}"));
    }
    out.push_str(&format!("#1=IFCADVANCEDFACE(({}),#10,.T.);\n", bounds.join(",")));
    out
}

fn arch_point(x: f64, y: f64) -> [f64; 3] {
    [x, y, 2.0 * x - x * x]
}

fn mesh(source: &str, rtc: Option<(f64, f64, f64)>) -> (Vec<f32>, Vec<u32>) {
    let mut decoder = EntityDecoder::new(source);
    let face = decoder.decode_by_id(1).unwrap();
    lower_face(&face, &mut decoder, MEDIUM, rtc).unwrap().evaluate().unwrap()
}

/// The surface `#10` tessellated over its whole domain, as before trimming.
fn untrimmed(source: &str) -> (Vec<f32>, Vec<u32>) {
    let mut decoder = EntityDecoder::new(source);
    let surface = decoder.decode_by_id(10).unwrap();
    let weights = (surface.ifc_type == ifc_lite_core::IfcType::IfcRationalBSplineSurfaceWithKnots)
        .then(|| super::super::parse_rational_weights(&surface).unwrap());
    lower_bspline(&surface, &mut decoder, weights, MEDIUM, (0.0, 0.0, 0.0)).unwrap().evaluate().unwrap()
}

fn normals(positions: &[f32], indices: &[u32]) -> Vec<Vector3<f64>> {
    let at = |i: u32| {
        let b = i as usize * 3;
        Vector3::new(positions[b] as f64, positions[b + 1] as f64, positions[b + 2] as f64)
    };
    indices.chunks_exact(3).map(|t| (at(t[1]) - at(t[0])).cross(&(at(t[2]) - at(t[0])))).collect()
}

fn area((positions, indices): &(Vec<f32>, Vec<u32>)) -> f64 {
    normals(positions, indices).iter().map(|n| n.norm() * 0.5).sum()
}

/// `(min, max)` of coordinate `axis` over the vertices triangles use.
fn extent((positions, indices): &(Vec<f32>, Vec<u32>), axis: usize) -> (f64, f64) {
    indices.iter().map(|&i| positions[i as usize * 3 + axis] as f64).fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), x| (lo.min(x), hi.max(x)))
}

/// `sqrt(1 + (2 - 2x)^2)` integrated over `x`: the arch's arc length.
fn arch_arc(x0: f64, x1: f64) -> f64 {
    let f = |w: f64| (w * (1.0 + w * w).sqrt() + w.asinh()) / 2.0;
    (f(2.0 - 2.0 * x0) - f(2.0 - 2.0 * x1)) / 2.0
}

/// The probe: the loop keeps `0 <= y <= 1` of the arch, area
/// `sqrt(5) + asinh(2) / 2`. The whole surface (y up to 2, twice the area)
/// was drawn before.
#[test]
fn curved_bspline_face_is_trimmed_to_its_loop() {
    let trimmed = mesh(&half_arch(".T."), None);
    let expected = 5f64.sqrt() + 2f64.asinh() / 2.0;
    assert!((expected - arch_arc(0.0, 2.0)).abs() < 1e-12);
    let got = area(&trimmed);
    assert!((got - expected).abs() < 0.01, "trimmed area {got}, expected {expected}");
    let (y_lo, y_hi) = extent(&trimmed, 1);
    assert!(y_lo >= -1e-6 && y_hi <= 1.0 + 1e-6, "y spans {y_lo}..{y_hi}, not 0..1");
    // Interior vertices lie on the surface.
    for p in trimmed.0.chunks_exact(3) {
        let (x, z) = (p[0] as f64, p[2] as f64);
        assert!((z - (2.0 * x - x * x)).abs() < 1e-5, "vertex {p:?} is off the arch");
    }
}

#[test]
fn trimmed_curved_bspline_face_winds_along_su_cross_sv_and_same_sense_reverses_it() {
    for (sense, up) in [(".T.", true), (".F.", false)] {
        let (positions, indices) = mesh(&half_arch(sense), None);
        assert!(!indices.is_empty());
        for n in normals(&positions, &indices) {
            assert_eq!(n.z > 0.0, up, "SameSense={sense}: normal {n:?}");
        }
    }
}

/// A loop round the whole parameter domain is the untrimmed grid, bit for bit.
#[test]
fn loop_round_the_whole_domain_keeps_the_untrimmed_grid() {
    let source = polyloop_face(ARCH, &[vec![arch_point(0., 0.), arch_point(1., 0.), arch_point(2., 0.), arch_point(2., 2.), arch_point(1., 2.), arch_point(0., 2.)]]);
    assert_eq!(mesh(&source, None), untrimmed(&source));
}

/// A hole bound is cut out: the holed face and a face of just the hole make
/// up the whole surface, and no vertex lies inside the hole.
#[test]
fn hole_bound_is_cut_from_a_curved_face() {
    // Edges across the arch are sampled, as an edge curve is; a chord
    // between two far points would leave the surface.
    let across = |x0: f64, x1: f64, y: f64| (0..=16).map(move |k| arch_point(x0 + (x1 - x0) * k as f64 / 16.0, y));
    let outer: Vec<_> = across(0., 2., 0.).chain(across(2., 0., 2.)).collect();
    let hole: Vec<_> = across(0.5, 1.5, 1.5).chain(across(1.5, 0.5, 0.5)).collect();
    let holed = mesh(&polyloop_face(ARCH, &[outer, hole.clone()]), None);
    let full = 2.0 * arch_arc(0.0, 2.0);
    let hole_area = arch_arc(0.5, 1.5);
    let got = area(&holed);
    assert!((got - (full - hole_area)).abs() < 0.02, "holed area {got}, expected {}", full - hole_area);
    let plug = area(&mesh(&polyloop_face(ARCH, &[hole]), None));
    assert!((plug - hole_area).abs() < 0.01, "hole face area {plug}, expected {hole_area}");
    for p in holed.0.chunks_exact(3) {
        let (x, y) = (p[0] as f64, p[1] as f64);
        assert!(!(x > 0.5 + 1e-6 && x < 1.5 - 1e-6 && y > 0.5 + 1e-6 && y < 1.5 - 1e-6), "vertex {p:?} in the hole");
    }
}

/// A loop that is not on the surface cannot trim it: the face keeps the
/// untrimmed grid rather than vanish.
#[test]
fn loop_off_the_surface_keeps_the_untrimmed_grid() {
    let source = polyloop_face(ARCH, &[vec![[0., 0., 5.], [2., 0., 5.], [2., 1., 5.], [0., 1., 5.]]]);
    assert_eq!(mesh(&source, None), untrimmed(&source));
}

/// The rebase is applied once: a trimmed face rebased by `rtc` is the same
/// face moved by `-rtc`.
#[test]
fn trimmed_face_is_rebased_like_its_surface() {
    let source = half_arch(".T.");
    let plain = mesh(&source, None);
    let rebased = mesh(&source, Some((100.0, -50.0, 2.0)));
    assert_eq!(plain.1, rebased.1);
    for (a, b) in plain.0.chunks_exact(3).zip(rebased.0.chunks_exact(3)) {
        for (k, shift) in [100.0f32, -50.0, 2.0].into_iter().enumerate() {
            assert!((a[k] - shift - b[k]).abs() < 1e-4, "{a:?} vs {b:?}");
        }
    }
}

/// A curved face whose bounds do not resolve is refused, as a plane face's is.
#[test]
fn curved_face_with_an_unresolvable_bound_is_refused() {
    let source = half_arch(".T.").replace("IFCADVANCEDFACE((#2)", "IFCADVANCEDFACE((#2,#999)");
    take_face_refused();
    let mut decoder = EntityDecoder::new(&source);
    let face = decoder.decode_by_id(1).unwrap();
    assert!(lower_face(&face, &mut decoder, MEDIUM, None).is_err());
    assert!(!take_face_refused().is_empty(), "the refusal is counted");
}

/// A closed rational B-spline cylinder of radius 1 and height 1 about +Z
/// (nine-point circle in u, Su x Sv outward).
fn cylinder() -> String {
    let w = std::f64::consts::FRAC_1_SQRT_2;
    let circle = [(1., 0.), (1., 1.), (0., 1.), (-1., 1.), (-1., 0.), (-1., -1.), (0., -1.), (1., -1.), (1., 0.)];
    let mut out = String::new();
    let mut rows = Vec::new();
    for (k, (x, y)) in circle.iter().enumerate() {
        let (a, b) = (100 + 2 * k, 101 + 2 * k);
        out.push_str(&format!("#{a}=IFCCARTESIANPOINT(({x:?},{y:?},0.));#{b}=IFCCARTESIANPOINT(({x:?},{y:?},1.));\n"));
        rows.push(format!("(#{a},#{b})"));
    }
    let weights: Vec<String> = (0..9).map(|k| if k % 2 == 1 { format!("({w:?},{w:?})") } else { "(1.,1.)".into() }).collect();
    out.push_str(&format!(
        "#10=IFCRATIONALBSPLINESURFACEWITHKNOTS(2,1,({}),.UNSPECIFIED.,.T.,.F.,.F.,(3,2,2,2,3),(2,2),(0.,0.25,0.5,0.75,1.),(0.,1.),.UNSPECIFIED.,({}));\n",
        rows.join(","),
        weights.join(",")
    ));
    out
}

fn circle_points(from: f64, to: f64, steps: usize, z: f64) -> Vec<[f64; 3]> {
    (0..=steps).map(|k| from + (to - from) * k as f64 / steps as f64).map(|a| [a.cos(), a.sin(), z]).collect()
}

/// A band of the cylinder bounded through its seam (bottom circle, seam
/// edge up, top circle back, seam edge down): the lower half is kept.
#[test]
fn closed_surface_trimmed_through_its_seam() {
    use std::f64::consts::TAU;
    let mut ring = circle_points(0.0, TAU, 16, 0.0);
    ring.extend(circle_points(TAU, 0.0, 16, 0.5));
    let trimmed = mesh(&polyloop_face(&cylinder(), &[ring]), None);
    let got = area(&trimmed);
    assert!((3.10..3.15).contains(&got), "half-height band area {got}, expected about pi");
    let (z_lo, z_hi) = extent(&trimmed, 2);
    assert!(z_lo >= -1e-6 && z_hi <= 0.5 + 1e-6, "z spans {z_lo}..{z_hi}");
    let (positions, indices) = &trimmed;
    for (t, n) in indices.chunks_exact(3).zip(normals(positions, indices)) {
        let c = t.iter().fold(Vector3::zeros(), |c, &i| {
            let b = i as usize * 3;
            c + Vector3::new(positions[b] as f64, positions[b + 1] as f64, 0.0)
        });
        assert!(n.dot(&c) > 0.0, "triangle {t:?} faces into the cylinder");
    }
}

/// A patch of the cylinder that straddles its seam with no seam edge.
#[test]
fn closed_surface_trimmed_across_its_seam() {
    use std::f64::consts::FRAC_PI_4;
    let mut ring = circle_points(-FRAC_PI_4, FRAC_PI_4, 8, 0.0);
    ring.extend(circle_points(FRAC_PI_4, -FRAC_PI_4, 8, 0.5));
    let trimmed = mesh(&polyloop_face(&cylinder(), &[ring]), None);
    let got = area(&trimmed);
    assert!((0.775..0.79).contains(&got), "quarter band area {got}, expected about pi/4");
    let (x_lo, _) = extent(&trimmed, 0);
    assert!(x_lo >= FRAC_PI_4.cos() - 1e-6, "the patch stays at the seam, x from {x_lo}");
}

/// The arch swept to an apex: the domain edge `v = 1` is one point (a pole).
const CONE: &str = "#10=IFCBSPLINESURFACEWITHKNOTS(2,1,((#11,#12),(#13,#12),(#15,#12)),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);\n\
    #11=IFCCARTESIANPOINT((0.,0.,0.));#12=IFCCARTESIANPOINT((1.,2.,1.));\n\
    #13=IFCCARTESIANPOINT((1.,0.,2.));#15=IFCCARTESIANPOINT((2.,0.,0.));\n";

/// A loop through the pole keeps the half `u >= 1/2` of the cone (`x >= 1`),
/// which by symmetry is half its area. Read as one parameter point, the pole
/// closed the loop through `u = 0` and drew part of the other half.
#[test]
fn loop_through_a_pole_spans_the_collapsed_edge() {
    let mut ring: Vec<[f64; 3]> = (4..=8).map(|k| arch_point(k as f64 / 4.0, 0.0)).collect();
    ring.push([1., 2., 1.]);
    let source = polyloop_face(CONE, &[ring]);
    let whole = area(&untrimmed(&source));
    let half = mesh(&source, None);
    let got = area(&half);
    assert!((got / whole - 0.5).abs() < 0.02, "half cone area {got} of {whole}");
    let (x_lo, _) = extent(&half, 0);
    assert!(x_lo >= 1.0 - 1e-6, "the half reaches x = {x_lo}, into the other half");
}

