// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `POST /api/v1/parse` answers a warm cache from the stored response BEFORE
//! any processing runs (`json.rs`), so a change to what the response's meshes
//! carry must retire the entries written before it (#13749).

use super::json_tests::{parse_full_json, test_state};
use serde_json::Value;

/// One extruded `IfcSpace` with a property set holding a 10..30 bounded range
/// (upper bound first, as the schema orders it) and a reference to a material.
const SPACE_FIXTURE: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('json cache version fixture'),'2;1');
FILE_NAME('space.ifc','2026-12-15T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6e',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6,#7));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#40=IFCLOCALPLACEMENT($,#5);
#300=IFCCARTESIANPOINT((0.,0.));
#301=IFCAXIS2PLACEMENT2D(#300,$);
#302=IFCRECTANGLEPROFILEDEF(.AREA.,$,#301,4.0,3.0);
#303=IFCDIRECTION((0.,0.,1.));
#304=IFCEXTRUDEDAREASOLID(#302,#5,#303,2.5);
#305=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#304));
#306=IFCPRODUCTDEFINITIONSHAPE($,$,(#305));
#307=IFCSPACE('Space0000000000000001',$,'S1',$,$,#40,#306,$,.ELEMENT.,.INTERNAL.,$);
#400=IFCPROPERTYBOUNDEDVALUE('Temp',$,IFCREAL(30.),IFCREAL(10.),$,$);
#401=IFCMATERIAL('Oak',$,$);
#402=IFCPROPERTYREFERENCEVALUE('Finish',$,'Usage',#401);
#403=IFCPROPERTYSET('Pset0000000000000000001',$,'Pset_T',$,(#400,#402));
#404=IFCRELDEFINESBYPROPERTIES('Rel00000000000000000001',$,$,$,(#307),#403);
ENDSEC;
END-ISO-10303-21;
"#;

/// The space mesh's `properties` map, the field #13749 changed.
fn space_properties(response: &mut Value) -> &mut Value {
    let meshes = response["meshes"].as_array_mut().expect("meshes");
    let space = meshes.iter_mut().find(|m| !m["properties"].is_null());
    &mut space.expect("the IfcSpace mesh carries properties")["properties"]
}

/// A response cached before #13749 has `Temp` = "30..10" (upper bound first)
/// and the reference's UsageName as its value. It is planted under `-json-v8`
/// in a fresh cache, so a reverted bump, where `-json-v8` IS the current key,
/// serves it straight back.
#[tokio::test]
async fn issue_13749_a_response_cached_before_the_property_fix_is_not_replayed() {
    let (_, mut live) = parse_full_json(&test_state("13749-json-live").await, SPACE_FIXTURE).await;
    let properties = space_properties(&mut live);
    assert_eq!(
        properties["Temp"], "10..30",
        "lower bound first: {properties}"
    );
    assert_eq!(
        properties["Finish"], "Oak",
        "the referenced object's label: {properties}"
    );

    // What the route stored before the fix, under the request key the route
    // itself reported: this response with the old values, under both the bare
    // and the `Pset_T.` scoped name.
    let key = live["cache_key"].as_str().expect("cache_key").to_owned();
    let mut stale = live;
    let properties = space_properties(&mut stale);
    for (name, old) in [("Temp", "30..10"), ("Finish", "Usage")] {
        for scoped in [name.to_owned(), format!("Pset_T.{name}")] {
            *properties
                .get_mut(&scoped)
                .unwrap_or_else(|| panic!("no {scoped}")) = old.into();
        }
    }
    let state = test_state("13749-json-stale").await;
    let stale = serde_json::to_vec(&stale).unwrap();
    state
        .cache
        .set_bytes(&format!("{key}-json-v8"), &stale)
        .await
        .unwrap();

    let (_, mut served) = parse_full_json(&state, SPACE_FIXTURE).await;
    let properties = space_properties(&mut served);
    assert_eq!(
        properties["Temp"], "10..30",
        "a v8 entry was replayed: {properties}"
    );
    assert_eq!(
        properties["Finish"], "Oak",
        "a v8 entry was replayed: {properties}"
    );
    assert_eq!(
        served["stats"]["from_cache"], false,
        "a v8 entry was replayed"
    );
}
