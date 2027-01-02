// SPDX-License-Identifier: MPL-2.0
//! Polygonal face sets must keep their authored front even far from zero (#16170).
//! Covers local-majority Swiss and 5,000 km faces, type-only maps, Viadotto_Acerno
//! #24016/#25169, wide-road face #104, and far thin quads and holed polygons.
use ifc_lite_processing::{process, ProcessingRequest};

fn point_f64(positions: &[f32], index: u32) -> [f64; 3] {
    let k = index as usize * 3;
    [
        f64::from(positions[k]),
        f64::from(positions[k + 1]),
        f64::from(positions[k + 2]),
    ]
}

fn tri_cross(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> [f64; 3] {
    let [x, y, z] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let [u, v, w] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    [y * w - z * v, z * u - x * w, x * v - y * u]
}

fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn max_edge(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> f64 {
    let dist = |p: [f64; 3], q: [f64; 3]| {
        let [dx, dy, dz] = [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
        (dx * dx + dy * dy + dz * dz).sqrt()
    };
    dist(a, b).max(dist(b, c)).max(dist(c, a))
}

fn check_front(bytes: &[u8], expected: [f64; 3], expected_count: usize) {
    let request = ProcessingRequest::full_pass().instancing(false);
    let result = process(bytes, &request, &mut ());
    let mut ids = vec![];
    for mesh in &result.meshes {
        assert!(mesh.indices.len().is_multiple_of(3));
        for tri in mesh.indices.chunks_exact(3) {
            let a = point_f64(&mesh.positions, tri[0]);
            let b = point_f64(&mesh.positions, tri[1]);
            let c = point_f64(&mesh.positions, tri[2]);
            let dot = dot3(tri_cross(a, b, c), expected);
            assert!(
                dot > 0.0,
                "wrong or collapsed front for #{} ({dot})",
                mesh.express_id
            );
            for &corner in tri {
                let ndot = dot3(point_f64(&mesh.normals, corner), expected);
                assert!(
                    ndot > 0.0,
                    "wrong stored normal for #{} ({ndot})",
                    mesh.express_id
                );
            }
            ids.push(mesh.express_id);
        }
    }
    ids.sort_unstable();
    assert_eq!(ids, [120, 220, 320][..expected_count]);
}

fn check_wide_road(bytes: &[u8], spans: [(u32, f64, bool); 4]) {
    let request = ProcessingRequest::full_pass().instancing(false);
    let result = process(bytes, &request, &mut ());
    assert_eq!(result.meshes.len(), 1);
    let mesh = &result.meshes[0];
    assert_eq!(mesh.express_id, 120);
    assert_eq!(mesh.indices.len(), 12);
    let mut matched = [false; 4];
    for tri in mesh.indices.chunks_exact(3) {
        let a = point_f64(&mesh.positions, tri[0]);
        let b = point_f64(&mesh.positions, tri[1]);
        let c = point_f64(&mesh.positions, tri[2]);
        let span = max_edge(a, b, c);
        let slot = spans
            .iter()
            .position(|&(_, expected_span, _)| (span - expected_span).abs() < 0.5)
            .unwrap_or_else(|| panic!("unexpected triangle span {span}"));
        assert!(!matched[slot], "duplicate match for face #{}", spans[slot].0);
        matched[slot] = true;
        let (face_id, _, expect_up) = spans[slot];
        let dot = dot3(tri_cross(a, b, c), [0., 0., 1.]);
        if expect_up {
            assert!(dot > 0.0, "face #{face_id} should point +Z, got {dot}");
            for &corner in tri {
                let ndot = dot3(point_f64(&mesh.normals, corner), [0., 0., 1.]);
                assert!(
                    ndot > 0.0,
                    "face #{face_id} stored normal should point +Z, got {ndot}"
                );
            }
        } else {
            // Documented native f32 storage limit: stored corners themselves invert
            // face #103 before winding runs, so winding does not alter it here.
            assert!(
                dot < 0.0,
                "face #{face_id} storage limit changed unexpectedly ({dot})"
            );
        }
    }
    assert!(matched.iter().all(|&m| m));
}

#[test]
fn near_zero_control_points_up() {
    check_front(include_bytes!("fixtures/winding/00-control.ifc"), [0., 0., 1.], 1);
}

#[test]
fn local_majority_keeps_swiss_triangle_up() {
    check_front(include_bytes!("fixtures/winding/05-local-majority.ifc"), [0., 0., 1.], 3);
}

#[test]
fn local_majority_keeps_five_thousand_km_triangle_up() {
    check_front(include_bytes!("fixtures/winding/06-5000km.ifc"), [0., 0., 1.], 3);
}

#[test]
fn type_map_keeps_swiss_triangle_up_before_export_filter() {
    check_front(include_bytes!("fixtures/winding/07-type-only.ifc"), [0., 0., 1.], 1);
}

#[test]
fn viadotto_25169_keeps_its_authored_front() {
    check_front(
        include_bytes!("fixtures/winding/08-viadotto.ifc"),
        [-0.23382, 0.17733, -0.95597],
        1,
    );
}

#[test]
fn wide_roads_keep_face_104_up_and_document_face_103_storage_limit() {
    check_wide_road(
        include_bytes!("fixtures/winding/03-wide-road.ifc"),
        [
            (101, 12.806, true),
            (102, 100.001, true),
            (103, 80.0, false),
            (104, 64.0, true),
        ],
    );
    check_wide_road(
        include_bytes!("fixtures/winding/09-long-road.ifc"),
        [
            (101, 12.806, true),
            (102, 100.001, true),
            (103, 6400.0, false),
            (104, 3200.0, true),
        ],
    );
}

#[test]
fn local_majority_keeps_swiss_quad_and_holed_face_front() {
    let ifc = concat!(
        "ISO-10303-21;\n",
        "HEADER;\n",
        "FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');\n",
        "FILE_NAME('swiss-polygons.ifc','2027-01-02T00:00:00',('Example'),('Example'),'Example','Example','');\n",
        "FILE_SCHEMA(('IFC4'));\n",
        "ENDSEC;\n",
        "DATA;\n",
        "#1=IFCCARTESIANPOINT((0.,0.,0.));\n",
        "#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n",
        "#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n",
        "#4=IFCUNITASSIGNMENT((#3));\n",
        "#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-7,#2,$);\n",
        "#6=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);\n",
        "#7=IFCPROJECT('0000000000000000000007',$,'Example',$,$,$,$,(#5),#4);\n",
        "#10=IFCCARTESIANPOINT((0.0,0.0,0.0));\n",
        "#11=IFCAXIS2PLACEMENT3D(#10,$,$);\n",
        "#12=IFCLOCALPLACEMENT($,#11);\n",
        "#13=IFCSITE('0000000000000000000013',$,'Site 1',$,$,#12,$,$,.ELEMENT.,$,$,$,$,$);\n",
        "#14=IFCRELCONTAINEDINSPATIALSTRUCTURE('0000000000000000000014',$,$,$,(#120,#130,#220,#320,#420),#13);\n",
        "#8=IFCRELAGGREGATES('0000000000000000000008',$,$,$,#7,(#13));\n",
        "#100=IFCCARTESIANPOINTLIST3D(((2600000.0,1200000.0,0.0),(2600100.0,1200000.5,0.0),(2600096.0,1200000.5,0.0),(2600012.5,1200000.125,0.0)));\n",
        "#101=IFCINDEXEDPOLYGONALFACE((1,2,3,4));\n",
        "#110=IFCPOLYGONALFACESET(#100,.F.,(#101),$);\n",
        "#111=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#110));\n",
        "#112=IFCPRODUCTDEFINITIONSHAPE($,$,(#111));\n",
        "#113=IFCLOCALPLACEMENT(#12,#2);\n",
        "#120=IFCBUILDINGELEMENTPROXY('0000000000000000000120',$,'Swiss quad',$,$,#113,#112,$,.NOTDEFINED.);\n",
        "#121=IFCCARTESIANPOINTLIST3D(((2600000.0,0.0,0.0),(2600000.25,0.0,12.5),(2600001.0,0.0,96.0),(2600001.0,0.0,100.0),(2600000.5,0.0,44.0),(2600000.75,0.0,70.0),(2600000.75,0.0,72.0),(2600000.5,0.0,48.0)));\n",
        "#122=IFCINDEXEDPOLYGONALFACEWITHVOIDS((1,2,3,4),((5,6,7,8)));\n",
        "#123=IFCPOLYGONALFACESET(#121,.F.,(#122),$);\n",
        "#124=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#123));\n",
        "#125=IFCPRODUCTDEFINITIONSHAPE($,$,(#124));\n",
        "#126=IFCLOCALPLACEMENT(#12,#2);\n",
        "#130=IFCBUILDINGELEMENTPROXY('0000000000000000000130',$,'Swiss holed wall',$,$,#126,#125,$,.NOTDEFINED.);\n",
        "#200=IFCCARTESIANPOINTLIST3D(((10.0,20.0,0.0),(34.0,20.5,0.0),(13.0,20.125,0.0)));\n",
        "#201=IFCINDEXEDPOLYGONALFACE((1,2,3));\n",
        "#210=IFCPOLYGONALFACESET(#200,.F.,(#201),$);\n",
        "#211=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#210));\n",
        "#212=IFCPRODUCTDEFINITIONSHAPE($,$,(#211));\n",
        "#213=IFCLOCALPLACEMENT(#12,#2);\n",
        "#220=IFCBUILDINGELEMENTPROXY('0000000000000000000220',$,'Local 1',$,$,#213,#212,$,.NOTDEFINED.);\n",
        "#300=IFCCARTESIANPOINTLIST3D(((5.0,50.0,0.0),(45.0,50.5,0.0),(10.0,50.125,0.0)));\n",
        "#301=IFCINDEXEDPOLYGONALFACE((1,2,3));\n",
        "#310=IFCPOLYGONALFACESET(#300,.F.,(#301),$);\n",
        "#311=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#310));\n",
        "#312=IFCPRODUCTDEFINITIONSHAPE($,$,(#311));\n",
        "#313=IFCLOCALPLACEMENT(#12,#2);\n",
        "#320=IFCBUILDINGELEMENTPROXY('0000000000000000000320',$,'Local 2',$,$,#313,#312,$,.NOTDEFINED.);\n",
        "#400=IFCCARTESIANPOINTLIST3D(((8.0,80.0,0.0),(48.0,80.5,0.0),(12.0,80.125,0.0)));\n",
        "#401=IFCINDEXEDPOLYGONALFACE((1,2,3));\n",
        "#410=IFCPOLYGONALFACESET(#400,.F.,(#401),$);\n",
        "#411=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#410));\n",
        "#412=IFCPRODUCTDEFINITIONSHAPE($,$,(#411));\n",
        "#413=IFCLOCALPLACEMENT(#12,#2);\n",
        "#420=IFCBUILDINGELEMENTPROXY('0000000000000000000420',$,'Local 3',$,$,#413,#412,$,.NOTDEFINED.);\n",
        "ENDSEC;\n",
        "END-ISO-10303-21;\n"
    );
    let request = ProcessingRequest::full_pass().instancing(false);
    let result = process(ifc.as_bytes(), &request, &mut ());
    assert_eq!(result.meshes.len(), 5);
    for (id, expected, expected_area) in [
        (120u32, [0., 0., 1.], 3.875),
        (130u32, [0., -1., 0.], 7.0),
    ] {
        let mesh = result
            .meshes
            .iter()
            .find(|m| m.express_id == id)
            .unwrap_or_else(|| panic!("missing mesh #{id}"));
        assert!(!mesh.indices.is_empty());
        let mut area = 0.0;
        for tri in mesh.indices.chunks_exact(3) {
            let a = point_f64(&mesh.positions, tri[0]);
            let b = point_f64(&mesh.positions, tri[1]);
            let c = point_f64(&mesh.positions, tri[2]);
            let dot = dot3(tri_cross(a, b, c), expected);
            assert!(dot > 0.0, "wrong or collapsed front for #{id} ({dot})");
            for &corner in tri {
                let ndot = dot3(point_f64(&mesh.normals, corner), expected);
                assert!(ndot > 0.0, "wrong stored normal for #{id} ({ndot})");
            }
            area += 0.5 * dot;
        }
        assert!(
            (area - expected_area).abs() < 1e-6,
            "unexpected area for #{id}: {area} != {expected_area}"
        );
    }
}
