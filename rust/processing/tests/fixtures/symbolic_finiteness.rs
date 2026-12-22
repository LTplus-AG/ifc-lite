// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

pub(crate) const BOILERPLATE_HEADER: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('symbolic finiteness follow-up fixture'),'2;1');
FILE_NAME('test.ifc','2026-09-09',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6e',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
"#;

/// Gap 1: the annotation's placement (#40 in #41) moves the `IfcCircle`
/// (#70-#72), whose local center is perfectly finite, to x = 4.E38 m.
/// `items.rs` only checks the local center, so the non-finite value must be
/// caught POST-transform, at (or before) `push_circle`.
pub(crate) const CIRCLE_WITH_INFINITE_AMBIENT_PLACEMENT: &str = r#"
#7=IFCCARTESIANPOINT((2.E38,0.,0.));
#8=IFCAXIS2PLACEMENT3D(#7,$,$);
#41=IFCLOCALPLACEMENT($,#8);
#40=IFCLOCALPLACEMENT(#41,#8);
#70=IFCCARTESIANPOINT((0.,0.));
#71=IFCAXIS2PLACEMENT2D(#70,$);
#72=IFCCIRCLE(#71,2.);
#60=IFCSHAPEREPRESENTATION(#2,'Annotation','Curve2D',(#72));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCANNOTATION('1xScRe4drECQ4DMSqUjd6e',$,'Note',$,$,#40,#61);
ENDSEC;
END-ISO-10303-21;
"#;

/// Gap 2a: `grid.rs`'s `IfcGridAxis` endpoint sampling. The grid's
/// placement (#40 in #41) moves the finite local axis (#10-#20) to
/// x = 4.E38 m, so both plan endpoints are non-finite.
pub(crate) const GRID_AXIS_WITH_INFINITE_ENDPOINT: &str = r#"
#7=IFCCARTESIANPOINT((2.E38,0.,0.));
#8=IFCAXIS2PLACEMENT3D(#7,$,$);
#41=IFCLOCALPLACEMENT($,#8);
#40=IFCLOCALPLACEMENT(#41,#8);
#10=IFCCARTESIANPOINT((0.,0.));
#11=IFCCARTESIANPOINT((1.,5.));
#20=IFCPOLYLINE((#10,#11));
#30=IFCGRIDAXIS('A1',#20,.T.);
#50=IFCGRID('2xScRe4drECQ4DMSqUjd6e',$,'Grid',$,$,#40,$,(#30),(),());
ENDSEC;
END-ISO-10303-21;
"#;

/// Gap 2b: `text.rs`'s `IfcTextLiteral` placement. Same nested placement
/// chain as the circle fixture above, but through the text literal's own
/// `Placement` composition instead of a bare item transform.
pub(crate) const TEXT_LITERAL_WITH_INFINITE_AMBIENT_PLACEMENT: &str = r#"
#7=IFCCARTESIANPOINT((2.E38,0.,0.));
#8=IFCAXIS2PLACEMENT3D(#7,$,$);
#41=IFCLOCALPLACEMENT($,#8);
#40=IFCLOCALPLACEMENT(#41,#8);
#70=IFCCARTESIANPOINT((0.,0.,0.));
#71=IFCAXIS2PLACEMENT3D(#70,$,$);
#72=IFCTEXTLITERAL('Hello',#71,.LEFT.);
#60=IFCSHAPEREPRESENTATION(#2,'Annotation','Annotation2D',(#72));
#61=IFCPRODUCTDEFINITIONSHAPE($,$,(#60));
#62=IFCANNOTATION('3xScRe4drECQ4DMSqUjd6e',$,'Note',$,$,#40,#61);
ENDSEC;
END-ISO-10303-21;
"#;
