// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use ifc_lite_landxml::{
    alignment::{
        parse_landxml_alignments_optional, parse_landxml_alignments_with_cancel,
        LandXmlAlignmentLimits, LandXmlPointLocation, LandXmlSuperelevationEventKind,
    },
    LandXmlCancellationFlag, LandXmlDiagnosticCode,
};

const XML: &str = r#"<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
<Units><Metric linearUnit="meter" elevationUnit="meter"/></Units>
<Alignments><Alignment name="Main Road" length="140" staStart="100">
<Start>1000 2000 5</Start><CoordGeom>
<Line length="10"><Start>1000 2000</Start><End>1010 2000</End></Line>
<Curve rot="ccw" radius="10" length="15.707963267948966"><Start>1010 2000</Start><Center>1000 2000</Center><End>1000 2010</End><PI>1010 2010</PI></Curve>
<Spiral spiType="clothoid" radiusStart="INF" radiusEnd="200" rot="ccw" length="100"><Start>1000 2010</Start><PI>1050 2020</PI><End>1095 2030</End></Spiral>
<IrregularLine length="20"><Start>1095 2030</Start><End>1105 2040</End><PntList2D>1095 2030 1095 2040 1105 2040</PntList2D></IrregularLine>
<Spiral spiType="bloss" radiusStart="INF" radiusEnd="50" rot="ccw" length="5"><Start>1105 2040</Start><PI>1107 2040</PI><End>1110 2040</End></Spiral>
</CoordGeom>
<AlignPIs><AlignPI>1005 2005</AlignPI><AlignPI pntRef="CG-PI-2"/></AlignPIs>
<StaEquation staInternal="150" staBack="150" staAhead="200" staIncrement="increasing"/>
<Cant name="Rail" gauge="1.435" rotationPoint="center" equilibriumConstant="11" appliedCantConstant="12"><CantStation station="110" appliedCant="20" equilibriumCant="22" curvature="ccw" cantDeficiency="2" cantExcess="3" rateOfChangeOfAppliedCantOverTime="4" rateOfChangeOfAppliedCantOverLength="5" rateOfChangeOfCantDeficiencyOverTime="6" cantGradient="7" speed="8" transitionType="linear" adverse="true"/><CantStation station="120" appliedCant="30" curvature="ccw"/><SpeedStation station="125" speed="90"/></Cant>
<Superelevation staStart="110" staEnd="130"><BeginRunoutSta>110</BeginRunoutSta><FullSuperelev>0.06</FullSuperelev><AdverseSE>non-adverse</AdverseSE></Superelevation>
</Alignment></Alignments></LandXML>"#;

#[test]
fn issue_5044_parses_exact_alignment_semantics_without_rendering_identity() {
    let document = parse_landxml_alignments_with_cancel(
        XML.as_bytes(),
        &LandXmlAlignmentLimits::default(),
        None,
    )
    .expect("parse alignment source");
    assert_eq!(document.units.expect("units").linear_unit, "meter");
    let alignment = &document.alignments[0];
    assert_eq!(alignment.source_id.0, "landxml:alignment:1:Main Road");
    assert_eq!(
        alignment.segments.len(),
        5,
        "unsupported Spiral retains its source span"
    );
    assert_eq!(
        alignment.segments[1].source_id.0,
        "landxml:alignment:1:Main Road:segment:2"
    );
    assert_eq!(alignment.unsupported_transitions.len(), 1);
    assert_eq!(alignment.unsupported_transitions[0].spi_type, "bloss");
    assert_eq!(alignment.station_equations[0].sta_ahead, 200.0);
    assert_eq!(alignment.align_pis.len(), 2);
    assert_eq!(
        alignment.align_pis[0].source_id.0,
        "landxml:alignment:1:Main Road:align-pi:1"
    );
    assert_eq!(
        alignment.align_pis[1].location,
        LandXmlPointLocation::PointReference {
            pnt_ref: "CG-PI-2".to_owned()
        }
    );
    let cant = alignment.cant.as_ref().expect("cant");
    assert_eq!(cant.stations[1].applied_cant, 30.0);
    assert_eq!(cant.equilibrium_constant, Some(11.0));
    assert_eq!(cant.applied_cant_constant, Some(12.0));
    assert_eq!(cant.speed_stations[0].speed, 90.0);
    assert_eq!(cant.stations[0].cant_deficiency, Some(2.0));
    assert_eq!(cant.stations[0].cant_excess, Some(3.0));
    assert_eq!(
        cant.stations[0].rate_of_change_of_applied_cant_over_time,
        Some(4.0)
    );
    assert_eq!(
        cant.stations[0].rate_of_change_of_applied_cant_over_length,
        Some(5.0)
    );
    assert_eq!(
        cant.stations[0].rate_of_change_of_cant_deficiency_over_time,
        Some(6.0)
    );
    assert_eq!(cant.stations[0].cant_gradient, Some(7.0));
    assert_eq!(cant.stations[0].speed, Some(8.0));
    assert_eq!(cant.stations[0].transition_type.as_deref(), Some("linear"));
    assert_eq!(cant.stations[0].adverse, Some(true));
    let superelevation = &alignment.superelevations[0];
    assert_eq!(
        superelevation.events[1].kind,
        LandXmlSuperelevationEventKind::FullSuperelev
    );
    assert_eq!(superelevation.events[1].value.as_deref(), Some("0.06"));
    match alignment.start.as_ref().expect("alignment start") {
        LandXmlPointLocation::Coordinates { point } => assert_eq!(
            (point.northing, point.easting, point.elevation),
            (1000.0, 2000.0, Some(5.0))
        ),
        LandXmlPointLocation::PointReference { .. } => panic!("expected coordinates"),
    }
}

#[test]
fn issue_5044_preserves_pnt_ref_instead_of_inventing_a_coordinate() {
    let xml = XML.replace(
        "<Start>1000 2000</Start><End>1010 2000</End>",
        "<Start pntRef=\"CG-1\"/><End>1010 2000</End>",
    );
    let document = parse_landxml_alignments_with_cancel(
        xml.as_bytes(),
        &LandXmlAlignmentLimits::default(),
        None,
    )
    .expect("parse point reference");
    match &document.alignments[0].segments[0].primitive {
        ifc_lite_landxml::alignment::LandXmlAlignmentPrimitive::Line(line) => assert_eq!(
            line.start,
            LandXmlPointLocation::PointReference {
                pnt_ref: "CG-1".to_owned()
            }
        ),
        _ => panic!("expected line"),
    }
}

#[test]
fn issue_5044_point_coordinates_take_precedence_and_nil_superelevation_is_retained() {
    let xml = XML
        .replace(
            "<Start>1000 2000</Start><End>1010 2000</End>",
            "<Start pntRef=\"CG-1\">1000 2000</Start><End>1010 2000</End>",
        )
        .replace("<BeginRunoutSta>110</BeginRunoutSta>", "<BeginRunoutSta/>");
    let document = parse_landxml_alignments_with_cancel(
        xml.as_bytes(),
        &LandXmlAlignmentLimits::default(),
        None,
    )
    .expect("parse mixed PointType");
    match &document.alignments[0].segments[0].primitive {
        ifc_lite_landxml::alignment::LandXmlAlignmentPrimitive::Line(line) => match line.start {
            LandXmlPointLocation::Coordinates { point } => {
                assert_eq!((point.northing, point.easting), (1000.0, 2000.0))
            }
            _ => panic!("coordinates win"),
        },
        _ => panic!("line"),
    }
    assert_eq!(
        document.alignments[0].superelevations[0].events[0].value,
        None
    );
}

#[test]
fn issue_5044_refuses_over_limit_and_honors_cancellation() {
    let limits = LandXmlAlignmentLimits {
        max_alignment_segments: 1,
        ..LandXmlAlignmentLimits::default()
    };
    let error = parse_landxml_alignments_with_cancel(XML.as_bytes(), &limits, None)
        .expect_err("segment limit");
    assert_eq!(error.code, LandXmlDiagnosticCode::LimitExceeded);
    let limits = LandXmlAlignmentLimits {
        max_alignment_points: 1,
        ..LandXmlAlignmentLimits::default()
    };
    let error = parse_landxml_alignments_with_cancel(XML.as_bytes(), &limits, None)
        .expect_err("point limit");
    assert_eq!(error.code, LandXmlDiagnosticCode::LimitExceeded);
    let cancelled = LandXmlCancellationFlag::new();
    cancelled.cancel();
    let error = parse_landxml_alignments_with_cancel(
        XML.as_bytes(),
        &LandXmlAlignmentLimits::default(),
        Some(&cancelled),
    )
    .expect_err("cancelled");
    assert_eq!(error.code, LandXmlDiagnosticCode::Cancelled);
}

#[test]
fn issue_5044_refuses_unknown_transition_without_rewriting_its_type() {
    let document = parse_landxml_alignments_with_cancel(
        XML.as_bytes(),
        &LandXmlAlignmentLimits::default(),
        None,
    )
    .expect("parse");
    let transition = &document.alignments[0].unsupported_transitions[0];
    assert_eq!(
        transition.source_id.0,
        "landxml:alignment:1:Main Road:segment:5"
    );
    assert!(transition.reason.contains("clothoid"));
}

#[test]
fn issue_5044_requires_target_namespace_on_every_primitive_frame() {
    let xml = XML
        .replace(
            "version=\"1.2\">",
            "version=\"1.2\" xmlns:vendor=\"urn:vendor\">",
        )
        .replace("<Line length=\"10\">", "<vendor:Line length=\"10\">")
        .replace("</Line>", "</vendor:Line>");
    let document = parse_landxml_alignments_with_cancel(
        xml.as_bytes(),
        &LandXmlAlignmentLimits::default(),
        None,
    )
    .expect("vendor primitive is ignored rather than interpreted as LandXML");
    let alignment = &document.alignments[0];
    assert_eq!(alignment.segments.len(), 4);
    assert!(matches!(
        alignment.segments[0].primitive,
        ifc_lite_landxml::alignment::LandXmlAlignmentPrimitive::Curve(_)
    ));
}

#[test]
fn issue_5044_alignment_parser_has_one_root_literal_cdata_and_leaf_only_captures() {
    let root = r#"<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2"><Alignments><Alignment name="a" length="1" staStart="0"><CoordGeom><Line><Start>0 0</Start><End>1 0</End></Line></CoordGeom></Alignment></Alignments></LandXML>"#;
    for invalid in [
        format!("{root}{root}"),
        format!("before{root}"),
        root.replace(
            "<Start>0 0</Start>",
            "<Start><vendor:value xmlns:vendor=\"urn:vendor\">0 0</vendor:value></Start>",
        ),
    ] {
        assert!(
            parse_landxml_alignments_with_cancel(
                invalid.as_bytes(),
                &LandXmlAlignmentLimits::default(),
                None,
            )
            .is_err(),
            "non-document or nested capture is refused"
        );
    }
    let cdata = root.replace("<Start>0 0</Start>", "<Start><![CDATA[0 &amp; 0]]></Start>");
    assert!(
        parse_landxml_alignments_with_cancel(
            cdata.as_bytes(),
            &LandXmlAlignmentLimits::default(),
            None,
        )
        .is_err(),
        "CDATA remains literal rather than entity-decoded"
    );
}

#[test]
fn issue_5044_counts_speed_stations_and_reference_only_align_pis_against_caps() {
    let xml = r#"<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2"><Alignments><Alignment name="a" length="1" staStart="0"><CoordGeom><Line><Start>0 0</Start><End>1 0</End></Line></CoordGeom><AlignPIs><AlignPI pntRef="one"/><AlignPI pntRef="two"/></AlignPIs><Cant name="c" gauge="1"><SpeedStation station="0" speed="1"/><SpeedStation station="1" speed="1"/></Cant></Alignment></Alignments></LandXML>"#;
    for limits in [
        LandXmlAlignmentLimits {
            max_alignment_points: 3,
            ..LandXmlAlignmentLimits::default()
        },
        LandXmlAlignmentLimits {
            max_cant_stations: 1,
            ..LandXmlAlignmentLimits::default()
        },
    ] {
        assert_eq!(
            parse_landxml_alignments_with_cancel(xml.as_bytes(), &limits, None)
                .expect_err("all authored records share their cap")
                .code,
            LandXmlDiagnosticCode::LimitExceeded
        );
    }
}

#[test]
fn issue_5044_source_adapter_retains_empty_alignment_collection_for_tin_only_documents() {
    let document = parse_landxml_alignments_optional(
        br#"<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2"><Surfaces/></LandXML>"#,
    )
    .expect("a terrain-only LandXML source remains a valid mixed-source input");
    assert!(document.alignments.is_empty());
}

#[test]
fn issue_5044_profile_only_alignment_retains_its_source_record() {
    let xml = r#"<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2"><Alignments><Alignment name="profile route" length="10" staStart="0"><Profile><ProfAlign name="design"><PVI>0 1</PVI><PVI>10 2</PVI></ProfAlign></Profile></Alignment></Alignments></LandXML>"#;
    let document =
        parse_landxml_alignments_optional(xml.as_bytes()).expect("profile-only alignment");
    assert_eq!(document.alignments.len(), 1);
    assert_eq!(document.alignments[0].name, "profile route");
    assert!(document.alignments[0].segments.is_empty());
}

/// #14048 guard: alignment and plan coordinates share one parser in
/// `semantics`. Axis order and every refusal message stay as they were.
#[test]
fn single_coordinate_rule_preserves_axis_order_and_exact_diagnostics() {
    let xml = r#"<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
<Units><Metric linearUnit="meter" elevationUnit="meter"/></Units>
<Alignments><Alignment name="AxisCheck" length="10" staStart="0">
<Start>1234.5 6789.25 42.75</Start>
<CoordGeom><Line><Start>111.25 999.75</Start><End>-12.5 34.75</End></Line></CoordGeom>
<AlignPIs><AlignPI>321.5 654.25 7.5</AlignPI></AlignPIs>
</Alignment></Alignments></LandXML>"#;
    let document = parse_landxml_alignments_with_cancel(
        xml.as_bytes(),
        &LandXmlAlignmentLimits::default(),
        None,
    )
    .expect("parse asymmetric alignment coordinates");
    let alignment = &document.alignments[0];
    match alignment.start.as_ref().expect("alignment start") {
        LandXmlPointLocation::Coordinates { point } => assert_eq!(
            (point.northing, point.easting, point.elevation),
            (1234.5, 6789.25, Some(42.75))
        ),
        other => panic!("expected coordinates, got {other:?}"),
    }
    match &alignment.segments[0].primitive {
        ifc_lite_landxml::alignment::LandXmlAlignmentPrimitive::Line(line) => {
            match line.start {
                LandXmlPointLocation::Coordinates { point } => assert_eq!(
                    (point.northing, point.easting, point.elevation),
                    (111.25, 999.75, None)
                ),
                ref other => panic!("expected start coordinates, got {other:?}"),
            }
            match line.end {
                LandXmlPointLocation::Coordinates { point } => assert_eq!(
                    (point.northing, point.easting, point.elevation),
                    (-12.5, 34.75, None)
                ),
                ref other => panic!("expected end coordinates, got {other:?}"),
            }
        }
        other => panic!("expected line, got {other:?}"),
    }
    match &alignment.align_pis[0].location {
        LandXmlPointLocation::Coordinates { point } => assert_eq!(
            (point.northing, point.easting, point.elevation),
            (321.5, 654.25, Some(7.5))
        ),
        other => panic!("expected align pi coordinates, got {other:?}"),
    }

    for (coord, expected_message) in [
        ("   ", "coordinate requires northing easting [elevation]"),
        ("123.45", "coordinate requires northing easting [elevation]"),
        (
            "10 20 30 40",
            "coordinate requires northing easting [elevation]",
        ),
        ("10\u{a0}20", "coordinate has invalid numeric value"),
        ("10 20 30 bad", "coordinate has invalid numeric value"),
        ("10 20 30 NaN", "coordinate requires a finite numeric value"),
        (
            "10 20 30 NaN bad",
            "coordinate requires a finite numeric value",
        ),
        ("10 20 30 bad inf", "coordinate has invalid numeric value"),
    ] {
        let bad = xml.replace(
            "<Start>111.25 999.75</Start>",
            &format!("<Start>{coord}</Start>"),
        );
        let error = parse_landxml_alignments_with_cancel(
            bad.as_bytes(),
            &LandXmlAlignmentLimits::default(),
            None,
        )
        .expect_err(&format!("must refuse {coord:?}"));
        assert_eq!(
            error.code,
            LandXmlDiagnosticCode::InvalidSemantic,
            "{coord:?}"
        );
        assert_eq!(error.message, expected_message, "{coord:?}");
    }
}
