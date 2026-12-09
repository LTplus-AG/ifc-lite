// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

#[test]
fn nearby_walls_are_kept_and_distant_walls_are_not_meshed_12691() {
    let model = "ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCAXIS2PLACEMENT2D(#1,$);
#4=IFCLOCALPLACEMENT($,#2);
#5=IFCCARTESIANPOINT((25.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCLOCALPLACEMENT($,#6);
#8=IFCDIRECTION((0.,0.,1.));
#9=IFCRECTANGLEPROFILEDEF(.AREA.,$,#3,1.,0.20);
#10=IFCEXTRUDEDAREASOLID(#9,#2,#8,2.);
#11=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#12=IFCSHAPEREPRESENTATION(#11,'Body',$,(#10));
#13=IFCPRODUCTDEFINITIONSHAPE($,$,(#12,#30));
#14=IFCOPENINGELEMENT('0000000000000000000014',$,$,$,$,#4,#13,$,.OPENING.);
#15=IFCWALL('0000000000000000000015',$,$,$,$,#4,#13,$,.PARTITIONING.);
#16=IFCWALL('0000000000000000000016',$,$,$,$,#7,#13,$,.PARTITIONING.);
#17=IFCWALL('0000000000000000000017',$,$,$,$,#7,$,$,.PARTITIONING.);
#21=IFCEXTRUDEDAREASOLID(#9,#6,#8,2.);
#22=IFCBOOLEANRESULT(.DIFFERENCE.,#10,#21);
#23=IFCSHAPEREPRESENTATION(#11,'Body','CSG',(#22));
#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));
#25=IFCWALL('0000000000000000000025',$,$,$,$,#7,#24,$,.PARTITIONING.);
#26=IFCSHAPEREPRESENTATION(#11,'Body','SweptSolid',(@ITEMS@));
#27=IFCPRODUCTDEFINITIONSHAPE($,$,(#26));
#28=IFCWALL('0000000000000000000028',$,$,$,$,#7,#27,$,.PARTITIONING.);
#30=IFCSHAPEREPRESENTATION(#11,'Clearance','CSG',(#22));
#31=IFCSHAPEREPRESENTATION(#11,'Body-FallBack','SweptSolid',(#35));
#32=IFCPRODUCTDEFINITIONSHAPE($,$,(#12,#31));
#33=IFCWALL('0000000000000000000033',$,$,$,$,#7,#32,$,.PARTITIONING.);
#34=IFCCOMPOSITEPROFILEDEF(.AREA.,$,(#9,#9),$);
#35=IFCEXTRUDEDAREASOLID(#34,#2,#8,2.);
ENDSEC;
END-ISO-10303-21;".replace("@ITEMS@", &["#10"; 65].join(","));
    let mut decoder = EntityDecoder::new(model.as_bytes());
    let mut inputs = DoorTopologyInputs {
        spaces: BTreeSet::from([18]),
        doors: BTreeMap::from([(19, BTreeSet::from([14]))]),
        openings: BTreeSet::from([14]),
        hosts: BTreeMap::from([(14, BTreeSet::from([20]))]),
        host_mesh_ids: BTreeSet::from([20]),
        separators: BTreeSet::from([15, 16, 17, 25, 28, 33]),
        ..DoorTopologyInputs::default()
    };
    let router = ifc_lite_geometry::GeometryRouter::new();
    inputs.keep_nearby_separators(&router, &MeshFrame::RawIfc, &mut decoder);
    assert!(inputs.needs_mesh(15), "nearby wall");
    assert!(!inputs.needs_mesh(16), "distant wall with known bounds");
    assert!(inputs.needs_mesh(17), "wall whose bounds could not be read");
    assert!(inputs.needs_mesh(25), "wall whose boolean meshing can change its bounds");
    assert!(inputs.needs_mesh(28), "wall whose repeated items exceed the bounds work budget");
    assert!(inputs.needs_mesh(33), "wall whose fallback profile expansion was refused");
    assert!(inputs.needs_mesh(20), "door host");
}

#[test]
fn reach_follows_the_horizontal_axes_of_a_tilted_site_12691() {
    let frame = MeshFrame::SiteLocal { placement: [
        1., 0., 0., 0.,
        0., 0., 1., 0.,
        0., -1., 0., 0.,
        1., 0., 10., 1.,
    ] };
    let opening = Aabb3 { min: [1.04, 0., 10.], max: [1.10, 1., 10.21] };
    let wall = Aabb3 { min: [1.04, 0., 10.23], max: [1.10, 1., 10.24] };
    let mut opening = bounds_in_probe_frame(opening, &frame).unwrap();
    let wall = bounds_in_probe_frame(wall, &frame).unwrap();
    // World Z becomes a horizontal probe axis after site rotation.
    extend_door_reach(&mut opening);
    assert!(opening.overlaps(&wall));
}

#[test]
fn bounds_include_rounding_from_a_distant_rtc_anchor_12691() {
    let frame = MeshFrame::ModelRtc { anchor: (900_000., 0., 0.) };
    let wall = Aabb3 { min: [1.03, 0., 0.], max: [1.04, 1., 1.] };
    let wall = bounds_in_probe_frame(wall, &frame).unwrap();
    let published = [f64::from((1.04_f64 - 900_000.0) as f32), 0., 0.];
    assert!(wall.overlaps(&Aabb3 { min: published, max: published }));
}
