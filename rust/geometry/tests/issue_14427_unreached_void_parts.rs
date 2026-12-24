// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #14427: parts of an element with openings that no
//! opening reaches must keep their faces and area (as on an element without
//! openings), while parts reached by an opening (including openings lengthened
//! through multi-skin walls and rolled wall-frame openings), near-1 km local
//! frames, fallback bodies, resource budgets, and single-part hosts stay sound.

use std::f64::consts::TAU;

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::resource::{ExecutionAccount, ExecutionPolicy, ResourceLimits};
use ifc_lite_geometry::{Error, GeometryRouter, Mesh, Vector3};
use rustc_hash::{FxHashMap, FxHashSet};

struct StepBuilder {
    next_id: u32,
    lines: Vec<String>,
}

impl StepBuilder {
    fn new(start_id: u32) -> Self {
        Self { next_id: start_id, lines: Vec::new() }
    }

    fn add(&mut self, body: String) -> String {
        let id = self.next_id;
        self.next_id += 1;
        self.lines.push(format!("#{id}={body};"));
        format!("#{id}")
    }

    fn pt(&mut self, x: f64, y: f64, z: f64) -> String {
        self.add(format!("IFCCARTESIANPOINT(({x:.9},{y:.9},{z:.9}))"))
    }

    fn tri(&mut self, a: &str, b: &str, c: &str) -> String {
        let lp = self.add(format!("IFCPOLYLOOP(({a},{b},{c}))"));
        let bd = self.add(format!("IFCFACEOUTERBOUND({lp},.T.)"));
        self.add(format!("IFCFACE(({bd}))"))
    }

    fn box_faces(&mut self, lo: [f64; 3], hi: [f64; 3]) -> Vec<String> {
        self.rotated_box_faces([lo[0], hi[0]], [lo[1], hi[1]], [lo[2], hi[2]], 1.0, 0.0)
    }

    fn rotated_box_faces(
        &mut self,
        u: [f64; 2],
        v: [f64; 2],
        z: [f64; 2],
        c: f64,
        s: f64,
    ) -> Vec<String> {
        let mut rpt = |uu: f64, vv: f64, zz: f64| self.pt(uu * c - vv * s, uu * s + vv * c, zz);
        let b0 = rpt(u[0], v[0], z[0]);
        let b1 = rpt(u[1], v[0], z[0]);
        let b2 = rpt(u[1], v[1], z[0]);
        let b3 = rpt(u[0], v[1], z[0]);
        let t0 = rpt(u[0], v[0], z[1]);
        let t1 = rpt(u[1], v[0], z[1]);
        let t2 = rpt(u[1], v[1], z[1]);
        let t3 = rpt(u[0], v[1], z[1]);
        vec![
            self.tri(&b0, &b2, &b1),
            self.tri(&b0, &b3, &b2),
            self.tri(&t0, &t1, &t2),
            self.tri(&t0, &t2, &t3),
            self.tri(&b0, &b1, &t1),
            self.tri(&b0, &t1, &t0),
            self.tri(&b3, &t2, &b2),
            self.tri(&b3, &t3, &t2),
            self.tri(&b0, &t0, &t3),
            self.tri(&b0, &t3, &b3),
            self.tri(&b1, &b2, &t2),
            self.tri(&b1, &t2, &t1),
        ]
    }

    fn disc_faces(&mut self, cx: f64, cy: f64, z: f64, r: f64, n: usize) -> Vec<String> {
        let center = self.pt(cx, cy, z);
        let rim: Vec<String> = (0..n)
            .map(|k| {
                let angle = TAU * (k as f64) / (n as f64);
                self.pt(cx + r * angle.cos(), cy + r * angle.sin(), z)
            })
            .collect();
        (0..n).map(|k| self.tri(&center, &rim[k], &rim[(k + 1) % n])).collect()
    }
}

#[derive(Clone, Copy)]
enum FaceOrder {
    Natural,
    Reversed,
    Interleaved,
}

fn build_plate_and_disc_ifc(
    disc_cx_mm: f64,
    disc_r_mm: f64,
    disc_n: usize,
    order: FaceOrder,
    separate_items: bool,
    with_opening: bool,
) -> String {
    build_plate_and_disc_ifc_at(disc_cx_mm, disc_r_mm, disc_n, order, separate_items, with_opening, [0.0; 3])
}

fn build_plate_and_disc_ifc_at(
    disc_cx_mm: f64,
    disc_r_mm: f64,
    disc_n: usize,
    order: FaceOrder,
    separate_items: bool,
    with_opening: bool,
    host_offset_mm: [f64; 3],
) -> String {
    let mut b = StepBuilder::new(100);
    let plate = b.box_faces([0.0, 0.0, 0.0], [400.0, 400.0, 20.0]);
    let disc = b.disc_faces(disc_cx_mm, 200.0, 0.0, disc_r_mm, disc_n);

    let items_list = if separate_items {
        let s1 = b.add(format!("IFCOPENSHELL(({}))", plate.join(",")));
        let m1 = b.add(format!("IFCSHELLBASEDSURFACEMODEL(({s1}))"));
        let s2 = b.add(format!("IFCOPENSHELL(({}))", disc.join(",")));
        let m2 = b.add(format!("IFCSHELLBASEDSURFACEMODEL(({s2}))"));
        format!("{m1},{m2}")
    } else {
        let faces: Vec<String> = match order {
            FaceOrder::Natural => plate.into_iter().chain(disc).collect(),
            FaceOrder::Reversed => plate.into_iter().chain(disc).rev().collect(),
            FaceOrder::Interleaved => {
                let mut out = Vec::with_capacity(plate.len() + disc.len());
                let mut pi = plate.into_iter();
                let mut di = disc.into_iter();
                loop {
                    let a = pi.next();
                    let c = di.next();
                    if a.is_none() && c.is_none() {
                        break;
                    }
                    if let Some(f) = a {
                        out.push(f);
                    }
                    if let Some(f) = c {
                        out.push(f);
                    }
                }
                out
            }
        };
        let shell = b.add(format!("IFCOPENSHELL(({}))", faces.join(",")));
        b.add(format!("IFCSHELLBASEDSURFACEMODEL(({shell}))"))
    };

    let opening_block = if with_opening {
        "#20=IFCCARTESIANPOINT((200.,200.,-20.));\n\
#21=IFCAXIS2PLACEMENT3D(#20,#2,#3);\n\
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,200.,200.);\n\
#23=IFCEXTRUDEDAREASOLID(#22,#21,#2,60.);\n\
#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));\n\
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));\n\
#26=IFCLOCALPLACEMENT(#12,#4);\n\
#27=IFCOPENINGELEMENT('0Open14427000000000001',$,'CutPlate',$,$,#26,#25,$,$);\n\
#28=IFCRELVOIDSELEMENT('0Void14427000000000001',$,$,$,#15,#27);\n"
    } else {
        ""
    };

    let [ox, oy, oz] = host_offset_mm;
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
FILE_NAME('issue_14427.ifc','2026-12-24T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n\
#2=IFCDIRECTION((0.,0.,1.));\n\
#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n\
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#7=IFCUNITASSIGNMENT((#6));\n\
#8=IFCPROJECT('0Proj14427000000000001',$,'Issue 14427',$,$,$,$,(#5),#7);\n\
#9=IFCLOCALPLACEMENT($,#4);\n\
#10=IFCSITE('0Site14427000000000001',$,'Site',$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);\n\
#11=IFCRELAGGREGATES('0Aggr14427000000000001',$,$,$,#8,(#10));\n\
#17=IFCCARTESIANPOINT(({ox:.6},{oy:.6},{oz:.6}));\n\
#18=IFCAXIS2PLACEMENT3D(#17,#2,#3);\n\
#12=IFCLOCALPLACEMENT(#9,#18);\n\
#13=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',({items_list}));\n\
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
#15=IFCBUILDINGELEMENTPROXY('0Host14427000000000001',$,'Plate with disc',$,$,#12,#14,$,$);\n\
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont14427000000000001',$,$,$,(#15),#10);\n\
{opening_block}{}\nENDSEC;\nEND-ISO-10303-21;\n",
        b.lines.join("\n")
    )
}

fn void_index(host_id: u32, opening_id: u32) -> FxHashMap<u32, Vec<u32>> {
    let mut map = FxHashMap::default();
    map.insert(host_id, vec![opening_id]);
    map
}

fn vertex_world(mesh: &Mesh, idx: u32) -> Vector3<f64> {
    let b = idx as usize * 3;
    Vector3::new(
        mesh.positions[b] as f64 + mesh.origin[0],
        mesh.positions[b + 1] as f64 + mesh.origin[1],
        mesh.positions[b + 2] as f64 + mesh.origin[2],
    )
}

fn region_stats(mesh: &Mesh, pred: impl Fn(f64) -> bool) -> (usize, f64) {
    let mut count = 0usize;
    let mut area = 0.0_f64;
    for tri in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (vertex_world(mesh, tri[0]), vertex_world(mesh, tri[1]), vertex_world(mesh, tri[2]));
        let cx = (a.x + b.x + c.x) / 3.0;
        if pred(cx) {
            count += 1;
            area += 0.5 * (b - a).cross(&(c - a)).norm();
        }
    }
    (count, area)
}

fn filter_triangles(mesh: &Mesh, pred: impl Fn(Vector3<f64>) -> bool) -> Mesh {
    let mut out = Mesh::new();
    out.positions = mesh.positions.clone();
    out.normals = mesh.normals.clone();
    out.origin = mesh.origin;
    for tri in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (vertex_world(mesh, tri[0]), vertex_world(mesh, tri[1]), vertex_world(mesh, tri[2]));
        if pred((a + b + c) / 3.0) {
            out.indices.extend_from_slice(tri);
        }
    }
    out
}

fn line_hit_count(mesh: &Mesh, orig: Vector3<f64>, dir: Vector3<f64>) -> usize {
    let mut hits = 0usize;
    for tri in mesh.indices.chunks_exact(3) {
        let (v0, v1, v2) = (vertex_world(mesh, tri[0]), vertex_world(mesh, tri[1]), vertex_world(mesh, tri[2]));
        let e1 = v1 - v0;
        let e2 = v2 - v0;
        let h = dir.cross(&e2);
        let det = e1.dot(&h);
        if det.abs() < 1e-12 {
            continue;
        }
        let inv = 1.0 / det;
        let s = orig - v0;
        let u = inv * s.dot(&h);
        if !(-1e-9..=1.0 + 1e-9).contains(&u) {
            continue;
        }
        let q = s.cross(&e1);
        let v = inv * dir.dot(&q);
        if v >= -1e-9 && u + v <= 1.0 + 1e-9 {
            hits += 1;
        }
    }
    hits
}

fn process_merged_id(ifc: &str, host_id: u32, opening_id: Option<u32>) -> Mesh {
    let mut decoder = EntityDecoder::new(ifc);
    let router = GeometryRouter::with_units(ifc, &mut decoder);
    let host = decoder.decode_by_id(host_id).expect("host");
    match opening_id {
        Some(oid) => router
            .process_element_with_voids(&host, &mut decoder, &void_index(host_id, oid))
            .expect("voided mesh"),
        None => router.process_element(&host, &mut decoder).expect("uncut mesh"),
    }
}

fn process_styled_merged_id(ifc: &str, host_id: u32, opening_id: Option<u32>) -> Mesh {
    let mut decoder = EntityDecoder::new(ifc);
    let router = GeometryRouter::with_units(ifc, &mut decoder);
    let host = decoder.decode_by_id(host_id).expect("host");
    let subs = match opening_id {
        Some(oid) => router
            .process_element_with_submeshes_and_voids(&host, &mut decoder, &void_index(host_id, oid))
            .expect("voided submeshes"),
        None => router.process_element_with_submeshes(&host, &mut decoder).expect("uncut submeshes"),
    };
    let mut combined = Mesh::new();
    for sub in &subs.sub_meshes {
        combined.merge(&sub.mesh);
    }
    combined
}

/// #14427 primary reproduction: a 1 mm radius, 256-face disc sitting beside a
/// 400 x 400 x 20 mm plate in the same shell keeps all 256 faces and its full
/// area when a 200 x 200 x 60 mm opening cuts only the plate.
#[test]
fn one_mm_radius_disc_keeps_faces_and_area_when_opening_cuts_only_plate() {
    let ifc_uncut = build_plate_and_disc_ifc(420.0, 1.0, 256, FaceOrder::Natural, false, false);
    let ifc_void = build_plate_and_disc_ifc(420.0, 1.0, 256, FaceOrder::Natural, false, true);

    for (label, uncut, voided) in [
        ("merged", process_merged_id(&ifc_uncut, 15, None), process_merged_id(&ifc_void, 15, Some(27))),
        ("styled", process_styled_merged_id(&ifc_uncut, 15, None), process_styled_merged_id(&ifc_void, 15, Some(27))),
    ] {
        let (uncut_disc_tris, uncut_disc_area) = region_stats(&uncut, |x| x > 0.41);
        let (void_disc_tris, void_disc_area) = region_stats(&voided, |x| x > 0.41);
        assert_eq!(uncut_disc_tris, 256, "{label}: premise uncut 1 mm radius disc has 256 tris");
        assert_eq!(void_disc_tris, uncut_disc_tris, "{label}: untouched 1 mm radius disc keeps all 256 faces");
        assert!(
            (void_disc_area - uncut_disc_area).abs() <= 1e-9,
            "{label}: untouched disc area {void_disc_area} != {uncut_disc_area}"
        );

        let (uncut_plate_tris, uncut_plate_area) = region_stats(&uncut, |x| x <= 0.41);
        let (void_plate_tris, void_plate_area) = region_stats(&voided, |x| x <= 0.41);
        assert_eq!(uncut_plate_tris, 12, "{label}: uncut plate is 12-tri box");
        assert!(void_plate_tris > 12, "{label}: cut plate must gain hole/reveal faces");
        assert!(
            (uncut_plate_area - 0.352).abs() < 1e-4 && (void_plate_area - 0.288).abs() < 1e-3,
            "{label}: plate area uncut={uncut_plate_area} cut={void_plate_area}"
        );
        let cut_plate = filter_triangles(&voided, |c| c.x <= 0.41);
        let unbalanced = EdgeLedger::build(&cut_plate, VertexKey::GridDiv(1e-4), Degenerate::SkipTriangle)
            .unbalanced()
            .count();
        assert_eq!(unbalanced, 0, "{label}: cut plate must stay watertight");
    }
}

/// Separate representation items on one voided element: the missed item keeps
/// its exact faces and area on both merged and styled routes.
#[test]
fn separate_missed_item_keeps_faces_and_area_on_merged_and_styled_routes() {
    let ifc_uncut = build_plate_and_disc_ifc(420.0, 1.0, 256, FaceOrder::Natural, true, false);
    let ifc_void = build_plate_and_disc_ifc(420.0, 1.0, 256, FaceOrder::Natural, true, true);

    for (label, uncut, voided) in [
        ("merged", process_merged_id(&ifc_uncut, 15, None), process_merged_id(&ifc_void, 15, Some(27))),
        ("styled", process_styled_merged_id(&ifc_uncut, 15, None), process_styled_merged_id(&ifc_void, 15, Some(27))),
    ] {
        let (uncut_disc_tris, uncut_disc_area) = region_stats(&uncut, |x| x > 0.41);
        let (void_disc_tris, void_disc_area) = region_stats(&voided, |x| x > 0.41);
        assert_eq!(void_disc_tris, 256, "{label}: separate missed disc keeps all 256 faces");
        assert_eq!(void_disc_tris, uncut_disc_tris, "{label}: matches uncut count");
        assert!((void_disc_area - uncut_disc_area).abs() <= 1e-9, "{label}: matches uncut area");

        let (_, void_plate_area) = region_stats(&voided, |x| x <= 0.41);
        assert!((void_plate_area - 0.288).abs() < 1e-3, "{label}: plate was cut ({void_plate_area})");
    }
}

/// A part touching the opening's boundary (gap = 0 mm) is classified as reached
/// ("when in doubt: reached") and stays watertight alongside the cut plate,
/// while a distant disc stays untouched.
#[test]
fn part_touching_opening_boundary_is_reached_and_plate_cut_stays_watertight() {
    let mut b = StepBuilder::new(100);
    let plate = b.box_faces([0.0, 0.0, 0.0], [260.0, 400.0, 20.0]);
    let touching = b.box_faces([300.0, 150.0, 0.0], [350.0, 250.0, 20.0]);
    let disc = b.disc_faces(420.0, 200.0, 0.0, 1.0, 256);
    let all_faces: Vec<String> = plate.into_iter().chain(touching).chain(disc).collect();
    let shell = b.add(format!("IFCOPENSHELL(({}))", all_faces.join(",")));
    let sbsm = b.add(format!("IFCSHELLBASEDSURFACEMODEL(({shell}))"));
    let ifc = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
FILE_NAME('boundary.ifc','2026-12-24T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));\n#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n#7=IFCUNITASSIGNMENT((#6));\n\
#8=IFCPROJECT('0Proj14427000000000002',$,'Boundary',$,$,$,$,(#5),#7);\n\
#9=IFCLOCALPLACEMENT($,#4);\n\
#10=IFCSITE('0Site14427000000000002',$,'Site',$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);\n\
#11=IFCRELAGGREGATES('0Aggr14427000000000002',$,$,$,#8,(#10));\n\
#12=IFCLOCALPLACEMENT(#9,#4);\n\
#13=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',({sbsm}));\n\
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
#15=IFCBUILDINGELEMENTPROXY('0Host14427000000000002',$,'Boundary host',$,$,#12,#14,$,$);\n\
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont14427000000000002',$,$,$,(#15),#10);\n\
#20=IFCCARTESIANPOINT((200.,200.,-20.));\n#21=IFCAXIS2PLACEMENT3D(#20,#2,#3);\n\
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,200.,200.);\n#23=IFCEXTRUDEDAREASOLID(#22,#21,#2,60.);\n\
#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));\n#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));\n\
#26=IFCLOCALPLACEMENT(#12,#4);\n\
#27=IFCOPENINGELEMENT('0Open14427000000000002',$,'CutBoundary',$,$,#26,#25,$,$);\n\
#28=IFCRELVOIDSELEMENT('0Void14427000000000002',$,$,$,#15,#27);\n\
{}\nENDSEC;\nEND-ISO-10303-21;\n",
        b.lines.join("\n")
    );

    let voided = process_merged_id(&ifc, 15, Some(27));
    let (_, plate_area) = region_stats(&voided, |x| x < 0.28);
    assert!((plate_area - 0.1768).abs() < 1e-3, "notched plate area={plate_area}");
    let (disc_tris, _) = region_stats(&voided, |x| x > 0.40);
    assert_eq!(disc_tris, 256, "distant disc keeps all 256 faces");
    let (touch_tris, touch_area) = region_stats(&voided, |x| (0.29..=0.38).contains(&x));
    assert!(touch_tris >= 12, "boundary-touching box must remain present ({touch_tris} tris)");
    assert!((touch_area - 0.016).abs() < 1e-4, "boundary-touching box area={touch_area}");
    let reached_mesh = filter_triangles(&voided, |c| c.x <= 0.40);
    let unbalanced = EdgeLedger::build(&reached_mesh, VertexKey::GridDiv(1e-4), Degenerate::SkipTriangle)
        .unbalanced()
        .count();
    assert_eq!(unbalanced, 0, "reached plate + boundary-touching box must stay watertight");
}

/// Parts must not depend on the order of the triangles in the source shell:
/// natural, reversed, and interleaved face orders preserve the exact same
/// 256-face untouched disc and cut plate.
#[test]
fn unreached_disc_does_not_depend_on_triangle_order() {
    let uncut = process_merged_id(
        &build_plate_and_disc_ifc(420.0, 1.0, 256, FaceOrder::Natural, false, false),
        15,
        None,
    );
    let (want_disc_tris, want_disc_area) = region_stats(&uncut, |x| x > 0.41);
    assert_eq!(want_disc_tris, 256);

    for (label, order) in [
        ("natural", FaceOrder::Natural),
        ("reversed", FaceOrder::Reversed),
        ("interleaved", FaceOrder::Interleaved),
    ] {
        let ifc = build_plate_and_disc_ifc(420.0, 1.0, 256, order, false, true);
        let voided = process_merged_id(&ifc, 15, Some(27));
        let (disc_tris, disc_area) = region_stats(&voided, |x| x > 0.41);
        assert_eq!(disc_tris, want_disc_tris, "{label}: disc face count");
        assert!(
            (disc_area - want_disc_area).abs() <= 1e-9,
            "{label}: disc area {disc_area} != {want_disc_area}"
        );
        let (_, plate_area) = region_stats(&voided, |x| x <= 0.41);
        assert!((plate_area - 0.288).abs() < 1e-3, "{label}: plate must still be cut ({plate_area})");
    }
}

/// A 2°-turned two-skin cavity wall (aligned AND staggered) with a short 60 mm
/// window authored along the wall normal must cut cleanly without sealing.
#[test]
fn turned_and_staggered_two_skin_walls_cut_without_sealing() {
    let theta = 2.0_f64.to_radians();
    let (c, s) = (theta.cos(), theta.sin());

    let build = |skin1_run: [f64; 2], separate_items: bool| {
        let mut b = StepBuilder::new(100);
        let skin1 = b.rotated_box_faces(skin1_run, [-0.25, -0.20], [0.0, 2.8], c, s);
        let skin2 = b.rotated_box_faces([-1.0, 1.0], [0.20, 0.25], [0.0, 2.8], c, s);
        let items = if separate_items {
            let sh1 = b.add(format!("IFCOPENSHELL(({}))", skin1.join(",")));
            let m1 = b.add(format!("IFCSHELLBASEDSURFACEMODEL(({sh1}))"));
            let sh2 = b.add(format!("IFCOPENSHELL(({}))", skin2.join(",")));
            let m2 = b.add(format!("IFCSHELLBASEDSURFACEMODEL(({sh2}))"));
            format!("{m1},{m2}")
        } else {
            let faces: Vec<String> = skin1.into_iter().chain(skin2).collect();
            let sh = b.add(format!("IFCOPENSHELL(({}))", faces.join(",")));
            b.add(format!("IFCSHELLBASEDSURFACEMODEL(({sh}))"))
        };
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
FILE_NAME('two_skin_2deg.ifc','2026-12-24T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));\n#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#7=IFCUNITASSIGNMENT((#6));\n\
#8=IFCPROJECT('0Proj14427000000000003',$,'TwoSkin2Deg',$,$,$,$,(#5),#7);\n\
#9=IFCLOCALPLACEMENT($,#4);\n\
#10=IFCSITE('0Site14427000000000003',$,'Site',$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);\n\
#11=IFCRELAGGREGATES('0Aggr14427000000000003',$,$,$,#8,(#10));\n\
#12=IFCLOCALPLACEMENT(#9,#4);\n\
#13=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',({items}));\n\
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
#15=IFCBUILDINGELEMENTPROXY('0Host14427000000000003',$,'TwoSkin',$,$,#12,#14,$,$);\n\
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont14427000000000003',$,$,$,(#15),#10);\n\
#18=IFCDIRECTION(({nx:.12},{ny:.12},0.));\n\
#19=IFCDIRECTION(({rx:.12},{ry:.12},0.));\n\
#20=IFCCARTESIANPOINT(({ox:.12},{oy:.12},1.4));\n\
#21=IFCAXIS2PLACEMENT3D(#20,#18,#19);\n\
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.8,1.4);\n\
#23=IFCEXTRUDEDAREASOLID(#22,#21,#2,0.06);\n\
#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));\n\
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));\n\
#26=IFCLOCALPLACEMENT(#12,#4);\n\
#27=IFCOPENINGELEMENT('0Open14427000000000003',$,'Window2Deg',$,$,#26,#25,$,$);\n\
#28=IFCRELVOIDSELEMENT('0Void14427000000000003',$,$,$,#15,#27);\n\
{}\nENDSEC;\nEND-ISO-10303-21;\n",
            b.lines.join("\n"),
            nx = -s,
            ny = c,
            rx = c,
            ry = s,
            ox = 0.03 * s,
            oy = -0.03 * c,
        )
    };

    let ray_orig = Vector3::new(0.0, 0.0, 1.4);
    let ray_dir = Vector3::new(-s, c, 0.0);

    // Aligned two-skin wall: 0.112 m³ removed through both skins.
    let aligned_one = build([-1.0, 1.0], false);
    let uncut = process_merged_id(&aligned_one, 15, None);
    let uncut_vol = signed_volume(&uncut).abs();
    assert_eq!(line_hit_count(&uncut, ray_orig, ray_dir), 4);
    assert!((uncut_vol - 0.56).abs() < 1e-4);
    for (label, cut) in [
        ("aligned one-item merged", process_merged_id(&aligned_one, 15, Some(27))),
        ("aligned one-item styled", process_styled_merged_id(&aligned_one, 15, Some(27))),
        ("aligned two-items merged", process_merged_id(&build([-1.0, 1.0], true), 15, Some(27))),
    ] {
        assert_eq!(line_hit_count(&cut, ray_orig, ray_dir), 0, "{label}: centre ray clear");
        let removed = uncut_vol - signed_volume(&cut).abs();
        assert!((removed - 0.112).abs() < 1e-3, "{label}: removed={removed}");
    }

    // Staggered two-skin wall (skin1 at [0.6, 2.6], skin2 at [-1, 1]):
    // must keep 500 mm host depth so skin2 is cut (0.056 m³ removed, centre ray clear).
    let stag_one = build([0.6, 2.6], false);
    let stag_uncut_vol = signed_volume(&process_merged_id(&stag_one, 15, None)).abs();
    for (label, cut) in [
        ("staggered one-item merged", process_merged_id(&stag_one, 15, Some(27))),
        ("staggered one-item styled", process_styled_merged_id(&stag_one, 15, Some(27))),
        ("staggered two-items merged", process_merged_id(&build([0.6, 2.6], true), 15, Some(27))),
    ] {
        assert_eq!(line_hit_count(&cut, ray_orig, ray_dir), 0, "{label}: centre ray clear");
        let removed = stag_uncut_vol - signed_volume(&cut).abs();
        assert!((removed - 0.056).abs() < 1e-3, "{label}: removed={removed}");
    }
}

/// A 0.9°-rolled window in a 2°-turned wall projects to a 0.41095 m half-width
/// rectangle in `wall_local_frame`; a strip at run [0.400, 0.405] must remain
/// reached and cut identically to `main`.
#[test]
fn rolled_09_deg_window_reaches_strip_in_wall_frame_rectangle() {
    let theta = 2.0_f64.to_radians();
    let (c, s) = (theta.cos(), theta.sin());
    let roll = 0.9_f64.to_radians();
    let (rc, rs) = (roll.cos(), roll.sin());
    // Rolled width axis in world coords: run*cos(roll) + up*sin(roll).
    let (wx, wy, wz) = (c * rc, s * rc, rs);

    let mut b = StepBuilder::new(100);
    let skin1 = b.rotated_box_faces([-1.0, 0.35], [-0.25, -0.20], [0.0, 2.8], c, s);
    let strip = b.rotated_box_faces([0.400, 0.405], [-0.25, -0.20], [1.91, 2.05], c, s);
    let skin2 = b.rotated_box_faces([-1.0, 1.0], [0.20, 0.25], [0.0, 2.8], c, s);
    let all: Vec<String> = skin1.into_iter().chain(strip).chain(skin2).collect();
    let sh = b.add(format!("IFCOPENSHELL(({}))", all.join(",")));
    let sbsm = b.add(format!("IFCSHELLBASEDSURFACEMODEL(({sh}))"));
    let ifc = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
FILE_NAME('rolled_09deg.ifc','2026-12-24T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));\n#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#7=IFCUNITASSIGNMENT((#6));\n\
#8=IFCPROJECT('0Proj14427000000000006',$,'Rolled09',$,$,$,$,(#5),#7);\n\
#9=IFCLOCALPLACEMENT($,#4);\n\
#10=IFCSITE('0Site14427000000000006',$,'Site',$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);\n\
#11=IFCRELAGGREGATES('0Aggr14427000000000006',$,$,$,#8,(#10));\n\
#12=IFCLOCALPLACEMENT(#9,#4);\n\
#13=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',({sbsm}));\n\
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
#15=IFCBUILDINGELEMENTPROXY('0Host14427000000000006',$,'RolledHost',$,$,#12,#14,$,$);\n\
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont14427000000000006',$,$,$,(#15),#10);\n\
#18=IFCDIRECTION(({nx:.12},{ny:.12},0.));\n\
#19=IFCDIRECTION(({wx:.12},{wy:.12},{wz:.12}));\n\
#20=IFCCARTESIANPOINT(({ox:.12},{oy:.12},1.4));\n\
#21=IFCAXIS2PLACEMENT3D(#20,#18,#19);\n\
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.8,1.4);\n\
#23=IFCEXTRUDEDAREASOLID(#22,#21,#2,0.06);\n\
#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));\n\
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));\n\
#26=IFCLOCALPLACEMENT(#12,#4);\n\
#27=IFCOPENINGELEMENT('0Open14427000000000006',$,'RolledWindow',$,$,#26,#25,$,$);\n\
#28=IFCRELVOIDSELEMENT('0Void14427000000000006',$,$,$,#15,#27);\n\
{}\nENDSEC;\nEND-ISO-10303-21;\n",
        b.lines.join("\n"),
        nx = -s,
        ny = c,
        ox = 0.03 * s,
        oy = -0.03 * c,
    );

    let ray_orig = Vector3::new(0.4025 * c + 0.225 * s, 0.4025 * s - 0.225 * c, 1.98);
    let ray_dir = Vector3::new(-s, c, 0.0);
    let uncut = process_merged_id(&ifc, 15, None);
    assert_eq!(line_hit_count(&uncut, ray_orig, ray_dir), 4, "uncut ray hits strip + back skin");
    for (label, cut) in [
        ("rolled merged", process_merged_id(&ifc, 15, Some(27))),
        ("rolled styled", process_styled_merged_id(&ifc, 15, Some(27))),
    ] {
        // Both strip (0.400..0.405 < 0.41095) and back skin are cut through.
        assert_eq!(line_hit_count(&cut, ray_orig, ray_dir), 0, "{label}: strip must be cut by wall-frame box");
    }
}

/// A host just above and just below the 1,000 m local-frame threshold must
/// keep the exact same `origin` as the unsplit host (`main`), and the 999.795 m
/// disc must keep 256 distinct rim positions with zero degenerate fan triangles.
#[test]
fn near_1km_host_preserves_disc_and_matches_unsplit_origin() {
    // Just ABOVE 1,000 m: host centre X = 1000.0055 m (plate alone is 999.995 m).
    let above_uncut = build_plate_and_disc_ifc_at(420.0, 1.0, 256, FaceOrder::Natural, false, false, [999_795.0, 999_790.0, 0.0]);
    let above_void = build_plate_and_disc_ifc_at(420.0, 1.0, 256, FaceOrder::Natural, false, true, [999_795.0, 999_790.0, 0.0]);
    let u_above = process_merged_id(&above_uncut, 15, None);
    let v_above = process_merged_id(&above_void, 15, Some(27));
    assert_ne!(u_above.origin, [0.0; 3], "unsplit host above 1 km uses a local origin");
    assert_eq!(v_above.origin, u_above.origin, "split host must share the exact unsplit local origin");

    let disc_above = filter_triangles(&v_above, |c| c.x > 999.795 + 0.41);
    assert_eq!(disc_above.triangle_count(), 256, "all 256 disc triangles preserved");
    let mut distinct_verts: FxHashSet<[u32; 3]> = FxHashSet::default();
    for tri in disc_above.indices.chunks_exact(3) {
        let (a, b, c) = (vertex_world(&disc_above, tri[0]), vertex_world(&disc_above, tri[1]), vertex_world(&disc_above, tri[2]));
        let area = 0.5 * (b - a).cross(&(c - a)).norm();
        assert!(area > 1e-12, "no zero-area fan triangle after rejoin (area={area})");
        for &vi in tri {
            let base = vi as usize * 3;
            distinct_verts.insert([
                disc_above.positions[base].to_bits(),
                disc_above.positions[base + 1].to_bits(),
                disc_above.positions[base + 2].to_bits(),
            ]);
        }
    }
    // 1 centre + 256 distinct rim positions = 257 distinct vertices.
    assert_eq!(distinct_verts.len(), 257, "all 256 rim positions + centre must remain distinct");

    // Just BELOW 1,000 m: host centre X = 999.2105 m -> neither side gets a local origin.
    let below_uncut = build_plate_and_disc_ifc_at(420.0, 1.0, 256, FaceOrder::Natural, false, false, [999_000.0, 999_000.0, 0.0]);
    let below_void = build_plate_and_disc_ifc_at(420.0, 1.0, 256, FaceOrder::Natural, false, true, [999_000.0, 999_000.0, 0.0]);
    let u_below = process_merged_id(&below_uncut, 15, None);
    let v_below = process_merged_id(&below_void, 15, Some(27));
    assert_eq!(u_below.origin, [0.0; 3], "unsplit host below 1 km has zero origin");
    assert_eq!(v_below.origin, [0.0; 3], "split host below 1 km must also have zero origin");
    let (below_disc_tris, _) = region_stats(&v_below, |x| x > 999.0 + 0.41);
    assert_eq!(below_disc_tris, 256);
}

/// Element #34 in `body_fallback.ifc` has a preferred collinear single-triangle
/// body (#37) and a valid 6-triangle fallback (#23). With a disjoint opening,
/// the collinear preferred body must still fall back to #23 on merged and styled.
#[test]
fn body_fallback_34_keeps_fallback_body_with_disjoint_opening() {
    let base = include_str!("fixtures/body_fallback.ifc");
    let opening = "\
#900=IFCCARTESIANPOINT((4.5,0.5,0.));\n\
#901=IFCDIRECTION((1.,0.,0.));\n\
#902=IFCAXIS2PLACEMENT3D(#900,#4,#901);\n\
#903=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n\
#904=IFCEXTRUDEDAREASOLID(#903,#902,#4,1.);\n\
#905=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#904));\n\
#906=IFCPRODUCTDEFINITIONSHAPE($,$,(#905));\n\
#907=IFCLOCALPLACEMENT(#3,#2);\n\
#908=IFCOPENINGELEMENT('0Open14427Fallback0001',$,'Disjoint',$,$,#907,#906,$,$);\n\
#909=IFCRELVOIDSELEMENT('0Void14427Fallback0001',$,$,$,#34,#908);\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    let ifc = base.replace("ENDSEC;\nEND-ISO-10303-21;", opening);

    let merged = process_merged_id(&ifc, 34, Some(908));
    assert_eq!(merged.triangle_count(), 6, "merged #34 must fall back to #23 (6 tris)");
    let styled = process_styled_merged_id(&ifc, 34, Some(908));
    assert_eq!(styled.triangle_count(), 6, "styled #34 must fall back to #23 (6 tris)");
}

/// Swapping triangle blocks in a multi-solid host must keep an unreached closed
/// solid's exact source volume unchanged regardless of triangle order.
#[test]
fn swapping_solid_triangle_order_keeps_unreached_solid_volume_exact() {
    let make = |swap_ab: bool| {
        let a = "(1,3,2),(1,2,4),(1,4,3),(2,3,4)";
        let b = "(5,7,6),(5,6,8),(5,8,7),(6,7,8)";
        let tris = if swap_ab { format!("{b},{a}") } else { format!("{a},{b}") };
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
FILE_NAME('tet_order.ifc','2026-12-24T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));\n#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#7=IFCUNITASSIGNMENT((#6));\n\
#8=IFCPROJECT('0Proj14427000000000004',$,'TetOrder',$,$,$,$,(#5),#7);\n\
#9=IFCLOCALPLACEMENT($,#4);\n\
#10=IFCSITE('0Site14427000000000004',$,'Site',$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);\n\
#11=IFCRELAGGREGATES('0Aggr14427000000000004',$,$,$,#8,(#10));\n\
#12=IFCLOCALPLACEMENT(#9,#4);\n\
#100=IFCCARTESIANPOINTLIST3D((\
(0.,0.,0.),(1.,0.,0.),(0.,1.,0.),(0.5,0.5,1.),\
(3.,0.,0.),(3.,0.,0.75),(3.,1.,0.),(2.49996,0.3,0.24996)));\n\
#101=IFCTRIANGULATEDFACESET(#100,$,.F.,({tris}),$);\n\
#13=IFCSHAPEREPRESENTATION(#5,'Body','Tessellation',(#101));\n\
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
#15=IFCBUILDINGELEMENTPROXY('0Host14427000000000004',$,'Tets',$,$,#12,#14,$,$);\n\
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont14427000000000004',$,$,$,(#15),#10);\n\
#20=IFCCARTESIANPOINT((0.5,0.5,-0.1));\n#21=IFCAXIS2PLACEMENT3D(#20,#2,#3);\n\
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.4,0.4);\n#23=IFCEXTRUDEDAREASOLID(#22,#21,#2,1.2);\n\
#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));\n#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));\n\
#26=IFCLOCALPLACEMENT(#12,#4);\n\
#27=IFCOPENINGELEMENT('0Open14427000000000004',$,'CutA',$,$,#26,#25,$,$);\n\
#28=IFCRELVOIDSELEMENT('0Void14427000000000004',$,$,$,#15,#27);\n\
ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    let want_b_vol = 0.75 * 0.50004 / 6.0;
    for (label, swap) in [("A,B", false), ("B,A", true)] {
        let m = process_merged_id(&make(swap), 15, Some(27));
        let b = filter_triangles(&m, |c| c.x > 2.0);
        let vol = signed_volume(&b).abs();
        assert_eq!(b.triangle_count(), 4, "{label}: unreached B keeps 4 tris");
        assert!((vol - want_b_vol).abs() < 1e-7, "{label}: B volume {vol} != {want_b_vol}");
    }
}

/// A single connected component host takes `main`'s `BooleanOperand` path even
/// when its opening is disjoint (leaving 2 triangles rather than splitting
/// the edge under `Watertight` to 3 triangles).
#[test]
fn single_connected_host_matches_boolean_operand_even_with_disjoint_opening() {
    let ifc = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\n\
FILE_NAME('single_comp.ifc','2026-12-24T00:00:00',(''),(''),'','','');\n\
FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
#1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCDIRECTION((0.,0.,1.));\n#3=IFCDIRECTION((1.,0.,0.));\n\
#4=IFCAXIS2PLACEMENT3D(#1,#2,#3);\n#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#4,$);\n\
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n#7=IFCUNITASSIGNMENT((#6));\n\
#8=IFCPROJECT('0Proj14427000000000005',$,'SingleComp',$,$,$,$,(#5),#7);\n\
#9=IFCLOCALPLACEMENT($,#4);\n\
#10=IFCSITE('0Site14427000000000005',$,'Site',$,$,#9,$,$,.ELEMENT.,$,$,$,$,$);\n\
#11=IFCRELAGGREGATES('0Aggr14427000000000005',$,$,$,#8,(#10));\n\
#12=IFCLOCALPLACEMENT(#9,#4);\n\
#100=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.5,1.,0.),(0.5,-0.000005,0.),(0.,-1.,0.)));\n\
#101=IFCTRIANGULATEDFACESET(#100,$,.F.,((1,2,3),(2,1,4),(1,4,5)),$);\n\
#13=IFCSHAPEREPRESENTATION(#5,'Body','Tessellation',(#101));\n\
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
#15=IFCBUILDINGELEMENTPROXY('0Host14427000000000005',$,'SingleSliver',$,$,#12,#14,$,$);\n\
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont14427000000000005',$,$,$,(#15),#10);\n\
#20=IFCCARTESIANPOINT((4.5,0.5,0.));\n#21=IFCAXIS2PLACEMENT3D(#20,#2,#3);\n\
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);\n#23=IFCEXTRUDEDAREASOLID(#22,#21,#2,1.);\n\
#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));\n#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));\n\
#26=IFCLOCALPLACEMENT(#12,#4);\n\
#27=IFCOPENINGELEMENT('0Open14427000000000005',$,'Disjoint',$,$,#26,#25,$,$);\n\
#28=IFCRELVOIDSELEMENT('0Void14427000000000005',$,$,$,#15,#27);\n\
ENDSEC;\nEND-ISO-10303-21;\n";

    let merged = process_merged_id(ifc, 15, Some(27));
    assert_eq!(merged.triangle_count(), 2, "single-component merged host keeps BooleanOperand (2 tris)");
    let styled = process_styled_merged_id(ifc, 15, Some(27));
    assert_eq!(styled.triangle_count(), 2, "single-component styled host keeps BooleanOperand (2 tris)");
}

/// The deferred void path must propagate resource account refusals rather than
/// bypassing merge and header reservations.
#[test]
fn deferred_void_path_honors_resource_account_budget() {
    let ifc = build_plate_and_disc_ifc(420.0, 1.0, 256, FaceOrder::Natural, false, true);
    let mut decoder = EntityDecoder::new(&ifc);
    let router = GeometryRouter::with_units(&ifc, &mut decoder);
    let host = decoder.decode_by_id(15).expect("host #15");
    let limited = ExecutionAccount::new(ExecutionPolicy::Bounded(ResourceLimits {
        live_bytes: Some(0),
        ..Default::default()
    }));
    let err = limited.scope(|| router.process_element_with_voids(&host, &mut decoder, &void_index(15, 27)));
    assert!(matches!(err, Err(Error::ProgramStopped(_))), "expected ProgramStopped, got {err:?}");
}
