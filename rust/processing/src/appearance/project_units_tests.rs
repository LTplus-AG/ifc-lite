// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! #14634: textures in a file whose projects differ in their units.
use super::{source::OTHER_UNITS, *};

const FIRST_FACES: u32 = 110;
const LATER_FACES: u32 = 210;
const FIRST_WALL: u32 = 130;
const LATER_WALL: u32 = 230;

/// Two projects that each hold one face set and one extruded wall of equal real
/// size. The first is in metres, the later one has `prefix` and `per_metre`.
fn model(prefix: &str, per_metre: f64) -> String {
    let mut file = String::from(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
         FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCCARTESIANPOINT((0.,0.,0.));\n#2=IFCAXIS2PLACEMENT3D(#1,$,$);\n#3=IFCLOCALPLACEMENT($,#2);\n\
         #4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#2,$);\n#5=IFCDIRECTION((0.,0.,1.));\n\
         #6=IFCCOLOURRGB($,0.5,0.4,0.3);\n#7=IFCSURFACESTYLESHADING(#6,0.);\n#8=IFCSURFACESTYLE('S',.BOTH.,(#7));\n",
    );
    for (base, prefix, per_metre) in [(100, "$", 1.0), (200, prefix, per_metre)] {
        let r = |offset: u32| base + offset;
        let m = |metres: f64| format!("{:?}", metres * per_metre);
        file.push_str(&format!(
            "#{base}=IFCPROJECT('0project{base}_________00',$,'P',$,$,$,$,(#4),#{});\n\
             #{}=IFCUNITASSIGNMENT((#{}));\n#{}=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);\n\
             #{}=IFCRELAGGREGATES('0links{base}___________00',$,$,$,#{base},(#{},#{}));\n",
            r(1), r(1), r(2), r(2), r(3), r(10), r(30)
        ));
        file.push_str(&format!(
            "#{}=IFCBUILDINGELEMENTPROXY('0faces{base}___________00',$,'F',$,$,#3,#{},$,$);\n\
             #{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\n#{}=IFCSHAPEREPRESENTATION(#4,'Body','Tessellation',(#{}));\n\
             #{}=IFCTRIANGULATEDFACESET(#{},$,.T.,((1,3,2),(1,2,4),(1,4,3),(2,3,4)),$);\n\
             #{}=IFCCARTESIANPOINTLIST3D(((0.,0.,0.),({one},0.,0.),(0.,{one},0.),(0.,0.,{one})));\n",
            r(10), r(12), r(12), r(13), r(13), r(14), r(14), r(15), r(15), one = m(1.0)
        ));
        file.push_str(&format!(
            "#{}=IFCWALL('0wall{base}____________00',$,'W',$,$,#3,#{},$,$);\n\
             #{}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{}));\n#{}=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#{}));\n\
             #{}=IFCEXTRUDEDAREASOLID(#{},#2,#5,{});\n#{}=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,{},{});\n\
             #{}=IFCSTYLEDITEM(#{},(#8),$);\n",
            r(30), r(32), r(32), r(33), r(33), r(34), r(34), r(35), m(3.0), r(35), m(2.0), m(0.5), r(36), r(34)
        ));
    }
    file.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
    file
}

/// One tile per metre on `products`.
fn plan(file: &str, representation_policy: RepresentationPolicy, products: &[u32]) -> AppearancePlan {
    let request = AppearanceRequest {
        representation_policy,
        schema: "IFC4".into(),
        source_revision: "r".into(),
        next_express_id: 1000,
        product_ids: products.to_vec(),
        image_uri: "textures/new.png".into(),
        repeat_s: true,
        repeat_t: true,
        mapping: Mapping::Box { frame: MappingFrame::World, origin: [0.; 3], metres_per_tile: [1.; 3] },
        face_masks: Vec::new(),
    };
    plan_appearance(file.as_bytes(), &request).unwrap()
}

fn textured(plan: &AppearancePlan) -> Vec<u32> {
    plan.items.iter().map(|item| item.product_id).collect()
}

fn refused(plan: &AppearancePlan) -> Vec<(u32, &str)> {
    plan.exclusions.iter().map(|e| (e.product_id, e.reason.as_str())).collect()
}

#[test]
fn a_product_in_other_units_than_the_first_project_gets_no_texture_14634() {
    let mixed = model(".MILLI.", 1000.0);
    let plan_of = |file: &str, products: &[u32]| plan(file, RepresentationPolicy::Preserve, products);
    let both = plan_of(&mixed, &[FIRST_FACES, LATER_FACES]);
    assert_eq!(textured(&both), [FIRST_FACES]);
    assert_eq!(refused(&both), [(LATER_FACES, OTHER_UNITS)]);
    // Alone it leaves nothing behind either.
    let alone = plan_of(&mixed, &[LATER_FACES]);
    assert!(alone.created.is_empty() && alone.edits.is_empty() && alone.removed.is_empty());
    // Equal units: both, and the first project's product as in the mixed file.
    let equal = plan_of(&model("$", 1.0), &[FIRST_FACES, LATER_FACES]);
    assert_eq!(textured(&equal), [FIRST_FACES, LATER_FACES], "{:?}", equal.exclusions);
    assert_eq!(both.items[0].tex_coords, equal.items[0].tex_coords);
}

#[test]
fn a_converted_body_in_other_units_gets_no_texture_14634() {
    let plan_of = |file: &str| plan(file, RepresentationPolicy::EvaluatedOccurrence, &[FIRST_WALL, LATER_WALL, LATER_FACES]);
    let mixed = plan_of(&model(".MILLI.", 1000.0));
    assert_eq!(textured(&mixed), [FIRST_WALL]);
    assert_eq!(mixed.conversions.len(), 1);
    let mut reasons = refused(&mixed);
    reasons.sort_unstable();
    assert_eq!(reasons, [(LATER_FACES, OTHER_UNITS), (LATER_WALL, OTHER_UNITS)]);
    let equal = plan_of(&model("$", 1.0));
    assert!(equal.exclusions.is_empty(), "{:?}", equal.exclusions);
    assert_eq!(equal.conversions.len(), 2);
}
