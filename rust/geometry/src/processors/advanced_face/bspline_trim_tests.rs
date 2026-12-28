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
    // Interior vertices lie on the surface; the boundary's lie on the loop's
    // sampled edges (y = 0 and y = 1 here).
    for p in trimmed.0.chunks_exact(3).filter(|p| p[1] as f64 > 1e-6 && (p[1] as f64) < 1.0 - 1e-6) {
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

/// A loop round the whole parameter domain puts the loop's own points on
/// the boundary, so a neighbour sharing the loop welds to it, and lays the
/// surface's sample grid inside. The untrimmed grid shortcut left a closed
/// shell open where the edge samples and the grid's boundary rows differ.
#[test]
fn loop_round_the_whole_domain_meets_its_neighbours() {
    let across = |x0: f64, x1: f64, y: f64| (0..=16).map(move |k| arch_point(x0 + (x1 - x0) * k as f64 / 16.0, y));
    let ring: Vec<[f64; 3]> = across(0., 2., 0.).chain([arch_point(2., 1.)]).chain(across(2., 0., 2.)).chain([arch_point(0., 1.)]).collect();
    let source = polyloop_face(ARCH, std::slice::from_ref(&ring));
    let (trimmed, full) = (mesh(&source, None), untrimmed(&source));
    let used: Vec<[f32; 3]> = trimmed.1.iter().map(|&i| [0, 1, 2].map(|k| trimmed.0[i as usize * 3 + k])).collect();
    for p in &ring {
        let p = [p[0] as f32, p[1] as f32, p[2] as f32];
        assert!(used.contains(&p), "loop point {p:?} is not a vertex");
    }
    // Off the loop's edges every vertex is a sample-grid point of the arch.
    let on_boundary = |p: &[f32; 3]| p[0] <= 1e-6 || p[0] >= 2.0 - 1e-6 || p[1] <= 1e-6 || p[1] >= 2.0 - 1e-6;
    for p in used.iter().filter(|p| !on_boundary(p)) {
        let (x, y, z) = (p[0] as f64, p[1] as f64, p[2] as f64);
        assert!((z - (2.0 * x - x * x)).abs() < 1e-5, "vertex {p:?} is off the arch");
        let cells = (x * 4.5, y * 3.0); // 9 x 6 segments over 2 x 2
        assert!((cells.0 - cells.0.round()).abs() < 1e-4 && (cells.1 - cells.1.round()).abs() < 1e-4, "vertex {p:?} is not a grid point");
    }
    let (got, whole) = (area(&trimmed), area(&full));
    assert!((got - whole).abs() < 0.01, "area {got}, untrimmed {whole}");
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
    weighted_cylinder(1.0)
}

/// The same cylinder with every weight multiplied by `scale`.
fn weighted_cylinder(scale: f64) -> String {
    let w = std::f64::consts::FRAC_1_SQRT_2 * scale;
    let circle = [(1., 0.), (1., 1.), (0., 1.), (-1., 1.), (-1., 0.), (-1., -1.), (0., -1.), (1., -1.), (1., 0.)];
    let mut out = String::new();
    let mut rows = Vec::new();
    for (k, (x, y)) in circle.iter().enumerate() {
        let (a, b) = (100 + 2 * k, 101 + 2 * k);
        out.push_str(&format!("#{a}=IFCCARTESIANPOINT(({x:?},{y:?},0.));#{b}=IFCCARTESIANPOINT(({x:?},{y:?},1.));\n"));
        rows.push(format!("(#{a},#{b})"));
    }
    let weights: Vec<String> = (0..9).map(|k| if k % 2 == 1 { w } else { scale }).map(|w| format!("({w:.17E},{w:.17E})")).collect();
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

/// #14225: one factor on all weights changes nothing, so the trimmed mesh stays
/// too, near either end of the range. Without the second sum no point inverted.
#[test]
fn trimmed_mesh_is_independent_of_the_weights_scale_14225() {
    use std::f64::consts::TAU;
    let mut ring = circle_points(0.0, TAU, 16, 0.0);
    ring.extend(circle_points(TAU, 0.0, 16, 0.5));
    let band = |scale: f64| mesh(&polyloop_face(&weighted_cylinder(scale), std::slice::from_ref(&ring)), None);
    let (positions, indices) = band(1.0);
    for scale in [2f64.powi(1023), 1e308, 1e-300] {
        let (got, triangles) = band(scale);
        assert_eq!(triangles, indices, "weights times {scale:e} give other triangles");
        assert!(got.iter().zip(&positions).all(|(a, b)| (a - b).abs() < 1e-6), "weights times {scale:e} move the mesh");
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

/// Surface `#10`: degree 2 in u (knots `0..u_span`), degree 1 in v, through
/// `f` at `u = 0, 1/2, 1` (exact when `f` is quadratic in u and linear in v).
fn quadratic_patch(f: &dyn Fn(f64, f64) -> [f64; 3], u_span: f64) -> String {
    let mut out = String::new();
    let mut rows = Vec::new();
    for (k, row) in [0usize, 1, 2].into_iter().enumerate() {
        let mut ids = Vec::new();
        for (m, v) in [0.0, 1.0].into_iter().enumerate() {
            let (a, b, c) = (f(0.0, v), f(0.5, v), f(1.0, v));
            let p = match row {
                0 => a,
                1 => [0, 1, 2].map(|i| 2.0 * b[i] - (a[i] + c[i]) / 2.0),
                _ => c,
            };
            let id = 11 + 2 * k + m;
            out.push_str(&format!("#{id}=IFCCARTESIANPOINT(({:?},{:?},{:?}));\n", p[0], p[1], p[2]));
            ids.push(format!("#{id}"));
        }
        rows.push(format!("({})", ids.join(",")));
    }
    out.push_str(&format!(
        "#10=IFCBSPLINESURFACEWITHKNOTS(2,1,({}),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(2,2),(0.,{u_span:?}),(0.,1.),.UNSPECIFIED.);\n",
        rows.join(",")
    ));
    out
}

/// A face on `#10` bounded by the edge loop of the parameter rectangle
/// `[u_a, u_b] x [v_c, v_d]` of `f`: exact B-spline edges along u, straight
/// edges along v, as the review probes write it.
fn rectangle_face(surface: &str, f: &dyn Fn(f64, f64) -> [f64; 3], (a, b, c, d): (f64, f64, f64, f64)) -> String {
    let mut out = String::from(surface);
    let corners = [(a, c), (b, c), (b, d), (a, d)];
    let mut next = 2000;
    let mut id = |out: &mut String, entity: String| {
        next += 1;
        out.push_str(&format!("#{next}={entity};\n"));
        format!("#{next}")
    };
    let point = |p: [f64; 3]| format!("IFCCARTESIANPOINT(({:?},{:?},{:?}))", p[0], p[1], p[2]);
    let ids: Vec<String> = corners.iter().map(|&(u, v)| id(&mut out, point(f(u, v)))).collect();
    let vertices: Vec<String> = ids.iter().map(|p| id(&mut out, format!("IFCVERTEXPOINT({p})"))).collect();
    let mut edges = Vec::new();
    for i in 0..4 {
        let j = (i + 1) % 4;
        let ((u0, v0), (u1, v1)) = (corners[i], corners[j]);
        let curve = if v0 == v1 {
            let (p, q, m) = (f(u0, v0), f(u1, v0), f((u0 + u1) / 2.0, v0));
            let mid = id(&mut out, point([0, 1, 2].map(|k| 2.0 * m[k] - (p[k] + q[k]) / 2.0)));
            id(&mut out, format!("IFCBSPLINECURVEWITHKNOTS(2,({},{mid},{}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)", ids[i], ids[j]))
        } else {
            id(&mut out, format!("IFCPOLYLINE(({},{}))", ids[i], ids[j]))
        };
        let edge = id(&mut out, format!("IFCEDGECURVE({},{},{curve},.T.)", vertices[i], vertices[j]));
        edges.push(id(&mut out, format!("IFCORIENTEDEDGE(*,*,{edge},.T.)")));
    }
    let edge_loop = id(&mut out, format!("IFCEDGELOOP(({}))", edges.join(",")));
    let bound = id(&mut out, format!("IFCFACEOUTERBOUND({edge_loop},.T.)"));
    out.push_str(&format!("#1=IFCADVANCEDFACE(({bound}),#10,.T.);\n"));
    out
}

/// A surface folded over on itself in x (`u` and `0.94 - u` share x and y)
/// but one-to-one, the sheets `0.002 (0.94 - 2u)` apart in z.
fn fold(u: f64, v: f64) -> [f64; 3] {
    [4.0 * (u - 0.47) * (u - 0.47), v, 0.002 * u]
}

/// Review probe #608: the loop at `0.51 <= u <= 0.70` is on the upper sheet.
/// Its first point's nearest grid seed lies on the lower sheet, and the
/// descent from it stopped there (vertices down to z = 0.00092).
#[test]
fn folded_surface_is_trimmed_on_the_loops_own_sheet() {
    let source = rectangle_face(&quadratic_patch(&fold, 1.0), &fold, (0.51, 0.70, 0.25, 0.75));
    let trimmed = mesh(&source, None);
    assert!(!trimmed.1.is_empty());
    let (z_lo, z_hi) = extent(&trimmed, 2);
    assert!(z_lo >= 0.002 * 0.51 - 1e-7 && z_hi <= 0.002 * 0.70 + 1e-7, "z spans {z_lo}..{z_hi}, not the loop's sheet");
    // Width 0.5 in v times the length of the profile (x, z)(u) over the
    // loop, which z barely bends: its chord from u = 0.51 to 0.70.
    let (a, b) = (fold(0.51, 0.0), fold(0.70, 0.0));
    let expected = 0.5 * ((b[0] - a[0]).powi(2) + (b[2] - a[2]).powi(2)).sqrt();
    let got = area(&trimmed);
    assert!((got - expected).abs() < 0.01 * expected, "area {got}, expected {expected}");
}

/// Two sheets closer than the loops' on-surface tolerance and no previous
/// point to choose between them: the face is not trimmed by a guess.
#[test]
fn loop_on_two_indistinguishable_sheets_keeps_the_untrimmed_grid() {
    // Sheets at most 5e-5 apart, inside the loops' 1e-4 * 0.55 tolerance;
    // the net is still not planar, so the face takes the trim path.
    let flat_fold = |u: f64, v: f64| [4.0 * (u - 0.47) * (u - 0.47), v, 1e-4 * u];
    let source = rectangle_face(&quadratic_patch(&flat_fold, 1.0), &flat_fold, (0.51, 0.70, 0.25, 0.75));
    assert_eq!(mesh(&source, None), untrimmed(&source));
}

/// Scaling one axis' knots leaves the geometry, and so the trimmed face,
/// unchanged. A floor taken from the larger span left u = 1e12 untrimmed; a
/// span below the tessellation evaluator's end margin (5e-7) collapses its
/// grid, so the trim samples the surface with its own evaluator.
#[test]
fn trim_is_independent_of_each_axis_knot_scale() {
    let arch = |u: f64, v: f64| [2.0 * u, v, 4.0 * u * (1.0 - u)];
    let rect = (0.2, 0.8, 0.25, 0.75);
    let base = area(&mesh(&rectangle_face(&quadratic_patch(&arch, 1.0), &arch, rect), None));
    for span in [1e12, 1e-3, 5e-7] {
        let got = area(&mesh(&rectangle_face(&quadratic_patch(&arch, span), &arch, rect), None));
        assert!((got - base).abs() < 1e-6 * base, "u knots 0..{span}: area {got}, at 0..1 {base}");
    }
}

/// Two outer bounds that do not overlap are both kept.
#[test]
fn disjoint_outer_bounds_are_both_kept() {
    let across = |x0: f64, x1: f64, y: f64| (0..=8).map(move |k| arch_point(x0 + (x1 - x0) * k as f64 / 8.0, y));
    let left: Vec<_> = across(0.2, 0.8, 0.5).chain(across(0.8, 0.2, 1.5)).collect();
    let right: Vec<_> = across(1.2, 1.8, 0.5).chain(across(1.8, 1.2, 1.5)).collect();
    let source = polyloop_face(ARCH, &[left, right]).replace("IFCFACEBOUND", "IFCFACEOUTERBOUND");
    let got = area(&mesh(&source, None));
    let expected = arch_arc(0.2, 0.8) + arch_arc(1.2, 1.8);
    assert!((got - expected).abs() < 0.01, "area {got}, expected {expected}");
}

/// Loop points a little off the surface (an exporter's modelling tolerance)
/// still trim it; points farther than the reach do not.
#[test]
fn loop_points_off_the_surface_trim_within_reach_only() {
    let across = |x0: f64, x1: f64, y: f64, dz: f64| (0..=16).map(move |k| {
        let p = arch_point(x0 + (x1 - x0) * k as f64 / 16.0, y);
        [p[0], p[1], p[2] + dz * if k % 2 == 0 { 1.0 } else { -1.0 }]
    });
    let ring = |dz: f64| -> Vec<[f64; 3]> { across(0., 2., 0., dz).chain(across(2., 0., 1., dz)).collect() };
    let expected = arch_arc(0.0, 2.0);
    // Loops about 2.4 across: 1e-5 is exporter noise, 5e-3 inside the 1% reach.
    for dz in [1e-5, 5e-3] {
        let got = area(&mesh(&polyloop_face(ARCH, &[ring(dz)]), None));
        assert!((got - expected).abs() < 0.02, "dz {dz}: area {got}, expected {expected}");
    }
    let far = polyloop_face(ARCH, &[ring(0.05)]);
    assert_eq!(mesh(&far, None), untrimmed(&far));
}

/// A cylinder face bounded by two circles that never cross the seam is the
/// band between them (IFC4.3 IfcAdvancedFace allows bounds wound round a
/// closed surface); it was drawn over the whole surface.
#[test]
fn two_rings_round_a_closed_surface_bound_the_band_between_them() {
    use std::f64::consts::{PI, TAU};
    let mut lower = circle_points(0.0, TAU, 32, 0.25);
    lower.pop();
    let mut upper = circle_points(TAU, 0.0, 32, 0.75);
    upper.pop();
    let band = mesh(&polyloop_face(&cylinder(), &[lower, upper]), None);
    let got = area(&band);
    assert!((got - PI).abs() < 0.01 * PI, "band area {got}, expected pi");
    let (z_lo, z_hi) = extent(&band, 2);
    assert!(z_lo >= 0.25 - 1e-6 && z_hi <= 0.75 + 1e-6, "z spans {z_lo}..{z_hi}");
    let (positions, indices) = &band;
    for (t, n) in indices.chunks_exact(3).zip(normals(positions, indices)) {
        let c = t.iter().fold(Vector3::zeros(), |c, &i| {
            let b = i as usize * 3;
            c + Vector3::new(positions[b] as f64, positions[b + 1] as f64, 0.0)
        });
        assert!(n.dot(&c) > 0.0, "triangle {t:?} faces into the cylinder");
    }
}

/// One ring wound round a closed surface bounds no region of its domain:
/// the face keeps the untrimmed grid, and the fallback is counted in every
/// build (the only test that drains the counter, so no other test steals it).
#[test]
fn one_ring_round_a_closed_surface_keeps_the_untrimmed_grid_and_is_counted() {
    use std::f64::consts::TAU;
    // Rising from the seam and back, so read as one simple region of the
    // domain (the curve and the chord closing it) it would enclose area.
    let ring: Vec<[f64; 3]> = (0..32).map(|k| TAU * k as f64 / 32.0).map(|a| [a.cos(), a.sin(), 0.5 + 0.2 * (1.0 - a.cos())]).collect();
    let source = polyloop_face(&cylinder(), &[ring]);
    crate::processors::take_untrimmed_bspline_faces();
    assert_eq!(mesh(&source, None), untrimmed(&source));
    assert!(crate::processors::take_untrimmed_bspline_faces() >= 1, "the untrimmed face is counted");
}

/// A hole across the seam of a closed surface whose first point inverts on
/// the far side of the seam from the outer bound's: it is moved a period to
/// sit inside the outer bound and cut out, not drawn beside it.
#[test]
fn hole_across_the_seam_of_a_closed_surface_is_cut_out() {
    use std::f64::consts::{FRAC_PI_2, FRAC_PI_4, FRAC_PI_8};
    // Outer from +pi/2 down to -pi/2 at z = 0, back up at z = 1; the hole
    // (|angle| < pi/4, 0.25 < z < 0.75) starts at -pi/8, below the seam.
    let mut outer = circle_points(FRAC_PI_2, -FRAC_PI_2, 16, 0.0);
    outer.extend(circle_points(-FRAC_PI_2, FRAC_PI_2, 16, 1.0));
    let mut hole = circle_points(-FRAC_PI_8, FRAC_PI_4, 6, 0.75);
    hole.extend(circle_points(FRAC_PI_4, -FRAC_PI_4, 8, 0.25));
    hole.extend(circle_points(-FRAC_PI_4, -FRAC_PI_8, 2, 0.75));
    hole.pop();
    let holed = mesh(&polyloop_face(&cylinder(), &[outer, hole]), None);
    let expected = std::f64::consts::PI - std::f64::consts::FRAC_PI_4;
    let got = area(&holed);
    assert!((got - expected).abs() < 0.02, "holed area {got}, expected {expected}");
    for p in holed.0.chunks_exact(3) {
        let (x, y, z) = (p[0] as f64, p[1] as f64, p[2] as f64);
        let inside = x > FRAC_PI_4.cos() + 1e-3 && y.atan2(x).abs() < FRAC_PI_4 - 1e-3 && z > 0.25 + 1e-3 && z < 0.75 - 1e-3;
        assert!(!inside, "vertex {p:?} in the hole");
    }
}

/// Surface `#10` of degree `(p, q)` through the control net `rows` (row k
/// at u = k / (rows - 1)), clamped on `[0, 1]` both ways, its points from
/// `#20000` on so loops (from `#1000`) never meet them.
fn bezier_patch(rows: &[Vec<[f64; 3]>]) -> String {
    let (p, q) = (rows.len() - 1, rows[0].len() - 1);
    let mut out = String::new();
    let mut next = 20000;
    let mut net = Vec::new();
    for row in rows {
        let mut ids = Vec::new();
        for c in row {
            out.push_str(&format!("#{next}=IFCCARTESIANPOINT(({:?},{:?},{:?}));\n", c[0], c[1], c[2]));
            ids.push(format!("#{next}"));
            next += 1;
        }
        net.push(format!("({})", ids.join(",")));
    }
    out.push_str(&format!(
        "#10=IFCBSPLINESURFACEWITHKNOTS({p},{q},({}),.UNSPECIFIED.,.F.,.F.,.F.,({},{}),({},{}),(0.,1.),(0.,1.),.UNSPECIFIED.);\n",
        net.join(","),
        p + 1,
        p + 1,
        q + 1,
        q + 1
    ));
    out
}

/// The longest triangle edge of a mesh.
fn longest_edge((positions, indices): &(Vec<f32>, Vec<u32>)) -> f64 {
    let at = |i: u32| Vector3::new(positions[i as usize * 3] as f64, positions[i as usize * 3 + 1] as f64, positions[i as usize * 3 + 2] as f64);
    indices.chunks_exact(3).flat_map(|t| [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])]).map(|(a, b)| (at(a) - at(b)).norm()).fold(0.0, f64::max)
}

/// A side of the buildingSMART Annex E advanced-brep cube: a twisted
/// bilinear patch bounded by its four corners, a loop round the whole
/// domain. Zipped from those four points straight to the grid's first
/// interior row, a triangle spanned a whole 1.22 m edge and sat 21 mm off
/// the surface. Each edge is split where it crosses a grid line (on the
/// edge itself, so the neighbour sharing it sees a T-junction, not a gap),
/// and the band is one grid cell wide like the untrimmed grid.
#[test]
fn whole_domain_loop_of_four_corners_is_meshed_one_grid_cell_wide() {
    let (c, d) = (0.683012701892219, 0.183012701892219);
    let (a, b, top_a, top_b) = ([-0.5, -0.5, 0.0], [0.5, -0.5, 0.0], [d, -c, 1.0], [c, d, 1.0]);
    let source = polyloop_face(&bezier_patch(&[vec![a, b], vec![top_a, top_b]]), &[vec![a, top_a, top_b, b]]);
    let (trimmed, full) = (mesh(&source, None), untrimmed(&source));
    // |Su x Sv| by the midpoint rule; the mesh is to be as near it as the
    // untrimmed grid is (that zip was 1.7% over, the grid 0.5%).
    let v = |p: [f64; 3]| Vector3::new(p[0], p[1], p[2]);
    let (a3, b3, ta, tb) = (v(a), v(b), v(top_a), v(top_b));
    let n = 200;
    let exact: f64 = (0..n * n)
        .map(|k| (((k / n) as f64 + 0.5) / n as f64, ((k % n) as f64 + 0.5) / n as f64))
        .map(|(s, t)| ((ta - a3) * (1.0 - t) + (tb - b3) * t).cross(&((b3 - a3) * (1.0 - s) + (tb - ta) * s)).norm())
        .sum::<f64>()
        / (n * n) as f64;
    let (got, grid) = (area(&trimmed), area(&full));
    assert!((got - exact).abs() <= (grid - exact).abs() + 1e-4, "area {got}, exact {exact}, untrimmed grid {grid}");
    let (got, cell) = (longest_edge(&trimmed), longest_edge(&full));
    assert!(got <= cell * 1.01, "longest edge {got}, the untrimmed grid's {cell}");
    let used: Vec<[f32; 3]> = trimmed.1.iter().map(|&i| [0, 1, 2].map(|k| trimmed.0[i as usize * 3 + k])).collect();
    for p in [a, top_a, top_b, b] {
        assert!(used.contains(&p.map(|x| x as f32)), "corner {p:?} is not a vertex");
    }
}

/// The rational sphere `|p| = 1` from latitude -60 to +60 degrees: u round
/// the z axis (closed), v along the meridian, degree 2 both ways.
fn sphere_zone() -> String {
    let (w, a) = (std::f64::consts::FRAC_1_SQRT_2, 60f64.to_radians());
    let circle = [(1., 0., 1.), (1., 1., w), (0., 1., 1.), (-1., 1., w), (-1., 0., 1.), (-1., -1., w), (0., -1., 1.), (1., -1., w), (1., 0., 1.)];
    let meridian = [(a.cos(), -a.sin(), 1.0), (1.0 / a.cos(), 0.0, a.cos()), (a.cos(), a.sin(), 1.0)];
    let mut out = String::new();
    let (mut rows, mut weights) = (Vec::new(), Vec::new());
    for (k, (x, y, wc)) in circle.iter().enumerate() {
        let mut ids = Vec::new();
        for (m, (r, z, _)) in meridian.iter().enumerate() {
            let id = 100 + 3 * k + m;
            out.push_str(&format!("#{id}=IFCCARTESIANPOINT(({:?},{:?},{z:?}));\n", x * r, y * r));
            ids.push(format!("#{id}"));
        }
        rows.push(format!("({})", ids.join(",")));
        weights.push(format!("({})", meridian.iter().map(|(_, _, wm)| format!("{:?}", wc * wm)).collect::<Vec<_>>().join(",")));
    }
    out.push_str(&format!(
        "#10=IFCRATIONALBSPLINESURFACEWITHKNOTS(2,2,({}),.UNSPECIFIED.,.T.,.F.,.F.,(3,2,2,2,3),(3,3),(0.,0.25,0.5,0.75,1.),(0.,1.),.UNSPECIFIED.,({}));\n",
        rows.join(","),
        weights.join(",")
    ));
    out
}

/// The sphere zone bounded by its two edge circles: two rings round the
/// closed direction, joined by seam edges that run up the meridian inside
/// the face. A straight chord there cut 0.34 deep into the sphere and the
/// area came out 11.31 for 10.88; the seam now carries surface points.
#[test]
fn band_seam_follows_a_curved_profile() {
    use std::f64::consts::{PI, TAU};
    let a = 60f64.to_radians();
    let edge = |from: f64, to: f64, z: f64| -> Vec<[f64; 3]> {
        let mut ring: Vec<[f64; 3]> = circle_points(from, to, 32, z).into_iter().map(|p| [p[0] * a.cos(), p[1] * a.cos(), z]).collect();
        ring.pop();
        ring
    };
    let band = mesh(&polyloop_face(&sphere_zone(), &[edge(0.0, TAU, -a.sin()), edge(TAU, 0.0, a.sin())]), None);
    let expected = 4.0 * PI * a.sin();
    let got = area(&band);
    assert!((got - expected).abs() < 0.02 * expected, "zone area {got}, expected {expected}");
    let (positions, indices) = &band;
    for (t, n) in indices.chunks_exact(3).zip(normals(positions, indices)) {
        let c = t.iter().fold(Vector3::zeros(), |c, &i| {
            let b = i as usize * 3;
            c + Vector3::new(positions[b] as f64, positions[b + 1] as f64, positions[b + 2] as f64) / 3.0
        });
        assert!(1.0 - c.norm() < 0.03, "triangle {t:?} sags {} into the sphere", 1.0 - c.norm());
        assert!(n.normalize().dot(&c.normalize()) > 30f64.to_radians().cos(), "triangle {t:?} is tilted off the sphere's normal");
    }
}

/// A degree-30 patch (`z = x^2`) and a 4000-point loop 1e-3 above it,
/// inside the reach, so every point inverts at a degree-30 cost: the face's
/// work budget runs out and it keeps the untrimmed patch whole rather than
/// a partial trim.
#[test]
fn trim_past_the_work_budget_keeps_the_untrimmed_patch() {
    let d = 30;
    let rows: Vec<Vec<[f64; 3]>> = (0..=d).map(|i| (0..=d).map(|j| [i as f64 / d as f64, j as f64 / d as f64, (i * (i - 1)) as f64 / (d * (d - 1)) as f64]).collect()).collect();
    let ring: Vec<[f64; 3]> = (0..4000)
        .map(|t| std::f64::consts::TAU * t as f64 / 4000.0)
        .map(|a| {
            let (x, y) = (0.5 + 0.3 * a.cos(), 0.5 + 0.3 * a.sin());
            [x, y, x * x + 1e-3]
        })
        .collect();
    let source = polyloop_face(&bezier_patch(&rows), &[ring]);
    assert_eq!(mesh(&source, None), untrimmed(&source));
}

/// A curved degree-(1, 1) net whose second row is longer than its first:
/// its knots cover the first row, which the untrimmed grid reads by, but
/// not the long row the span evaluator would index, so seeding the trim
/// sampler read past the V knots and panicked (#11971 review). The
/// face keeps the untrimmed grid instead.
#[test]
fn ragged_net_keeps_the_untrimmed_grid() {
    let mut surface = String::from("#10=IFCBSPLINESURFACEWITHKNOTS(1,1,((#11,#12),(#13,#14,#15,#16,#17,#18,#19)),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.);\n");
    let points = [[0., 0., 0.], [0., 1., 0.], [1., 0., 1.], [1., 1., 0.], [1., 2., 0.], [1., 3., 0.], [1., 4., 0.], [1., 5., 0.], [1., 6., 0.]];
    for (k, p) in points.iter().enumerate() {
        surface.push_str(&format!("#{}=IFCCARTESIANPOINT(({:?},{:?},{:?}));\n", 11 + k, p[0], p[1], p[2]));
    }
    let source = polyloop_face(&surface, &[vec![[0.25, 0.25, 0.25], [0.75, 0.25, 0.75], [0.75, 0.75, 0.5], [0.25, 0.75, 0.2]]]);
    assert_eq!(mesh(&source, None), untrimmed(&source));
}

/// #14048: a band between two circles with a hole across the parameter the
/// band would start at (the lower circle's first point). The band's seam
/// edges ran through the hole and the band was drawn whole, the hole uncut;
/// the band now starts at a point of its first ring clear of every hole.
#[test]
fn band_with_a_hole_across_its_seam_is_cut_out_14048() {
    use std::f64::consts::{FRAC_PI_8, PI, TAU};
    let mut lower = circle_points(0.0, TAU, 32, 0.25);
    lower.pop();
    let mut upper = circle_points(TAU, 0.0, 32, 0.75);
    upper.pop();
    let mut hole = circle_points(-FRAC_PI_8, FRAC_PI_8, 4, 0.6);
    hole.extend(circle_points(FRAC_PI_8, -FRAC_PI_8, 4, 0.4));
    let holed = mesh(&polyloop_face(&cylinder(), &[lower, upper, hole]), None);
    // Both are polygons of chords a sixteenth of pi wide: 32 round the band
    // (0.5 high) and 4 across the hole (0.2 high).
    let chord = 2.0 * (PI / 32.0).sin();
    let expected = 32.0 * chord * 0.5 - 4.0 * chord * 0.2;
    let got = area(&holed);
    assert!((got - expected).abs() < 0.002, "holed band area {got}, expected {expected}");
    for p in holed.0.chunks_exact(3) {
        let (x, y, z) = (p[0] as f64, p[1] as f64, p[2] as f64);
        assert!((0.25 - 1e-6..=0.75 + 1e-6).contains(&z), "vertex {p:?} off the band");
        let inside = y.atan2(x).abs() < FRAC_PI_8 * 0.9 && z > 0.41 && z < 0.59;
        assert!(!inside, "vertex {p:?} in the hole");
    }
}

/// #14048: a hole whose sides lie on the lower ring's vertex meridians
/// (±pi/16, two chords per arc). The band started on the ring's second
/// point, on the hole's side, so its seam overlapped that side; the
/// triangulator refused the overlap and the whole trim was dropped (the
/// untrimmed cylinder, area 6.27), while the same ring rotated by two
/// points cut the hole out. The start is now strictly clear of every hole,
/// so both rotations give the same holed band.
#[test]
fn band_seam_on_the_side_of_a_hole_cuts_it_out_whichever_point_starts_the_ring_14048() {
    use std::f64::consts::{PI, TAU};
    let sixteenth = PI / 16.0;
    let mut lower = circle_points(0.0, TAU, 32, 0.25);
    lower.pop();
    let mut upper = circle_points(TAU, 0.0, 32, 0.75);
    upper.pop();
    let mut hole = circle_points(-sixteenth, sixteenth, 2, 0.6);
    hole.extend(circle_points(sixteenth, -sixteenth, 2, 0.4));
    let chord = 2.0 * (PI / 32.0).sin();
    let expected = 32.0 * chord * 0.5 - 2.0 * chord * 0.2;
    let mut areas = Vec::new();
    for rotation in [0, 2] {
        let mut lower = lower.clone();
        lower.rotate_left(rotation);
        let holed = mesh(&polyloop_face(&cylinder(), &[lower, upper.clone(), hole.clone()]), None);
        let got = area(&holed);
        assert!((got - expected).abs() < 0.002, "rotation {rotation}: holed band area {got}, expected {expected}");
        let (z0, z1) = extent(&holed, 2);
        assert!(z0 >= 0.25 - 1e-6 && z1 <= 0.75 + 1e-6, "rotation {rotation}: band spans z {z0}..{z1}");
        areas.push(got);
    }
    assert!((areas[0] - areas[1]).abs() < 1e-6, "the band does not depend on the ring's first point: {areas:?}");
}

/// #14048: a comb whose thousands of teeth each run across the trim grid.
/// Splitting every long edge at each grid line it crosses multiplied the
/// admitted loop points by the grid's width before the triangulator's
/// budget was consulted; past twice the admitted points the face keeps the
/// untrimmed grid.
#[test]
fn loop_whose_edges_split_past_the_point_cap_keeps_the_untrimmed_grid_14048() {
    let teeth = 2500;
    let (spine, tip, (y0, y1)) = (0.02, 1.98, (0.02, 1.98));
    let pitch = (y1 - y0) / teeth as f64;
    let mut ring = Vec::with_capacity(4 * teeth + 2);
    for k in 0..teeth {
        let (low, high) = (y0 + pitch * k as f64, y0 + pitch * (k as f64 + 0.5));
        ring.extend([arch_point(spine, low), arch_point(tip, low), arch_point(tip, high), arch_point(spine, high)]);
    }
    ring.extend([arch_point(0.01, y0 + pitch * (teeth as f64 - 0.5)), arch_point(0.01, y0)]);
    assert!(ring.len() <= crate::math::tol::FACE_MAX_LOOP_POINTS, "the loop itself is admitted");
    let source = polyloop_face(ARCH, &[ring]);
    assert_eq!(mesh(&source, None), untrimmed(&source));
}

/// #14048: a thin helical hole running a turn and a quarter round the
/// cylinder and back (no net winding) whose first point is where the band
/// would start. That start only touched the hole's end, but the seam a
/// period on runs through the hole, so no start is clear of it and the loops
/// are not placed on one sheet (the face keeps its counted untrimmed grid).
#[test]
fn band_start_on_the_end_of_a_hole_longer_than_a_period_is_not_clear_14048() {
    use super::{invert_rings, place_on_one_sheet, Sampler};
    use nalgebra::Point3;
    use std::f64::consts::TAU;
    let points = |ring: Vec<[f64; 3]>| ring.into_iter().map(|[x, y, z]| Point3::new(x, y, z)).collect::<Vec<_>>();
    let mut lower = circle_points(0.0, TAU, 32, 0.25);
    lower.pop();
    let mut upper = circle_points(TAU, 0.0, 32, 0.75);
    upper.pop();
    let mut hole = circle_points(0.0, 1.25 * TAU, 40, 0.45);
    hole.extend(circle_points(1.25 * TAU, 0.0, 40, 0.55));
    hole.pop();
    let source = cylinder();
    let mut decoder = EntityDecoder::new(&source);
    let surface = decoder.decode_by_id(10).unwrap();
    let weights = Some(super::super::parse_rational_weights(&surface).unwrap());
    let plan = lower_bspline(&surface, &mut decoder, weights, MEDIUM, (0.0, 0.0, 0.0)).unwrap();
    let sampler = Sampler::new(&plan).unwrap();
    let rings = invert_rings(&sampler, &[points(lower), points(upper), points(hole)]).expect("every loop point inverts");
    assert!(place_on_one_sheet(&sampler, rings).is_none(), "no band start is clear of a hole longer than a period");
}

/// #14284. A unit square swept vertically, closed in u. The two opposite
/// windows use all four corner meridians, but either side wall offers a seam.
/// The area follows directly from the four rectangular panels and the holes.
#[test]
fn band_can_start_inside_an_edge_when_every_corner_borders_a_hole_14284() {
    let corners = [[0., 0.], [1., 0.], [1., 1.], [0., 1.]];
    // Collinear control points at eighths put all four creases on grid lines.
    let mut surface = String::from(
        "#10=IFCBSPLINESURFACEWITHKNOTS(1,1,((#11,#12),(#13,#14),(#15,#16),(#17,#18),(#19,#20),\
         (#21,#22),(#23,#24),(#25,#26),(#27,#28)),.UNSPECIFIED.,.T.,.F.,.F.,\
         (2,1,1,1,1,1,1,1,2),(2,2),(0.,0.125,0.25,0.375,0.5,0.625,0.75,0.875,1.),(0.,1.),.UNSPECIFIED.);\n",
    );
    let controls = [
        [0., 0.], [0.5, 0.], [1., 0.], [1., 0.5], [1., 1.],
        [0.5, 1.], [0., 1.], [0., 0.5], [0., 0.],
    ];
    for (i, [x, y]) in controls.into_iter().enumerate() {
        let (a, b) = (11 + 2 * i, 12 + 2 * i);
        surface.push_str(&format!("#{a}=IFCCARTESIANPOINT(({x:?},{y:?},0.));#{b}=IFCCARTESIANPOINT(({x:?},{y:?},1.));\n"));
    }
    let ring = |z| corners.map(|[x, y]| [x, y, z]).to_vec();
    let window = |y| vec![[0., y, 0.375], [1., y, 0.375], [1., y, 0.625], [0., y, 0.625]];
    let mut upper = ring(0.75);
    upper.reverse();
    let mut lower = ring(0.25);
    for reversed in [false, true] {
        if reversed { lower.reverse(); }
        for rotation in 0..4 {
            let loops = [lower.clone(), upper.clone(), window(0.), window(1.)];
            let trimmed = mesh(&polyloop_face(&surface, &loops), None);
            let got = area(&trimmed);
            assert!((got - 1.5).abs() < 1e-5, "{rotation}, reversed {reversed}, area {got}");
            assert_eq!(extent(&trimmed, 2), (0.25, 0.75));
            let mut panels = [0.; 2];
            for triangle in trimmed.1.chunks_exact(3) {
                for (y, panel) in panels.iter_mut().enumerate() {
                    if triangle.iter().all(|&i| trimmed.0[3 * i as usize + 1] == y as f32) {
                        *panel += normals(&trimmed.0, triangle)[0].norm() * 0.5;
                    }
                }
            }
            for panel in panels {
                assert!((panel - 0.25).abs() < 1e-5, "window panel area {panel}");
            }
            lower.rotate_left(1);
        }
    }
}
