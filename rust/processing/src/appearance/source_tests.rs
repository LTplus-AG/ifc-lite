// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Colour edits target the body representation the mesh path draws.
use super::Source;

const BODIES: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('bodies.ifc','2026-01-01T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#2=IFCAXIS2PLACEMENT3D(#1,$,$);
#3=IFCLOCALPLACEMENT($,#2);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);
#6=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#5,$,.MODEL_VIEW.,$);
#10=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#11=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,2,3)),$);
#12=IFCTRIANGULATEDFACESET(#10,$,.F.,((1,3,2)),$);
#13=IFCCARTESIANPOINT((0.,0.,0.));
#20=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#13));
#21=IFCSHAPEREPRESENTATION(#6,'Body-FallBack','Tessellation',(#11));
#22=IFCPRODUCTDEFINITIONSHAPE($,$,(#20,#21));
#23=IFCBUILDINGELEMENTPROXY('0000000000000000000023',$,'Unsupported body',$,$,#3,#22,$,.NOTDEFINED.);
#30=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#12));
#31=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),(1.,0.,0.),(0.,1.,0.)));
#32=IFCTRIANGULATEDFACESET(#31,$,.F.,((1,2,3)),$);
#33=IFCSHAPEREPRESENTATION(#6,'Body-FallBack','Tessellation',(#32));
#34=IFCPRODUCTDEFINITIONSHAPE($,$,(#30,#33));
#35=IFCBUILDINGELEMENTPROXY('0000000000000000000035',$,'Usable body',$,$,#3,#34,$,.NOTDEFINED.);
ENDSEC;
END-ISO-10303-21;
";

#[test]
fn colour_edits_target_the_drawn_body() {
    let mut source = Source::new(BODIES.as_bytes()).unwrap();
    // The Body's only item has no processor, so the viewer draws Body-FallBack.
    assert_eq!(source.product_items(23), Ok(vec![11]));
    // A usable Body is drawn; its Body-FallBack is not.
    assert_eq!(source.product_items(35), Ok(vec![12]));
}
