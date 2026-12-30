// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14983: caps, flat sides, and round faces of a closed `IfcAdvancedBrep`
//! share their boundary edge points so every mesh edge belongs to two
//! triangles.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Mesh, TessellationQuality};
use std::collections::BTreeMap;
use std::f64::consts::{PI, TAU};
use std::fmt::Write;

const QUALITIES: [TessellationQuality; 5] = [
    TessellationQuality::Lowest,
    TessellationQuality::Low,
    TessellationQuality::Medium,
    TessellationQuality::High,
    TessellationQuality::Highest,
];

struct BrepBuilder {
    source: String,
    next_id: u32,
}

impl BrepBuilder {
    fn new() -> Self {
        let source = String::from(
            "#4=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #5=IFCDIRECTION((0.,0.,1.));\n\
             #6=IFCDIRECTION((1.,0.,0.));\n\
             #7=IFCAXIS2PLACEMENT3D(#4,#5,#6);\n\
             #8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#7,$);\n",
        );
        Self { source, next_id: 100 }
    }

    fn add(&mut self, record: String) -> u32 {
        self.next_id += 1;
        let id = self.next_id;
        writeln!(self.source, "#{id}={record};").unwrap();
        id
    }

    fn point(&mut self, x: f64, y: f64, z: f64) -> u32 {
        self.add(format!("IFCCARTESIANPOINT(({x:.15},{y:.15},{z:.15}))"))
    }

    fn vertex(&mut self, x: f64, y: f64, z: f64) -> u32 {
        let p = self.point(x, y, z);
        self.add(format!("IFCVERTEXPOINT(#{p})"))
    }

    fn placement_z(&mut self, x: f64, y: f64, z: f64) -> u32 {
        let p = self.point(x, y, z);
        self.add(format!("IFCAXIS2PLACEMENT3D(#{p},#5,#6)"))
    }

    fn line_edge(&mut self, start: u32, end: u32) -> u32 {
        self.add(format!("IFCEDGECURVE(#{start},#{end},$,.T.)"))
    }

    fn circle_edge(&mut self, start: u32, end: u32, cx: f64, cy: f64, cz: f64, r: f64) -> u32 {
        let pos = self.placement_z(cx, cy, cz);
        let circle = self.add(format!("IFCCIRCLE(#{pos},{r:.15})"));
        self.add(format!("IFCEDGECURVE(#{start},#{end},#{circle},.T.)"))
    }

    fn polyline_edge(&mut self, start: u32, end: u32, points: &[u32]) -> u32 {
        let refs: Vec<String> = points.iter().map(|id| format!("#{id}")).collect();
        let poly = self.add(format!("IFCPOLYLINE(({}))", refs.join(",")));
        self.add(format!("IFCEDGECURVE(#{start},#{end},#{poly},.T.)"))
    }

    fn face_bound(&mut self, edges: &[(u32, bool)]) -> u32 {
        let oriented: Vec<String> = edges
            .iter()
            .map(|&(edge, forward)| {
                let flag = if forward { ".T." } else { ".F." };
                format!("#{}", self.add(format!("IFCORIENTEDEDGE(*,*,#{edge},{flag})")))
            })
            .collect();
        let edge_loop = self.add(format!("IFCEDGELOOP(({}))", oriented.join(",")));
        self.add(format!("IFCFACEOUTERBOUND(#{edge_loop},.T.)"))
    }

    fn plane_face(&mut self, edges: &[(u32, bool)]) -> u32 {
        let bound = self.face_bound(edges);
        let plane = self.add("IFCPLANE(#7)".to_string());
        self.add(format!("IFCADVANCEDFACE((#{bound}),#{plane},.T.)"))
    }

    fn cylinder_face(&mut self, edges: &[(u32, bool)], cx: f64, cy: f64, cz: f64, r: f64) -> u32 {
        let bound = self.face_bound(edges);
        let pos = self.placement_z(cx, cy, cz);
        let surf = self.add(format!("IFCCYLINDRICALSURFACE(#{pos},{r:.15})"));
        self.add(format!("IFCADVANCEDFACE((#{bound}),#{surf},.T.)"))
    }

    fn revolution_face(&mut self, edges: &[(u32, bool)], r: f64, z0: f64, z1: f64) -> u32 {
        let p0 = self.point(r, 0.0, z0);
        let p1 = self.point(r, 0.0, z1);
        self.revolution_face_profile(edges, &[p0, p1])
    }

    fn revolution_face_profile(&mut self, edges: &[(u32, bool)], profile_pts: &[u32]) -> u32 {
        let bound = self.face_bound(edges);
        let refs: Vec<String> = profile_pts.iter().map(|id| format!("#{id}")).collect();
        let poly = self.add(format!("IFCPOLYLINE(({}))", refs.join(",")));
        let prof = self.add(format!("IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#{poly})"));
        let axis = self.add("IFCAXIS1PLACEMENT(#4,#5)".to_string());
        let surf = self.add(format!("IFCSURFACEOFREVOLUTION(#{prof},$,#{axis})"));
        self.add(format!("IFCADVANCEDFACE((#{bound}),#{surf},.T.)"))
    }

    fn build_member(mut self, faces: &[u32]) -> String {
        let list: Vec<String> = faces.iter().map(|id| format!("#{id}")).collect();
        writeln!(
            self.source,
            "#21=IFCCLOSEDSHELL(({}));\n\
             #22=IFCADVANCEDBREP(#21);\n\
             #23=IFCSHAPEREPRESENTATION(#8,'Body','AdvancedBrep',(#22));\n\
             #24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n\
             #25=IFCLOCALPLACEMENT($,#7);\n\
             #26=IFCMEMBER('0000000000000000000002',$,'solid',$,$,#25,#24,$,$);",
            list.join(",")
        )
        .unwrap();
        self.source
    }
}

fn tessellate(source: &str, quality: TessellationQuality) -> Mesh {
    let mut decoder = EntityDecoder::new(source);
    decoder.seed_unit_scales(1.0, 1.0);
    let member = decoder.decode_by_id(26).unwrap();
    let mut router = GeometryRouter::new();
    router.set_tessellation_quality(quality);
    router.process_element(&member, &mut decoder).expect("solid meshes")
}

/// Weld near-coincident vertices on a 1e-5 m grid and return
/// `(edges_not_shared_by_two_triangles, signed_volume)`.
fn edge_defects_and_volume(mesh: &Mesh) -> (usize, f64) {
    let key = |i: u32| -> (i64, i64, i64) {
        let k = i as usize * 3;
        let q = |v: f32| (f64::from(v) * 1.0e5).round() as i64;
        (q(mesh.positions[k]), q(mesh.positions[k + 1]), q(mesh.positions[k + 2]))
    };
    let pt = |i: u32| -> [f64; 3] {
        let k = i as usize * 3;
        [
            f64::from(mesh.positions[k]),
            f64::from(mesh.positions[k + 1]),
            f64::from(mesh.positions[k + 2]),
        ]
    };
    let mut remap: BTreeMap<(i64, i64, i64), usize> = BTreeMap::new();
    let mut edges: BTreeMap<(usize, usize), usize> = BTreeMap::new();
    let mut v6 = 0.0;
    for t in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [pt(t[0]), pt(t[1]), pt(t[2])];
        let cx = b[1] * c[2] - b[2] * c[1];
        let cy = b[2] * c[0] - b[0] * c[2];
        let cz = b[0] * c[1] - b[1] * c[0];
        v6 += a[0] * cx + a[1] * cy + a[2] * cz;

        let ids = [t[0], t[1], t[2]].map(|i| {
            let next = remap.len();
            *remap.entry(key(i)).or_insert(next)
        });
        for (u, v) in [(ids[0], ids[1]), (ids[1], ids[2]), (ids[2], ids[0])] {
            if u == v {
                continue;
            }
            let ek = if u < v { (u, v) } else { (v, u) };
            *edges.entry(ek).or_insert(0) += 1;
        }
    }
    let bad = edges.values().filter(|&&count| count != 2).count();
    (bad, v6 / 6.0)
}

fn assert_closed(name: &str, source: &str, exact_volume: f64) {
    for quality in QUALITIES {
        let mesh = tessellate(source, quality);
        assert!(!mesh.indices.is_empty(), "{name} at {quality:?}: empty mesh");
        let (bad, vol) = edge_defects_and_volume(&mesh);
        assert_eq!(bad, 0, "{name} at {quality:?}: {bad} edges without two triangles");
        assert!(
            vol > 0.85 * exact_volume && vol <= 1.005 * exact_volume,
            "{name} at {quality:?}: volume {vol} outside expected range for {exact_volume}"
        );
        if quality == TessellationQuality::Medium {
            assert!(
                (vol - exact_volume).abs() < 0.02 * exact_volume,
                "{name} at Medium: volume {vol} vs exact {exact_volume}"
            );
        }
    }
}

/// Quarter cylinder, r = 0.8 m, h = 1.0 m: caps stepped at 11.25 degrees while
/// the cylindrical side stepped at 10 degrees (34 open edges on base).
#[test]
fn quarter_cylinder_caps_and_flat_sides_meet_14983() {
    let (r, h) = (0.8, 1.0);
    let mut b = BrepBuilder::new();
    let (o0, a0, b0) = (b.vertex(0.0, 0.0, 0.0), b.vertex(r, 0.0, 0.0), b.vertex(0.0, r, 0.0));
    let (o1, a1, b1) = (b.vertex(0.0, 0.0, h), b.vertex(r, 0.0, h), b.vertex(0.0, r, h));
    let arc_bot = b.circle_edge(a0, b0, 0.0, 0.0, 0.0, r);
    let arc_top = b.circle_edge(a1, b1, 0.0, 0.0, h, r);
    let rad_a0 = b.line_edge(o0, a0);
    let rad_b0 = b.line_edge(b0, o0);
    let rad_a1 = b.line_edge(o1, a1);
    let rad_b1 = b.line_edge(b1, o1);
    let vert_o = b.line_edge(o0, o1);
    let vert_a = b.line_edge(a0, a1);
    let vert_b = b.line_edge(b0, b1);

    let f_bot = b.plane_face(&[(arc_bot, false), (rad_a0, false), (rad_b0, false)]);
    let f_top = b.plane_face(&[(rad_a1, true), (arc_top, true), (rad_b1, true)]);
    let f_side0 = b.plane_face(&[(rad_a0, true), (vert_a, true), (rad_a1, false), (vert_o, false)]);
    let f_side90 = b.plane_face(&[(rad_b0, true), (vert_o, true), (rad_b1, false), (vert_b, false)]);
    let f_cyl = b.cylinder_face(&[(arc_bot, true), (vert_b, true), (arc_top, false), (vert_a, false)], 0.0, 0.0, 0.0, r);
    let source = b.build_member(&[f_bot, f_top, f_side0, f_side90, f_cyl]);
    assert_closed("quarter cylinder", &source, 0.25 * PI * r * r * h);
}

/// Cylinder in two halves, r = 0.5 m, h = 1.0 m: caps stepped at 12 degrees
/// while each cylindrical half stepped at 10 degrees (132 open edges on base).
#[test]
fn cylinder_in_two_halves_caps_and_sides_meet_14983() {
    let (r, h) = (0.5, 1.0);
    let mut b = BrepBuilder::new();
    let (a0, b0) = (b.vertex(r, 0.0, 0.0), b.vertex(-r, 0.0, 0.0));
    let (a1, b1) = (b.vertex(r, 0.0, h), b.vertex(-r, 0.0, h));
    let arc_bot_1 = b.circle_edge(a0, b0, 0.0, 0.0, 0.0, r);
    let arc_bot_2 = b.circle_edge(b0, a0, 0.0, 0.0, 0.0, r);
    let arc_top_1 = b.circle_edge(a1, b1, 0.0, 0.0, h, r);
    let arc_top_2 = b.circle_edge(b1, a1, 0.0, 0.0, h, r);
    let vert_a = b.line_edge(a0, a1);
    let vert_b = b.line_edge(b0, b1);

    let f_bot = b.plane_face(&[(arc_bot_2, false), (arc_bot_1, false)]);
    let f_top = b.plane_face(&[(arc_top_1, true), (arc_top_2, true)]);
    let f_half1 = b.cylinder_face(&[(arc_bot_1, true), (vert_b, true), (arc_top_1, false), (vert_a, false)], 0.0, 0.0, 0.0, r);
    let f_half2 = b.cylinder_face(&[(arc_bot_2, true), (vert_a, true), (arc_top_2, false), (vert_b, false)], 0.0, 0.0, 0.0, r);
    let source = b.build_member(&[f_bot, f_top, f_half1, f_half2]);
    assert_closed("cylinder in two halves", &source, PI * r * r * h);
}

/// Box 0.6 x 0.4 m with rounded corners r = 0.1 m, h = 0.6 m: both the arc
/// stepping (11.25 vs 10 degrees) and `height_segments` (points at 1/3 and 2/3
/// height absent on the flat sides) opened 168 edges on base.
#[test]
fn rounded_corner_box_caps_flat_sides_and_corners_meet_14983() {
    let (r, h) = (0.1, 0.6);
    let pts = [
        (0.3, 0.1),
        (0.2, 0.2),
        (-0.2, 0.2),
        (-0.3, 0.1),
        (-0.3, -0.1),
        (-0.2, -0.2),
        (0.2, -0.2),
        (0.3, -0.1),
    ];
    let centers = [(0.2, 0.1), (-0.2, 0.1), (-0.2, -0.1), (0.2, -0.1)];

    let mut b = BrepBuilder::new();
    let bot: Vec<u32> = pts.iter().map(|&(x, y)| b.vertex(x, y, 0.0)).collect();
    let top: Vec<u32> = pts.iter().map(|&(x, y)| b.vertex(x, y, h)).collect();
    let mut eb = Vec::with_capacity(8);
    let mut et = Vec::with_capacity(8);
    for i in 0usize..8 {
        let next = (i + 1) % 8;
        if i.is_multiple_of(2) {
            let (cx, cy) = centers[i / 2];
            eb.push(b.circle_edge(bot[i], bot[next], cx, cy, 0.0, r));
            et.push(b.circle_edge(top[i], top[next], cx, cy, h, r));
        } else {
            eb.push(b.line_edge(bot[i], bot[next]));
            et.push(b.line_edge(top[i], top[next]));
        }
    }
    let ev: Vec<u32> = bot.iter().zip(&top).map(|(&lo, &hi)| b.line_edge(lo, hi)).collect();

    let bot_loop: Vec<(u32, bool)> = (0..8).rev().map(|i| (eb[i], false)).collect();
    let top_loop: Vec<(u32, bool)> = (0..8).map(|i| (et[i], true)).collect();
    let mut faces = vec![b.plane_face(&bot_loop), b.plane_face(&top_loop)];
    for i in 0usize..8 {
        let next = (i + 1) % 8;
        let side_loop = [(eb[i], true), (ev[next], true), (et[i], false), (ev[i], false)];
        if i.is_multiple_of(2) {
            let (cx, cy) = centers[i / 2];
            faces.push(b.cylinder_face(&side_loop, cx, cy, 0.0, r));
        } else {
            faces.push(b.plane_face(&side_loop));
        }
    }
    let source = b.build_member(&faces);
    let exact_volume = (0.6 * 0.4 - (4.0 - PI) * r * r) * h;
    assert_closed("rounded corner box", &source, exact_volume);
}

/// Full-turn cylinder in one face, r = 0.5 m, h = 1.0 m, both with seam at 0
/// degrees and rotated to 100 degrees (so 0 degrees is not a cap vertex).
#[test]
fn full_turn_cylinder_one_face_caps_and_side_meet_14983() {
    let (r, h) = (0.5, 1.0);
    for seam_deg in [0.0_f64, 100.0] {
        let (sin, cos) = seam_deg.to_radians().sin_cos();
        let (sx, sy) = (r * cos, r * sin);
        let mut b = BrepBuilder::new();
        let v0 = b.vertex(sx, sy, 0.0);
        let v1 = b.vertex(sx, sy, h);
        let arc_bot = b.circle_edge(v0, v0, 0.0, 0.0, 0.0, r);
        let arc_top = b.circle_edge(v1, v1, 0.0, 0.0, h, r);
        let seam = b.line_edge(v0, v1);

        let f_bot = b.plane_face(&[(arc_bot, false)]);
        let f_top = b.plane_face(&[(arc_top, true)]);
        let f_cyl = b.cylinder_face(
            &[(arc_bot, true), (seam, true), (arc_top, false), (seam, false)],
            0.0,
            0.0,
            0.0,
            r,
        );
        let source = b.build_member(&[f_bot, f_top, f_cyl]);
        assert_closed(&format!("full turn cylinder seam {seam_deg}"), &source, PI * r * r * h);
    }
}

/// A closed cylinder whose round side is an `IfcSurfaceOfRevolution` also
/// meets its planar caps at every quality level.
#[test]
fn revolved_cylinder_caps_and_side_meet_14983() {
    let (r, h) = (0.5, 1.0);
    for seam_deg in [0.0_f64, 100.0] {
        let (sin, cos) = seam_deg.to_radians().sin_cos();
        let (sx, sy) = (r * cos, r * sin);
        let mut b = BrepBuilder::new();
        let v0 = b.vertex(sx, sy, 0.0);
        let v1 = b.vertex(sx, sy, h);
        let arc_bot = b.circle_edge(v0, v0, 0.0, 0.0, 0.0, r);
        let arc_top = b.circle_edge(v1, v1, 0.0, 0.0, h, r);
        let seam = b.line_edge(v0, v1);

        let f_bot = b.plane_face(&[(arc_bot, false)]);
        let f_top = b.plane_face(&[(arc_top, true)]);
        let f_rev = b.revolution_face(
            &[(arc_bot, true), (seam, true), (arc_top, false), (seam, false)],
            r,
            0.0,
            h,
        );
        let source = b.build_member(&[f_bot, f_top, f_rev]);
        assert_closed(&format!("revolved cylinder seam {seam_deg}"), &source, PI * r * r * h);
    }
}

/// When neighbouring flat sides meet the cylindrical face along split vertical
/// edges (here at mid-height z = 0.5), the cylindrical face keeps that height
/// level so every vertical edge stays shared by two triangles.
#[test]
fn quarter_cylinder_with_split_vertical_edges_meets_flat_sides_14983() {
    let (r, h, mid) = (0.8, 1.0, 0.5);
    let mut b = BrepBuilder::new();
    let (o0, om, o1) = (b.vertex(0.0, 0.0, 0.0), b.vertex(0.0, 0.0, mid), b.vertex(0.0, 0.0, h));
    let (a0, am, a1) = (b.vertex(r, 0.0, 0.0), b.vertex(r, 0.0, mid), b.vertex(r, 0.0, h));
    let (b0, bm, b1) = (b.vertex(0.0, r, 0.0), b.vertex(0.0, r, mid), b.vertex(0.0, r, h));

    let arc_bot = b.circle_edge(a0, b0, 0.0, 0.0, 0.0, r);
    let arc_top = b.circle_edge(a1, b1, 0.0, 0.0, h, r);
    let rad_a0 = b.line_edge(o0, a0);
    let rad_am = b.line_edge(om, am);
    let rad_a1 = b.line_edge(o1, a1);
    let rad_b0 = b.line_edge(b0, o0);
    let rad_bm = b.line_edge(bm, om);
    let rad_b1 = b.line_edge(b1, o1);
    let vo0 = b.line_edge(o0, om);
    let vo1 = b.line_edge(om, o1);
    let va0 = b.line_edge(a0, am);
    let va1 = b.line_edge(am, a1);
    let vb0 = b.line_edge(b0, bm);
    let vb1 = b.line_edge(bm, b1);

    let f_bot = b.plane_face(&[(arc_bot, false), (rad_a0, false), (rad_b0, false)]);
    let f_top = b.plane_face(&[(rad_a1, true), (arc_top, true), (rad_b1, true)]);
    let f_s0_lo = b.plane_face(&[(rad_a0, true), (va0, true), (rad_am, false), (vo0, false)]);
    let f_s0_hi = b.plane_face(&[(rad_am, true), (va1, true), (rad_a1, false), (vo1, false)]);
    let f_s90_lo = b.plane_face(&[(rad_b0, true), (vo0, true), (rad_bm, false), (vb0, false)]);
    let f_s90_hi = b.plane_face(&[(rad_bm, true), (vo1, true), (rad_b1, false), (vb1, false)]);
    let f_cyl = b.cylinder_face(
        &[(arc_bot, true), (vb0, true), (vb1, true), (arc_top, false), (va1, false), (va0, false)],
        0.0,
        0.0,
        0.0,
        r,
    );
    let source = b.build_member(&[f_bot, f_top, f_s0_lo, f_s0_hi, f_s90_lo, f_s90_hi, f_cyl]);
    assert_closed("split-vertical quarter cylinder", &source, 0.25 * PI * r * r * h);
}

/// Asymmetric top and bottom rims on a quarter cylinder: the top 90-degree arc
/// is split at 40 degrees while the bottom 90-degree arc stays unsplit. Each
/// rim must keep its own samples so neither cap gets unmatched T-junctions.
#[test]
fn quarter_cylinder_asymmetric_split_top_cap_meets_14983() {
    let (r, h) = (0.8, 1.0);
    let (sin40, cos40) = 40.0_f64.to_radians().sin_cos();
    let mut b = BrepBuilder::new();
    let (o0, a0, b0) = (b.vertex(0.0, 0.0, 0.0), b.vertex(r, 0.0, 0.0), b.vertex(0.0, r, 0.0));
    let (o1, a1, m1, b1) = (
        b.vertex(0.0, 0.0, h),
        b.vertex(r, 0.0, h),
        b.vertex(r * cos40, r * sin40, h),
        b.vertex(0.0, r, h),
    );
    let arc_bot = b.circle_edge(a0, b0, 0.0, 0.0, 0.0, r);
    let arc_top_1 = b.circle_edge(a1, m1, 0.0, 0.0, h, r);
    let arc_top_2 = b.circle_edge(m1, b1, 0.0, 0.0, h, r);
    let rad_a0 = b.line_edge(o0, a0);
    let rad_b0 = b.line_edge(b0, o0);
    let rad_a1 = b.line_edge(o1, a1);
    let rad_b1 = b.line_edge(b1, o1);
    let vert_o = b.line_edge(o0, o1);
    let vert_a = b.line_edge(a0, a1);
    let vert_b = b.line_edge(b0, b1);

    let f_bot = b.plane_face(&[(arc_bot, false), (rad_a0, false), (rad_b0, false)]);
    let f_top = b.plane_face(&[(rad_a1, true), (arc_top_1, true), (arc_top_2, true), (rad_b1, true)]);
    let f_side0 = b.plane_face(&[(rad_a0, true), (vert_a, true), (rad_a1, false), (vert_o, false)]);
    let f_side90 = b.plane_face(&[(rad_b0, true), (vert_o, true), (rad_b1, false), (vert_b, false)]);
    let f_cyl = b.cylinder_face(
        &[
            (arc_bot, true),
            (vert_b, true),
            (arc_top_2, false),
            (arc_top_1, false),
            (vert_a, false),
        ],
        0.0,
        0.0,
        0.0,
        r,
    );
    let source = b.build_member(&[f_bot, f_top, f_side0, f_side90, f_cyl]);
    assert_closed("asymmetric-cap quarter cylinder", &source, 0.25 * PI * r * r * h);
}

/// Asymmetric top and bottom rims on a full-turn `IfcSurfaceOfRevolution`: the
/// bottom cap is a single 360-degree circle while the top cap is split at 40
/// degrees. Both rims keep their own discretization and stitch closed.
#[test]
fn revolved_cylinder_asymmetric_caps_meet_14983() {
    let (r, h) = (0.5, 1.0);
    let (sin40, cos40) = 40.0_f64.to_radians().sin_cos();
    let mut b = BrepBuilder::new();
    let v0 = b.vertex(r, 0.0, 0.0);
    let v1 = b.vertex(r, 0.0, h);
    let m1 = b.vertex(r * cos40, r * sin40, h);
    let arc_bot = b.circle_edge(v0, v0, 0.0, 0.0, 0.0, r);
    let arc_top_1 = b.circle_edge(v1, m1, 0.0, 0.0, h, r);
    let arc_top_2 = b.circle_edge(m1, v1, 0.0, 0.0, h, r);
    let seam = b.line_edge(v0, v1);

    let f_bot = b.plane_face(&[(arc_bot, false)]);
    let f_top = b.plane_face(&[(arc_top_1, true), (arc_top_2, true)]);
    let f_rev = b.revolution_face(
        &[
            (arc_bot, true),
            (seam, true),
            (arc_top_2, false),
            (arc_top_1, false),
            (seam, false),
        ],
        r,
        0.0,
        h,
    );
    let source = b.build_member(&[f_bot, f_top, f_rev]);
    assert_closed("asymmetric-cap revolved cylinder", &source, PI * r * r * h);
}

/// Asymmetric split vertical generators on a half cylinder: stacked flat faces
/// end at z = 0.4 on side A (0 degrees) and z = 0.6 on side B (180 degrees).
/// Each vertical generator must keep only its own intermediate heights.
#[test]
fn half_cylinder_asymmetric_split_vertical_edges_meet_14983() {
    let (r, h, za, zb) = (0.8, 1.0, 0.4, 0.6);
    let mut b = BrepBuilder::new();
    let (a0, am, a1) = (b.vertex(r, 0.0, 0.0), b.vertex(r, 0.0, za), b.vertex(r, 0.0, h));
    let (b0, bm, b1) = (b.vertex(-r, 0.0, 0.0), b.vertex(-r, 0.0, zb), b.vertex(-r, 0.0, h));

    let arc_bot = b.circle_edge(a0, b0, 0.0, 0.0, 0.0, r);
    let arc_top = b.circle_edge(a1, b1, 0.0, 0.0, h, r);
    let diam_0 = b.line_edge(b0, a0);
    let diam_1 = b.line_edge(b1, a1);
    let diag = b.line_edge(bm, am);
    let va0 = b.line_edge(a0, am);
    let va1 = b.line_edge(am, a1);
    let vb0 = b.line_edge(b0, bm);
    let vb1 = b.line_edge(bm, b1);

    let f_bot = b.plane_face(&[(diam_0, false), (arc_bot, false)]);
    let f_top = b.plane_face(&[(arc_top, true), (diam_1, true)]);
    let f_flat_lo = b.plane_face(&[(diam_0, true), (va0, true), (diag, false), (vb0, false)]);
    let f_flat_hi = b.plane_face(&[(diag, true), (va1, true), (diam_1, false), (vb1, false)]);
    let f_cyl = b.cylinder_face(
        &[(arc_bot, true), (vb0, true), (vb1, true), (arc_top, false), (va1, false), (va0, false)],
        0.0,
        0.0,
        0.0,
        r,
    );
    let source = b.build_member(&[f_bot, f_top, f_flat_lo, f_flat_hi, f_cyl]);
    assert_closed("asymmetric-split-vertical half cylinder", &source, 0.5 * PI * r * r * h);
}

/// Untrusted input bound: a revolved surface whose profile points times
/// boundary rim samples exceeds the per-face vertex/triangle budget must be
/// refused cleanly instead of allocating quadratically.
#[test]
fn oversized_revolved_face_is_refused_without_blowup_14983() {
    let mut b = BrepBuilder::new();
    let profile_count = 600usize;
    let ring_count = 500usize;

    let profile_pts: Vec<u32> = (0..profile_count)
        .map(|k| b.point(1.0, 0.0, k as f64 / (profile_count - 1) as f64))
        .collect();
    let mut ring_pts: Vec<u32> = (0..ring_count)
        .map(|k| {
            let a = TAU * k as f64 / ring_count as f64;
            b.point(a.cos(), a.sin(), 0.0)
        })
        .collect();
    ring_pts.push(ring_pts[0]);

    let v0 = b.vertex(1.0, 0.0, 0.0);
    let ring_edge = b.polyline_edge(v0, v0, &ring_pts);
    let f_rev = b.revolution_face_profile(&[(ring_edge, true)], &profile_pts);
    let source = b.build_member(&[f_rev]);

    let mesh = tessellate(&source, TessellationQuality::Medium);
    assert!(
        mesh.indices.is_empty() && mesh.positions.is_empty(),
        "oversized {profile_count}x{ring_count} revolved face must be refused cleanly"
    );
}
