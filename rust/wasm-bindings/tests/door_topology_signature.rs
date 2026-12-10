// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `IfcAPI::door_topology` keeps the Rust signature ifc-lite-wasm 32.0.0
//! published; #12570's spatial choice, which JavaScript passes to
//! `doorTopology`, lives on `door_topology_with_spatial`.

#![cfg(all(not(target_arch = "wasm32"), any(feature = "tools", not(feature = "core"))))]

use ifc_lite_wasm::IfcAPI;
use serde_json::{json, Value};
use wasm_bindgen::JsValue;

type Published = fn(&IfcAPI, &[u8], Option<u32>, Option<u32>) -> Result<String, JsValue>;

/// Two spaces joined by one door, as in ifc-lite-processing's door topology tests.
const TWO_ROOMS: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('Door topology regression'),'2;1');
FILE_NAME('door.ifc','2026-12-03T00:00:00',(''),(''),'','','');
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

#20=IFCCARTESIANPOINT((0.,0.100));
#21=IFCAXIS2PLACEMENT2D(#20,$);
#22=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,1.,0.200);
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
ENDSEC;
END-ISO-10303-21;";

#[test]
fn door_topology_keeps_the_published_signature_and_answers_as_the_door_graph() {
    let published: Published = IfcAPI::door_topology;
    let api = IfcAPI::new();
    let answer = |from, to| -> Value {
        serde_json::from_str(&published(&api, TWO_ROOMS.as_bytes(), from, to).unwrap()).unwrap()
    };

    let graph = answer(None, None);
    assert_eq!(graph["spaces"], json!([36, 46]));
    assert_eq!(graph["doors"][0]["door"], 27);
    assert_eq!(graph["doors"][0]["status"], "connected");
    for (from, to) in [(36, 46), (46, 36)] {
        let route = answer(Some(from), Some(to));
        assert_eq!(route["status"], "found");
        assert_eq!(route["spaces"], json!([from, to]));
        assert_eq!(route["doors"], json!([27]));
    }
}
