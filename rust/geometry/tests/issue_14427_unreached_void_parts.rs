// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #14427: parts of an element with openings that no
//! opening reaches must keep their faces and area (as on an element without
//! openings), while parts reached by an opening (including openings lengthened
//! through multi-skin walls), fallback bodies, triangle-order vertex invariance,
//! and single-part hosts stay sound and consistent.

use std::f64::consts::TAU;

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{GeometryRouter, Mesh, Vector3};
use rustc_hash::FxHashMap;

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

    /// Outward-oriented closed box `[x0, x1] x [y0, y1] x [z0, z1]` (12 faces).
    fn box_faces(&mut self, lo: [f64; 3], hi: [f64; 3]) -> Vec<String> {
        self.rotated_box_faces([lo[0], hi[0]], [lo[1], hi[1]], [lo[2], hi[2]], 1.0, 0.0)
    }

    /// Outward-oriented closed box in `(run=u, normal=v, height=z)` rotated
    /// about Z by `(cos, sin)`.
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

    /// Fan disc of radius `r` centred at `(cx, cy, z)` with `n` triangles.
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

/// Build an IFC4 millimetre model containing one `IfcBuildingElementProxy` (#15):
/// - a 400 x 400 x 20 mm closed plate (`[0, 400] x [0, 400] x [0, 20]` mm),
/// - beside it at `(disc_cx_mm, 200, 0)` mm, a `disc_n`-triangle disc of radius `disc_r_mm`,
/// - an optional `IfcOpeningElement` (#27) of 200 x 200 x 60 mm (`2.4 L`, well above the
///   0.1 L minimum opening volume floor) at `[100, 300] x [100, 300] x [-20, 40]` mm.
/// When `separate_items` is false, both parts sit in one `IfcOpenShell`; when true,
/// each part is its own `IfcShellBasedSurfaceModel` item in the representation.
fn build_plate_and_disc_ifc(
    disc_cx_mm: f64,
    disc_r_mm: f64,
    disc_n: usize,
    order: FaceOrder,
    separate_items: bool,
    with_opening: bool,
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
#12=IFCLOCALPLACEMENT(#9,#4);\n\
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

/// Count and total area (m²) of triangles whose centroid lies in the region
/// selected by `pred(centroid_x_metres)`.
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

/// Count triangles intersected by the infinite line `orig + t * dir`.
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
/// area when a 200 x 200 x 60 mm opening cuts only the plate (on `main`, the
/// exact cut route merges vertices at ~100 µm and collapses the disc to ~74–80
/// faces).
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
        assert_eq!(
            void_disc_tris, uncut_disc_tris,
            "{label}: untouched 1 mm radius disc must keep all 256 faces (lost faces in cut route)"
        );
        assert!(
            (void_disc_area - uncut_disc_area).abs() <= 1e-9,
            "{label}: untouched disc area {void_disc_area} != {uncut_disc_area}"
        );

        let (uncut_plate_tris, uncut_plate_area) = region_stats(&uncut, |x| x <= 0.41);
        let (void_plate_tris, void_plate_area) = region_stats(&voided, |x| x <= 0.41);
        assert_eq!(uncut_plate_tris, 12, "{label}: uncut plate is 12-tri box");
        assert!(void_plate_tris > 12, "{label}: cut plate must gain hole/reveal faces");
        // Uncut: 2*(0.4*0.4) + 4*(0.4*0.02) = 0.352 m²; cut: 0.288 m².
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
/// its exact faces and area on both merged and styled routes, while the cut
/// item stays watertight.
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
    // Notched plate [0, 260] x [0, 400] x [0, 20] mm: uncut 0.2344 m² -> cut 0.1768 m².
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
/// natural, reversed, and interleaved face orders all preserve the exact same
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

/// A 2°-turned two-skin cavity wall with a short 60 mm window authored along
/// the wall normal must cut BOTH skins (centre ray clear, 0.112 m³ removed)
/// whether the skins share one tessellated item or sit in two separate items.
#[test]
fn turned_two_skin_wall_window_cuts_both_skins() {
    let theta = 2.0_f64.to_radians();
    let (c, s) = (theta.cos(), theta.sin());

    let build = |separate_items: bool| {
        let mut b = StepBuilder::new(100);
        let skin1 = b.rotated_box_faces([-1.0, 1.0], [-0.25, -0.20], [0.0, 2.8], c, s);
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

    let one_item = build(false);
    let uncut = process_merged_id(&one_item, 15, None);
    assert_eq!(line_hit_count(&uncut, ray_orig, ray_dir), 4, "uncut wall has 4 skin faces on centre ray");
    let uncut_vol = signed_volume(&uncut).abs();
    assert!((uncut_vol - 0.56).abs() < 1e-4, "uncut volume={uncut_vol}");

    for (label, cut) in [
        ("one-item merged", process_merged_id(&one_item, 15, Some(27))),
        ("one-item styled", process_styled_merged_id(&one_item, 15, Some(27))),
        ("two-items merged", process_merged_id(&build(true), 15, Some(27))),
    ] {
        assert_eq!(line_hit_count(&cut, ray_orig, ray_dir), 0, "{label}: centre ray must pass clear through both skins");
        let vol = signed_volume(&cut).abs();
        let removed = uncut_vol - vol;
        assert!(
            (removed - 0.112).abs() < 1e-3,
            "{label}: expected 0.112 m³ removed, got {removed} (remaining {vol})"
        );
    }

    // Separate-item styled route marks both skins reached (matches main; neither skin disappears).
    let styled_two = process_styled_merged_id(&build(true), 15, Some(27));
    assert!(styled_two.triangle_count() >= 24, "separate-item styled preserves both skins");
}

/// Element #34 in `body_fallback.ifc` has a preferred collinear single-triangle
/// body (#37) and a valid 6-triangle fallback (#23). With a disjoint opening,
/// the collinear preferred body must still fall back to #23 on merged and styled.
#[test]
fn body_fallback_34_keeps_fallback_body_with_disjoint_opening() {
    let base = include_str!("fixtures/body_fallback.ifc");
    let opening = "\n\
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
    let ifc = base.replace("ENDSEC;\nEND-ISO-10303-21;", opening.trim_start_matches('\n'));

    let merged = process_merged_id(&ifc, 34, Some(908));
    assert_eq!(merged.triangle_count(), 6, "merged #34 must fall back to #23 (6 tris)");
    let styled = process_styled_merged_id(&ifc, 34, Some(908));
    assert_eq!(styled.triangle_count(), 6, "styled #34 must fall back to #23 (6 tris)");
}

/// Swapping triangle blocks of two closed tetrahedra (A, B) in a fixed vertex
/// table alongside an untouched third tetrahedron (C) must not shift B's
/// vertices or volume during extraction and cut canonicalization.
#[test]
fn swapping_closed_part_triangles_does_not_move_vertex_or_volume() {
    let make = |swap_ab: bool| {
        let a = "(1,3,2),(1,2,4),(1,4,3),(2,3,4)";
        let b = "(5,7,6),(5,6,8),(5,8,7),(6,7,8)";
        let c = "(9,11,10),(9,10,12),(9,12,11),(10,11,12)";
        let tris = if swap_ab { format!("{b},{a},{c}") } else { format!("{a},{b},{c}") };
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
(0.,0.,0.),(1.,0.,0.),(0.,0.05,0.),(0.5,0.3,1.),\
(1.,0.,1.25),(1.,0.,2.),(1.,1.,1.25),(0.49996,0.3,1.00004),\
(-3.,-3.,-3.),(-2.,-3.,-3.),(-3.,-2.95,-3.),(-2.5,-2.7,-2.)));\n\
#101=IFCTRIANGULATEDFACESET(#100,$,.F.,({tris}),$);\n\
#13=IFCSHAPEREPRESENTATION(#5,'Body','Tessellation',(#101));\n\
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));\n\
#15=IFCBUILDINGELEMENTPROXY('0Host14427000000000004',$,'Tets',$,$,#12,#14,$,$);\n\
#16=IFCRELCONTAINEDINSPATIALSTRUCTURE('0Cont14427000000000004',$,$,$,(#15),#10);\n\
#20=IFCCARTESIANPOINT((1.100025,0.15,0.9));\n#21=IFCAXIS2PLACEMENT3D(#20,#2,#3);\n\
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,0.19995,0.1);\n#23=IFCEXTRUDEDAREASOLID(#22,#21,#2,0.2);\n\
#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));\n#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));\n\
#26=IFCLOCALPLACEMENT(#12,#4);\n\
#27=IFCOPENINGELEMENT('0Open14427000000000004',$,'NearAB',$,$,#26,#25,$,$);\n\
#28=IFCRELVOIDSELEMENT('0Void14427000000000004',$,$,$,#15,#27);\n\
ENDSEC;\nEND-ISO-10303-21;\n"
        )
    };

    let m_ab = process_merged_id(&make(false), 15, Some(27));
    let m_ba = process_merged_id(&make(true), 15, Some(27));
    let b_ab = filter_triangles(&m_ab, |c| c.z > 1.0001);
    let b_ba = filter_triangles(&m_ba, |c| c.z > 1.0001);
    let vol_ab = signed_volume(&b_ab).abs();
    let vol_ba = signed_volume(&b_ba).abs();
    assert!(
        (vol_ab - vol_ba).abs() < 1e-12,
        "B's volume must not depend on triangle order: (A,B)={vol_ab} vs (B,A)={vol_ba}"
    );
    let c_ab = filter_triangles(&m_ab, |c| c.z < -1.0);
    let c_ba = filter_triangles(&m_ba, |c| c.z < -1.0);
    assert_eq!(c_ab.triangle_count(), 4);
    assert_eq!(c_ba.triangle_count(), 4);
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
