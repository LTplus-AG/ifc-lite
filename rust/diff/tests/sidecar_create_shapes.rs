// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! #14048: the JSON-text creator projects malformed input exactly as the TS
//! creators and `diffCreateSidecarValue` do: `JSON.stringify` duplicate keys,
//! truthy `shares`, and `[...value]` for lineage lists and `deleted`.
use ifc_lite_diff::sidecar_document::{create_sidecar_document, SidecarDocumentError, SidecarKind};
use ifc_lite_diff::DocumentValue;
use serde_json::{json, Value};

fn create(kind: SidecarKind, init: Value) -> Result<DocumentValue, SidecarDocumentError> {
    let mut init = init;
    init["base"] = json!({"hash": "old"});
    init["head"] = json!({"hash": "new"});
    create_sidecar_document(&(&init).into(), kind, |_| false)
}
fn strings(value: &DocumentValue) -> Vec<&str> {
    value.as_array().into_iter().flatten().filter_map(DocumentValue::as_str).collect()
}
fn identity(base: &str, head: &str) -> Value {
    json!({"relation": "identity", "base": [base], "head": [head], "reason": "r"})
}

#[test]
fn issue_14048_empty_identity_keys_do_not_hide_malformed_claims() {
    let first = json!({"base": "", "here": "", "reason": "first"});
    let ok = create(SidecarKind::Identity, json!({"entries": [first, {"base": "", "here": "", "reason": "later"}]})).unwrap();
    assert_eq!(ok["entries"].as_array().map(Vec::len), Some(1));
    assert_eq!(ok["entries"][0]["reason"].as_str(), Some("first"));
    for malformed in [
        json!({"base": 123, "here": "", "reason": "bad base"}),
        json!({"base": "", "here": null, "reason": "bad target"}),
        json!({"base": "", "reason": "missing target"}),
        json!({"base": [""], "here": "", "reason": "list base"}),
    ] {
        let error = create(SidecarKind::Identity, json!({"entries": [first, malformed]})).unwrap_err();
        assert_eq!(error.to_string(), "Invalid identity-map sidecar: entries must be { base, here, reason } with string fields");
    }
}

#[test]
fn issue_14048_falsy_shares_are_dropped_before_validation() {
    for shares in [json!(null), json!(false), json!(0), json!(""), json!(-0.0)] {
        let mut entry = identity("a", "b");
        entry["shares"] = shares.clone();
        let created = create(SidecarKind::Lineage, json!({"entries": [entry]}))
            .unwrap_or_else(|error| panic!("shares {shares}: {error}"));
        assert_eq!(created["entries"][0].get("shares"), None, "shares {shares}");
    }
    // A truthy non-list still reaches validation.
    let mut entry = identity("a", "b");
    entry["shares"] = json!(true);
    assert!(create(SidecarKind::Lineage, json!({"entries": [entry]})).unwrap_err().to_string().contains("shares must be"));
}

#[test]
fn issue_14048_deleted_spreads_like_javascript() {
    let entries = json!([identity("a", "b")]);
    let created = create(SidecarKind::Lineage, json!({"entries": entries, "deleted": "zxz"})).unwrap();
    assert_eq!(strings(&created["deleted"]), ["x", "z"]);
    // `?? []`: absent and null are empty.
    for deleted in [None, Some(json!(null))] {
        let mut init = json!({"entries": entries});
        if let Some(deleted) = deleted { init["deleted"] = deleted; }
        assert_eq!(create(SidecarKind::Lineage, init).unwrap()["deleted"], DocumentValue::Array(vec![]));
    }
    // A string spreads into its keys, so overlap is still found.
    let error = create(SidecarKind::Lineage, json!({"entries": entries, "deleted": "a"})).unwrap_err();
    assert!(error.to_string().contains("deleted key \"a\" also appears in a lineage entry"), "{error}");
    // Spread throws on these in JS. They must not silently become [].
    for deleted in [json!({}), json!(42), json!(false), json!(true), json!({"0": "x", "length": 1})] {
        let error = create(SidecarKind::Lineage, json!({"entries": entries, "deleted": deleted})).unwrap_err();
        assert!(error.to_string().contains("deleted must be a list of non-empty strings"), "{deleted}: {error}");
    }
}

#[test]
fn issue_14048_lineage_lists_spread_string_code_points() {
    let pair = "\u{10000}";
    let created = create(SidecarKind::Lineage, json!({"entries": [
        {"relation": "split", "base": "w", "head": format!("p{pair}"), "reason": "r"},
    ]})).unwrap();
    assert_eq!(strings(&created["entries"][0]["base"]), ["w"]);
    assert_eq!(strings(&created["entries"][0]["head"]), ["p", pair]);
    // A lone surrogate is one item of its own.
    let lone = DocumentValue::String(ifc_lite_diff::JsString::from_units(vec![0x61, 0xd800, 0x62]));
    let mut entry: DocumentValue = (&json!({"relation": "split", "base": ["w"], "reason": "r"})).into();
    entry["head"] = lone;
    let mut init: DocumentValue = (&json!({"base": {"hash": "old"}, "head": {"hash": "new"}})).into();
    init["entries"] = DocumentValue::Array(vec![entry]);
    let created = create_sidecar_document(&init, SidecarKind::Lineage, |_| false).unwrap();
    let units: Vec<_> = created["entries"][0]["head"].as_array().unwrap().iter()
        .map(|item| item.as_string().unwrap().units().to_vec()).collect();
    assert_eq!(units, [vec![0x61], vec![0xd800], vec![0x62]]);
}

#[test]
fn issue_14048_lineage_rejects_malformed_claims_and_keeps_first_provenance() {
    // Both inputs are malformed. The pre-validation test in sidecar_document_tests
    // checks that the distinct keys survive deduplication.
    let base_list = json!({"relation": "identity", "base": [], "head": ["h"], "reason": "r"});
    let base_null = json!({"relation": "identity", "base": null, "head": ["h"], "reason": "r"});
    for entries in [json!([base_list, base_null]), json!([base_null, base_list])] {
        assert!(create(SidecarKind::Lineage, json!({"entries": entries})).is_err());
    }
    // An exact duplicate tuple is still first-wins.
    let mut later = identity("a", "b");
    later["reason"] = json!("later");
    let created = create(SidecarKind::Lineage, json!({"entries": [identity("a", "b"), later]})).unwrap();
    assert_eq!(created["entries"].as_array().map(Vec::len), Some(1));
    assert_eq!(created["entries"][0]["reason"].as_str(), Some("r"));
}
