// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Full-engine regressions for far-from-origin planar face winding in `axis_earcut_into`.
//!
//! A 20 mm × 20 mm concave 5-corner clockwise face at Swiss/survey mm
//! coordinates `(2_600_000_000, 1_200_000_000)` has `rel_area2 = -700`,
//! unanchored `abs_area2 = 0.0`, and authored normal `-Z`. Both native and
//! browser pipelines pass un-rebased file-unit `Point3<f64>` loops into
//! `PlanarScratch::triangulate` -> `axis_earcut_into` before `push_rebased`.
//!
//! - On a closed `IfcFacetedBrep`, `orient_mesh_outward_verdict` repairs the
//!   flipped bottom face back to outward (`-Z`) after triangulation.
//! - On an open `IfcFaceBasedSurfaceModel` or `IfcShellBasedSurfaceModel`,
//!   `orient_mesh_outward_verdict` leaves open shells untouched (`mesh_orient.rs`),
//!   so on `main` all 3 triangles and their normals come out facing `+Z` (back-to-front).

use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::signed_volume;
use nalgebra::Vector3;
use std::fmt::Write as _;

fn far_mm_faceted_prism_ifc() -> String {
    let dx = 2_600_000_000_i64;
    let dy = 1_200_000_000_i64;
    // Concave 5-corner CW bottom ring (20 mm wide, area = 350 mm^2).
    let ring = [(10, 10), (10, 30), (30, 30), (25, 20), (30, 10)];
    let mut pts = String::new();
    for (i, (x, y)) in ring.iter().enumerate() {
        let _ = writeln!(pts, "#{}=IFCCARTESIANPOINT(({}.,{}.,0.));", 10 + i, dx + x, dy + y);
        let _ = writeln!(pts, "#{}=IFCCARTESIANPOINT(({}.,{}.,20.));", 15 + i, dx + x, dy + y);
    }
    format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Far planar face winding'),'2;1');
FILE_NAME('far_face.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
{pts}#20=IFCLOCALPLACEMENT($,#2);
#21=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-6,#2,$);
#40=IFCPERSON($,'Example',$,$,$,$,$,$);
#41=IFCORGANIZATION($,'Example',$,$,$);
#42=IFCPERSONANDORGANIZATION(#40,#41,$);
#43=IFCAPPLICATION(#41,'1','Example','Example');
#45=IFCOWNERHISTORY(#42,#43,$,.ADDED.,$,$,$,1);
#46=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#47=IFCUNITASSIGNMENT((#46));
#48=IFCPROJECT('0000000000000000000048',#45,'Example',$,$,$,$,(#21),#47);
#100=IFCPOLYLOOP((#10,#11,#12,#13,#14));
#101=IFCPOLYLOOP((#19,#18,#17,#16,#15));
#102=IFCPOLYLOOP((#11,#10,#15,#16));
#103=IFCPOLYLOOP((#12,#11,#16,#17));
#104=IFCPOLYLOOP((#13,#12,#17,#18));
#105=IFCPOLYLOOP((#14,#13,#18,#19));
#106=IFCPOLYLOOP((#10,#14,#19,#15));
#110=IFCFACEOUTERBOUND(#100,.T.);
#111=IFCFACEOUTERBOUND(#101,.T.);
#112=IFCFACEOUTERBOUND(#102,.T.);
#113=IFCFACEOUTERBOUND(#103,.T.);
#114=IFCFACEOUTERBOUND(#104,.T.);
#115=IFCFACEOUTERBOUND(#105,.T.);
#116=IFCFACEOUTERBOUND(#106,.T.);
#120=IFCFACE((#110));
#121=IFCFACE((#111));
#122=IFCFACE((#112));
#123=IFCFACE((#113));
#124=IFCFACE((#114));
#125=IFCFACE((#115));
#126=IFCFACE((#116));
#200=IFCCLOSEDSHELL((#120,#121,#122,#123,#124,#125,#126));
#201=IFCFACETEDBREP(#200);
#202=IFCSHAPEREPRESENTATION(#21,'Body','Brep',(#201));
#203=IFCPRODUCTDEFINITIONSHAPE($,$,(#202));
#204=IFCWALL('0000000000000000000204',#45,'FarFace',$,$,#20,#203,$,$);
ENDSEC;
END-ISO-10303-21;"
    )
}

fn far_mm_open_surface_ifc(use_shell_model: bool) -> String {
    let dx = 2_600_000_000_i64;
    let dy = 1_200_000_000_i64;
    let ring = [(10, 10), (10, 30), (30, 30), (25, 20), (30, 10)];
    let mut pts = String::new();
    for (i, (x, y)) in ring.iter().enumerate() {
        let _ = writeln!(pts, "#{}=IFCCARTESIANPOINT(({}.,{}.,0.));", 10 + i, dx + x, dy + y);
    }
    let surface = if use_shell_model {
        "#200=IFCOPENSHELL((#120));\n#201=IFCSHELLBASEDSURFACEMODEL((#200));"
    } else {
        "#200=IFCCONNECTEDFACESET((#120));\n#201=IFCFACEBASEDSURFACEMODEL((#200));"
    };
    format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Far open planar face winding'),'2;1');
FILE_NAME('far_open_face.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
{pts}#20=IFCLOCALPLACEMENT($,#2);
#21=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-6,#2,$);
#40=IFCPERSON($,'Example',$,$,$,$,$,$);
#41=IFCORGANIZATION($,'Example',$,$,$);
#42=IFCPERSONANDORGANIZATION(#40,#41,$);
#43=IFCAPPLICATION(#41,'1','Example','Example');
#45=IFCOWNERHISTORY(#42,#43,$,.ADDED.,$,$,$,1);
#46=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#47=IFCUNITASSIGNMENT((#46));
#48=IFCPROJECT('0000000000000000000048',#45,'Example',$,$,$,$,(#21),#47);
#100=IFCPOLYLOOP((#10,#11,#12,#13,#14));
#110=IFCFACEOUTERBOUND(#100,.T.);
#120=IFCFACE((#110));
{surface}
#202=IFCSHAPEREPRESENTATION(#21,'Body','SurfaceModel',(#201));
#203=IFCPRODUCTDEFINITIONSHAPE($,$,(#202));
#204=IFCWALL('0000000000000000000204',#45,'FarOpenFace',$,$,#20,#203,$,$);
ENDSEC;
END-ISO-10303-21;"
    )
}

#[test]
fn far_mm_open_surface_model_keeps_face_facing_direction() {
    for (label, use_shell_model) in [
        ("IfcFaceBasedSurfaceModel", false),
        ("IfcShellBasedSurfaceModel", true),
    ] {
        let ifc = far_mm_open_surface_ifc(use_shell_model);
        let request = ProcessingRequest::full_pass().instancing(false);
        let mut result = process(ifc.as_bytes(), &request, &mut ());
        assert_eq!(result.meshes.len(), 1, "{label}: expected one surface mesh");
        let mesh = result.meshes.pop().unwrap();
        assert_eq!(mesh.express_id, 204);
        assert_eq!(mesh.indices.len(), 9, "{label}: expected 3 triangles for 5-corner face");

        let world = |idx: u32| -> Vector3<f64> {
            let p = &mesh.positions[3 * idx as usize..];
            let [x, y, z] = result
                .frame
                .to_world(std::array::from_fn(|k| mesh.origin[k] + f64::from(p[k])));
            Vector3::new(x, y, z)
        };
        for tri in mesh.indices.chunks_exact(3) {
            let [a, b, c] = [tri[0], tri[1], tri[2]].map(world);
            let cross = (b - a).cross(&(c - a));
            assert!(
                cross.z < 0.0,
                "{label}: open face triangle {tri:?} drawn back-to-front (cross={cross:?})"
            );
            for &idx in tri {
                let nz = mesh.normals[3 * idx as usize + 2];
                assert!(
                    nz < -0.99,
                    "{label}: vertex {idx} normal flipped (nz={nz})"
                );
            }
        }
    }
}

#[test]
fn far_mm_faceted_brep_keeps_bottom_face_outward() {
    let ifc = far_mm_faceted_prism_ifc();
    let request = ProcessingRequest::full_pass().instancing(false);
    let mut result = process(ifc.as_bytes(), &request, &mut ());
    assert_eq!(result.meshes.len(), 1, "expected one brep mesh");
    let mesh = result.meshes.pop().unwrap();
    assert_eq!(mesh.express_id, 204);
    assert_eq!(mesh.indices.len(), 48, "16 triangles (3 bottom + 3 top + 10 side)");

    let edges = EdgeLedger::build_raw(
        &mesh.positions,
        &mesh.indices,
        VertexKey::BitsZeroFolded,
        Degenerate::Reject,
    );
    assert!(
        !edges.is_empty() && edges.strictly_paired(),
        "far mm faceted brep must stay strictly paired (bottom face must not flip)"
    );

    let world = |idx: u32| -> Vector3<f64> {
        let p = &mesh.positions[3 * idx as usize..];
        let [x, y, z] = result
            .frame
            .to_world(std::array::from_fn(|k| mesh.origin[k] + f64::from(p[k])));
        Vector3::new(x, y, z)
    };
    let mut bottom_tris = 0usize;
    let mut top_tris = 0usize;
    for tri in mesh.indices.chunks_exact(3) {
        let [a, b, c] = [tri[0], tri[1], tri[2]].map(world);
        let cross = (b - a).cross(&(c - a));
        if [a.z, b.z, c.z].iter().all(|z| z.abs() < 1e-6) {
            bottom_tris += 1;
            assert!(cross.z < 0.0, "bottom cap triangle {tri:?} flipped inward: {cross:?}");
        } else if [a.z, b.z, c.z].iter().all(|z| (z - 0.02).abs() < 1e-6) {
            top_tris += 1;
            assert!(cross.z > 0.0, "top cap triangle {tri:?} flipped inward: {cross:?}");
        }
    }
    assert_eq!(bottom_tris, 3);
    assert_eq!(top_tris, 3);

    let volume = signed_volume(&mesh.positions, &mesh.indices);
    assert!(
        (volume - 7.0e-6).abs() < 1e-9,
        "expected volume 7.0e-6 m^3, got {volume}"
    );
}
