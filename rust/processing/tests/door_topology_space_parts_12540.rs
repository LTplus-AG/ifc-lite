// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_processing::door_topology::{analyze_door_topology, DoorStatus};

// #12540. Room B is a closed triangulated box whose two-colour
// IfcIndexedColourMap splits it into two render meshes, one per colour.
const SPLIT_ROOM: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Multi-part space regression'),'2;1');
FILE_NAME('space.ifc','2026-12-04T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#5=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#4,$,.MODEL_VIEW.,$);
#6=IFCDIRECTION((0.,0.,1.));
#10=IFCCARTESIANPOINT((0.,0.1));
#11=IFCAXIS2PLACEMENT2D(#10,$);
#12=IFCRECTANGLEPROFILEDEF(.AREA.,$,#11,4.,0.2);
#13=IFCEXTRUDEDAREASOLID(#12,#2,#6,3.);
#14=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#13));
#15=IFCPRODUCTDEFINITIONSHAPE($,$,(#14));
#16=IFCWALL('0000000000000000000001',$,'Wall',$,$,#3,#15,$,.NOTDEFINED.);
#20=IFCCARTESIANPOINT((0.,0.1));
#21=IFCAXIS2PLACEMENT2D(#20,$);
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,1.,0.2);
#23=IFCEXTRUDEDAREASOLID(#22,#2,#6,2.);
#24=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#23));
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));
#26=IFCOPENINGELEMENT('0000000000000000000002',$,'Opening',$,$,#3,#25,$,.OPENING.);
#27=IFCDOOR('0000000000000000000003',$,'Door',$,$,#3,$,$,2.,1.,.DOOR.,.NOTDEFINED.,$);
#28=IFCRELFILLSELEMENT('0000000000000000000004',$,$,$,#26,#27);
#29=IFCRELVOIDSELEMENT('0000000000000000000005',$,$,$,#16,#26);
#30=IFCCARTESIANPOINT((0.,-1.));
#31=IFCAXIS2PLACEMENT2D(#30,$);
#32=IFCRECTANGLEPROFILEDEF(.AREA.,$,#31,4.,2.);
#33=IFCEXTRUDEDAREASOLID(#32,#2,#6,3.);
#34=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#33));
#35=IFCPRODUCTDEFINITIONSHAPE($,$,(#34));
#36=IFCSPACE('0000000000000000000006',$,'A',$,$,#3,#35,$,.ELEMENT.,.INTERNAL.,$);
#40=IFCCARTESIANPOINTLIST3D(((-2.,0.2,0.),(2.,0.2,0.),(2.,2.2,0.),(-2.,2.2,0.),(-2.,0.2,3.),(2.,0.2,3.),(2.,2.2,3.),(-2.,2.2,3.)),$);
#41=IFCTRIANGULATEDFACESET(#40,$,.T.,((1,3,2),(1,4,3),(5,6,7),(5,7,8),(1,2,6),(1,6,5),(4,8,7),(4,7,3),(1,5,8),(1,8,4),(2,3,7),(2,7,6)),$);
#42=IFCCOLOURRGBLIST(((1.,0.,0.),(0.,0.,1.)));
#43=IFCINDEXEDCOLOURMAP(#41,$,#42,(1,1,1,1,1,1,2,2,2,2,2,2));
#44=IFCSHAPEREPRESENTATION(#5,'Body','Tessellation',(#41));
#45=IFCPRODUCTDEFINITIONSHAPE($,$,(#44));
#46=IFCSPACE('0000000000000000000007',$,'B',$,$,#3,#45,$,.ELEMENT.,.INTERNAL.,$);
ENDSEC;
END-ISO-10303-21;";

#[test]
fn a_colour_split_space_body_is_still_one_room_12540() {
    let graph = analyze_door_topology(SPLIT_ROOM.as_bytes(), 100_000);
    assert!(graph.unavailable_spaces.is_empty(), "{:?}", graph.unavailable_spaces);
    assert_eq!(graph.doors[0].status, DoorStatus::Connected);
    assert_eq!(graph.doors[0].spaces, Some([36, 46]));
}

#[test]
fn split_parts_that_do_not_close_stay_unavailable_12540() {
    // Drop the top two triangles: the colour parts no longer close the box.
    let open = SPLIT_ROOM
        .replace("(5,6,7),(5,7,8),", "")
        .replace("(1,1,1,1,1,1,2,2,2,2,2,2)", "(1,1,1,1,2,2,2,2,2,2)");
    let graph = analyze_door_topology(open.as_bytes(), 100_000);
    assert_eq!(graph.unavailable_spaces, [46]);
    assert_eq!(graph.doors[0].status, DoorStatus::IncompleteSpaceCoverage);
}
