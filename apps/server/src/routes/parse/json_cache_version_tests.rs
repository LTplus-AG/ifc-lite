// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! `POST /api/v1/parse` answers a warm cache from the stored response BEFORE
//! any processing runs (`json.rs`), so a change to what the response's meshes
//! carry must retire the entries written before it (#13749). The Parquet
//! routes do the same with their geometry entries (#14048).

use super::cache_keys::{
    data_model_cache_key, json_response_cache_key, parquet_geometry_key, parquet_metadata_key,
    parquet_optimized_cache_key, parquet_optimized_metadata_cache_key, request_cache_key,
    symbolic_cache_key,
};
use super::json_tests::{multipart_body, parse_full_json, test_state};
use crate::services::{DataModelEntities, ParquetLayout};
use crate::{build_router, AppState};
use axum::body::{to_bytes, Body};
use axum::http::{header, Request, StatusCode};
use serde_json::Value;
use tower::ServiceExt;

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

/// #14116, #14195, #14198 and the fixes released with them changed meshes, so a
/// response cached before them must be processed again; so must one from before
/// the next round (#14113, #14107 and others). The old keys are written out:
/// they must not follow the constant.
#[tokio::test]
async fn issue_14048_a_response_cached_before_the_geometry_fixes_is_not_replayed() {
    let (_, live) = parse_full_json(&test_state("14048-json-live").await, SPACE_FIXTURE).await;
    let key = live["cache_key"].as_str().expect("cache_key").to_owned();
    let mut stale = live.clone();
    stale["meshes"][0]["positions"][0] = Value::from(1234.5_f64);
    let stale_bytes = serde_json::to_vec(&stale).unwrap();

    // Control: the planted response is one the route replays under its current key.
    let state = test_state("14048-json-control").await;
    state
        .cache
        .set_bytes(&json_response_cache_key(&key), &stale_bytes)
        .await
        .unwrap();
    let (_, replayed) = parse_full_json(&state, SPACE_FIXTURE).await;
    assert_eq!(
        replayed["stats"]["from_cache"], true,
        "the control must be a replay"
    );
    assert_eq!(replayed["meshes"], stale["meshes"]);

    // Collected, so one run names every version that is still served.
    let mut replayed = Vec::new();
    for old in ["v9", "v10", "v11", "v12", "v13", "v14", "v15", "v16", "v17", "v18", "v19", "v20", "v21", "v22"] {
        let state = test_state(&format!("14048-json-stale-{old}")).await;
        state
            .cache
            .set_bytes(&format!("{key}-json-{old}"), &stale_bytes)
            .await
            .unwrap();
        let (_, served) = parse_full_json(&state, SPACE_FIXTURE).await;
        if served["stats"]["from_cache"] != false || served["meshes"] != live["meshes"] {
            replayed.push(old);
        }
    }
    assert!(
        replayed.is_empty(),
        "old JSON entries were replayed: {replayed:?}"
    );
}

/// Bytes no serializer writes, so a response holding them came from the cache.
const PLANTED_BODY: &[u8] = b"PLANTED-BODY-NOT-PARQUET";

/// Upload `SPACE_FIXTURE` to `uri`; whether the body was the planted one, and
/// what the metadata header says about the cache.
async fn post_parquet(state: &AppState, uri: &str) -> (bool, Value) {
    let (content_type, body) = multipart_body(SPACE_FIXTURE.as_bytes());
    let request = Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::CONTENT_TYPE, content_type)
        .body(Body::from(body))
        .unwrap();
    let response = build_router(state.clone()).oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK, "{uri}");
    let metadata: Value =
        serde_json::from_slice(response.headers()["X-IFC-Metadata"].as_bytes()).unwrap();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (
        &body[..] == PLANTED_BODY,
        metadata["stats"]["from_cache"].clone(),
    )
}

/// The Parquet half of #14048. A replay needs four entries, so each case plants
/// ONE under its previous key and the other three under their current keys: a
/// miss can then only come from the entry under test. The control plants all
/// four under current keys and must replay. The old keys are written out, for
/// viewer output revisions 6 to 18. Old symbols: v5 lacks indexed-curve grid axes
/// (#14117), v6 to v17 are the numbers of revisions 7 to 18 (v9 predates curved grid
/// axes, #14579/#15050). Old data models: v10 can repeat a spatial child (#14060),
/// v11 to v13 are the numbers of revisions 7 to 9, and v17 is the pre-revision-11 key
/// (after v14 in #15030, v15 in #15011, v16 in #15163, and v17 in #15187). v18 shipped with revision 11.
/// Revision 12 includes the unit-aware sidecars from #15311; revision 13 retired sloped-opening meshes (#15892);
/// revision 14 retired pre-per-project-unit and opening-repair meshes (#16044);
/// revision 15 retired slanted-opening and batch-15 meshes (#16056); revision 16 the batch after it (#16061);
/// revision 17 retired georeferences of a later project read in the first project's units (#14634).
/// Revision 18 retires meshes cached before the geometry fixes after 20.1.0 (#16102).
/// Revision 19 retires meshes cached under revision 18 before the next geometry fixes (#16102).
#[tokio::test]
async fn issue_14048_parquet_entries_cached_before_the_geometry_fixes_are_not_replayed() {
    let key = request_cache_key(
        SPACE_FIXTURE.as_bytes(),
        &Default::default(),
        Default::default(),
    );
    let data_model = data_model_cache_key(&key, DataModelEntities::All);
    let symbols = symbolic_cache_key(&key);
    let (flat_header, optimized_header) = (
        parquet_metadata_key(&key),
        parquet_optimized_metadata_cache_key(&key),
    );
    let routes = [
        (
            "flat",
            "/api/v1/parse/parquet",
            [
                parquet_geometry_key(&key, ParquetLayout::Flat),
                flat_header.clone(),
            ],
            [
                ["-parquet-v8", "-parquet-metadata-v6"],
                ["-parquet-v10", "-parquet-metadata-v7"],
                ["-parquet-v12", "-parquet-metadata-v8"],
                ["-parquet-v14", "-parquet-metadata-v9"],
                ["-parquet-v16", "-parquet-metadata-v10"],
                ["-parquet-v18", "-parquet-metadata-v11"],
                ["-parquet-v20", "-parquet-metadata-v13"],
                ["-parquet-v22", "-parquet-metadata-v14"],
                ["-parquet-v24", "-parquet-metadata-v15"],
                ["-parquet-v26", "-parquet-metadata-v16"],
                ["-parquet-v28", "-parquet-metadata-v17"],
                ["-parquet-v30", "-parquet-metadata-v18"],
                ["-parquet-v32", "-parquet-metadata-v19"],
            ],
        ),
        (
            "shared",
            "/api/v1/parse/parquet?parquet_layout=shared-shapes",
            [
                parquet_geometry_key(&key, ParquetLayout::SharedShapes),
                flat_header,
            ],
            [
                ["-parquet-v9", "-parquet-metadata-v6"],
                ["-parquet-v11", "-parquet-metadata-v7"],
                ["-parquet-v13", "-parquet-metadata-v8"],
                ["-parquet-v15", "-parquet-metadata-v9"],
                ["-parquet-v17", "-parquet-metadata-v10"],
                ["-parquet-v19", "-parquet-metadata-v11"],
                ["-parquet-v21", "-parquet-metadata-v13"],
                ["-parquet-v23", "-parquet-metadata-v14"],
                ["-parquet-v25", "-parquet-metadata-v15"],
                ["-parquet-v27", "-parquet-metadata-v16"],
                ["-parquet-v29", "-parquet-metadata-v17"],
                ["-parquet-v31", "-parquet-metadata-v18"],
                ["-parquet-v33", "-parquet-metadata-v19"],
            ],
        ),
        (
            "optimized",
            "/api/v1/parse/parquet/optimized",
            [parquet_optimized_cache_key(&key), optimized_header],
            [
                ["-parquet-optimized-v3", "-parquet-optimized-metadata-v4"],
                ["-parquet-optimized-v4", "-parquet-optimized-metadata-v5"],
                ["-parquet-optimized-v5", "-parquet-optimized-metadata-v6"],
                ["-parquet-optimized-v6", "-parquet-optimized-metadata-v7"],
                ["-parquet-optimized-v7", "-parquet-optimized-metadata-v8"],
                ["-parquet-optimized-v8", "-parquet-optimized-metadata-v9"],
                ["-parquet-optimized-v9", "-parquet-optimized-metadata-v11"],
                ["-parquet-optimized-v10", "-parquet-optimized-metadata-v12"],
                ["-parquet-optimized-v11", "-parquet-optimized-metadata-v13"],
                ["-parquet-optimized-v12", "-parquet-optimized-metadata-v14"],
                ["-parquet-optimized-v13", "-parquet-optimized-metadata-v15"],
                ["-parquet-optimized-v14", "-parquet-optimized-metadata-v16"],
                ["-parquet-optimized-v15", "-parquet-optimized-metadata-v17"],
            ],
        ),
    ];

    // Collected, not asserted one by one, so one run names every key that is wrong.
    let mut wrong = Vec::new();
    for (route, uri, [body, header], old_keys) in &routes {
        for (revision, [old_body, old_header], old_symbols, old_model) in [
            (6, old_keys[0], "-symbolic-v5", "-datamodel-v10"),
            (7, old_keys[1], "-symbolic-v6", "-datamodel-v11"),
            (8, old_keys[2], "-symbolic-v7", "-datamodel-v12"),
            (9, old_keys[3], "-symbolic-v8", "-datamodel-v13"),
            (10, old_keys[4], "-symbolic-v9", "-datamodel-v17"),
            (11, old_keys[5], "-symbolic-v10", "-datamodel-v18"),
            (12, old_keys[6], "-symbolic-v11", "-datamodel-v20"),
            (13, old_keys[7], "-symbolic-v12", "-datamodel-v21"),
            (14, old_keys[8], "-symbolic-v13", "-datamodel-v22"),
            (15, old_keys[9], "-symbolic-v14", "-datamodel-v23"),
            (16, old_keys[10], "-symbolic-v15", "-datamodel-v24"),
            (17, old_keys[11], "-symbolic-v16", "-datamodel-v25"),
            (18, old_keys[12], "-symbolic-v17", "-datamodel-v26"),
        ] {
            let [old_body, old_header, old_symbols, old_model] =
                [old_body, old_header, old_symbols, old_model].map(|old| format!("{key}{old}"));
            for (case, body, header, symbols, model, replays) in [
                ("control", body, header, &symbols, &data_model, true),
                ("old body", &old_body, header, &symbols, &data_model, false),
                ("old header", body, &old_header, &symbols, &data_model, false),
                ("old symbols", body, header, &old_symbols, &data_model, false),
                ("old data model", body, header, &symbols, &old_model, false),
            ] {
                let name = format!("14048-{route}-{revision}-{}", case.replace(' ', "-"));
                let state = test_state(&name).await;
                for (entry, value) in [
                    (body, PLANTED_BODY),
                    (header, br#"{"stats":{"from_cache":false}}"#.as_slice()),
                    (symbols, b"{}".as_slice()),
                    (model, b"DATA-MODEL".as_slice()),
                ] {
                    state.cache.set_bytes(entry, value).await.unwrap();
                }
                let (planted, from_cache) = post_parquet(&state, uri).await;
                if planted != replays || from_cache != replays {
                    wrong.push(format!(
                        "{route}, revision {revision}, {case}: planted body {planted}, from_cache {from_cache}"
                    ));
                }
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "wrong cache answers:\n{}",
        wrong.join("\n")
    );
}
