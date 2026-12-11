// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// These tests pin the native Serde schema. The WASM contract suite checks the
// corresponding production JS objects at the exported diagnostics boundaries.
use super::*;
use std::collections::BTreeSet;

fn keys_of(value: &serde_json::Value) -> BTreeSet<String> {
    value
        .as_object()
        .expect("expected JSON object")
        .keys()
        .cloned()
        .collect()
}

#[test]
fn geometry_diagnostics_serde_keys_match_wire_schema() {
    let default_json = serde_json::to_value(GeometryDiagnostics::default()).unwrap();
    let expected_default: BTreeSet<String> = [
        "schemaVersion",
        "totalCsgFailures",
        "productsWithFailures",
        "hostsWithOpenings",
        "classification",
        "failuresByReason",
        "silentNoOps",
        "rectFast",
        "worstHosts",
        "oversizedRefDrops",
        "totalUnsupportedItems",
        "unsupportedItemsByType",
        "totalBudgetRefusals",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    assert_eq!(keys_of(&default_json), expected_default);

    let mut populated = GeometryDiagnostics::default();
    populated.worst_hosts.push(WorstHost {
        product_id: 1,
        ifc_type: "IfcWall".into(),
        openings: 2,
        csg_failures: 1,
        first_failure_label: None,
        bbox: None,
        triangle_count: None,
    });
    populated.worst_hosts.push(WorstHost {
        product_id: 2,
        ifc_type: "IfcSlab".into(),
        openings: 1,
        csg_failures: 1,
        first_failure_label: Some("err".into()),
        bbox: Some(HostBbox { min: [0.0; 3], max: [1.0; 3] }),
        triangle_count: Some(12),
    });
    populated.failures_by_reason.push(ReasonCount {
        reason: "non_manifold".into(),
        count: 3,
    });
    populated.unsupported_items_by_type.push(ReasonCount {
        reason: "IfcSectionedSolidHorizontal".into(),
        count: 2,
    });
    populated.budget_refusals.push(
        serde_json::from_value(serde_json::json!({
            "budget": "faces",
            "limit": 100,
            "reached": 101,
            "sourceId": 7,
            "productId": null,
            "productType": null,
            "GlobalId": null,
        }))
        .unwrap(),
    );
    let pop_json = serde_json::to_value(&populated).unwrap();
    assert!(pop_json.as_object().unwrap().contains_key("budgetRefusals"));
    assert_eq!(
        keys_of(&pop_json["failuresByReason"][0]),
        ["reason", "count"].into_iter().map(String::from).collect()
    );
    assert_eq!(
        keys_of(&pop_json["unsupportedItemsByType"][0]),
        ["reason", "count"].into_iter().map(String::from).collect()
    );
    assert_eq!(
        keys_of(&pop_json["worstHosts"][0]),
        ["productId", "ifcType", "openings", "csgFailures"].into_iter().map(String::from).collect()
    );
    assert_eq!(
        keys_of(&pop_json["worstHosts"][1]),
        ["productId", "ifcType", "openings", "csgFailures", "firstFailureLabel", "bbox", "triangleCount"]
            .into_iter().map(String::from).collect()
    );
    assert_eq!(
        keys_of(&pop_json["worstHosts"][1]["bbox"]),
        ["min", "max"].into_iter().map(String::from).collect()
    );
    assert_eq!(
        keys_of(&pop_json["budgetRefusals"][0]),
        ["budget", "limit", "reached", "sourceId", "productId", "productType", "GlobalId"]
            .into_iter().map(String::from).collect()
    );
    assert_eq!(
        keys_of(&pop_json["rectFast"]),
        [
            "fired", "openingsCut", "deferHostNotBox", "deferNotThrough",
            "deferOffFace", "deferNearEdge", "deferNoOpenings", "deferTooManyOpenings",
        ]
        .into_iter().map(String::from).collect()
    );
    assert_eq!(
        keys_of(&pop_json["classification"]),
        ["rectangular", "diagonal", "nonRectangular", "total"].into_iter().map(String::from).collect()
    );
}

#[test]
fn pipeline_diagnostics_serde_keys_match_wire_schema() {
    let report = PipelineDiagnosticsReport::default();
    let json = serde_json::to_value(&report).unwrap();
    let expected: BTreeSet<String> = [
        "schemaVersion",
        "batches",
        "elementCount",
        "meshCount",
        "triangleCount",
        "backstopCount",
        "totalCsgFailures",
        "productsWithFailures",
        "hostsWithOpenings",
        "silentNoOps",
        "rectFast",
        "pointCacheHits",
        "pointCacheMisses",
        "facetedBrepMs",
        "phaseMs",
        "refusedInputElements",
        "refusedPrepassRecords",
        "omittedTypeRecords",
    ]
    .into_iter()
    .map(String::from)
    .collect();
    assert_eq!(keys_of(&json), expected);
    assert_eq!(
        keys_of(&json["phaseMs"]),
        ["entityScanMs", "lookupMs", "preprocessMs", "parseMs", "geometryMs", "totalMs"]
            .into_iter().map(String::from).collect()
    );
}
