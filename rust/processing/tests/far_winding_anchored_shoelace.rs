// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Full-engine regression for far-from-origin 2D winding in
//! `IfcPolygonalBoundedHalfSpace` (`bounded_prism_mesh.rs`).

use ifc_lite_geometry::mesh_check::strictly_paired_at;
use ifc_lite_geometry::Mesh;
use ifc_lite_processing::{process, ProcessingRequest};
use ifc_lite_testkit::mesh::signed_volume;

fn wrap_mm_ifc(rep_type: &str, body_id: u32, extra: &str) -> String {
    format!(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Far winding regression'),'2;1');
FILE_NAME('far_winding.ifc','2027-01-02T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#20=IFCLOCALPLACEMENT($,#2);
#21=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-6,#2,$);
#40=IFCPERSON($,'Example',$,$,$,$,$,$);
#41=IFCORGANIZATION($,'Example',$,$,$);
#42=IFCPERSONANDORGANIZATION(#40,#41,$);
#43=IFCAPPLICATION(#41,'1','Example','Example');
#45=IFCOWNERHISTORY(#42,#43,$,.ADDED.,$,$,$,1);
#46=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#47=IFCUNITASSIGNMENT((#46));
#48=IFCPROJECT('0000000000000000000048',#45,'Example',$,$,$,$,(#21),#47);
{extra}
#202=IFCSHAPEREPRESENTATION(#21,'Body','{rep_type}',(#{body_id}));
#203=IFCPRODUCTDEFINITIONSHAPE($,$,(#202));
#204=IFCWALL('0000000000000000000204',#45,'FarWinding',$,$,#20,#203,$,$);
ENDSEC;
END-ISO-10303-21;"
    )
}

#[test]
fn bounded_half_space_far_contour_keeps_cut_volume() {
    // 40 x 40 x 40 mm block (64,000 mm^3 = 6.4e-5 m^3) clipped above z = 20 mm
    // by a CCW 20 mm pentagon (area 300 mm^2) whose PolygonalBoundary sits at
    // (2.6e9, 1.2e9) mm while Position shifts it back onto (10..30, 10..30) mm.
    // Unanchored shoelace cancels to 0.0 and flips both cutter prism caps inward.
    let extra = "\
#10=IFCBLOCK(#2,40.,40.,40.);
#100=IFCCARTESIANPOINT((0.,0.,20.));
#101=IFCDIRECTION((0.,0.,1.));
#102=IFCAXIS2PLACEMENT3D(#100,#101,$);
#103=IFCPLANE(#102);
#110=IFCCARTESIANPOINT((-2600000000.,-1200000000.,0.));
#111=IFCDIRECTION((0.,0.,1.));
#112=IFCDIRECTION((1.,0.,0.));
#113=IFCAXIS2PLACEMENT3D(#110,#111,#112);
#120=IFCCARTESIANPOINT((2600000010.,1200000010.));
#121=IFCCARTESIANPOINT((2600000030.,1200000010.));
#122=IFCCARTESIANPOINT((2600000030.,1200000020.));
#123=IFCCARTESIANPOINT((2600000020.,1200000030.));
#124=IFCCARTESIANPOINT((2600000010.,1200000020.));
#130=IFCPOLYLINE((#120,#121,#122,#123,#124,#120));
#140=IFCPOLYGONALBOUNDEDHALFSPACE(#103,.F.,#113,#130);
#150=IFCBOOLEANCLIPPINGRESULT(.DIFFERENCE.,#10,#140);";

    let ifc = wrap_mm_ifc("Clipping", 150, extra);
    let request = ProcessingRequest::full_pass().instancing(false);
    let mut result = process(ifc.as_bytes(), &request, &mut ());
    assert_eq!(result.stats.total_csg_failures, 0, "cutter prism must not fail");
    assert_eq!(result.meshes.len(), 1);
    let mesh = result.meshes.pop().unwrap();

    let mut geom = Mesh::new();
    geom.positions = mesh.positions.clone();
    geom.indices = mesh.indices.clone();
    assert!(
        strictly_paired_at(&geom, 1.0e5),
        "clipped block must stay watertight"
    );

    // 64,000 - 300 * 20 = 58,000 mm^3 = 5.8e-5 m^3.
    let volume = signed_volume(&mesh.positions, &mesh.indices);
    assert!(
        (volume - 5.8e-5).abs() < 2.0e-7,
        "expected clipped volume 5.8e-5 m^3, got {volume}"
    );
}
