// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The occurrences of `catalog-products.ifcx`, the example file of ifcx-param, evaluated with the
//! definitions and data packages it embeds.

#![cfg(feature = "ifcx-param-slice")]

#[path = "../src/ifcx_param_file.rs"]
mod ifcx_param_file;
#[path = "../src/ifcx_param_slice.rs"]
mod ifcx_param_slice;

use ifcx_param::definition::{Bake, Evaluation, FileLimits};
use ifcx_param_file::{CountingAllocator, IfcxParamFile};
use serde_json::{json, Value};

#[global_allocator]
static ALLOCATOR: CountingAllocator = CountingAllocator;

const FILE: &str = include_str!("../../../tests/vectors/ifcx-param/catalog-products.ifcx");
const BASIN: &str = "039e09fd-5c07-5fb4-887b-a3f57836d52d";
const BASIN_TYPE: &str = "f0a59a2d-77de-54d5-8145-ee357aaf21d8";
const ELBOW: &str = "49944fa3-d8dd-5288-9999-470987ca4985";
const WIDTH: &str = "ifcxparam::value::org.example::sanitary.wall-basin::width";
const PLENTY: usize = 1 << 30;

type Outcome = Result<(Evaluation, Bake), Value>;

struct Sample {
    data: Vec<Value>,
    limits: FileLimits,
    call_bytes: usize,
}

impl Sample {
    fn new() -> Self {
        let file: Value = serde_json::from_str(FILE).unwrap();
        Self {
            data: file["data"].as_array().unwrap().clone(),
            limits: FileLimits::default(),
            call_bytes: PLENTY,
        }
    }

    fn node(&mut self, path: &str) -> &mut Value {
        self.data.iter_mut().find(|n| n["path"] == path).unwrap()
    }

    fn open(&self) -> IfcxParamFile {
        let texts = self.data.iter().filter_map(|n| {
            let text = n["attributes"]["ifcxparam::definition"].as_str()?;
            Some(text.to_string())
        });
        IfcxParamFile::with_limits(texts.collect(), vec![], self.limits, self.call_bytes)
    }

    /// As the reader sends it: the nodes of the occurrence, without its record and its geometry.
    fn evaluate(&mut self, file: &mut IfcxParamFile, path: &str) -> Outcome {
        let occurrence = self.node(path).clone();
        let mut ty = occurrence["inherits"].as_object().unwrap().values();
        let ty = ty.next_back().unwrap().as_str().unwrap().to_string();
        let ty_node = self.node(&ty).clone();
        let digest = ty_node["attributes"]["ifcxparam::ref"]["digest"].clone();
        let mut own = occurrence["attributes"].clone();
        own.as_object_mut()
            .unwrap()
            .retain(|key, _| key != "ifcxparam::derived" && !key.starts_with("usd::"));
        let nodes = json!({
            path: { "attributes": own, "inherits": occurrence["inherits"] },
            ty: { "attributes": ty_node["attributes"], "inherits": {} },
        });
        let profile = ["Body".to_string(), "Clearance".to_string()];
        file.evaluate_node(digest.as_str().unwrap(), path, &nodes.to_string(), &profile)
            .map_err(|diagnostic| serde_json::to_value(diagnostic).unwrap())
    }

    fn stamp(&mut self, path: &str) -> Value {
        self.node(path)["attributes"]["ifcxparam::derived"].clone()
    }
}

/// The occurrences evaluate to the source hash of their stamps, the elbow through a lookup package
/// and the basins through a catalog package, and the envelopes to their stored digests.
#[test]
fn the_occurrences_of_the_example_match_their_stamps() {
    let mut sample = Sample::new();
    let mut file = sample.open();
    let mut paths: Vec<String> = (sample.data.iter())
        .filter(|n| n["attributes"]["ifcxparam::derived"].is_object())
        .map(|n| n["path"].as_str().unwrap().to_string())
        .collect();
    paths.sort();
    assert_eq!(paths.len(), 4);
    for path in paths {
        let (evaluation, bake) = sample.evaluate(&mut file, &path).unwrap();
        let stamp = sample.stamp(&path);
        assert_eq!(evaluation.source_hash(), stamp["sourceHash"], "{path}");
        assert_eq!(
            ifcx_param_slice::profile_digest(&evaluation).unwrap(),
            stamp["bakeProfileDigest"],
            "{path}"
        );
        let stored = stamp["outputDigest"].as_object().unwrap();
        assert!(bake.children().keys().eq(stored.keys()), "{path}");
        for (name, child) in bake.children() {
            if name != "Body" {
                assert_eq!(child.output_digest, stored[name], "{path} {name}");
            }
        }
    }
}

/// A value no row of the catalog has is an error of the occurrence that names the node, and the
/// occurrences after it still evaluate.
#[test]
fn a_value_without_a_row_names_the_type_node() {
    let mut sample = Sample::new();
    let mut file = sample.open();
    sample.node(BASIN_TYPE)["attributes"][WIDTH] = json!(0.61);
    let error = sample.evaluate(&mut file, BASIN).unwrap_err();
    assert_eq!(error["status"], "evaluation-error", "{error}");
    let code = error["code"].as_str().unwrap();
    assert!(["rowMismatch", "rowNoMatch"].contains(&code), "{error}");
    let message = error["message"].as_str().unwrap();
    assert!(message.contains(BASIN_TYPE), "{error}");
    assert!(sample.evaluate(&mut file, ELBOW).is_ok());
}

/// The kind of a stored value is checked before anything is evaluated.
#[test]
fn a_stored_value_of_another_kind_is_an_error() {
    let mut sample = Sample::new();
    let mut file = sample.open();
    sample.node(BASIN_TYPE)["attributes"][WIDTH] = json!("0.6");
    let error = sample.evaluate(&mut file, BASIN).unwrap_err();
    assert_eq!(error["code"], "valueType", "{error}");
}

/// Without the package its type node pins an occurrence does not evaluate. Only the bytes of a
/// document name it, so an altered one is a document nobody asks for.
#[test]
fn a_catalog_that_is_not_in_the_file_is_unresolved() {
    let mut sample = Sample::new();
    for node in &mut sample.data {
        let text = &mut node["attributes"]["ifcxparam::definition"];
        if text.as_str().is_some_and(|t| t.contains("articleNumber")) {
            *text = json!(format!("{} ", text.as_str().unwrap()));
        }
    }
    let error = sample.evaluate(&mut sample.open(), BASIN).unwrap_err();
    assert_eq!(error["status"], "load-error", "{error}");
    assert_eq!(error["code"], "unresolved", "{error}");
}

/// The per-file limits count over the occurrences: the one that exceeds a limit and those after it
/// are pending.
#[test]
fn a_per_file_limit_leaves_the_rest_pending() {
    let mut sample = Sample::new();
    sample.limits.instances = 1;
    let mut file = sample.open();
    assert!(sample.evaluate(&mut file, BASIN).is_ok());
    for path in [ELBOW, BASIN] {
        let error = sample.evaluate(&mut file, path).unwrap_err();
        assert_eq!(error["status"], "pending", "{error}");
        let message = error["message"].as_str().unwrap();
        assert!(message.contains("instances evaluated"), "{error}");
    }
    // Once stopped, neither a missing definition nor malformed nodes should replace the stop reason.
    let digest = sample.stamp(BASIN)["dependencies"]["definition"].clone();
    for key in ["missing", digest.as_str().unwrap()] {
        let Err(error) = file.evaluate_node(key, BASIN, "invalid", &[]) else {
            panic!("a stopped file evaluated another occurrence");
        };
        let error = serde_json::to_value(error).unwrap();
        assert_eq!(error["status"], "pending", "{error}");
        assert!(error["message"].as_str().unwrap().contains("instances evaluated"));
    }
}

/// An evaluation past its memory is pending, and the next one has the same room again.
#[test]
fn an_evaluation_past_its_memory_is_pending() {
    // LIVE counts the whole process. A parallel test dropping its sample can hide
    // this call's allocations, so measure the 1 KiB budget in a fresh process.
    const CHILD: &str = "IFC_LITE_IFCX_MEMORY_TEST_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "an_evaluation_past_its_memory_is_pending"])
            .env(CHILD, "1")
            .output()
            .expect("run the memory test in isolation");
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed; 0 failed"),
            "expected exactly one passing memory test\n{stdout}\n{}",
            String::from_utf8_lossy(&output.stderr),
        );
        return;
    }

    let mut sample = Sample::new();
    sample.call_bytes = 1 << 10;
    let mut file = sample.open();
    for _ in 0..2 {
        let error = sample.evaluate(&mut file, BASIN).unwrap_err();
        assert_eq!(error["status"], "pending", "{error}");
    }
}

/// Oversized `nodes_json` is rejected before parsing, and parsed nodes count against the call
/// memory baseline kept through evaluation.
#[test]
fn oversized_or_heavy_nodes_are_pending() {
    const CHILD: &str = "IFC_LITE_IFCX_NODES_MEMORY_TEST_CHILD";
    if std::env::var_os(CHILD).is_none() {
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "oversized_or_heavy_nodes_are_pending"])
            .env(CHILD, "1")
            .output()
            .expect("run the nodes memory test in isolation");
        let stdout = String::from_utf8_lossy(&output.stdout);
        assert!(
            output.status.success() && stdout.contains("1 passed; 0 failed"),
            "expected exactly one passing nodes memory test\n{stdout}\n{}",
            String::from_utf8_lossy(&output.stderr),
        );
        return;
    }

    let mut sample = Sample::new();
    // Enough for definition loading and a normal basin evaluation, small enough to exercise
    // both the pre-parse cap and post-parse accounting deterministically.
    sample.call_bytes = 8 << 20;
    let mut file = sample.open();
    assert!(sample.evaluate(&mut file, BASIN).is_ok());

    // Pre-parse rejection: invalid JSON past the limit returns `pending`, not `evaluation-error`.
    let digest = sample.node(BASIN_TYPE)["attributes"]["ifcxparam::ref"]["digest"]
        .as_str()
        .unwrap()
        .to_string();
    let oversized = "x".repeat((8 << 20) + 1);
    let error = serde_json::to_value(
        file.evaluate_node(&digest, BASIN, &oversized, &[])
            .unwrap_err(),
    )
    .unwrap();
    assert_eq!(error["status"], "pending", "{error}");

    // Parsed nodes stay live against the baseline taken before `nodes(nodes_json)`: a valid
    // payload below the pre-parse byte cap whose parsed representation consumes the call budget
    // returns `pending` instead of resetting the baseline before `evaluate`.
    let entries: Vec<Value> = (0..300_000).map(|i| json!(i)).collect();
    sample.node(BASIN)["attributes"]["acme::pad"] = Value::Array(entries);
    let error = sample.evaluate(&mut file, BASIN).unwrap_err();
    assert_eq!(error["status"], "pending", "{error}");
}

/// The nodes come from a worker message, so another shape is an error and not a panic.
#[test]
fn nodes_of_another_shape_are_an_error() {
    let mut sample = Sample::new();
    let mut file = sample.open();
    let digest = sample.node(BASIN_TYPE)["attributes"]["ifcxparam::ref"]["digest"].clone();
    let digest = digest.as_str().unwrap();
    let mut error = |digest: &str, nodes: &str| {
        let result = file.evaluate_node(digest, "a", nodes, &[]);
        serde_json::to_value(result.err().unwrap()).unwrap()
    };
    for nodes in [
        "",
        "[]",
        r#"{"a": 1}"#,
        r#"{"a": {"attributes": {}, "inherits": {"x": 1}}}"#,
    ] {
        assert_eq!(
            error(digest, nodes)["status"],
            "evaluation-error",
            "{nodes}"
        );
    }
    let alone = r#"{"a": {"attributes": {"ifcxparam::row": "B600"}, "inherits": {"xType": "b"}}}"#;
    assert_eq!(error(digest, alone)["code"], "inheritsMissing");
    assert_eq!(error("sha256-0", "{}")["code"], "unresolved");
}
