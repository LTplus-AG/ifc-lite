// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Cases and pin for the geometry op parity check, shared by the native leg
//! (`rust/geometry/tests/wasm32_op_parity.rs`) and the wasm32-unknown-unknown
//! leg (`rust/wasm-bindings/tests/wasm32_op_parity.rs`), so the legs cannot
//! drift. Report: `rust/geometry/tests/wasm32_op_parity/REPORT.md`.
//!
//! Each case serialises to one line: outcome, vertex/triangle counts, FNV-1a
//! hashes of the exact f32 position/normal bits and the u32 indices, and the
//! failure flags (`BoolFailure` reasons, `budget::tripped()`).

use ifc_lite_core::hash::Fnv1a64;
use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_testkit::step::step_file;
use ifc_lite_geometry::kernel::{budget, mesh_bridge};
use ifc_lite_geometry::{
    extrude_profile, BoolFailureReason, ClippingProcessor, GeometryRouter, GroupCut, Matrix4, Mesh, Plane, Point2,
    Point3, Profile2D, Vector3,
};
use std::fmt::Write as _;

/// Every target asserts this one pin; a wasm32 line that differs fails.
const EXPECTED: &str = include_str!("../wasm32_op_parity.expected");

/// The near-coplanar pair at an unbounded cap (proves it escalates) and at a
/// cap of 1 (trips on the first escalation).
const BUDGET_CASES: [(&str, Option<u64>); 2] = [("near_coplanar_unbounded", None), ("near_coplanar_cap1", Some(1))];

fn hash<const N: usize>(words: impl Iterator<Item = [u8; N]>) -> u64 {
    let mut h = Fnv1a64::new();
    words.for_each(|w| {
        h.write(&w);
    });
    h.finish()
}

fn mesh_fields(m: &Mesh) -> String {
    format!(
        "v={} t={} pos={:016x} nrm={:016x} idx={:016x}",
        m.vertex_count(),
        m.triangle_count(),
        hash(m.positions.iter().map(|x| x.to_bits().to_le_bytes())),
        hash(m.normals.iter().map(|x| x.to_bits().to_le_bytes())),
        hash(m.indices.iter().map(|i| i.to_le_bytes())),
    )
}

/// `Err` without its message: like `failures`, the text is a diagnostic.
fn outcome<E>(r: Result<Mesh, E>) -> String {
    r.map_or_else(|_| "Err".to_owned(), |m| format!("Ok {}", mesh_fields(&m)))
}

/// Axis-aligned box `[o, o + size]`: 12 outward-wound triangles, 4 vertices
/// per face carrying that face's outward normal, as an extrusion emits them.
fn cuboid(o: [f64; 3], size: [f64; 3]) -> Mesh {
    // Corner `i` sits at `o + size * (bit0, bit1, bit2)` of `i`.
    let corner = |i: u32| {
        Point3::new(
            o[0] + size[0] * f64::from(i & 1),
            o[1] + size[1] * f64::from((i >> 1) & 1),
            o[2] + size[2] * f64::from((i >> 2) & 1),
        )
    };
    let faces = [
        ([0, 2, 3, 1], [0.0, 0.0, -1.0]),
        ([4, 5, 7, 6], [0.0, 0.0, 1.0]),
        ([0, 1, 5, 4], [0.0, -1.0, 0.0]),
        ([2, 6, 7, 3], [0.0, 1.0, 0.0]),
        ([0, 4, 6, 2], [-1.0, 0.0, 0.0]),
        ([1, 3, 7, 5], [1.0, 0.0, 0.0]),
    ];
    let mut m = Mesh::with_capacity(24, 36);
    for (f, n) in faces {
        let base = m.vertex_count() as u32;
        for i in f {
            m.add_vertex(corner(i), Vector3::from(n));
        }
        m.add_triangle(base, base + 1, base + 2);
        m.add_triangle(base, base + 2, base + 3);
    }
    m
}

/// `m` rotated about z by the rotation whose cosine/sine are 0.6/0.8 (exact
/// literals, so no target libm is involved), then translated. Normals turn
/// with the positions.
fn rotated(m: &Mesh, t: [f64; 3]) -> Mesh {
    assert_eq!(m.normals.len(), m.positions.len(), "rotated() needs one normal per vertex");
    let (c, s) = (0.6_f64, 0.8_f64);
    let mut out = Mesh::with_capacity(m.vertex_count(), m.indices.len());
    for (p, n) in m.positions.chunks_exact(3).zip(m.normals.chunks_exact(3)) {
        let (x, y, z) = (f64::from(p[0]), f64::from(p[1]), f64::from(p[2]));
        let (nx, ny, nz) = (f64::from(n[0]), f64::from(n[1]), f64::from(n[2]));
        out.add_vertex(
            Point3::new(c * x - s * y + t[0], s * x + c * y + t[1], z + t[2]),
            Vector3::new(c * nx - s * ny, s * nx + c * ny, nz),
        );
    }
    out.indices.clone_from(&m.indices);
    out
}

/// Overlapping unit boxes whose seams drift a few µm off the snap grid, so
/// faces are near-coplanar and the exact predicates escalate past the
/// interval filter (the #1109 budget fixture's geometry from
/// `bool_failure_test.rs`, built here with per-face vertices),
/// and the unit box the budget cases subtract from or union with it.
fn near_coplanar_pair() -> (Mesh, Mesh) {
    let mut host = Mesh::new();
    for i in 0..24 {
        let off = f64::from(i) * 0.5 + f64::from(i) * 1.0e-5;
        host.merge(&cuboid([off, off * 0.5, 0.0], [1.0; 3]));
    }
    (host, cuboid([2.0, 1.0, 0.0], [1.0; 3]))
}

fn pts(xy: &[[f64; 2]]) -> Vec<Point2<f64>> {
    xy.iter().map(|p| Point2::new(p[0], p[1])).collect()
}

/// Failure reasons by variant. `KernelError` drops its message: the text is
/// a diagnostic, not part of the parity contract.
fn failures(p: &ClippingProcessor) -> String {
    let reasons: Vec<String> = p
        .take_failures()
        .iter()
        .map(|f| match f.reason {
            BoolFailureReason::KernelError(_) => "KernelError(..)".to_owned(),
            ref r => format!("{r:?}"),
        })
        .collect();
    format!("failures=[{}]", reasons.join(","))
}

fn group_cut(cut: &GroupCut) -> String {
    let (tag, m) = match cut {
        GroupCut::Cut(m) => ("Cut", m),
        GroupCut::Retessellated(m) => ("Retessellated", m),
        GroupCut::Rejected(r) => return format!("Rejected({r:?})"),
    };
    format!("{tag} {}", mesh_fields(m))
}

/// Run `f` with the per-boolean escalation cap set to `cap`, then restore it,
/// also when `f` panics.
fn with_cap<T>(cap: Option<u64>, f: impl FnOnce() -> T) -> T {
    struct Restore(Option<u64>);
    impl Drop for Restore {
        fn drop(&mut self) {
            budget::set_cap(self.0);
        }
    }
    let _restore = Restore(budget::cap());
    budget::set_cap(cap);
    f()
}

fn extrude_cases(out: &mut String) {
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
        writeln!(out, "extrude_profile/{name} {}", outcome(extrude_profile(profile, depth, transform))).unwrap();
    }
}

fn subtract_cases(out: &mut String) {
    let host = cuboid([0.0; 3], [1.0; 3]);
    let cases = [
        ("overlap_box", cuboid([0.25, 0.25, 0.25], [1.0; 3])),
        ("through_slot", cuboid([0.4, -0.5, 0.2], [0.2, 2.0, 0.6])),
        ("rotated_cutter", rotated(&cuboid([-0.2, -0.2, -0.5], [0.4, 0.4, 2.0]), [0.5, 0.5, 0.0])),
        ("disjoint", cuboid([10.0; 3], [1.0; 3])),
        ("empty_operand", Mesh::new()),
    ];
    for (name, operand) in cases {
        let p = ClippingProcessor::new();
        let cut = p.subtract_operand(&host, &operand);
        writeln!(out, "subtract_operand/{name} {} {}", group_cut(&cut), failures(&p)).unwrap();
    }
    let (host, cutter) = near_coplanar_pair();
    for (name, cap) in BUDGET_CASES {
        let p = ClippingProcessor::new();
        let cut = with_cap(cap, || p.subtract_operand(&host, &cutter));
        writeln!(out, "subtract_operand/{name} {} {} tripped={}", group_cut(&cut), failures(&p), budget::tripped())
            .unwrap();
    }
}

fn clip_cases(out: &mut String) {
    let unit = cuboid([0.0; 3], [1.0; 3]);
    let far = cuboid([5000.0, -3000.0, 0.0], [1.0; 3]);
    let cases = [
        ("z_half", &unit, Plane::new(Point3::new(0.0, 0.0, 0.5), Vector3::new(0.0, 0.0, 1.0))),
        ("oblique_111", &unit, Plane::new(Point3::new(0.5, 0.5, 0.5), Vector3::new(1.0, 1.0, 1.0))),
        ("on_face", &unit, Plane::new(Point3::new(0.0, 0.0, 1.0), Vector3::new(0.0, 0.0, -1.0))),
        ("all_behind", &unit, Plane::new(Point3::new(0.0, 0.0, 5.0), Vector3::new(0.0, 0.0, 1.0))),
        ("far_from_origin", &far, Plane::new(Point3::new(5000.5, 0.0, 0.0), Vector3::new(1.0, 0.0, 0.0))),
    ];
    let p = ClippingProcessor::new();
    for (name, mesh, plane) in cases {
        writeln!(out, "clip_mesh/{name} {}", outcome(p.clip_mesh(mesh, &plane))).unwrap();
    }
}

fn union_cases(out: &mut String) {
    let a = cuboid([0.0; 3], [1.0; 3]);
    let pairs = [
        ("overlap", cuboid([0.5, 0.5, 0.5], [1.0; 3])),
        ("rotated", rotated(&cuboid([-0.5, -0.5, 0.25], [1.0, 1.0, 0.5]), [1.0, 1.0, 0.0])),
        ("face_touching", cuboid([1.0, 0.0, 0.0], [1.0; 3])),
        ("disjoint", cuboid([10.0; 3], [1.0; 3])),
        ("empty_operand", Mesh::new()),
    ];
    let (host, cutter) = near_coplanar_pair();

    for (name, b) in &pairs {
        let m = mesh_bridge::union(&a, b);
        writeln!(out, "kernel_union/{name} {} tripped={}", mesh_fields(&m), budget::tripped()).unwrap();
    }
    let m = mesh_bridge::union(&Mesh::new(), &Mesh::new());
    writeln!(out, "kernel_union/both_empty {} tripped={}", mesh_fields(&m), budget::tripped()).unwrap();
    for (name, cap) in BUDGET_CASES {
        let (m, escalations, tripped) =
            with_cap(cap, || (mesh_bridge::union(&host, &cutter), budget::count(), budget::tripped()));
        writeln!(out, "kernel_union/{name} {} tripped={tripped} escalations_gt0={}", mesh_fields(&m), escalations > 0)
            .unwrap();
    }

    for (name, b) in &pairs {
        let p = ClippingProcessor::new();
        writeln!(out, "union_mesh/{name} {} {}", outcome(p.union_mesh(&a, b)), failures(&p)).unwrap();
    }
    let mut merged = host.clone();
    merged.merge(&cutter);
    let merged = mesh_fields(&merged);
    for (name, cap) in BUDGET_CASES {
        let p = ClippingProcessor::new();
        let line = with_cap(cap, || p.union_mesh(&host, &cutter)).map_or_else(
            |_| "Err".to_owned(),
            |m| {
                let fields = mesh_fields(&m);
                let equal = fields == merged;
                format!("Ok {fields} equals_plain_merge={equal}")
            },
        );
        writeln!(out, "union_mesh/{name} {line} {}", failures(&p)).unwrap();
    }
}

/// `IfcRevolvedAreaSolid` through the production processor, file units in
/// metres and radians (no unit assignment), so no unit scaling is involved.
fn revolve_cases(out: &mut String) {
    let solids = [
        ("rect_quarter", "IFCRECTANGLEPROFILEDEF(.AREA.,'r',#3,0.2,0.4)", "1.5707963267948966"),
        ("rect_full", "IFCRECTANGLEPROFILEDEF(.AREA.,'r',#3,0.2,0.4)", "6.283185307179586"),
        ("circle_full", "IFCCIRCLEPROFILEDEF(.AREA.,'c',#3,0.1)", "6.283185307179586"),
    ];
    for (name, profile, angle) in solids {
        let ifc = step_file(
            "IFC4",
            &[
                format!("#1={profile};"),
                "#2=IFCCARTESIANPOINT((0.,0.));".into(),
                "#3=IFCAXIS2PLACEMENT2D(#2,$);".into(),
                "#4=IFCCARTESIANPOINT((0.,1.,0.));".into(),
                "#5=IFCDIRECTION((1.,0.,0.));".into(),
                "#6=IFCAXIS1PLACEMENT(#4,#5);".into(),
                "#7=IFCCARTESIANPOINT((0.,0.,0.));".into(),
                "#8=IFCAXIS2PLACEMENT3D(#7,$,$);".into(),
                format!("#10=IFCREVOLVEDAREASOLID(#1,#8,#6,{angle});"),
            ],
        );
        let mut decoder = EntityDecoder::with_index(&ifc, build_entity_index(&ifc));
        let entity = decoder.decode_by_id(10).expect("decode IfcRevolvedAreaSolid");
        let mesh = GeometryRouter::new().process_representation_item(&entity, &mut decoder);
        writeln!(out, "revolve/{name} {}", outcome(mesh)).unwrap();
    }
}

/// Run every case and assert the lines equal the pin.
///
/// Run on one thread: the budget cases change the process-global cap.
pub fn assert_matches_pin() {
    // The env override beats `budget::set_cap`, which the budget cases use.
    // (The element cap's override needs `begin_element`, which no case calls.)
    assert!(
        std::env::var_os("IFC_LITE_CSG_BUDGET").is_none(),
        "unset IFC_LITE_CSG_BUDGET: it overrides the cap this test sets"
    );
    let mut actual = String::new();
    extrude_cases(&mut actual);
    subtract_cases(&mut actual);
    clip_cases(&mut actual);
    union_cases(&mut actual);
    revolve_cases(&mut actual);
    assert!(
        actual == EXPECTED.replace("\r\n", "\n"),
        "geometry op output moved on {}; check no IFC_LITE_* geometry env \
         override is set, re-pin only an intended change and re-run the wasm32 \
         legs (rust/geometry/tests/wasm32_op_parity/REPORT.md). \
         Actual lines:\n{actual}",
        std::env::consts::ARCH,
    );
}
