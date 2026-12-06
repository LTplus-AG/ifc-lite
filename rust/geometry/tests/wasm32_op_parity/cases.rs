// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cases and pin for the geometry op parity check, shared by the native leg
//! (`rust/geometry/tests/wasm32_op_parity.rs`) and the wasm32-unknown-unknown
//! leg (`rust/wasm-bindings/tests/wasm32_op_parity.rs`), so the legs cannot
//! drift. Report: `docs/architecture/wasm32-op-parity.md`.
//!
//! Each case serialises to one line: outcome, vertex/triangle counts, FNV-1a
//! hashes of the exact f32 position/normal bits and the u32 indices, and the
//! failure flags (`BoolFailure` reasons, `budget::tripped()`).

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::kernel::{budget, mesh_bridge};
use ifc_lite_geometry::{
    extrude_profile, ClippingProcessor, GeometryRouter, GroupCut, Matrix4, Mesh, Plane, Point2,
    Point3, Profile2D, Vector3,
};
use std::fmt::Write as _;

const EXPECTED: &str = include_str!("../wasm32_op_parity.expected");

/// Cases whose wasm32 line is allowed to differ from the native pin, with
/// the wasm32 line it must equal instead. Empty when every op is
/// bit-identical.
const WASM32_DIFFERS: &[(&str, &str)] = &[];

fn fnv1a(bytes: impl IntoIterator<Item = u8>) -> u64 {
    bytes.into_iter().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ u64::from(b)).wrapping_mul(0x0100_0000_01b3))
}

fn f32_bits(v: &[f32]) -> impl Iterator<Item = u8> + '_ {
    v.iter().flat_map(|x| x.to_bits().to_le_bytes())
}

fn mesh_fields(m: &Mesh) -> String {
    format!(
        "v={} t={} pos={:016x} nrm={:016x} idx={:016x}",
        m.vertex_count(),
        m.triangle_count(),
        fnv1a(f32_bits(&m.positions)),
        fnv1a(f32_bits(&m.normals)),
        fnv1a(m.indices.iter().flat_map(|i| i.to_le_bytes())),
    )
}

/// Axis-aligned box `[o, o + size]`, 12 outward-wound triangles.
fn cuboid(o: [f64; 3], size: [f64; 3]) -> Mesh {
    let mut m = Mesh::with_capacity(8, 36);
    for i in 0..8 {
        let p = Point3::new(
            o[0] + size[0] * f64::from(i & 1),
            o[1] + size[1] * f64::from((i >> 1) & 1),
            o[2] + size[2] * f64::from((i >> 2) & 1),
        );
        m.add_vertex(p, Vector3::zeros());
    }
    for f in [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] {
        m.add_triangle(f[0], f[1], f[2]);
        m.add_triangle(f[0], f[2], f[3]);
    }
    m
}

/// `m` rotated about z by the rotation whose cosine/sine are 0.6/0.8 (exact
/// literals, so no target libm is involved), then translated.
fn rotated(m: &Mesh, t: [f64; 3]) -> Mesh {
    let (c, s) = (0.6_f64, 0.8_f64);
    let mut out = Mesh::with_capacity(m.vertex_count(), m.indices.len());
    for p in m.positions.chunks_exact(3) {
        let (x, y, z) = (f64::from(p[0]), f64::from(p[1]), f64::from(p[2]));
        out.add_vertex(Point3::new(c * x - s * y + t[0], s * x + c * y + t[1], z + t[2]), Vector3::zeros());
    }
    out.indices.clone_from(&m.indices);
    out
}

/// Overlapping unit boxes whose seams drift a few µm off the snap grid, so
/// faces are near-coplanar and the exact predicates escalate past the
/// interval filter (the #1109 budget fixture from `bool_failure_test.rs`).
fn near_coplanar_boxes() -> Mesh {
    let mut m = Mesh::new();
    for i in 0..24 {
        let off = f64::from(i) * 0.5 + f64::from(i) * 1.0e-5;
        m.merge(&cuboid([off, off * 0.5, 0.0], [1.0; 3]));
    }
    m
}

fn pts(xy: &[[f64; 2]]) -> Vec<Point2<f64>> {
    xy.iter().map(|p| Point2::new(p[0], p[1])).collect()
}

fn failures(p: &ClippingProcessor) -> String {
    let reasons: Vec<String> = p.take_failures().iter().map(|f| format!("{:?}", f.reason)).collect();
    format!("failures=[{}]", reasons.join(","))
}

fn group_cut(cut: &GroupCut) -> String {
    match cut {
        GroupCut::Cut(m) => format!("Cut {}", mesh_fields(m)),
        GroupCut::Retessellated(m) => format!("Retessellated {}", mesh_fields(m)),
        GroupCut::Rejected(r) => format!("Rejected({r:?})"),
    }
}

/// Run `f` with the per-boolean escalation cap set to `cap`, then restore.
fn with_cap<T>(cap: Option<u64>, f: impl FnOnce() -> T) -> T {
    let restore = budget::cap();
    budget::set_cap(cap);
    let out = f();
    budget::set_cap(restore);
    out
}

fn extrude_cases(out: &mut Vec<(String, String)>) {
    let rect = Profile2D::new(pts(&[[0.0, 0.0], [2.0, 0.0], [2.0, 1.0], [0.0, 1.0]]));
    let mut holed = Profile2D::new(pts(&[[0.0, 0.0], [3.0, 0.0], [3.0, 1.0], [1.0, 1.0], [1.0, 2.5], [0.0, 2.5]]));
    holed.add_hole(pts(&[[0.25, 0.25], [0.25, 0.75], [0.75, 0.75], [0.75, 0.25]]));
    // Rotation 0.6/0.8 about z plus a large translation: the transform path.
    let xf = Matrix4::new(
        0.6, -0.8, 0.0, 1000.5, //
        0.8, 0.6, 0.0, -250.25, //
        0.0, 0.0, 1.0, 3.0, //
        0.0, 0.0, 0.0, 1.0,
    );
    // Profile points from this target's `sin_cos`: the same trig a circle
    // profile tessellation runs (see mesh-determinism.md "libm trig ULP").
    let circle = Profile2D::new(
        (0..32)
            .map(|i| {
                let (s, c) = (std::f64::consts::TAU * f64::from(i) / 32.0).sin_cos();
                Point2::new(0.5 * c, 0.5 * s)
            })
            .collect(),
    );
    let collinear = Profile2D::new(pts(&[[0.0, 0.0], [1.0, 0.0], [2.0, 0.0]]));
    let cases: [(&str, &Profile2D, f64, Option<Matrix4<f64>>); 5] = [
        ("rect", &rect, 3.0, None),
        ("l_shape_hole_transformed", &holed, 2.5, Some(xf)),
        ("circle32_sincos", &circle, 1.0, None),
        ("rect_negative_depth", &rect, -1.5, None),
        ("collinear_degenerate", &collinear, 1.0, None),
    ];
    for (name, profile, depth, transform) in cases {
        let line = match extrude_profile(profile, depth, transform) {
            Ok(m) => format!("Ok {}", mesh_fields(&m)),
            Err(e) => format!("Err({e})"),
        };
        out.push((format!("extrude_profile/{name}"), line));
    }
}

fn subtract_cases(out: &mut Vec<(String, String)>) {
    let host = cuboid([0.0; 3], [1.0; 3]);
    let cases = [
        ("overlap_box", host.clone(), cuboid([0.25, 0.25, 0.25], [1.0; 3])),
        ("through_slot", host.clone(), cuboid([0.4, -0.5, 0.2], [0.2, 2.0, 0.6])),
        ("rotated_cutter", host.clone(), rotated(&cuboid([-0.2, -0.2, -0.5], [0.4, 0.4, 2.0]), [0.5, 0.5, 0.0])),
        ("disjoint", host.clone(), cuboid([10.0; 3], [1.0; 3])),
        ("empty_operand", host.clone(), Mesh::new()),
    ];
    for (name, base, operand) in cases {
        let p = ClippingProcessor::new();
        let cut = p.subtract_operand(&base, &operand);
        out.push((format!("subtract_operand/{name}"), format!("{} {}", group_cut(&cut), failures(&p))));
    }
    let (host, cutter) = (near_coplanar_boxes(), cuboid([2.0, 1.0, 0.0], [1.0; 3]));
    for (name, cap) in [("near_coplanar_unbounded", None), ("near_coplanar_cap1", Some(1))] {
        let p = ClippingProcessor::new();
        let cut = with_cap(cap, || p.subtract_operand(&host, &cutter));
        out.push((
            format!("subtract_operand/{name}"),
            format!("{} {} tripped={}", group_cut(&cut), failures(&p), budget::tripped()),
        ));
    }
}

fn clip_cases(out: &mut Vec<(String, String)>) {
    let host = cuboid([0.0; 3], [1.0; 3]);
    let planes = [
        ("z_half", Plane::new(Point3::new(0.0, 0.0, 0.5), Vector3::new(0.0, 0.0, 1.0))),
        ("oblique_111", Plane::new(Point3::new(0.5, 0.5, 0.5), Vector3::new(1.0, 1.0, 1.0))),
        ("on_face", Plane::new(Point3::new(0.0, 0.0, 1.0), Vector3::new(0.0, 0.0, -1.0))),
        ("all_behind", Plane::new(Point3::new(0.0, 0.0, 5.0), Vector3::new(0.0, 0.0, 1.0))),
    ];
    let p = ClippingProcessor::new();
    for (name, plane) in planes {
        let line = match p.clip_mesh(&host, &plane) {
            Ok(m) => format!("Ok {}", mesh_fields(&m)),
            Err(e) => format!("Err({e})"),
        };
        out.push((format!("clip_mesh/{name}"), line));
    }
    let big = cuboid([5000.0, -3000.0, 0.0], [1.0; 3]);
    let plane = Plane::new(Point3::new(5000.5, 0.0, 0.0), Vector3::new(1.0, 0.0, 0.0));
    let line = p.clip_mesh(&big, &plane).map_or_else(|e| format!("Err({e})"), |m| format!("Ok {}", mesh_fields(&m)));
    out.push(("clip_mesh/far_from_origin".into(), line));
}

fn union_cases(out: &mut Vec<(String, String)>) {
    let a = cuboid([0.0; 3], [1.0; 3]);
    let pairs = [
        ("overlap", a.clone(), cuboid([0.5, 0.5, 0.5], [1.0; 3])),
        ("rotated", a.clone(), rotated(&cuboid([-0.5, -0.5, 0.25], [1.0, 1.0, 0.5]), [1.0, 1.0, 0.0])),
        ("face_touching", a.clone(), cuboid([1.0, 0.0, 0.0], [1.0; 3])),
        ("disjoint", a.clone(), cuboid([10.0; 3], [1.0; 3])),
        ("empty_operand", a.clone(), Mesh::new()),
    ];
    let (host, cutter) = (near_coplanar_boxes(), cuboid([2.0, 1.0, 0.0], [1.0; 3]));
    let budget_pairs = [("near_coplanar_unbounded", None), ("near_coplanar_cap1", Some(1))];

    for (name, x, y) in &pairs {
        let m = mesh_bridge::union(x, y);
        out.push((format!("kernel_union/{name}"), format!("{} tripped={}", mesh_fields(&m), budget::tripped())));
    }
    for (name, cap) in budget_pairs {
        let (m, escalations, tripped) = with_cap(cap, || {
            let m = mesh_bridge::union(&host, &cutter);
            (m, budget::count(), budget::tripped())
        });
        out.push((
            format!("kernel_union/{name}"),
            format!("{} tripped={tripped} escalations_gt0={}", mesh_fields(&m), escalations > 0),
        ));
    }

    for (name, x, y) in &pairs {
        let p = ClippingProcessor::new();
        let line = p.union_mesh(x, y).map_or_else(|e| format!("Err({e})"), |m| format!("Ok {}", mesh_fields(&m)));
        out.push((format!("union_mesh/{name}"), format!("{line} {}", failures(&p))));
    }
    let mut merged = host.clone();
    merged.merge(&cutter);
    for (name, cap) in budget_pairs {
        let p = ClippingProcessor::new();
        let r = with_cap(cap, || p.union_mesh(&host, &cutter));
        let line = r.map_or_else(
            |e| format!("Err({e})"),
            |m| format!("Ok {} equals_plain_merge={}", mesh_fields(&m), mesh_fields(&m) == mesh_fields(&merged)),
        );
        out.push((format!("union_mesh/{name}"), format!("{line} {}", failures(&p))));
    }
}

/// `IfcRevolvedAreaSolid` through the production processor, file units in
/// metres and radians (no unit assignment), so no unit scaling is involved.
fn revolve_cases(out: &mut Vec<(String, String)>) {
    let solids = [
        ("rect_quarter", "IFCRECTANGLEPROFILEDEF(.AREA.,'r',#3,0.2,0.4)", "1.5707963267948966"),
        ("rect_full", "IFCRECTANGLEPROFILEDEF(.AREA.,'r',#3,0.2,0.4)", "6.283185307179586"),
        ("circle_full", "IFCCIRCLEPROFILEDEF(.AREA.,'c',#3,0.1)", "6.283185307179586"),
    ];
    for (name, profile, angle) in solids {
        let ifc = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('r.ifc','',(''),(''),'','','');\n\
             FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
             #1={profile};\n#2=IFCCARTESIANPOINT((0.,0.));\n#3=IFCAXIS2PLACEMENT2D(#2,$);\n\
             #4=IFCCARTESIANPOINT((0.,1.,0.));\n#5=IFCDIRECTION((1.,0.,0.));\n#6=IFCAXIS1PLACEMENT(#4,#5);\n\
             #7=IFCCARTESIANPOINT((0.,0.,0.));\n#8=IFCAXIS2PLACEMENT3D(#7,$,$);\n\
             #10=IFCREVOLVEDAREASOLID(#1,#8,#6,{angle});\nENDSEC;\nEND-ISO-10303-21;\n"
        );
        let mut decoder = EntityDecoder::with_index(&ifc, build_entity_index(&ifc));
        let entity = decoder.decode_by_id(10).expect("decode IfcRevolvedAreaSolid");
        let line = GeometryRouter::new()
            .process_representation_item(&entity, &mut decoder)
            .map_or_else(|e| format!("Err({e})"), |m| format!("Ok {}", mesh_fields(&m)));
        out.push((format!("revolve/{name}"), line));
    }
}

/// Run every case and assert the lines equal the pin for this target.
///
/// Run on one thread: the budget cases change the process-global cap.
pub fn assert_matches_pin() {
    let mut lines = Vec::new();
    extrude_cases(&mut lines);
    subtract_cases(&mut lines);
    clip_cases(&mut lines);
    union_cases(&mut lines);
    revolve_cases(&mut lines);

    let mut actual = String::new();
    for (case, line) in &lines {
        writeln!(actual, "{case} {line}").unwrap();
    }
    let wasm32 = cfg!(target_arch = "wasm32");
    let mut expected = String::new();
    for row in EXPECTED.lines() {
        let case = row.split(' ').next().unwrap_or_default();
        let row = match WASM32_DIFFERS.iter().find(|(c, _)| *c == case) {
            Some((_, wasm_row)) if wasm32 => *wasm_row,
            _ => row,
        };
        writeln!(expected, "{row}").unwrap();
    }
    assert!(
        actual == expected,
        "geometry op output moved on {}; re-pin only an intended change and \
         re-run the wasm32 legs (docs/architecture/wasm32-op-parity.md). \
         Actual lines:\n{actual}",
        std::env::consts::ARCH,
    );
}
