// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14150: `ModelFinishes::is_empty` is true for a file whose styles author
//! only a colour, as its doc says ("the file authors no finish at all").
//!
//! The finish resolver records a colour-only surface style as an all-`None`
//! `SpecularMaterial`. The join already ignored those entries, but they made
//! the index non-empty, so `is_empty` answered false and the colour index
//! was resolved for a join that could only return `None`.

use ifc_lite_processing::process_geometry;
use ifc_lite_processing::style::ModelFinishes;

/// One proxy whose triangle item (#30) is styled by #40 -> #41 -> `RENDERING`.
const TEMPLATE: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t14150.ifc','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6g',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCBUILDINGELEMENTPROXY('1colourOnly14150Proxy',$,'A',$,$,$,#11,$,.NOTDEFINED.);
#11=IFCPRODUCTDEFINITIONSHAPE($,$,(#12));
#12=IFCSHAPEREPRESENTATION(#2,'Body','Tessellation',(#30));
#30=IFCTRIANGULATEDFACESET(#31,$,.T.,((1,2,3)),$);
#31=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#40=IFCSTYLEDITEM(#30,(#41),$);
#41=IFCSURFACESTYLE('s',.POSITIVE.,(#42));
#42=RENDERING;
#43=IFCCOLOURRGB($,0.5,0.4,0.3);
ENDSEC;
END-ISO-10303-21;
"#;

/// Styles that author a colour and no finish.
const COLOUR_ONLY: [&str; 2] = [
    "IFCSURFACESTYLESHADING(#43,$)",
    "IFCSURFACESTYLERENDERING(#43,$,$,$,$,$,$,$,.NOTDEFINED.)",
];

/// SpecularColour 0.75 -> roughness 0.25: a real finish.
const GLOSSY: &str = "IFCSURFACESTYLERENDERING(#43,$,$,$,$,$,IFCNORMALISEDRATIOMEASURE(0.75),$,.NOTDEFINED.)";

fn model(rendering: &str) -> String {
    TEMPLATE.replace("RENDERING", rendering)
}

#[test]
fn colour_only_styles_leave_the_finish_index_empty() {
    for rendering in COLOUR_ONLY {
        let content = model(rendering);
        let mut finishes = ModelFinishes::from_content(content.as_bytes());
        assert!(finishes.is_empty(), "style {rendering} authors no finish");
        // Still no finish joined: emptiness changes no answer.
        let result = process_geometry(content.as_str());
        let mesh = result.meshes.iter().find(|m| m.express_id == 10).expect("proxy mesh");
        assert_eq!(finishes.finish_for_mesh(mesh), None, "style {rendering}");
    }
}

/// Control: a glossy style keeps the index non-empty and keeps joining.
#[test]
fn a_glossy_style_keeps_the_finish_index() {
    let content = model(GLOSSY);
    let mut finishes = ModelFinishes::from_content(content.as_bytes());
    assert!(!finishes.is_empty(), "a glossy style authors a finish");
    let result = process_geometry(content.as_str());
    let mesh = result.meshes.iter().find(|m| m.express_id == 10).expect("proxy mesh");
    let finish = finishes.finish_for_mesh(mesh).expect("glossy finish joined");
    assert_eq!(finish.roughness, Some(0.25));
}
