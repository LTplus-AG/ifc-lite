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

fn two_equations(first: (f64, f64), second: (f64, f64)) -> LandXmlAlignment {
    let mut alignment = line_alignment(1e9, 100.0, equation(first.0, first.1));
    let mut second = equation(second.0, second.1);
    second.source_id = id("eq:2");
    alignment.station_equations.push(second);
    alignment
}

#[test]
fn issue_14048_one_boundary_hit_from_two_spans_is_one_match() {
    // `(1e9 + 10.3) + 40.4` rounds 1.2e-7 below `1e9 + 50.7`, so the continuous
    // label 40.4 is hit from both spans at points that differ only by
    // rounding; an absolute 1e-9 dedupe reported them as a duplicate label.
    let alignment = two_equations((1e9 + 10.3, 0.0), (1e9 + 50.7, 40.4));
    let distances = alignment
        .distances_for_station(40.4)
        .expect("inverse lookup");
    assert_eq!(distances.len(), 1, "{distances:?}");
    assert!((distances[0] - 50.7).abs() < 1e-6);
    alignment
        .probe_at_station(40.4, 0.0)
        .expect("one label, one probe");
}

#[test]
fn issue_14048_staback_tolerance_scales_with_the_internal_stations() {
    // The derived back station inherits 1e9-scale rounding (~1e-7) even
    // though the label itself is only 40.4.
    let mut alignment = two_equations((1e9 + 10.3, 0.0), (1e9 + 50.7, 40.4));
    alignment.station_equations[1].sta_back = Some(40.4);
    let mapping = alignment
        .station_at_distance(50.7)
        .expect("authored staBack is consistent");
    assert!(mapping.is_equation_boundary, "{mapping:?}");
    assert_eq!(mapping.displayed_back, 40.4);
}

#[test]
fn issue_14048_far_span_endpoint_does_not_merge_near_duplicates() {
    // Astra repro A: the 1e9 end must not widen the dedupe at the 10 boundary;
    // 9.99975 is displayed twice, 5e-4 apart.
    let alignment = line_alignment(0.0, 1e9, equation(10.0, 9.9995));
    let distances = alignment
        .distances_for_station(9.99975)
        .expect("inverse lookup");
    assert_eq!(distances.len(), 2, "{distances:?}");
    assert!((distances[0] - 9.99975).abs() < 1e-9);
    assert!((distances[1] - 10.00025).abs() < 1e-9);
}

#[test]
fn issue_14048_far_span_endpoint_does_not_hide_a_gap() {
    // Astra repro B: labels 10..20 are a gap; 19.9995 must not resolve.
    let alignment = line_alignment(0.0, 1e9, equation(10.0, 20.0));
    assert!(alignment
        .distances_for_station(19.9995)
        .expect("inverse lookup")
        .is_empty());
    assert_eq!(
        alignment
            .probe_at_station(19.9995, 0.0)
            .expect_err("gap")
            .code,
        "LXMLA204"
    );
}

#[test]
fn issue_14048_overflowing_label_difference_is_a_gap_not_a_match() {
    // `station - staAhead` overflows to +/-inf; an infinite candidate made
    // both scaled endpoint tolerances infinite and resolved to the end.
    for (ahead, label) in [(-1e308, 1e308), (1e308, -1e308)] {
        let alignment = line_alignment(0.0, 100.0, equation(50.0, ahead));
        assert!(
            alignment
                .distances_for_station(label)
                .expect("inverse lookup")
                .is_empty(),
            "staAhead {ahead}"
        );
        assert_eq!(
            alignment
                .probe_at_station(label, 0.0)
                .expect_err("overflow is a gap")
                .code,
            "LXMLA204"
        );
    }
}

#[test]
fn issue_14048_far_sta_start_does_not_merge_two_real_matches() {
    // 9.99975 is displayed twice, 5e-4 apart, around the equation at 10. A
    // staStart at -1e9 must not widen the dedupe until they merge.
    let mut with_reset = line_alignment(-1e9, 1e9 + 1000.0, equation(0.0, 0.0));
    let mut second = equation(10.0, 9.9995);
    second.source_id = id("eq:2");
    with_reset.station_equations.push(second);
    let single = line_alignment(-1e9, 1e9 + 1000.0, equation(10.0, 9.9995));
    for alignment in [with_reset, single] {
        let distances = alignment
            .distances_for_station(9.99975)
            .expect("inverse lookup");
        assert_eq!(distances.len(), 2, "{distances:?}");
        assert!(
            (distances[1] - distances[0] - 5e-4).abs() < 1e-6,
            "{distances:?}"
        );
        assert_eq!(
            alignment
                .probe_at_station(9.99975, 0.0)
                .expect_err("duplicate label")
                .code,
            "LXMLA205"
        );
    }
}

fn far_origin_single() -> LandXmlAlignment {
    line_alignment(-1e9, 1e9 + 1000.0, equation(10.0, 9.9995))
}

#[test]
fn issue_14048_slack_does_not_merge_a_label_shown_twice_near_an_equation() {
    // staAhead 9.9995 is displayed at internal 9.9995 (first span, display
    // origin -1e9) and again at 10.0: two real matches 5e-4 apart, even
    // though the first span's 1e-3 slack reaches the equation.
    let alignment = far_origin_single();
    let distances = alignment
        .distances_for_station(9.9995)
        .expect("inverse lookup");
    assert_eq!(distances.len(), 2, "{distances:?}");
    assert!(
        (distances[1] - distances[0] - 5e-4).abs() < 1e-6,
        "{distances:?}"
    );
    assert_eq!(
        alignment
            .probe_at_station(9.9995, 0.0)
            .expect_err("duplicate label")
            .code,
        "LXMLA205"
    );
}

#[test]
fn issue_14048_slack_does_not_split_a_label_shown_once() {
    // 10.00025 is displayed only at internal 10.00075; the first span merely
    // reaches it through its 1e-3 slack, which must not add a second match.
    let alignment = far_origin_single();
    let distances = alignment
        .distances_for_station(10.00025)
        .expect("inverse lookup");
    assert_eq!(distances.len(), 1, "{distances:?}");
    assert!(
        (distances[0] - (1e9 + 10.00075)).abs() < 1e-6,
        "{distances:?}"
    );
    alignment
        .probe_at_station(10.00025, 0.0)
        .expect("one real match");
    // Same with a reset equation at 0: 0.0005 is displayed only past it.
    let mut with_reset = line_alignment(-1e9, 1e9 + 1000.0, equation(0.0, 0.0));
    let mut second = equation(10.0, 9.9995);
    second.source_id = id("eq:2");
    with_reset.station_equations.push(second);
    let distances = with_reset
        .distances_for_station(0.0005)
        .expect("inverse lookup");
    assert_eq!(distances.len(), 1, "{distances:?}");
    assert!(
        (distances[0] - (1e9 + 0.0005)).abs() < 1e-6,
        "{distances:?}"
    );
}

#[test]
fn issue_14104_authored_back_survives_an_exact_match_on_the_next_span() {
    let back = 1e9 + 10.0005;
    let mut alignment = line_alignment(1e9, 100.0, equation(1e9 + 10.0, 1e9));
    alignment.station_equations[0].sta_back = Some(back);
    let boundary = alignment.station_at_distance(10.0).expect("valid equation");
    assert_eq!(boundary.displayed_back, back);
    let hits = alignment.distances_for_station(back).expect("both matches");
    assert_eq!(hits.len(), 2, "{hits:?}");
    assert_eq!(hits[0], 10.0);
    assert!((hits[1] - 20.0005).abs() < 1e-6);
    assert_eq!(
        alignment.probe_at_station(back, 0.0).expect_err("ambiguous").code,
        "LXMLA205"
    );
    assert_eq!(
        alignment.probes_at_station(back, 0.0, 1).expect_err("cap").code,
        "LXMLA230"
    );

    // Without the explicit label the first span only matches by slack.
    alignment.station_equations[0].sta_back = None;
    assert_eq!(
        alignment.distances_for_station(back).expect("unambiguous"),
        &hits[1..]
    );
    // With identical labels on both sides the boundary still counts once.
    alignment.station_equations[0].sta_back = Some(back);
    alignment.station_equations[0].sta_ahead = back;
    assert_eq!(
        alignment.distances_for_station(back).expect("shared point"),
        vec![10.0]
    );

    // On the other side of the tolerance window the label is still
    // displayed at the equation, not at a point 0.5 mm before it.
    alignment.station_equations[0].sta_back = Some(1e9 + 9.9995);
    alignment.station_equations[0].sta_ahead = 2e9;
    assert_eq!(
        alignment.distances_for_station(1e9 + 9.9995).expect("boundary"),
        vec![10.0]
    );
}

#[test]
fn issue_14104_authored_back_preserves_a_distinct_interior_match() {
    // A large display origin permits a label discrepancy wider than the
    // internal boundary window. The preceding span actually shows it too.
    let mut alignment = line_alignment(0.0, 100.0, equation(0.0, 1e9));
    let mut reset = equation(10.0, 0.0);
    reset.source_id = id("eq:2");
    let back = 1e9 + 9.9995;
    reset.sta_back = Some(back);
    alignment.station_equations.push(reset);
    let hits = alignment.distances_for_station(back).expect("two matches");
    assert_eq!(hits, vec![back - 1e9, 10.0]);
    for distance in hits {
        let mapping = alignment.station_at_distance(distance).expect("round trip");
        assert_eq!(mapping.displayed_back, back);
    }
}

#[test]
fn issue_14104_intermediate_display_overflow_is_refused_without_a_back_label() {
    let mut alignment = line_alignment(0.0, 1e308, equation(0.0, 1e308));
    let mut reset = equation(9e307, 0.0);
    reset.source_id = id("eq:2");
    alignment.station_equations.push(reset);
    // The reset leaves a finite trailing span but cannot repair the
    // overflowing display axis on the preceding span.
    assert_eq!(
        alignment.station_at_distance(8.5e307).expect_err("overflow").code,
        "LXMLA228"
    );
    assert_eq!(
        alignment.distances_for_station(0.0).expect_err("overflow").code,
        "LXMLA228"
    );
    alignment.station_equations[0].sta_ahead = 8e307;
    let mapping = alignment.station_at_distance(8.5e307).expect("finite span");
    assert_eq!(mapping.displayed_ahead, 8e307 + 8.5e307);
}

#[test]
fn issue_14048_staback_at_the_tolerance_edge_uses_lookup_arithmetic() {
    // Forward `displayed + dir*(internal-previous)` accepts this staBack
    // (error 1.527e-9 vs slack 1.528e-9), but the inverse lookup candidate
    // misses staInternal by 1.528e-9 and reports a station gap.
    let mut alignment = line_alignment(
        59.15014312068044,
        0.001960604152548353,
        LandXmlStationEquation {
            source_id: id("eq:1"),
            sta_internal: 59.15025254524591,
            sta_ahead: 527.516530056942,
            sta_back: Some(59.15025254524591),
            sta_increment: None,
        },
    );
    alignment.station_equations.push(LandXmlStationEquation {
        source_id: id("eq:2"),
        sta_internal: 59.15118563240676,
        sta_ahead: 1_000_000_031.258_103_6,
        sta_back: Some(527.5174631456304),
        sta_increment: None,
    });
    assert_eq!(
        alignment
            .station_at_distance(0.001042511726318196)
            .expect_err("reject a staBack outside the inverse lookup tolerance")
            .code,
        "LXMLA227"
    );
}

#[test]
fn issue_14048_staback_slack_is_what_the_inverse_lookup_round_trips() {
    // A 1e9-sized previous station must not admit a staBack the inverse
    // lookup at the 0 boundary then cannot find (it would report a gap).
    let mut alignment = line_alignment(-1e9 - 10.0, 1e9 + 1000.0, equation(-1e9, -5e8));
    let mut second = equation(0.0, 0.0);
    second.source_id = id("eq:2");
    second.sta_back = Some(5e8 + 9e-4);
    alignment.station_equations.push(second);
    assert_eq!(
        alignment
            .station_at_distance(10.0)
            .expect_err("staBack off the derived axis")
            .code,
        "LXMLA227"
    );
}

#[test]
fn issue_14048_equation_just_past_the_end_tolerance_is_refused() {
    // `end + tolerance` rounds up past 100000100.0001 while the signed
    // difference from the end exceeds the tolerance: the equation is off
    // the alignment.
    let alignment = line_alignment(1e8, 100.0, equation(100_000_100.000_1, 500.0));
    assert_eq!(
        alignment
            .station_at_distance(50.0)
            .expect_err("equation beyond the end")
            .code,
        "LXMLA207"
    );
}

#[test]
fn issue_14048_point_just_before_an_equation_stays_on_the_back_axis() {
    // Astra repro: separately rounded `<` and `abs() <=` tests both failed at
    // distance 49.9999, mapping it onto the 500 ahead axis.
    let alignment = line_alignment(1e8, 100.0, equation(100_000_050.0, 500.0));
    let mapping = alignment
        .station_at_distance(49.9999)
        .expect("station mapping");
    assert_eq!(mapping.displayed_back, mapping.displayed_ahead);
    assert!(
        (mapping.displayed_ahead - 100_000_049.999_9).abs() < 1e-6,
        "{mapping:?}"
    );
}

#[test]
fn issue_14048_equations_with_overlapping_windows_are_refused() {
    // 0.0015 apart at 1e9 clears a single 1e-3 tolerance, but the two
    // +/- 1e-3 boundary windows overlap: the midpoint would sit on both.
    let alignment = two_equations((1e9 + 10.0, 500.0), (1e9 + 10.0015, 600.0));
    assert_eq!(
        alignment
            .station_at_distance(10.00075)
            .expect_err("overlapping equation windows")
            .code,
        "LXMLA207"
    );
}

#[test]
fn issue_14048_inner_span_hit_stays_inside_its_span_for_large_labels() {
    // A label 5e-4 past the 25..50 span's end (within the 1e9 label
    // tolerance) is that span's end boundary, not a point beyond it.
    let mut alignment = line_alignment(0.0, 100.0, equation(25.0, 1e9));
    let mut second = equation(50.0, 2e9);
    second.source_id = id("eq:2");
    alignment.station_equations.push(second);
    assert_eq!(
        alignment
            .distances_for_station(1e9 + 25.0005)
            .expect("inverse lookup"),
        vec![50.0]
    );
    assert_eq!(
        alignment.distances_for_station(0.0).expect("start label"),
        vec![0.0]
    );
}

#[test]
fn issue_14048_inverse_lookup_has_no_false_gap_for_large_displayed_labels() {
    // Small internal stations, large displayed labels: the rounding error of
    // `station - staAhead` scales with the label, not the internal span.
    for ahead in [1e8, 1e9] {
        let alignment = line_alignment(0.0, 100.3, equation(0.1, ahead));
        let label = alignment
            .station_at_distance(100.3)
            .expect("end label")
            .displayed_ahead;
        let distances = alignment
            .distances_for_station(label)
            .expect("inverse lookup");
        assert_eq!(distances, vec![100.3], "staAhead {ahead}");
        let probe = alignment
            .probe_at_station(label, 0.0)
            .expect("end label resolves, not LXMLA204");
        assert_eq!(probe.geometric_distance, 100.3);
    }
}

#[test]
fn issue_14048_equation_at_authored_end_validates_at_large_station_magnitudes() {
    // staStart + length lands one ULP below staInternal, so an absolute 1e-9
    // refuses an equation sitting exactly on the authored end (LXMLA207).
    let (sta_start, length, sta_internal) = (1e8 + 0.1, 50.3, 1e8 + 50.4);
    let alignment = line_alignment(sta_start, length, equation(sta_internal, 500.0));
    let end = alignment.sta_start + alignment.length;
    assert!(end < sta_internal, "fixture must exercise rounding");
    let mapping = alignment
        .station_at_distance(50.3)
        .expect("equation on the end is on the alignment");
    assert!(mapping.is_equation_boundary, "{mapping:?}");
    assert_eq!(mapping.displayed_ahead, 500.0);
}

#[test]
fn issue_14048_equation_at_start_validates_at_large_station_magnitudes() {
    // An equation authored one ULP before staStart is at the start, not before it.
    let sta_start: f64 = 1e8 + 0.3;
    let at_start = f64::from_bits(sta_start.to_bits() - 1);
    let alignment = line_alignment(sta_start, 100.0, equation(at_start, 500.0));
    let mapping = alignment
        .station_at_distance(0.0)
        .expect("equation at the start is ordered");
    assert!(mapping.is_equation_boundary, "{mapping:?}");
    assert_eq!(mapping.displayed_ahead, 500.0);
}

#[test]
fn issue_14048_equations_closer_than_station_tolerance_are_refused() {
    // Two equations 5e-5 apart at 1e8 are within the scaled boundary tolerance
    // (1e-4), so one internal station would sit on both: refuse, don't guess.
    let mut alignment = line_alignment(1e8, 100.0, equation(1e8 + 10.0, 500.0));
    let mut second = equation(1e8 + 10.0 + 5e-5, 600.0);
    second.source_id = id("eq:2");
    alignment.station_equations.push(second);
    let error = alignment
        .station_at_distance(10.0)
        .expect_err("ambiguous equation boundaries");
    assert_eq!(error.code, "LXMLA207");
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
fn issue_14048_clothoid_nan_residual_at_either_pi_site_is_refused() {
    // Collinear but non-computable: each fixture overflows exactly one PI
    // residual to `inf * 0.0 == NaN`, the other stays finite (0.0).
    // Start tangent: pi.easting - start.easting == +inf.
    let start_site = spiral((0.0, -1e308), (0.0, 1e308), (0.0, -1e307), 9e307);
    // End tangent: pi.easting - end.easting == -inf.
    let end_site = spiral((0.0, 0.0), (0.0, -1e308), (0.0, 1e308), 1e308);
    for segment in [start_site, end_site] {
        let error = segment
            .render_span(2)
            .expect_err("a NaN PI residual must not validate");
        assert_eq!(error.code, "LXMLA217");
    }
}

#[test]
fn issue_14048_inverse_hit_stays_inside_its_span_for_large_labels() {
    // The 1e9 label's tolerance (1e-3) is wider than the internal span's, so
    // a label just short of staAhead lands 5e-4 before the equation unless
    // the candidate is kept inside its own span.
    let alignment = line_alignment(0.0, 100.0, equation(50.0, 1e9));
    let distances = alignment
        .distances_for_station(1e9 - 5e-4)
        .expect("inverse lookup");
    assert_eq!(distances, vec![50.0]);
    let probe = alignment
        .probe_at_station(1e9 - 5e-4, 0.0)
        .expect("boundary probe");
    assert_eq!(probe.geometric_distance, 50.0);
    assert!(probe.station.is_equation_boundary, "{:?}", probe.station);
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
