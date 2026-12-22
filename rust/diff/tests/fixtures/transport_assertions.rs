// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use ifc_lite_diff::{columns::{decode_columns, FingerprintColumns, ABSENT_STRING},
    engine::{diff_models, diff_models_for_transport}, transport_options::options_from_json,
    transport_result::{result_metadata, result_to_document}, DocumentValue};
use serde_json::{json, Value};

fn columns(rows: &[Value]) -> FingerprintColumns {
    let mut c = FingerprintColumns { component_offsets: vec![0], ..Default::default() };
    for row in rows {
        for key in ["key", "ifcType", "dataHash", "geometryHash", "container"] {
            c.fields.push(if let Some(s) = row[key].as_str() {
                c.strings.push(s.into()); (c.strings.len()-1) as u32
            } else { ABSENT_STRING });
        }
        c.flags.push(u8::from(row.get("aabb").is_some()) | (u8::from(row.get("volume").is_some()) << 1)
            | (u8::from(row.get("components").is_some()) << 2));
        for side in ["min", "max"] { for axis in 0..3 { c.boxes.push(row["aabb"][side][axis].as_f64().unwrap_or(0.0)); } }
        c.volumes.push(row["volume"].as_f64().unwrap_or(0.0));
        if let Some(components) = row["components"].as_object() {
            for (key, value) in components {
                c.component_pairs.push(c.strings.len() as u32); c.strings.push(key.as_str().into());
                c.component_pairs.push(c.strings.len() as u32); c.strings.push(value.as_str().unwrap().into());
            }
        }
        c.component_offsets.push((c.component_pairs.len()/2) as u32);
    }
    c
}
fn restore(row: &mut Value, key: &str, source: &[Value]) {
    if let Some(index) = row.get(key).and_then(Value::as_u64) { row[key] = source[index as usize].clone(); }
}
fn restore_many(row: &mut Value, key: &str, source: &[Value]) {
    if let Some(indices) = row.get_mut(key).and_then(Value::as_array_mut) {
        for index in indices { *index = source[index.as_u64().unwrap() as usize].clone(); }
    }
}
/// #8042: exercise the production column decoder and transport against the
/// independent TS oracle, restoring row indices exactly as a JS facade must.
pub fn assert_transport(vector: &Value) {
    let base = vector["base"].as_array().unwrap();
    let head = vector["head"].as_array().unwrap();
    let b = decode_columns(columns(base)).unwrap();
    let h = decode_columns(columns(head)).unwrap();
    let options = options_from_json(&vector["options"]);
    let diff = diff_models(&b, &h, &options);
    let mut document = result_to_document(&diff);
    // The packed facade streams entries after `result_metadata`; every other
    // field, optional ones included, must be the full document's.
    let entries = std::mem::replace(&mut document["entries"], DocumentValue::Array(Vec::new()));
    assert_eq!(result_metadata(&diff), document, "result metadata case {}", vector["name"]);
    document["entries"] = entries;
    // The TS facade drops undefined options but forwards null ones unchanged;
    // the transport must read a null flag or number exactly like an absent one.
    let mut nullable = vector["options"].as_object().cloned().unwrap_or_default();
    for key in ["scope", "stripPlacementGeometry", "moveTolerance", "reshapeTolerance", "maxMoveDistance",
        "matchUnpairedByContent", "detectSplitMerge", "detectSuccessors", "splitVolumeTolerance", "splitPaddingMin",
        "splitPaddingRatio", "maxSplitPieces", "successorOverlap", "successorDistance", "classFamilies"] {
        nullable.entry(key).or_insert(Value::Null);
    }
    // #8042: omitting a destination-built index must preserve the entire DTO,
    // including retired content matches, aliases, optional fields and row ids.
    let transported = diff_models_for_transport(&b, &h, &options_from_json(&Value::Object(nullable)));
    assert!(transported.core.by_key.is_empty());
    assert_eq!(result_to_document(&transported), document, "index-free transport with null options, case {}", vector["name"]);
    // This committed corpus contains scalar strings; the UTF-16 corpus checks
    // lossless document results without projecting through serde_json::Value.
    let mut actual: Value = serde_json::from_str(&ifc_lite_diff::sidecar_document::serialize_sidecar(&document)).unwrap();
    for row in actual["entries"].as_array_mut().unwrap() {
        restore(row, "base", base); restore(row, "head", head);
    }
    actual["byKey"] = json!(actual["entries"].as_array().unwrap().iter().map(|r|json!([r["key"],r])).collect::<Vec<_>>());
    if let Some(matches) = actual.get_mut("contentMatches").and_then(Value::as_array_mut) {
        for row in matches { restore_many(row, "base", base); restore_many(row, "head", head); }
    }
    if let Some(claims) = actual.get_mut("splitMerges").and_then(Value::as_array_mut) {
        for row in claims {
            let (whole, pieces) = if row["kind"] == "split" { (base, head) } else { (head, base) };
            restore(row, "whole", whole); restore_many(row, "pieces", pieces); restore(row, "excluded", pieces);
        }
    }
    if let Some(claims) = actual.get_mut("successors").and_then(Value::as_array_mut) {
        for row in claims { restore(row, "base", base); restore(row, "head", head); }
    }
    // Both sides are V8 number text (`serialize_sidecar` and JSON.stringify), so
    // serde_json reads equal numbers identically: no clone or normalization.
    assert_eq!(actual, vector["expected"], "columnar transport case {}", vector["name"]);
}

/// #14306, #8042: check each resolved setting directly, even for an option whose
/// value never changes an output row in the corpus. The Rust decoder also
/// accepts null for the two collections the TS facade normally spreads.
#[test]
fn null_options_resolve_exactly_like_absent_options_8042() {
    use ifc_lite_diff::{model::DiffScope, JsString};
    use std::collections::HashMap;

    let absent = options_from_json(&json!({}));
    macro_rules! check {
        ($name:literal, $probe:expr, $($field:ident).+) => {
            check!($name, $probe, $($field).+ => $probe)
        };
        ($name:literal, $probe:expr, $($field:ident).+ => $expected:expr) => {{
            let specified = options_from_json(&json!({ $name: $probe }));
            let null = options_from_json(&json!({ $name: null }));
            assert_eq!(specified.$($field).+, $expected, "{} decoded incorrectly", $name);
            assert_eq!(null.$($field).+, absent.$($field).+, "{} null differs from absent", $name);
        }};
    }
    check!("scope", "data", key.scope => DiffScope::Data);
    check!("stripPlacementGeometry", true, key.strip_placement_geometry);
    check!("excludeTypes", ["IfcWall"], key.exclude_types => vec![JsString::from("IfcWall")]);
    check!("keyAliases", [["before", "after"]], key.key_aliases =>
        Some(HashMap::from([(JsString::from("before"), JsString::from("after"))])));
    check!("moveTolerance", 0.123, geometry.move_tolerance);
    check!("reshapeTolerance", 0.123, geometry.reshape_tolerance);
    check!("maxMoveDistance", 0.123, geometry.max_move_distance);
    check!("matchUnpairedByContent", true, match_unpaired_by_content);
    check!("detectSplitMerge", true, detect_split_merge);
    check!("detectSuccessors", true, detect_successors);
    check!("splitVolumeTolerance", 0.123, split.volume_tolerance);
    check!("splitPaddingMin", 0.123, split.padding_min);
    check!("splitPaddingRatio", 0.123, split.padding_ratio);
    check!("maxSplitPieces", 7.0, split.max_pieces);
    check!("successorOverlap", 0.123, successor.overlap);
    check!("successorDistance", 0.123, successor.distance);
    check!("classFamilies", [["IfcWall", "IfcSlab"]], class_families =>
        Some(vec![vec![JsString::from("IfcWall"), JsString::from("IfcSlab")]]));
    assert_eq!(absent.key.key_aliases, None);
    let empty = options_from_json(&json!({ "keyAliases": [] }));
    assert_eq!(empty.key.key_aliases, Some(HashMap::new()));
}
