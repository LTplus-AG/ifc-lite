// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::canonical::canonical_decimal_or_integer;
use crate::graph::{BoundedGraph, ConstructOptions, ReturnTriplesMode};

#[test]
fn canonicalizes_xsd_decimals_and_integers() {
    assert_eq!(canonical_decimal_or_integer("07.000", false).as_deref(), Some("7.0"));
    assert_eq!(canonical_decimal_or_integer("-0.00", false).as_deref(), Some("0.0"));
    assert_eq!(canonical_decimal_or_integer("+001.9580", false).as_deref(), Some("1.958"));
    assert_eq!(canonical_decimal_or_integer("0042", true).as_deref(), Some("42"));
    assert_eq!(canonical_decimal_or_integer("-0", true).as_deref(), Some("0"));
    assert_eq!(canonical_decimal_or_integer("1.5", true), None);
    assert_eq!(canonical_decimal_or_integer("abc", false), None);
    // Whitespace (ASCII or Unicode such as U+00A0 NBSP) is not in RDF lexical space.
    assert_eq!(canonical_decimal_or_integer("1\u{00A0}", true), None);
    assert_eq!(canonical_decimal_or_integer(" 1", true), None);
    assert_eq!(canonical_decimal_or_integer("1.5 ", false), None);
    assert_eq!(canonical_decimal_or_integer("\u{00A0}1.5", false), None);
}

#[test]
fn enforces_caps_and_poisons_graph_on_refusal() {
    let mut graph = BoundedGraph::new(3, 1024).unwrap();
    let loaded = graph
        .load(
            "<urn:a> <urn:p> \"007.00\"^^<http://www.w3.org/2001/XMLSchema#decimal> .\n<urn:b> <urn:p> _:x .\n",
            "turtle",
            Some("in1"),
            true,
        )
        .unwrap();
    assert_eq!(loaded.loaded, 2);
    assert_eq!(loaded.added, 2);
    assert_eq!(loaded.total, 2);

    // Duplicate at capacity does not overflow; exceeding capacity poisons the graph.
    graph.load("<urn:c> <urn:p> <urn:v> .", "ntriples", None, false).unwrap();
    graph.load("<urn:c> <urn:p> <urn:v> .", "ntriples", None, false).unwrap();
    let err = graph
        .load("<urn:d> <urn:p> <urn:v> .", "ntriples", None, false)
        .unwrap_err();
    assert!(err.contains("private graph triple limit"), "{err}");
    let poisoned = graph.len().unwrap_err();
    assert!(poisoned.contains("rejected job"), "{poisoned}");
}

#[test]
fn construct_accumulates_skolemizes_and_enforces_output_caps() {
    let mut graph = BoundedGraph::new(100, 64 * 1024).unwrap();
    graph
        .load("<urn:a> <urn:p> \"1.50\"^^<http://www.w3.org/2001/XMLSchema#decimal> .", "ntriples", None, true)
        .unwrap();

    let summary = graph
        .construct(
            "CONSTRUCT { _:node <urn:derived> ?v } WHERE { <urn:a> <urn:p> ?v }",
            ConstructOptions {
                triple_limit: 10,
                byte_limit: 4096,
                skolem_prefix: Some("op1"),
                canonicalize_numbers: true,
                accumulate: true,
                return_mode: ReturnTriplesMode::Added,
            },
        )
        .unwrap();
    assert_eq!(summary.constructed, 1);
    assert_eq!(summary.added, 1);
    assert_eq!(summary.total, 2);
    let triples = summary.triples.unwrap();
    assert!(triples.contains("<urn:skolem:op1:b0>"), "{triples}");
    assert!(triples.contains("\"1.5\"^^<http://www.w3.org/2001/XMLSchema#decimal>"), "{triples}");

    // With accumulate=false and return_mode=Added, nothing is inserted so triples is empty.
    let no_acc = graph
        .construct(
            "CONSTRUCT { <urn:a> <urn:ephemeral> ?v } WHERE { <urn:a> <urn:p> ?v }",
            ConstructOptions {
                triple_limit: 10,
                byte_limit: 4096,
                skolem_prefix: None,
                canonicalize_numbers: false,
                accumulate: false,
                return_mode: ReturnTriplesMode::Added,
            },
        )
        .unwrap();
    assert_eq!(no_acc.constructed, 1);
    assert_eq!(no_acc.added, 0);
    assert_eq!(no_acc.triples.as_deref(), Some(""));

    // Byte cap rejects before returning and poisons the graph.
    let err = graph
        .construct(
            "CONSTRUCT { ?s <urn:copy> ?o } WHERE { ?s ?p ?o }",
            ConstructOptions {
                triple_limit: 10,
                byte_limit: 8,
                skolem_prefix: None,
                canonicalize_numbers: false,
                accumulate: false,
                return_mode: ReturnTriplesMode::Constructed,
            },
        )
        .unwrap_err();
    assert!(err.contains("graph byte limit"), "{err}");
    assert!(graph.len().unwrap_err().contains("rejected job"));
}

#[test]
fn select_json_streams_and_caps_rows_and_bytes() {
    let mut graph = BoundedGraph::new(100, 64 * 1024).unwrap();
    graph
        .load(
            "<urn:a> <urn:v> \"1\" .\n<urn:b> <urn:v> \"2\"@en .\n",
            "ntriples",
            None,
            false,
        )
        .unwrap();
    let json = graph
        .select_json("SELECT ?s ?v WHERE { ?s <urn:v> ?v } ORDER BY ?s", 10, 4096)
        .unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed["columns"], serde_json::json!(["s", "v"]));
    assert_eq!(parsed["rows"].as_array().unwrap().len(), 2);
    assert_eq!(parsed["rows"][1]["v"]["xml:lang"], "en");

    let err = graph
        .select_json("SELECT ?s ?v WHERE { ?s <urn:v> ?v }", 1, 4096)
        .unwrap_err();
    assert!(err.contains("query row limit"), "{err}");
}

#[test]
fn separate_loads_do_not_merge_blank_node_labels() {
    let mut graph = BoundedGraph::new(100, 64 * 1024).unwrap();
    graph.load("_:x <urn:p> <urn:a> .", "ntriples", None, false).unwrap();
    graph.load("_:x <urn:p> <urn:b> .", "ntriples", None, false).unwrap();
    let json = graph
        .select_json("SELECT ?s WHERE { ?s <urn:p> <urn:a>, <urn:b> }", 10, 4096)
        .unwrap();
    let parsed: serde_json::Value = serde_json::from_str(&json).unwrap();
    assert_eq!(parsed["rows"].as_array().unwrap().len(), 0);
}

#[test]
fn rejects_empty_skolem_prefix() {
    let mut load_graph = BoundedGraph::new(100, 64 * 1024).unwrap();
    let load_err = load_graph
        .load("_:x <urn:p> \"a\" .", "ntriples", Some(""), false)
        .unwrap_err();
    assert!(load_err.contains("skolem_prefix must be non-empty"), "{load_err}");

    let mut construct_graph = BoundedGraph::new(100, 64 * 1024).unwrap();
    construct_graph
        .load("<urn:a> <urn:p> \"1\" .", "ntriples", None, false)
        .unwrap();
    let construct_err = construct_graph
        .construct(
            "CONSTRUCT { _:b <urn:q> ?o } WHERE { ?s <urn:p> ?o }",
            ConstructOptions {
                triple_limit: 10,
                byte_limit: 4096,
                skolem_prefix: Some(""),
                canonicalize_numbers: false,
                accumulate: true,
                return_mode: ReturnTriplesMode::None,
            },
        )
        .unwrap_err();
    assert!(construct_err.contains("skolem_prefix must be non-empty"), "{construct_err}");
}
