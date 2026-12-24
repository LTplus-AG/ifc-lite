// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A wall placed too far out for a 32-bit float is left out of the response
//! and counted; the other walls stay.

use super::finish_tests::{mesh_objects, post};
use serde_json::Value;
use std::fmt::Write;

/// The wall placed at the `z` given to [`walls`].
const FAR: u64 = 900;

/// The ids of the first `near` walls beside [`FAR`].
fn near_ids(near: u64) -> Vec<u64> {
    (0..near).map(|i| 100 + 10 * i).collect()
}

/// 1 m cubes: `near` of them in a row from the origin, 2 m apart, then
/// [`FAR`] at `z`.
fn walls(near: u64, z: &str) -> String {
    let mut file = String::from(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6d',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.,1.);
#11=IFCDIRECTION((0.,0.,1.));
#12=IFCEXTRUDEDAREASOLID(#10,#5,#11,1.);
#13=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#12));
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
",
    );
    let near_walls = near_ids(near).into_iter().zip((0..near).map(|i| format!("{}.,0.,0.", 2 * i)));
    for (id, at) in near_walls.chain([(FAR, format!("0.,0.,{z}"))]) {
        let (point, axes, placement) = (id + 1, id + 2, id + 3);
        writeln!(
            file,
            "#{point}=IFCCARTESIANPOINT(({at}));
#{axes}=IFCAXIS2PLACEMENT3D(#{point},$,$);
#{placement}=IFCLOCALPLACEMENT($,#{axes});
#{id}=IFCWALL('Wall{id:018}',$,'W',$,$,#{placement},#14,$,$);"
        )
        .unwrap();
    }
    file + "ENDSEC;\nEND-ISO-10303-21;\n"
}

/// `refused_input_elements` of the response, absent when zero.
fn refused(body: &[u8], sse: bool) -> Option<u64> {
    let text = std::str::from_utf8(body).unwrap();
    let last = if sse { text.lines().filter_map(|l| l.strip_prefix("data:")).next_back().unwrap() } else { text };
    let doc: Value = serde_json::from_str(last.trim()).unwrap();
    assert!(doc["stats"].is_object(), "the response ends in its stats");
    doc["stats"]["refused_input_elements"].as_u64()
}

/// Post [`walls`] to both JSON routes. `far_kept` says whether [`FAR`] is in
/// the response, or left out and counted.
async fn check(label: &str, near: u64, z: &str, far_kept: bool) {
    let mut expected = near_ids(near);
    if far_kept {
        expected.push(FAR);
    }
    for (route, uri, sse) in [("json", "/api/v1/parse", false), ("sse", "/api/v1/parse/stream", true)] {
        let body = post(&format!("{label}-{route}"), uri, walls(near, z).as_bytes()).await;
        let meshes = mesh_objects(&body, sse);
        let mut ids: Vec<u64> = meshes.iter().map(|m| m["express_id"].as_u64().unwrap()).collect();
        ids.sort_unstable();
        assert_eq!(ids, expected, "{uri}");
        for mesh in &meshes {
            let positions = mesh["positions"].as_array().unwrap();
            assert!(positions.iter().all(Value::is_number), "{uri}: {}", mesh["express_id"]);
        }
        assert_eq!(refused(&body, sse), (!far_kept).then_some(1), "{uri}");
    }
}

#[tokio::test]
async fn a_wall_too_far_out_for_an_f32_is_left_out_and_counted() {
    check("range-one-far", 3, "1.E39", false).await;
    check("range-all-near", 3, "5.", true).await;
}

/// Half of the sampled walls are too far out. They do not vote for the model
/// offset, so the wall at a real place is the one that stays.
#[tokio::test]
async fn the_near_wall_stays_when_half_the_walls_are_too_far_out() {
    check("range-half-far", 1, "1.E39", false).await;
}
