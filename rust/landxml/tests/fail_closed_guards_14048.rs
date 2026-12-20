// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14048: fail-closed guards in the plan parser, plan equality, and the
//! credited stream session. Each test is a falsifier the unguarded code
//! accepted (or silently lost data on).

use ifc_lite_landxml::{
    parse_landxml_plan, parse_landxml_plan_with_cancel, LandXmlDiagnosticCode,
    LandXmlLimits, LandXmlMetadataRecord, LandXmlMetadataRecordFragment,
    LandXmlMetadataStreamAssembler, LandXmlMetadataStreamEvent, LandXmlParcelState,
    LandXmlPlanDocument, LandXmlPlanLimits, LandXmlPlanPoint, LandXmlPlanPointLocation,
    LandXmlStreamEvent, LandXmlTinStreamSession, LANDXML_12_NAMESPACE,
    MAX_LANDXML_STREAM_DRAIN_BYTES,
};

fn document(body: &str) -> String {
    format!(
        r#"<LandXML xmlns="{LANDXML_12_NAMESPACE}" version="1.2"><Units><Metric linearUnit="meter" areaUnit="squareMeter"/></Units>{body}</LandXML>"#
    )
}

fn limited(max_vertices: usize) -> LandXmlPlanLimits {
    LandXmlPlanLimits { max_vertices, ..Default::default() }
}

const IRREGULAR: &str = "<CoordGeom><IrregularLine><Start>0 0</Start><End>1 0</End><PntList2D>0 0 1 1 2 2</PntList2D></IrregularLine></CoordGeom>";

#[test]
fn plan_equality_ignores_the_reference_cache() {
    let xml = document(r#"<CgPoints><CgPoint name="P1">1 2</CgPoint></CgPoints>"#);
    let parsed = parse_landxml_plan(xml.as_bytes()).expect("plan parses");
    let json = serde_json::to_string(&parsed).expect("serialize");
    let roundtrip: LandXmlPlanDocument = serde_json::from_str(&json).expect("deserialize");
    assert_eq!(parsed, roundtrip, "a serde round trip must keep equality");

    let copy = roundtrip.clone();
    let reference = LandXmlPlanPointLocation::PointReference { pnt_ref: "P1".into() };
    assert!(roundtrip.resolve_point(None, &reference).is_some());
    assert_eq!(roundtrip, copy, "a `&self` lookup must not flip equality");

    let mut changed = copy.clone();
    changed.warnings.push("different".into());
    assert_ne!(copy, changed, "semantic fields are still compared");
}

#[test]
fn nan_declared_arc_length_is_not_analytic() {
    let xml = document(
        r#"<Parcels><Parcel name="arc"><CoordGeom><Curve rot="cw" radius="10"><Start>10 0</Start><Center>0 0</Center><End>0 10</End></Curve><Line><Start>0 10</Start><End>10 0</End></Line></CoordGeom></Parcel></Parcels>"#,
    );
    let mut plan = parse_landxml_plan(xml.as_bytes()).expect("plan parses");
    assert_eq!(plan.probe_parcel(&plan.parcels[0]).state, LandXmlParcelState::Analytic);
    for length in [f64::NAN, f64::INFINITY] {
        plan.parcels[0].loops[0][0].declared_length = Some(length);
        let probe = plan.probe_parcel(&plan.parcels[0]);
        assert!(
            matches!(probe.state, LandXmlParcelState::PreservedOnly { .. }),
            "declared length {length} must not pass: {probe:?}"
        );
    }
}

#[test]
fn point_list_vertex_limit_is_enforced_in_parcels_and_features() {
    for body in [
        format!(r#"<Parcels><Parcel name="P1">{IRREGULAR}</Parcel></Parcels>"#),
        format!(r#"<PlanFeatures><PlanFeature name="F1">{IRREGULAR}</PlanFeature></PlanFeatures>"#),
    ] {
        let xml = document(&body);
        let error = parse_landxml_plan_with_cancel(xml.as_bytes(), &limited(2), None)
            .expect_err("PntList past max_vertices must refuse the document");
        assert_eq!(error.code, LandXmlDiagnosticCode::LimitExceeded, "{body}: {error:?}");
        // The same list within budget is accepted, so the refusal is the limit.
        parse_landxml_plan_with_cancel(xml.as_bytes(), &limited(5), None).expect("within budget");
    }
}

#[test]
fn location_inside_parcel_does_not_abort_the_document() {
    let xml = document(
        r#"<PlanFeatures><PlanFeature name="F1"><Location>1 2</Location></PlanFeature></PlanFeatures><Parcels><Parcel name="P1"><Location>0 0</Location></Parcel></Parcels>"#,
    );
    let plan = parse_landxml_plan(xml.as_bytes()).expect("Location in a Parcel is not fatal");
    assert_eq!(plan.parcels.len(), 1);
    assert_eq!(plan.plan_features[0].locations.len(), 1, "feature Locations still captured");
}

#[test]
fn unscoped_cg_points_keeps_the_active_reference_scope() {
    let xml = document(
        r#"<CgPoints><CgPoint name="P1">0 0</CgPoint></CgPoints><CgPoints><CgPoint name="P1">10 10</CgPoint></CgPoints><Parcels><CgPoints/><Parcel name="L"><CoordGeom><Line><Start pntRef="P1"/><End>1 0</End></Line></CoordGeom></Parcel></Parcels>"#,
    );
    let plan = parse_landxml_plan(xml.as_bytes()).expect("plan parses");
    let line = &plan.parcels[0].loops[0][0];
    assert_eq!(line.point_scope_id.as_ref().map(|id| id.0.as_str()), Some("landxml:CgPoints:2"));
    assert_eq!(
        plan.resolve_point(line.point_scope_id.as_ref(), &line.start),
        Some(LandXmlPlanPoint { northing: 10.0, easting: 10.0, elevation: None })
    );
}

const STREAM_HEAD: &str = r#"<Units><Metric linearUnit="meter"/></Units><Surfaces><Surface name="a"><Definition surfType="TIN"><Pnts><P id="1">0 0 0</P><P id="2">0 1 0</P><P id="3">1 0 0</P></Pnts><Faces><F>1 2 3</F></Faces></Definition></Surface>"#;

fn stream_xml(surface_name: &str) -> String {
    format!(
        r#"<LandXML xmlns="{LANDXML_12_NAMESPACE}" version="1.2">{STREAM_HEAD}<Surface name="{surface_name}"><Definition surfType="TIN"><Pnts><P id="1">0 0 0</P><P id="2">0 1 0</P><P id="3">1 0 0</P></Pnts><Faces><F>1 2 3</F></Faces></Definition></Surface></Surfaces></LandXML>"#
    )
}

fn session() -> LandXmlTinStreamSession {
    LandXmlTinStreamSession::new(LandXmlLimits::default()).expect("session")
}

fn wire(event: &LandXmlStreamEvent) -> Vec<u8> {
    serde_json::to_vec(event).expect("event serializes")
}

fn drain_all(session: &mut LandXmlTinStreamSession, output: &mut Vec<LandXmlStreamEvent>) {
    while session.output_pending() {
        output.extend(session.drain(MAX_LANDXML_STREAM_DRAIN_BYTES).expect("drain"));
    }
}

/// Metadata whose credited queue is small records ahead of one large one.
fn finished_session() -> LandXmlTinStreamSession {
    let xml = document(&format!(
        r#"<CgPoints><CgPoint name="P1">1 2</CgPoint></CgPoints><PlanFeatures><PlanFeature name="F1" desc="{}"><Location>1 2</Location></PlanFeature></PlanFeatures>"#,
        "x".repeat(2048)
    ));
    let mut session = session();
    let mut output = Vec::new();
    session.advance(xml.as_bytes()).expect("advance");
    drain_all(&mut session, &mut output);
    session.finish_cursor().expect("finish cursor");
    session
}

#[test]
fn drain_returns_popped_events_before_an_oversized_one() {
    let queued = finished_session().drain(MAX_LANDXML_STREAM_DRAIN_BYTES).expect("drain");
    let sizes: Vec<usize> = queued.iter().map(|event| wire(event).len()).collect();
    // The first event larger than everything queued ahead of it.
    let large = (1..sizes.len())
        .find(|&index| sizes[index] > sizes[..index].iter().sum())
        .expect("falsifier layout: {sizes:?}");
    let budget: usize = sizes[..large].iter().sum();

    let mut session = finished_session();
    let events = session.drain(budget).expect("the events ahead of the large one fit");
    assert_eq!(
        events.iter().map(wire).collect::<Vec<_>>(),
        queued[..large].iter().map(wire).collect::<Vec<_>>(),
        "every popped event is returned"
    );
    let error = session.drain(sizes[large] - 1).expect_err("an oversized head event is refused");
    assert_eq!(error.code, LandXmlDiagnosticCode::LimitExceeded);
    let rest = session.drain(MAX_LANDXML_STREAM_DRAIN_BYTES).expect("the refusal is recoverable");
    assert_eq!(wire(&rest[0]), wire(&queued[large]), "the large event was not lost");
}

#[test]
fn early_finish_cursor_is_recoverable_and_leaves_input_open() {
    // Cut the second surface name inside the two-byte UTF-8 sequence for é.
    let xml = stream_xml("b\u{e9}");
    let bytes = xml.as_bytes();
    let cut = xml.find('\u{e9}').expect("é") + 1;
    let mut session = session();
    let mut output = Vec::new();
    session.advance(&bytes[..cut]).expect("first chunk");
    assert!(session.output_pending(), "falsifier needs undrained output");

    let error = session.finish_cursor().expect_err("output is still pending");
    assert_eq!(error.code, LandXmlDiagnosticCode::LimitExceeded, "{error:?}");

    drain_all(&mut session, &mut output);
    session.advance(&bytes[cut..]).expect("the session and decoder stay open");
    drain_all(&mut session, &mut output);
    let summary = session.finish().expect("finish");
    assert_eq!(summary.surfaces_drained, 2);
}

fn metadata_events() -> Vec<LandXmlMetadataStreamEvent> {
    let mut session = session();
    let mut output = Vec::new();
    session.advance(stream_xml("b").as_bytes()).expect("advance");
    drain_all(&mut session, &mut output);
    session.finish_cursor().expect("finish cursor");
    drain_all(&mut session, &mut output);
    output
        .into_iter()
        .filter_map(|event| match event {
            LandXmlStreamEvent::Metadata(event) => Some(*event),
            _ => None,
        })
        .collect()
}

fn warning(text: &str) -> LandXmlMetadataStreamEvent {
    LandXmlMetadataStreamEvent::Record(Box::new(LandXmlMetadataRecord::PlanWarning(text.into())))
}

fn fragment(sequence: usize, continued: bool, payload: &str) -> LandXmlMetadataStreamEvent {
    LandXmlMetadataStreamEvent::RecordFragment(LandXmlMetadataRecordFragment {
        record: "plan_warning".into(),
        sequence,
        continued,
        payload_utf8: payload.as_bytes().to_vec(),
    })
}

fn assemble(events: Vec<LandXmlMetadataStreamEvent>) -> Result<(), ifc_lite_landxml::LandXmlError> {
    let mut assembler = LandXmlMetadataStreamAssembler::default();
    for event in events {
        assembler.push(event)?;
    }
    assembler.finish().map(|_| ())
}

#[test]
fn metadata_assembler_refuses_interleaving_and_events_after_end() {
    let events = metadata_events();
    let header = events
        .iter()
        .find(|event| matches!(event, LandXmlMetadataStreamEvent::Header(_)))
        .expect("header")
        .clone();
    let end = events.last().expect("end").clone();
    assert!(matches!(end, LandXmlMetadataStreamEvent::End(_)));
    assemble(events.clone()).expect("the real stream reassembles");

    let open = fragment(0, true, "\"a");
    let close = fragment(1, false, "b\"");
    assemble(vec![header.clone(), open.clone(), close.clone(), end.clone()])
        .expect("a well-ordered fragment reassembles");
    for interleaved in [warning("interleaved"), header.clone(), end.clone()] {
        let error = assemble(vec![header.clone(), open.clone(), interleaved, close.clone(), end.clone()])
            .expect_err("an event inside an open fragment is refused");
        assert_eq!(error.code, LandXmlDiagnosticCode::InvalidSemantic);
    }
    for after_end in [warning("after"), open.clone(), header.clone(), end.clone()] {
        let error = assemble(vec![header.clone(), end.clone(), after_end])
            .expect_err("an event after End is refused");
        assert_eq!(error.code, LandXmlDiagnosticCode::InvalidSemantic);
    }
    let mut assembler = LandXmlMetadataStreamAssembler::default();
    assembler.push(header).expect("header");
    assert!(assembler.push(fragment(1, false, "\"x\"")).is_err(), "first fragment must be 0");
    assembler.push(warning("ok")).expect("a refused first fragment leaves nothing open");
}

