/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

use super::decode_property_tables;
use serde_json::{json, Value};

fn decode(schema: Value, properties: Value, count: usize, views: &[&[u8]]) -> super::MetadataResult {
    decode_property_tables(&json!({"schema":{"classes":{"c":{"properties":schema}}},"propertyTables":[{"class":"c","count":count,"properties":properties}]}).to_string(), views).unwrap()
}
#[test]
fn issue_13091_utf8_surface_rows_preserve_real_basemap_identity() {
    // Independently extracted from basemap.de content/11_244_965.glb: repeated gml_id is building identity, not row identity.
    let ids = b"DENW37AL1000eTuCDENW37AL1000eTuC";
    let offsets: Vec<u8> = [0u32,16,32].into_iter().flat_map(u32::to_le_bytes).collect();
    let result = decode(json!({"gml_id":{"type":"STRING"}}), json!({"gml_id":{"values":0,"stringOffsets":1}}), 2, &[ids, &offsets]);
    assert!(result.complete);
    assert_eq!(result.tables[0].rows[0]["gml_id"], "DENW37AL1000eTuC");
    assert_eq!(result.tables[0].rows[0], result.tables[0].rows[1]);
}
#[test]
fn issue_13091_numeric_vectors_arrays_and_offset_widths() {
    let bytes: Vec<u8> = [1u16,2,3,4,5,6].into_iter().flat_map(u16::to_le_bytes).collect();
    let result = decode(json!({"v":{"type":"VEC3","componentType":"UINT16"}}), json!({"v":{"values":0}}), 2, &[&bytes]);
    assert!(result.complete); assert_eq!(result.tables[0].rows[1]["v"], json!([4,5,6]));
    for component in ["UINT8","UINT16","UINT32","UINT64"] {
        let offsets: Vec<u8> = [0u64,1,3].into_iter().flat_map(|v| v.to_le_bytes()[..super::scalar::width(component).unwrap()].to_vec()).collect();
        let r = decode(json!({"v":{"type":"SCALAR","componentType":"UINT16","array":true}}), json!({"v":{"values":0,"arrayOffsets":1,"arrayOffsetType":component}}), 2, &[&bytes, &offsets]);
        assert!(r.complete); assert_eq!(r.tables[0].rows[1]["v"], json!([2,3]));
    }
}
#[test]
fn issue_13091_string_arrays_and_boolean_bits() {
    let result = decode(json!({"s":{"type":"STRING","array":true,"count":2},"b":{"type":"BOOLEAN"}}), json!({"s":{"values":0,"stringOffsets":1,"stringOffsetType":"UINT8"},"b":{"values":2}}), 2, &["Aé海Z".as_bytes(), &[0,1,3,6,7], &[2]]);
    assert!(result.complete); assert_eq!(result.tables[0].rows[0]["s"], json!(["A","é"]));
    assert_eq!(result.tables[0].rows[1]["s"], json!(["海","Z"]));
    assert_eq!(result.tables[0].rows[0]["b"], false); assert_eq!(result.tables[0].rows[1]["b"], true);
}
#[test]
fn issue_13091_no_data_precedes_normalization_and_defaults_are_final() {
    let result = decode(json!({"v":{"type":"SCALAR","componentType":"UINT8","normalized":true,"noData":255,"default":9,"scale":2,"offset":3},"absent":{"type":"STRING","default":"unknown"}}), json!({"v":{"values":0}}), 2, &[&[0,255]]);
    assert!(result.complete); assert_eq!(result.tables[0].rows[0]["v"], 3.0);
    assert_eq!(result.tables[0].rows[1]["v"], 9); assert_eq!(result.tables[0].rows[1]["absent"], "unknown");
    let null = decode(json!({"v":{"type":"SCALAR","componentType":"UINT8","noData":255}}), json!({"v":{"values":0}}), 1, &[&[255]]);
    assert_eq!(null.tables[0].rows[0]["v"], Value::Null);
}
#[test]
fn issue_13091_hostile_offsets_utf8_and_unsafe_integer_report_incomplete() {
    for offsets in [&[0,9][..], &[1,0][..]] {
        let r = decode(json!({"s":{"type":"STRING"}}), json!({"s":{"values":0,"stringOffsets":1,"stringOffsetType":"UINT8"}}), 1, &[b"x", offsets]);
        assert!(!r.complete); assert!(!r.issues.is_empty());
    }
    let r = decode(json!({"s":{"type":"STRING"}}), json!({"s":{"values":0,"stringOffsets":1,"stringOffsetType":"UINT8"}}), 1, &[&[0xff], &[0,1]]);
    assert!(!r.complete); assert!(r.issues[0].contains("UTF-8"));
    let r = decode(json!({"n":{"type":"SCALAR","componentType":"UINT64"}}), json!({"n":{"values":0}}), 1, &[&u64::MAX.to_le_bytes()]);
    assert!(!r.complete); assert!(r.issues[0].contains("exact JavaScript"));
}
#[test]
fn issue_13091_counts_are_rejected_before_allocation() {
    let extension = json!({"schema":{"classes":{"c":{"properties":{}}}},"propertyTables":[{"class":"c","count":u64::MAX}]}).to_string();
    assert!(decode_property_tables(&extension, &[]).is_err());
    let r = decode(json!({"v":{"type":"SCALAR","componentType":"UINT8","array":true,"count":u64::MAX}}), json!({"v":{"values":0}}), 2, &[&[0]]);
    assert!(!r.complete);
}
#[test]
fn issue_13091_unsupported_encodings_and_external_schema_stay_explicit() {
    let r = decode(json!({"e":{"type":"ENUM","enumType":"class"},"required":{"type":"STRING","required":true}}), json!({"e":{"values":0}}), 1, &[&[0]]);
    assert!(!r.complete); assert_eq!(r.issues.len(),2);
    let r = decode_property_tables(r#"{"schemaUri":"schema.json","propertyTextures":[]}"#, &[]).unwrap();
    assert!(!r.complete); assert_eq!(r.issues.len(),2);
}

#[test]
fn issue_13091_defaults_have_an_aggregate_expansion_budget() {
    let r = decode(json!({"first":{"type":"STRING","default":"x".repeat(1800)},"second":{"type":"STRING","default":"y".repeat(1800)}}),json!({}), 10_000, &[]);
    assert!(!r.complete);
    assert!(r.issues.iter().any(|i| i.contains("expansion budget")));
}

#[test]
fn issue_13091_uint64_no_data_sentinel_is_compared_before_host_precision_checks() {
    let r = decode(json!({"n":{"type":"SCALAR","componentType":"UINT64","noData":u64::MAX,"default":7}}), json!({"n":{"values":0}}), 1, &[&u64::MAX.to_le_bytes()]);
    assert!(r.complete); assert_eq!(r.tables[0].rows[0]["n"], 7);
}

/// #14197: a sentinel matches by value in the stored type, not by JSON spelling.
#[test]
fn no_data_matches_numeric_value_in_the_stored_component_type() {
    let one = |component: &str, sentinel: Value, bytes: &[u8]| {
        let r = decode(json!({"v":{"type":"SCALAR","componentType":component,"noData":sentinel,"default":7}}), json!({"v":{"values":0}}), 1, &[bytes]);
        r.tables[0].rows[0]["v"].clone()
    };
    assert_eq!(one("FLOAT32", json!(-9999), &(-9999.0f32).to_le_bytes()), json!(7));
    assert_eq!(one("FLOAT32", json!(0.1), &0.1f32.to_le_bytes()), json!(7));
    assert_eq!(one("FLOAT64", json!(-9999), &(-9999.0f64).to_le_bytes()), json!(7));
    assert_eq!(one("UINT8", json!(255.0), &[255]), json!(7));
    assert_eq!(one("FLOAT32", json!(-9999), &(-9998.0f32).to_le_bytes()), json!(-9998.0));
    let beyond: Value = serde_json::from_str("-9223372036854775809").unwrap();
    let min = decode(json!({"v":{"type":"SCALAR","componentType":"INT64","noData":beyond,"default":7}}), json!({"v":{"values":0}}), 1, &[&i64::MIN.to_le_bytes()]);
    assert!(!min.complete, "an unrepresentable sentinel must not stand in for INT64 minimum");
    // Neighbouring 64-bit integers share one f64 and must stay distinct.
    assert_eq!(one("INT64", json!(9_007_199_254_740_992i64), &9_007_199_254_740_991i64.to_le_bytes()), json!(9_007_199_254_740_991i64));
    let vec2: Vec<u8> = [-9999.0f32, -9999.0, -9999.0, 1.0].iter().flat_map(|v| v.to_le_bytes()).collect();
    let r = decode(json!({"v":{"type":"VEC2","componentType":"FLOAT32","noData":[-9999,-9999],"default":[0,0]}}), json!({"v":{"values":0}}), 2, &[&vec2]);
    assert_eq!(r.tables[0].rows[0]["v"], json!([0, 0]));
    assert_eq!(r.tables[0].rows[1]["v"], json!([-9999.0, 1.0]));
}

/// #14197: 64 properties may share one text view; every copy has to be paid for.
#[test]
fn shared_string_views_are_charged_for_every_copy() {
    let text = vec![b'x'; 12 * 1024 * 1024];
    let offsets: Vec<u8> = [0u32, text.len() as u32].into_iter().flat_map(u32::to_le_bytes).collect();
    let schema: Value = (0..4).map(|i| (format!("s{i}"), json!({"type":"STRING"}))).collect::<serde_json::Map<_, _>>().into();
    let storage: Value = (0..4).map(|i| (format!("s{i}"), json!({"values":0,"stringOffsets":1}))).collect::<serde_json::Map<_, _>>().into();
    let r = decode(schema, storage, 1, &[&text, &offsets]);
    assert!(!r.complete);
    assert_eq!(r.tables[0].rows[0].len(), 2, "32 MiB hold two 12 MiB copies");
    assert!(r.issues.iter().all(|i| i.contains("string expansion budget")));
}

/// #14197: the order of properties decided between a partial result and an error.
#[test]
fn a_refused_property_leaves_the_budget_to_the_next_one() {
    let big = |c: &str| json!({"type":"STRING","default":c.repeat(1800)});
    let r = decode(json!({"a":big("x"),"b":big("y"),"c":{"type":"STRING","default":"z"}}), json!({}), 10_000, &[]);
    assert_eq!(r.issues.len(), 1);
    assert_eq!(r.tables[0].rows[9_999]["c"], "z");
    assert!(!r.tables[0].rows[0].contains_key("b"));
}

/// #14197: 3D Tiles nests offset and scale of a fixed-length array like its values.
#[test]
fn fixed_array_offset_and_scale_apply_per_element() {
    let floats = |v: &[f32]| v.iter().flat_map(|v| v.to_le_bytes()).collect::<Vec<u8>>();
    let schema = |kind: &str, offset: Value, scale: Value| json!({"v":{"type":kind,"componentType":"FLOAT32","array":true,"count":2,"offset":offset,"scale":scale}});
    let values = json!({"v":{"values":0}});
    let r = decode(schema("SCALAR", json!([1, 2]), json!([2, 3])), values.clone(), 1, &[&floats(&[10.0, 20.0])]);
    assert_eq!(r.tables[0].rows[0]["v"], json!([21.0, 62.0]), "{:?}", r.issues);
    let vectors = floats(&[1.0, 2.0, 3.0, 4.0]);
    let r = decode(schema("VEC2", json!([[0, 1], [2, 3]]), json!([[1, 1], [10, 100]])), values.clone(), 1, &[&vectors]);
    assert_eq!(r.tables[0].rows[0]["v"], json!([[1.0, 3.0], [32.0, 403.0]]), "{:?}", r.issues);
    let stored = json!({"v":{"values":0,"offset":[[0, 0], [5, 5]]}});
    let r = decode(schema("VEC2", json!([[9, 9], [9, 9]]), json!([[1, 1], [1, 1]])), stored, 1, &[&vectors]);
    assert_eq!(r.tables[0].rows[0]["v"], json!([[1.0, 2.0], [8.0, 9.0]]), "{:?}", r.issues);
    let flat = decode(schema("VEC2", json!([1, 2]), json!([[1, 1], [1, 1]])), values, 1, &[&vectors]);
    assert!(!flat.complete, "a flat offset does not say which element it belongs to");
}

/// #14197: a property that was refused still used up the budget for its name.
#[test]
fn a_refused_property_gives_its_expansion_budget_back() {
    let rows = 100_000;
    let long = "a".repeat(256);
    let schema = json!({ long.clone(): {"type":"STRING","default":"x".repeat(100)}, "b": {"type":"STRING","default":"y".repeat(100)} });
    let r = decode(schema, json!({}), rows, &[]);
    assert_eq!(r.issues.len(), 1, "{:?}", r.issues);
    assert!(r.issues[0].contains(&long));
    assert_eq!(r.tables[0].rows[rows - 1]["b"], "y".repeat(100));
}

/// #14197: a refused MAT4 cannot consume 800,000 scalar slots in later tables.
#[test]
fn refused_matrix_releases_values_but_not_table_slots() {
    let mut source = json!({
        "schema":{"classes":{
            "bad":{"properties":{"m":{"type":"MAT4","componentType":"UINT8"}}},
            "good":{"properties":{"v":{"type":"SCALAR","componentType":"UINT8","array":true,"count":18}}}
        }},
        "propertyTables":[
            {"class":"bad","count":50000,"properties":{"m":{"values":0}}},
            {"class":"good","count":50000,"properties":{"v":{"values":1}}}
        ]
    });
    // 100,000 table slots plus 900,000 scalar values exactly fill the budget.
    let bytes = vec![42u8; 900_000];
    let r = decode_property_tables(&source.to_string(), &[&[], &bytes]).unwrap();
    assert_eq!(r.issues.len(), 1);
    assert_eq!(r.tables[1].rows[49_999]["v"][17], 42);
    drop(r);
    // Refunding the first table's 50,000 slots would let this reach the
    // empty values view instead of reporting the exhausted scalar budget.
    source["schema"]["classes"]["good"]["properties"]["v"]["count"] = json!(19);
    let over = decode_property_tables(&source.to_string(), &[&[], &[]]).unwrap();
    assert!(over.issues.iter().any(|issue| issue.contains("property v: metadata value budget exceeded")));
}
