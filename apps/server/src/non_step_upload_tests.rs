// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Every upload route refuses a body that is not IFC-SPF with a `400`, as the
//! CLI and browser loaders do. It used to come back as a `200` with an empty
//! model (0 entities, 0 meshes): ifcXML, gzipped ifcXML, arbitrary bytes and
//! an empty file alike (#12196).

use super::{post_content, test_state, FIXTURE};
use axum::body::to_bytes;
use axum::http::StatusCode;
use serde_json::Value;
use std::io::{Cursor, Write};

const UPLOAD_ROUTES: [&str; 6] = [
    "/api/v1/parse",
    "/api/v1/parse/stream",
    "/api/v1/parse/metadata",
    "/api/v1/parse/parquet",
    "/api/v1/parse/parquet/optimized",
    "/api/v1/parse/parquet-stream",
];

const IFCXML: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<ifcXML xmlns="http://www.buildingsmart-tech.org/ifcXML/IFC4/final"><IfcProject id="i1" GlobalId="0$ScRe4drECQ4DMSqUjd6d"/></ifcXML>
"#;

fn gzip(content: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    encoder.write_all(content).unwrap();
    encoder.finish().unwrap()
}

fn ifczip(content: &[u8]) -> Vec<u8> {
    let mut buffer = Cursor::new(Vec::new());
    let mut zip = zip::ZipWriter::new(&mut buffer);
    let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
    zip.start_file("model.ifc", options).unwrap();
    zip.write_all(content).unwrap();
    zip.finish().unwrap();
    buffer.into_inner()
}

/// Spaces filling the server's 64 KiB signature window up to its last `left` bytes.
fn edge_padding(left: usize) -> String {
    " ".repeat(64 * 1024 - left)
}

#[tokio::test]
async fn every_upload_route_refuses_input_that_is_not_step() {
    let state = test_state("non-step-refused").await;
    let cases: [(&str, Vec<u8>); 8] = [
        ("ifcXML", IFCXML.as_bytes().to_vec()),
        ("gzipped ifcXML", gzip(IFCXML.as_bytes())),
        ("arbitrary bytes", (0..=255u8).cycle().take(4096).collect()),
        ("empty file", Vec::new()),
        ("signature not first", format!("HEADER;\nISO-10303-21;\n{FIXTURE}").into_bytes()),
        // #12196 review: past the 64 KiB window, a visible tail that cannot
        // begin the identifier is decided, not deferred to the parser.
        ("XML at the window edge", format!("{}{IFCXML}", edge_padding(5)).into_bytes()),
        ("other bytes at the window edge", format!("{}HELLO{}", edge_padding(5), "x".repeat(100)).into_bytes()),
        // The identifier is a header only when `;` ends it, as the viewer rules.
        ("identifier without its semicolon", b"ISO 10303-21 is the exchange format.\n".to_vec()),
    ];
    for uri in UPLOAD_ROUTES {
        for (label, content) in &cases {
            let response = post_content(&state, uri, content).await;
            assert_eq!(response.status(), StatusCode::BAD_REQUEST, "{uri}, {label}");
            let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
            let body: Value = serde_json::from_slice(&body).unwrap();
            assert_eq!(body["code"], "BAD_REQUEST", "{uri}, {label}: {body}");
            let message = body["error"].as_str().unwrap();
            assert!(message.contains("not an IFC-SPF (STEP) file"), "{uri}, {label}: {message}");
            // #12196: the message names every header spelling the server accepts, and that case is ignored.
            for accepted in ["`ISO-10303-21;`", "`ISO 10303-21;`", "`ISO10303-21;`", "any letter case"] {
                assert!(message.contains(accepted), "{uri}, {label}: {message} lacks {accepted}");
            }
        }
    }
}

#[tokio::test]
async fn every_upload_route_still_parses_step_however_it_arrives() {
    let state = test_state("non-step-accepted").await;
    let cases: [(&str, Vec<u8>); 9] = [
        ("plain STEP", FIXTURE.as_bytes().to_vec()),
        ("gzipped STEP", gzip(FIXTURE.as_bytes())),
        ("STEP in an .ifcZIP", ifczip(FIXTURE.as_bytes())),
        (
            "STEP behind a BOM, whitespace and a comment",
            format!("\u{feff}\r\n\t /* exporter banner */\n{FIXTURE}").into_bytes(),
        ),
        // The viewer admits these spellings (`STEP_MARKER`) and sends them here.
        ("spaced, lowercase identifier", FIXTURE.replacen("ISO-10303-21", "iso 10303-21", 1).into_bytes()),
        ("unhyphenated identifier", FIXTURE.replacen("ISO-10303-21", "ISO10303-21", 1).into_bytes()),
        // Leading trivia past the window is undecided, so the parser decides.
        ("comment past the window", format!("/* {} */\n{FIXTURE}", "x".repeat(70 * 1024)).into_bytes()),
        // A window cut inside the identifier or a comment opener defers.
        ("identifier cut by the window edge", format!("{}{FIXTURE}", edge_padding(5)).into_bytes()),
        ("comment opener cut by the window edge", format!("{}/* banner */\n{FIXTURE}", edge_padding(1)).into_bytes()),
    ];
    for uri in UPLOAD_ROUTES {
        for (label, content) in &cases {
            let response = post_content(&state, uri, content).await;
            assert_eq!(response.status(), StatusCode::OK, "{uri}, {label}");
        }
    }
}
