// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regression tests for #14427: parts of an element with openings that no
//! opening reaches must keep their faces and area (as on an element without
//! openings), while parts reached by an opening stay cut cleanly and
//! watertight.

use std::f64::consts::TAU;

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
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
        let [x0, y0, z0] = lo;
        let [x1, y1, z1] = hi;
        let b0 = self.pt(x0, y0, z0);
        let b1 = self.pt(x1, y0, z0);
        let b2 = self.pt(x1, y1, z0);
        let b3 = self.pt(x0, y1, z0);
        let t0 = self.pt(x0, y0, z1);
        let t1 = self.pt(x1, y0, z1);
        let t2 = self.pt(x1, y1, z1);
        let t3 = self.pt(x0, y1, z1);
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

fn void_index_for_15() -> FxHashMap<u32, Vec<u32>> {
    let mut map = FxHashMap::default();
    map.insert(15, vec![27]);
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

fn filter_region_mesh(mesh: &Mesh, pred: impl Fn(f64) -> bool) -> Mesh {
    let mut out = Mesh::new();
    out.positions = mesh.positions.clone();
    out.normals = mesh.normals.clone();
    out.origin = mesh.origin;
    for tri in mesh.indices.chunks_exact(3) {
        let (a, b, c) = (vertex_world(mesh, tri[0]), vertex_world(mesh, tri[1]), vertex_world(mesh, tri[2]));
        if pred((a.x + b.x + c.x) / 3.0) {
            out.indices.extend_from_slice(tri);
        }
    }
    out
}

fn process_merged(ifc: &str, with_voids: bool) -> Mesh {
    let mut decoder = EntityDecoder::new(ifc);
    let router = GeometryRouter::with_units(ifc, &mut decoder);
    let host = decoder.decode_by_id(15).expect("host #15");
    if with_voids {
        router.process_element_with_voids(&host, &mut decoder, &void_index_for_15()).expect("voided mesh")
    } else {
        router.process_element(&host, &mut decoder).expect("uncut mesh")
    }
}

fn process_styled_merged(ifc: &str, with_voids: bool) -> Mesh {
    let mut decoder = EntityDecoder::new(ifc);
    let router = GeometryRouter::with_units(ifc, &mut decoder);
    let host = decoder.decode_by_id(15).expect("host #15");
    let subs = if with_voids {
        router
            .process_element_with_submeshes_and_voids(&host, &mut decoder, &void_index_for_15())
            .expect("voided submeshes")
    } else {
        router.process_element_with_submeshes(&host, &mut decoder).expect("uncut submeshes")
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
        ("merged", process_merged(&ifc_uncut, false), process_merged(&ifc_void, true)),
        ("styled", process_styled_merged(&ifc_uncut, false), process_styled_merged(&ifc_void, true)),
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

        // The reached plate itself must actually be cut and remain watertight.
        let (uncut_plate_tris, uncut_plate_area) = region_stats(&uncut, |x| x <= 0.41);
        let (void_plate_tris, void_plate_area) = region_stats(&voided, |x| x <= 0.41);
        assert_eq!(uncut_plate_tris, 12, "{label}: uncut plate is 12-tri box");
        assert!(void_plate_tris > 12, "{label}: cut plate must gain hole/reveal faces");
        // Uncut: 2*(0.4*0.4) + 4*(0.4*0.02) = 0.352 m².
        // Cut: 0.352 - 2*(0.2*0.2) + 4*(0.2*0.02) = 0.288 m².
        assert!(
            (uncut_plate_area - 0.352).abs() < 1e-4 && (void_plate_area - 0.288).abs() < 1e-3,
            "{label}: plate area uncut={uncut_plate_area} cut={void_plate_area}"
        );
        let cut_plate = filter_region_mesh(&voided, |x| x <= 0.41);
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
        ("merged", process_merged(&ifc_uncut, false), process_merged(&ifc_void, true)),
        ("styled", process_styled_merged(&ifc_uncut, false), process_styled_merged(&ifc_void, true)),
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
    // Opening covers x in [100, 300], y in [100, 300], z in [-20, 40] mm (2.4 L).
    // Plate covers x in [0, 260], y in [0, 400], z in [0, 20] mm (notched by opening).
    // Touching box covers x in [300, 350], y in [150, 250], z in [0, 20] mm:
    // its -X face lies directly on the opening's +X boundary x = 300 mm (gap = 0).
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

    let voided = process_merged(&ifc, true);
    // Notched plate [0, 260] x [0, 400] x [0, 20] mm: uncut 0.2344 m² -> cut 0.1768 m².
    let (_, plate_area) = region_stats(&voided, |x| x < 0.28);
    assert!((plate_area - 0.1768).abs() < 1e-3, "notched plate area={plate_area}");
    // Distant disc at x = 420 mm stays untouched (256 faces).
    let (disc_tris, _) = region_stats(&voided, |x| x > 0.40);
    assert_eq!(disc_tris, 256, "distant disc keeps all 256 faces");
    // Boundary-touching 50 x 100 x 20 mm box at x in [300, 350] mm survives cleanly.
    let (touch_tris, touch_area) = region_stats(&voided, |x| (0.29..=0.38).contains(&x));
    assert!(touch_tris >= 12, "boundary-touching box must remain present ({touch_tris} tris)");
    // 50 x 100 x 20 mm box surface area = 2*(0.05*0.1) + 2*(0.05*0.02) + 2*(0.1*0.02) = 0.016 m².
    assert!((touch_area - 0.016).abs() < 1e-4, "boundary-touching box area={touch_area}");
    // Reached region (plate + boundary-touching box) stays watertight.
    let reached_mesh = filter_region_mesh(&voided, |x| x <= 0.40);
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
    let uncut = process_merged(
        &build_plate_and_disc_ifc(420.0, 1.0, 256, FaceOrder::Natural, false, false),
        false,
    );
    let (want_disc_tris, want_disc_area) = region_stats(&uncut, |x| x > 0.41);
    assert_eq!(want_disc_tris, 256);

    for (label, order) in [
        ("natural", FaceOrder::Natural),
        ("reversed", FaceOrder::Reversed),
        ("interleaved", FaceOrder::Interleaved),
    ] {
        let ifc = build_plate_and_disc_ifc(420.0, 1.0, 256, order, false, true);
        let voided = process_merged(&ifc, true);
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
