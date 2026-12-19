/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! #14048 (packet B202): streamed derived records and faceless TIN synthesis.
//! Each test names the behaviour it pins.

use ifc_lite_landxml::{
    alignment::{alignment_render_data, parse_landxml_alignments, LandXmlAlignmentRenderRefusal},
    LandXmlLimits, LandXmlMetadataRecord, LandXmlMetadataStreamEvent, LandXmlStreamEvent,
    LandXmlTinStreamSession, LANDXML_12_NAMESPACE, MAX_LANDXML_STREAM_DRAIN_BYTES,
};

const VALID_CURVE: &str =
    r#"<Curve rot="cw" radius="1"><Start>0 0</Start><Center>0 1</Center><End>1 1</End></Curve>"#;
/// The radius disagrees with the start-to-center distance, so sampling refuses it.
const INVALID_CURVE: &str =
    r#"<Curve rot="cw" radius="9"><Start>0 0</Start><Center>0 1</Center><End>1 1</End></Curve>"#;
/// `render_span` samples every curve at 65 points. 3,846 of them use 249,990
/// of the 250,000-point display budget, so one more curve does not fit.
const CURVES_WITHIN_BUDGET: usize = 3_846;
/// Small alignments keep every streamed alignment record well under the
/// metadata record fragmentation limit.
const CURVES_PER_ALIGNMENT: usize = 250;

fn alignment_document(tail: &[&str]) -> String {
    let mut segments = vec![VALID_CURVE; CURVES_WITHIN_BUDGET];
    segments.extend_from_slice(tail);
    let alignments: String = segments
        .chunks(CURVES_PER_ALIGNMENT)
        .enumerate()
        .map(|(index, chunk)| {
            format!(
                r#"<Alignment name="a{index}" length="1" staStart="0"><CoordGeom>{}</CoordGeom></Alignment>"#,
                chunk.concat()
            )
        })
        .collect();
    format!(
        r#"<LandXML xmlns="{LANDXML_12_NAMESPACE}" version="1.2"><Units><Metric linearUnit="meter" elevationUnit="meter"/></Units><Alignments>{alignments}</Alignments></LandXML>"#
    )
}

struct StreamedRender {
    spans: usize,
    refusals: Vec<LandXmlAlignmentRenderRefusal>,
    terminals: Vec<bool>,
}

/// Drive the public credited stream (not `finish`, which rebuilds the render
/// data from the reassembled document) and collect its alignment records.
fn streamed_render(xml: &str) -> StreamedRender {
    let mut session = LandXmlTinStreamSession::new(LandXmlLimits::default()).expect("session");
    let mut events = Vec::new();
    let mut drain = |session: &mut LandXmlTinStreamSession| {
        while session.output_pending() {
            events.extend(
                session
                    .drain(MAX_LANDXML_STREAM_DRAIN_BYTES)
                    .expect("drain"),
            );
        }
    };
    session.advance(xml.as_bytes()).expect("advance");
    drain(&mut session);
    session.finish_cursor().expect("metadata cursor");
    drain(&mut session);
    let mut streamed = StreamedRender {
        spans: 0,
        refusals: Vec::new(),
        terminals: Vec::new(),
    };
    for event in events {
        let LandXmlStreamEvent::Metadata(metadata) = event else {
            continue;
        };
        let LandXmlMetadataStreamEvent::Record(record) = *metadata else {
            continue;
        };
        match *record {
            LandXmlMetadataRecord::AlignmentRenderSpan(_) => streamed.spans += 1,
            LandXmlMetadataRecord::AlignmentRenderRefusal(refusal) => {
                streamed.refusals.push(refusal)
            }
            LandXmlMetadataRecord::AlignmentRenderTruncated(truncated) => {
                streamed.terminals.push(truncated)
            }
            _ => {}
        }
    }
    streamed
}

/// The streamed alignment display cursor used to keep sampling after a span
/// overflowed the point budget, so a later malformed curve still produced a
/// refusal that `alignment_render_data` never reports. The first span past
/// the budget now ends sampling, as it does in the document path.
#[test]
fn streamed_render_stops_at_the_first_span_past_the_point_budget() {
    let xml = alignment_document(&[VALID_CURVE, INVALID_CURVE]);
    let direct = alignment_render_data(&parse_landxml_alignments(xml.as_bytes()).expect("parse"));
    assert_eq!(direct.spans.len(), CURVES_WITHIN_BUDGET);
    assert!(direct.refusals.is_empty());
    assert!(direct.truncated);

    let streamed = streamed_render(&xml);
    assert_eq!(streamed.spans, CURVES_WITHIN_BUDGET);
    assert_eq!(
        streamed.refusals, direct.refusals,
        "no refusal may follow the span that exhausted the point budget"
    );
    assert_eq!(streamed.terminals, vec![true]);
}

/// Guard: the refusal cap is independent of the point cap. With no span past
/// the budget, the same late malformed curve is still refused in both paths.
#[test]
fn streamed_render_still_refuses_a_late_curve_within_the_point_budget() {
    let xml = alignment_document(&[INVALID_CURVE]);
    let direct = alignment_render_data(&parse_landxml_alignments(xml.as_bytes()).expect("parse"));
    assert_eq!(direct.refusals.len(), 1);
    assert!(!direct.truncated);

    let streamed = streamed_render(&xml);
    assert_eq!(streamed.spans, CURVES_WITHIN_BUDGET);
    assert_eq!(streamed.refusals, direct.refusals);
    assert_eq!(streamed.terminals, vec![false]);
}
