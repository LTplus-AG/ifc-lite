// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use ifc_lite_diff::sidecar_document::{create_sidecar_document, parse_ordered_json, SidecarKind};
use ifc_lite_diff::DocumentValue;

#[test]
fn issue_8088_dedup_preserves_claim_boundaries_and_exposes_conflicts() {
    let vectors = parse_ordered_json(include_str!("sidecar_dedup_vectors.json")).unwrap();
    for vector in vectors.as_array().unwrap() {
        let kind = if vector["kind"].as_str() == Some("identity") { SidecarKind::Identity } else { SidecarKind::Lineage };
        let result = create_sidecar_document(&vector["init"], kind, |_| false);
        if let Some(error) = vector["error"].as_str() {
            assert!(result.unwrap_err().to_string().contains(error), "{:?}", vector["name"]);
        } else {
            let expected = vector["order"].as_array().unwrap().iter().map(|index| {
                vector["init"]["entries"][index.as_f64().unwrap() as usize].clone()
            }).collect();
            assert_eq!(result.unwrap()["entries"], DocumentValue::Array(expected), "{:?}", vector["name"]);
        }
    }
}

// Expected orders and messages were produced by the independent TS oracle
// (packages/diff/test/oracle, createIdentityMapSidecar / createLineageSidecar).
// #14306, #8088. The identity tie and the deleted list mix U+E000 with U+10000 (D800 DC00): UTF-16 code-unit
// order puts U+10000 first, Rust scalar order puts U+E000 first.
#[test]
fn sidecar_create_orders_ties_and_deleted_rows_by_utf16_and_reports_conflicts() {
    let create = |kind, text: &str| create_sidecar_document(&parse_ordered_json(text).unwrap(), kind, |_| false);
    let header = r#""base":{"hash":"old"},"head":{"hash":"new"}"#;
    // Same base: the tie breaks on `here` code units, so U+10000 precedes U+E000.
    let identity = create(SidecarKind::Identity, &format!(r#"{{{header},"entries":[
        {{"base":"a","here":"\ue000","reason":"1"}},{{"base":"\ud800\udc00","here":"y","reason":"2"}},
        {{"base":"a","here":"\ud800\udc00","reason":"3"}},{{"base":"\ue000","here":"k","reason":"4"}}]}}"#)).unwrap();
    let reasons: Vec<_> = identity["entries"].as_array().unwrap().iter().map(|e| e["reason"].as_str().unwrap()).collect();
    assert_eq!(reasons, ["3", "1", "2", "4"]);
    // Deleted rows are deduplicated first-wins and sorted by code unit.
    let lineage = create(SidecarKind::Lineage, &format!(r#"{{{header},"entries":[
        {{"base":["\ue000"],"head":["w"],"relation":"identity","reason":"r2"}},
        {{"base":["\ud800\udc00"],"head":["x"],"relation":"replaced","reason":"r1"}},
        {{"base":["b","a"],"head":["m"],"relation":"merge","reason":"r3"}}],
        "deleted":["z","\ue000\u0000","q","z","\ud800\udc00\u0000"]}}"#)).unwrap();
    assert_eq!(lineage["deleted"], parse_ordered_json(r#"["q","z","\ud800\udc00\u0000","\ue000\u0000"]"#).unwrap());
    let reasons: Vec<_> = lineage["entries"].as_array().unwrap().iter().map(|e| e["reason"].as_str().unwrap()).collect();
    assert_eq!(reasons, ["r3", "r1", "r2"]);
    // A deleted key that is also lineage evidence, and every here claimed twice.
    let error = create(SidecarKind::Lineage, &format!(r#"{{{header},"entries":[
        {{"base":["\ud800\udc00"],"head":["x"],"relation":"replaced","reason":"r1"}}],"deleted":["\ud800\udc00"]}}"#)).unwrap_err();
    assert_eq!(error.to_string(), "Invalid lineage sidecar: deleted key \"\u{10000}\" also appears in a lineage entry");
    let error = create(SidecarKind::Identity, &format!(r#"{{{header},"entries":[
        {{"base":"a","here":"y","reason":""}},{{"base":"b","here":"y","reason":""}},
        {{"base":"c","here":"x","reason":""}},{{"base":"d","here":"x","reason":""}}]}}"#)).unwrap_err();
    assert_eq!(error.to_string(), "Invalid identity-map sidecar: entries claim two different base identities for here \"x\"; \
        entries claim two different base identities for here \"y\"");
}
