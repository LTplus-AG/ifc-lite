// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Regressions for alignment numeric tolerances, non-finite validation
//! residuals, render sampling overflow and duplicate parser leaves (#14048).

use ifc_lite_landxml::alignment::{
    parse_landxml_alignments_with_cancel, LandXmlAlignment, LandXmlAlignmentLimits,
    LandXmlAlignmentPrimitive, LandXmlAlignmentSegment, LandXmlLine, LandXmlPlanPoint,
    LandXmlPointLocation, LandXmlRadius, LandXmlRotation, LandXmlSpiral, LandXmlStationEquation,
};
use ifc_lite_landxml::{LandXmlDiagnosticCode, LandXmlSourceId};

fn id(value: &str) -> LandXmlSourceId {
    LandXmlSourceId(value.to_owned())
}

fn point(northing: f64, easting: f64) -> LandXmlPointLocation {
    LandXmlPointLocation::Coordinates {
        point: LandXmlPlanPoint {
            northing,
            easting,
            elevation: None,
        },
    }
}

fn line_alignment(
    sta_start: f64,
    length: f64,
    equation: LandXmlStationEquation,
) -> LandXmlAlignment {
    LandXmlAlignment {
        source_id: id("landxml:alignment:1:main"),
        ordinal: 1,
        name: "main".to_owned(),
        length,
        sta_start,
        start: None,
        align_pis: Vec::new(),
        segments: vec![LandXmlAlignmentSegment {
            source_id: id("landxml:alignment:1:segment:1"),
            ordinal: 1,
            primitive: LandXmlAlignmentPrimitive::Line(LandXmlLine {
                start: point(0.0, 0.0),
                end: point(length, 0.0),
                declared_length: Some(length),
            }),
        }],
        station_equations: vec![equation],
        cant: None,
        superelevations: Vec::new(),
        unsupported_transitions: Vec::new(),
    }
}

fn equation(sta_internal: f64, sta_ahead: f64) -> LandXmlStationEquation {
    LandXmlStationEquation {
        source_id: id("eq:1"),
        sta_internal,
        sta_ahead,
        sta_back: None,
        sta_increment: None,
    }
}

fn spiral(
    start: (f64, f64),
    pi: (f64, f64),
    end: (f64, f64),
    length: f64,
) -> LandXmlAlignmentSegment {
    LandXmlAlignmentSegment {
        source_id: id("landxml:alignment:1:segment:spiral"),
        ordinal: 1,
        primitive: LandXmlAlignmentPrimitive::Spiral(LandXmlSpiral {
            start: point(start.0, start.1),
            pi: point(pi.0, pi.1),
            end: point(end.0, end.1),
            spi_type: "clothoid".to_owned(),
            radius_start: LandXmlRadius::Infinite,
            radius_end: LandXmlRadius::Infinite,
            rotation: LandXmlRotation::CounterClockwise,
            declared_length: length,
        }),
    }
}

#[test]
fn issue_14048_equation_boundary_is_found_at_large_station_magnitudes() {
    // sta_start + 50.3 lands one ULP (1.49e-8) away from staInternal at 1e8,
    // which an absolute 1e-9 tolerance misses.
    let alignment = line_alignment(1e8 + 0.1, 100.0, equation(1e8 + 50.4, 500.0));
    let internal = (1e8 + 0.1) + 50.3;
    assert_ne!(internal, 1e8 + 50.4, "fixture must exercise rounding");
    let mapping = alignment
        .station_at_distance(50.3)
        .expect("station mapping");
    assert!(mapping.is_equation_boundary, "{mapping:?}");
    assert_eq!(mapping.displayed_ahead, 500.0);
}

#[test]
fn issue_14048_inverse_lookup_has_no_false_gap_at_large_station_magnitudes() {
    // The authored end station (100.2 after the equation) must resolve to the
    // alignment end, not an empty station gap.
    let alignment = line_alignment(1e9, 100.3, equation(1e9 + 0.1, 0.0));
    let distances = alignment
        .distances_for_station(100.2)
        .expect("inverse lookup");
    assert_eq!(distances, vec![100.3]);
    let probe = alignment.probe_at_station(100.2, 0.0).expect("end probe");
    assert_eq!(probe.geometric_distance, 100.3);
}

#[test]
fn issue_14048_scaled_window_tolerance_does_not_split_one_label_into_two() {
    // staBack sits 5e-4 off the derived axis, which validation accepts at 1e9
    // (scaled tolerance 1e-3). The label then lies within tolerance of both
    // spans, and those two hits must dedupe to one match, not LXMLA205.
    let label = 1e9 + 50.0 + 5e-4;
    let mut alignment = line_alignment(1e9, 100.0, equation(1e9 + 50.0, label));
    alignment.station_equations[0].sta_back = Some(label);
    let distances = alignment
        .distances_for_station(label)
        .expect("inverse lookup");
    assert_eq!(distances.len(), 1, "{distances:?}");
    assert!((distances[0] - 50.0).abs() < 1e-3);
    alignment
        .probe_at_station(label, 0.0)
        .expect("one label, one probe");
}

#[test]
fn issue_14048_clothoid_nan_tangent_residual_is_refused() {
    // heading == 0 and pi.easting - start.easting == +inf, so the PI tangent
    // residual is `1e305 - inf * 0.0 == NaN`; NaN > tolerance is false.
    let segment = spiral((0.0, -1e308), (1e305, 1.75e308), (0.0, -1e307), 9e307);
    let error = segment
        .render_span(2)
        .expect_err("a NaN PI residual must not validate");
    assert_eq!(error.code, "LXMLA217");
    assert_eq!(error.source_id.0, "landxml:alignment:1:segment:spiral");
}

#[test]
fn issue_14048_render_samples_do_not_overflow_for_large_finite_lengths() {
    // `length * index` overflows for index >= 18 when length == 1e307.
    let segment = spiral((0.0, 0.0), (0.0, 5e306), (0.0, 1e307), 1e307);
    let span = segment
        .render_span(65)
        .expect("valid spiral")
        .expect("analytic span");
    assert_eq!(span.points.len(), 65);
    for pair in span.points.windows(2) {
        assert!(pair[1].easting > pair[0].easting, "collapsed: {pair:?}");
    }
    assert!((span.points[18].easting / 2.8125e306 - 1.0).abs() < 1e-9);
    assert!((span.points[64].easting / 1e307 - 1.0).abs() < 1e-9);
}

fn parse(body: &str) -> Result<(), LandXmlDiagnosticCode> {
    let xml = format!(
        r#"<LandXML xmlns="http://www.landxml.org/schema/LandXML-1.2" version="1.2">
<Units><Metric linearUnit="meter" elevationUnit="meter"/></Units>
<Alignments><Alignment name="A" length="10" staStart="0">{body}</Alignment></Alignments></LandXML>"#
    );
    parse_landxml_alignments_with_cancel(xml.as_bytes(), &LandXmlAlignmentLimits::default(), None)
        .map(|_| ())
        .map_err(|error| error.code)
}

#[test]
fn issue_14048_duplicate_alignment_start_is_refused() {
    let geometry = "<CoordGeom><Line><Start>0 0</Start><End>10 0</End></Line></CoordGeom>";
    parse(&format!("<Start>1 2</Start>{geometry}")).expect("single Start parses");
    assert_eq!(
        parse(&format!("<Start>1 2</Start><Start>9 9</Start>{geometry}")),
        Err(LandXmlDiagnosticCode::InvalidSemantic)
    );
}

#[test]
fn issue_14048_duplicate_irregular_point_list_is_refused() {
    let irregular = |lists: &str| {
        format!(
            "<CoordGeom><IrregularLine><Start>0 0</Start><End>10 0</End>{lists}</IrregularLine></CoordGeom>"
        )
    };
    parse(&irregular("<PntList3D>0 0 1 5 0 2 10 0 3</PntList3D>")).expect("single PntList parses");
    assert_eq!(
        parse(&irregular(
            "<PntList3D>0 0 1 5 0 2 10 0 3</PntList3D><PntList2D>0 0 10 0</PntList2D>"
        )),
        Err(LandXmlDiagnosticCode::InvalidSemantic)
    );
}
