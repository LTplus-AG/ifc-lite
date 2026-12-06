// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #12540: converting a door's host wall to an evaluated face set authors the
//! hole into the host and turns the opening Body into a `Reference`. The door
//! topology result must not change.

use super::tests::apply;
use super::*;
use crate::door_topology::{analyze_door_topology, DoorStatus};

/// A 4 m wall (y = 0..0.2) with a 1 m door opening between room A and room B.
const DOOR_IFC: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Reference opening regression'),'2;1');
FILE_NAME('door.ifc','2026-12-04T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0Project00000000000001',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCLOCALPLACEMENT($,#5);
#8=IFCDIRECTION((0.,0.,1.));
#10=IFCWALL('0Wall000000000000000001',$,'Wall',$,$,#7,#11,$,.NOTDEFINED.);
#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#12=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#13));
#13=IFCEXTRUDEDAREASOLID(#14,#16,#8,3.);
#14=IFCRECTANGLEPROFILEDEF(.AREA.,$,#15,4.,0.2);
#15=IFCAXIS2PLACEMENT2D(#17,$);
#16=IFCAXIS2PLACEMENT3D(#4,$,$);
#17=IFCCARTESIANPOINT((0.,0.1));
#18=IFCSTYLEDITEM(#13,(#19),$);
#19=IFCSURFACESTYLE('Plaster',.BOTH.,(#25));
#25=IFCSURFACESTYLERENDERING(#26,0.,$,$,$,$,$,$,.NOTDEFINED.);
#26=IFCCOLOURRGB($,0.8,0.8,0.8);
#20=IFCOPENINGELEMENT('0Opening00000000000001',$,'Opening',$,$,#7,#21,$,.OPENING.);
#21=IFCPRODUCTDEFINITIONSHAPE($,$,(#22));
#22=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#23));
#23=IFCEXTRUDEDAREASOLID(#24,#16,#8,2.);
#24=IFCRECTANGLEPROFILEDEF(.AREA.,$,#15,1.,0.3);
#30=IFCDOOR('0Door000000000000000001',$,'Door',$,$,#7,$,$,2.,1.,.DOOR.,.NOTDEFINED.,$);
#31=IFCRELFILLSELEMENT('0Fills00000000000000001',$,$,$,#20,#30);
#32=IFCRELVOIDSELEMENT('0Voids00000000000000001',$,$,$,#10,#20);
#40=IFCSPACE('0SpaceA0000000000000001',$,'A',$,$,#7,#41,$,.ELEMENT.,.INTERNAL.,$);
#41=IFCPRODUCTDEFINITIONSHAPE($,$,(#42));
#42=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#43));
#43=IFCEXTRUDEDAREASOLID(#44,#46,#8,3.);
#44=IFCRECTANGLEPROFILEDEF(.AREA.,$,#15,4.,2.);
#45=IFCCARTESIANPOINT((0.,-1.1,0.));
#46=IFCAXIS2PLACEMENT3D(#45,$,$);
#50=IFCSPACE('0SpaceB0000000000000001',$,'B',$,$,#7,#51,$,.ELEMENT.,.INTERNAL.,$);
#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#52));
#52=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#53));
#53=IFCEXTRUDEDAREASOLID(#44,#56,#8,3.);
#55=IFCCARTESIANPOINT((0.,1.1,0.));
#56=IFCAXIS2PLACEMENT3D(#55,$,$);
ENDSEC;
END-ISO-10303-21;
";

fn evaluated(product: u32) -> AppearanceRequest {
    AppearanceRequest {
        representation_policy: RepresentationPolicy::EvaluatedOccurrence,
        schema: "IFC4".into(),
        source_revision: "door".into(),
        next_express_id: 100,
        product_ids: vec![product],
        image_uri: "textures/door.png".into(),
        repeat_s: true,
        repeat_t: true,
        mapping: Mapping::Box { frame: MappingFrame::World, origin: [0.; 3], metres_per_tile: [1.; 3] },
        face_masks: vec![],
    }
}

fn door(source: &str) -> (DoorStatus, Option<[u32; 2]>) {
    let graph = analyze_door_topology(source.as_bytes(), 1_000_000);
    let row = graph.doors.iter().find(|row| row.door == 30).unwrap();
    (row.status, row.spaces)
}

#[test]
fn a_converted_host_keeps_its_door_connected_12540() {
    let before = door(DOOR_IFC);
    assert_eq!(before, (DoorStatus::Connected, Some([40, 50])));
    let plan = plan_appearance(DOOR_IFC.as_bytes(), &evaluated(10)).unwrap();
    assert!(plan.exclusions.is_empty(), "{:?}", plan.exclusions);
    let after = apply(DOOR_IFC, &plan);
    assert!(after.contains("#22=IFCSHAPEREPRESENTATION(#2,'Reference'"), "the opening Body becomes a Reference");
    assert_eq!(door(&after), before);
    let rendered = crate::process_geometry(after.as_bytes()).meshes;
    assert!(!rendered.iter().any(|mesh| mesh.express_id == 20), "rendering still draws no Reference opening");
}

#[test]
fn a_reference_shape_does_not_open_an_uncut_host_12540() {
    let model = DOOR_IFC.replace("#22=IFCSHAPEREPRESENTATION(#2,'Body'", "#22=IFCSHAPEREPRESENTATION(#2,'Reference'");
    assert_eq!(door(&model), (DoorStatus::BlockedAperture, None));
}
