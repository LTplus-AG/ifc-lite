// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_processing::door_topology::{analyze_door_topology, DoorStatus};

// The host runs from y=0 to y=0.2, with room A (#36) and room B (#46) at its faces.
const TWO_ROOMS: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Room lookup regression'),'2;1');
FILE_NAME('rooms.ifc','2026-12-04T00:00:00',(''),(''),'','','');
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
#40=IFCCARTESIANPOINT((0.,1.2));
#41=IFCAXIS2PLACEMENT2D(#40,$);
#42=IFCRECTANGLEPROFILEDEF(.AREA.,$,#41,4.,2.);
#43=IFCEXTRUDEDAREASOLID(#42,#2,#6,3.);
#44=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#43));
#45=IFCPRODUCTDEFINITIONSHAPE($,$,(#44));
#46=IFCSPACE('0000000000000000000007',$,'B',$,$,#3,#45,$,.ELEMENT.,.INTERNAL.,$);
";

/// #12540. A thousand 3 m rooms on a grid east of the door. Visiting every
/// room's bounds for every probe sample spent the budget on rooms that cannot
/// contain the sample, so the door stopped at the work limit.
#[test]
fn unrelated_rooms_do_not_spend_the_door_budget_12540() {
    let mut model = TWO_ROOMS.to_string();
    for room in 0..1000 {
        let id = 1000 + room * 6;
        let (x, y) = (10.0 + 3.0 * f64::from(room % 40), 3.0 * f64::from(room / 40));
        model += &format!(
            "#{a}=IFCCARTESIANPOINT(({x:.1},{y:.1}));
#{b}=IFCAXIS2PLACEMENT2D(#{a},$);
#{c}=IFCRECTANGLEPROFILEDEF(.AREA.,$,#{b},2.9,2.9);
#{d}=IFCEXTRUDEDAREASOLID(#{c},#2,#6,3.);
#{e}=IFCSHAPEREPRESENTATION(#5,'Body','SweptSolid',(#{d}));
#{f}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{e}));
#{g}=IFCSPACE('{guid:022}',$,'R',$,$,#3,#{f},$,.ELEMENT.,.INTERNAL.,$);
",
            a = id,
            b = id + 1,
            c = id + 2,
            d = id + 3,
            e = id + 4,
            f = id + 5,
            g = id + 6000,
            guid = id,
        );
    }
    model += "ENDSEC;\nEND-ISO-10303-21;";
    let graph = analyze_door_topology(model.as_bytes(), 5_000);
    assert_eq!(graph.spaces.len(), 1002);
    assert!(graph.unavailable_spaces.is_empty());
    assert_eq!(graph.doors[0].status, DoorStatus::Connected);
    assert_eq!(graph.doors[0].spaces, Some([36, 46]));
}
