// SPDX-License-Identifier: MPL-2.0
use super::*;

fn tolerances() -> Value {
    crate::tolerances::registered().unwrap()
}

fn tetrahedron(scale: f64) -> Metrics {
    let mut measured = Metrics::default();
    measured
        .add_mesh(
            &[
                [0., 0., 0.],
                [scale, 0., 0.],
                [0., scale, 0.],
                [0., 0., scale],
            ],
            &[0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
        )
        .unwrap();
    measured
}

// #8183: all input coordinates are finite and every edge has two faces, yet
// finite arithmetic overflows. Curved/report-only comparisons must fail too.
#[test]
fn nonfinite_mesh_measurements_fail_the_comparison_gate() {
    let invalid = tetrahedron(1e200);
    assert_eq!(invalid.defects, 0);
    assert!(!invalid.volume.is_finite());
    for curved in [false, true] {
        let mut report = Report::default();
        report.check_measurements(
            false,
            "overflow:1",
            curved,
            false,
            &invalid,
            Some(&invalid),
            Some(&invalid),
            Some((1. / 6., None)),
            &tolerances(),
            false,
        );
        assert!(
            !report.violations.is_empty(),
            "nonfinite measurements must fail, curved={curved}"
        );
        assert_eq!(
            report.summary()["maximumDeviations"]["sourceVolumeRelative"],
            "infinite"
        );
    }
}

// #8183: checks apply to every compared quantity, including report-only exact
// curved metrics and source bounds; this is the violations list --gate reads.
#[test]
fn nonfinite_deviations_are_violations_in_every_comparison_channel() {
    let valid = tetrahedron(1.);
    for curved in [false, true] {
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            for channel in 0..5 {
                let mut actual = valid.clone();
                let mut rounded = valid.clone();
                let mut exact = valid.clone();
                let mut source = (valid.volume, Some(valid.bbox));
                match channel {
                    0 => source.0 = bad,
                    1 => {
                        rounded.volume = bad;
                        exact.volume = bad;
                    }
                    2 => {
                        rounded.area = bad;
                        exact.area = bad;
                    }
                    3 => {
                        rounded.bbox[0] = bad;
                        exact.bbox[0] = bad;
                    }
                    4 => {
                        actual.bbox[0] = bad;
                        source.1.as_mut().unwrap()[0] = bad;
                    }
                    _ => unreachable!(),
                }
                let mut report = Report::default();
                report.check_measurements(
                    false,
                    "invalid:1",
                    curved,
                    false,
                    &actual,
                    Some(&rounded),
                    Some(&exact),
                    Some(source),
                    &tolerances(),
                    false,
                );
                // Channels 1-4 also raise a nonfinite measurement; require the
                // deviation check itself, so removing it cannot pass.
                assert!(
                    report
                        .violations
                        .iter()
                        .any(|v| v.contains("nonfinite") && v.contains("deviation")),
                    "channel={channel}, bad={bad}, curved={curved}: {:?}",
                    report.violations
                );
            }
        }
    }
    let mut report = Report::default();
    report.check_measurements(
        false,
        "valid:1",
        false,
        false,
        &valid,
        Some(&valid),
        Some(&valid),
        Some((valid.volume, Some(valid.bbox))),
        &tolerances(),
        false,
    );
    assert!(report.violations.is_empty());
}

// #7955 CUT-0 Round 3: closed tetrahedra supply independently known V=s^3/6.
// Exact is deliberately a different solid; no product-specific exception exists.
#[test]
fn exact_defect_when_retained_matches_source_but_exact_does_not() {
    let actual = tetrahedron(1.);
    let exact = tetrahedron(1.01);
    let mut report = Report::default();
    report.check_measurements(false, "fixture:1", false, false, &actual, Some(&actual), Some(&exact),
        Some((1. / 6., Some([0., 0., 0., 1., 1., 1.]))), &tolerances(), false);
    assert!(report.violations.is_empty(), "{:?}", report.violations);
    let summary = report.summary();
    let defects = summary["exact_defect"].as_array().unwrap();
    assert_eq!(defects.len(), 1);
    let defect = &defects[0];
    assert_eq!(defect["classification"], "exact_defect");
    assert_eq!(defect["product"], "fixture:1");
    assert_eq!(defect["retainedVsSourceVolumeRelative"], 0.);
    assert_eq!(defect["exactVsSourceVolumeRelative"], relative(exact.volume, 1. / 6.));
    assert_eq!(defect["retainedVsExact"]["volumeRelative"], relative(actual.volume, exact.volume));
    assert_eq!(defect["retainedVsExact"]["areaRelative"], relative(actual.area, exact.area));
    assert_eq!(defect["retainedVsExact"]["bboxMetres"], bbox_deviation(&actual.bbox, &exact.bbox));
}

#[test]
fn exact_report_only_waiver_is_listed_in_the_summary() {
    let actual = tetrahedron(1.);
    let exact = tetrahedron(1.2);
    let mut report = Report::default();
    // No source oracle: the exact gate would violate, but the waiver defers it.
    report.check_measurements(false, "fixture:w", false, false, &actual, Some(&actual), Some(&exact),
        None, &tolerances(), true);
    assert!(report.violations.is_empty(), "{:?}", report.violations);
    let summary = report.summary();
    let waived = summary["exact_report_only"].as_array().unwrap();
    assert_eq!(waived.len(), 1);
    assert_eq!(waived[0]["classification"], "exact_report_only");
    assert_eq!(waived[0]["product"], "fixture:w");
    assert_eq!(waived[0]["retainedVsExact"]["volumeRelative"], relative(actual.volume, exact.volume));
    assert!(summary["exact_defect"].as_array().unwrap().is_empty());
    // Without the waiver nothing is listed and the gate violates.
    let mut gated = Report::default();
    gated.check_measurements(false, "fixture:g", false, false, &actual, Some(&actual), Some(&exact),
        None, &tolerances(), false);
    assert!(gated.summary()["exact_report_only"].as_array().unwrap().is_empty());
    assert!(!gated.violations.is_empty());
}

#[test]
fn exact_gate_still_violates_when_retained_fails_source_7955() {
    let actual = tetrahedron(1.02);
    let exact = tetrahedron(1.01);
    let mut report = Report::default();
    report.check_measurements(false, "fixture:2", false, false, &actual, Some(&actual), Some(&exact),
        Some((1. / 6., None)), &tolerances(), false);
    assert!(report.exact_defects.is_empty());
    assert!(report.violations.iter().any(|v| v.contains("source volume deviation")));
    for key in ["volumeRelative", "areaRelative", "bboxMetres"] {
        assert!(report.violations.iter().any(|v| v.contains(&format!("exact {key} deviation"))));
    }
}

#[test]
fn exact_gate_still_violates_without_a_source_oracle_7955() {
    let actual = tetrahedron(1.);
    let exact = tetrahedron(1.01);
    let mut report = Report::default();
    report.check_measurements(false, "fixture:3", false, false, &actual, Some(&actual), Some(&exact), None, &tolerances(), false);
    assert!(report.exact_defects.is_empty());
    for key in ["volumeRelative", "areaRelative", "bboxMetres"] {
        assert!(report.violations.iter().any(|v| v.contains(&format!("exact {key} deviation"))));
    }
}

#[test]
fn exact_agrees_with_source_so_area_disagreement_still_violates_7955() {
    // Equal-volume tetrahedra with different aspect ratios: source volume alone
    // cannot disprove exact here, so it must not suppress the area/bbox gates.
    let actual = tetrahedron(1.);
    let mut exact = Metrics::default();
    exact.add_mesh(&[[0.,0.,0.], [2.,0.,0.], [0.,0.5,0.], [0.,0.,1.]],
        &[0,2,1, 0,1,3, 1,2,3, 2,0,3]).unwrap();
    let mut report = Report::default();
    report.check_measurements(false, "fixture:4", false, false, &actual, Some(&actual), Some(&exact),
        Some((1. / 6., None)), &tolerances(), false);
    assert!(report.exact_defects.is_empty());
    assert!(report.violations.iter().any(|v| v.contains("exact areaRelative deviation")));
}

#[test]
fn exact_defect_does_not_relax_source_bounds_or_closure_7955() {
    let valid = tetrahedron(1.);
    let exact = tetrahedron(1.01);
    for channel in 0..2 {
        let mut actual = valid.clone();
        let mut bounds = valid.bbox;
        if channel == 0 { bounds[3] = 2.; } else { actual.defects = 1; }
        let mut report = Report::default();
        report.check_measurements(false, "fixture:5", false, false, &actual, Some(&valid), Some(&exact),
            Some((1. / 6., Some(bounds))), &tolerances(), false);
        let reason = if channel == 0 { "source bbox deviation" } else { "closure defects" };
        assert!(report.violations.iter().any(|v| v.contains(reason)));
    }
}

// #7955 M9 source authority is gated; exact survey-coordinate f32 is report-only.
#[test]
fn type_product_source_gate_rejects_wrong_volume_without_gating_exact_deviation() {
    let valid = tetrahedron(1.);
    let exact = tetrahedron(2.);
    let mut report = Report::default();
    report.check_measurements(false, "type:1", false, true, &valid, Some(&valid), Some(&exact),
        Some((valid.volume, Some(valid.bbox))), &tolerances(), false);
    assert!(report.violations.is_empty(), "{:?}", report.violations);
    report.check_measurements(false, "type:1", false, true, &valid, Some(&valid), Some(&exact),
        Some((2.*valid.volume, Some(valid.bbox))), &tolerances(), false);
    assert!(report.violations.iter().any(|v| v.contains("source volume deviation")));
}

// #7955/M8: report-only exact geometry must not waive source or closure gates.
#[test]
fn m8_report_only_exact_still_gates_source_volume_bounds_and_closure() {
    let actual = tetrahedron(1.);
    let exact = tetrahedron(2.);
    for defect in 0..5 {
        let mut measured = actual.clone();
        let mut source = (actual.volume, Some(actual.bbox));
        match defect {
            1 => source.0 *= 2.,
            2 => source.1.as_mut().unwrap()[0] -= 1.,
            3 => measured.defects = 1,
            4 => measured.volume = f64::NAN,
            _ => {},
        }
        let mut report = Report::default();
        report.check_measurements(false, "m8:72245", false, false, &measured, Some(&measured), Some(&exact),
            Some(source), &tolerances(), true);
        assert_eq!(report.violations.is_empty(), defect == 0, "defect={defect}");
    }
    let mut report = Report::default();
    // An unflagged product with no source that disproves exact keeps the exact gate.
    report.check_measurements(false, "ordinary:1", false, false, &actual, Some(&actual), Some(&exact),
        None, &tolerances(), false);
    assert!(report.violations.iter().any(|message| message.contains("exact")));
}

// #3641: the harness must gate the cut result, including a smaller valid bbox.
#[test]
fn m8_convex_opening_expectation_rejects_wrong_volume_and_escaped_bbox() {
    let path = std::path::Path::new("rust/processing/tests/fixtures/issue_3641_voiding_trap.ifc");
    let bytes = include_bytes!("../../../processing/tests/fixtures/issue_3641_voiding_trap.ifc");
    let sources = ifc_lite_processing::extract_analytic_quantity_sources(bytes, None);
    let mut decoder = ifc_lite_core::EntityDecoder::with_index(bytes, ifc_lite_core::build_entity_index(bytes));
    let t = crate::tolerances::registered().unwrap();
    let expected = crate::source::retraced_opening(path, &sources, &mut decoder, &t).unwrap().unwrap();
    let volume = expected.result_volume.unwrap();
    let bbox = expected.host_bbox.unwrap();
    for defect in 0..3 {
        let mut actual = Metrics { volume, area: 0., bbox, defects: 0, ..Default::default() };
        match defect {
            1 => actual.volume *= 1.001,
            2 => actual.bbox[0] -= 1.,
            _ => actual.bbox[0] += 0.001,
        }
        let mut violations = Vec::new();
        crate::openings::check_opened("M8 slab", &actual, Some(&expected), &t, &mut violations);
        assert_eq!(violations.is_empty(), defect == 0, "defect={defect}: {violations:?}");
    }
}

/// #7955: an oracle with no expectation is counted, by family and reason, and stays gated.
#[test]
fn unverified_rows_are_counted_and_never_leave_the_violations() {
    let mut report = Report::default();
    report.unverified.push(json!({"product": "m:1", "family": "layerSourceAvailable", "gated": true, "reason": "l_opening_cuts"}));
    report.unverified.push(json!({"product": "m:2", "family": "layerSourceAvailable", "gated": true, "reason": "l_opening_cuts"}));
    report.unverified.push(json!({"product": "m:3", "family": "clipSectionMixedSubtree", "gated": false, "reason": null}));
    let summary = report.summary();
    assert_eq!(summary["unverified"]["count"], 3);
    assert_eq!(summary["unverified"]["gated"], 2);
    assert_eq!(summary["unverified"]["byFamily"]["layerSourceAvailable"]["l_opening_cuts"], 2);
    assert_eq!(summary["unverified"]["byFamily"]["clipSectionMixedSubtree"]["unnamed"], 1);
    use super::super::checks::OracleResult;
    let gap = |family| OracleResult { family, ..Default::default() };
    assert!(says_unverified("layerSourceAvailable", &[]));
    assert!(says_unverified("bounded_curved_volume_unavailable", &[]));
    assert!(says_unverified("clipSectionMixedSubtree", &[gap("clipPart")]));
    assert!(!says_unverified("clipSectionMixedSubtree", &[gap("bounded_section_volume")]), "M6 has the section M5 lacks");
    assert!(says_unverified("clipSectionMixedSubtree", &[gap("clipSectionVolumeRelative")]), "another part's section is not this part's");
    assert!(!says_unverified("faceKeys", &[]));
}

/// A face-set closure row whose source was never read claims neither rows open nor closed.
#[test]
fn an_unread_face_set_source_is_its_own_bucket() {
    let mut report = Report::default();
    report.closure_on_open_source.push(json!({"product": "m:1", "meshDefects": 3, "sourceOpenEdges": 0., "closed": ""}));
    report.closure_on_open_source.push(json!({"product": "m:2", "meshDefects": 3, "sourceOpenEdges": 0., "closed": "TRUE"}));
    let counts = &report.summary()["closureDefectsOnFaceSets"]["byDeclaredClosed"];
    assert_eq!(counts[" sourceRowsUnread"], 1, "{counts}");
    assert_eq!(counts["TRUE sourceRowsClosed"], 1, "{counts}");
}

/// Each named closure outcome lists only its own products, so count and products agree.
#[test]
fn closure_outcomes_list_only_their_own_products_7955() {
    let mut report = Report::default();
    for (classification, product) in [("zero_area_row_closure", "m:1"), ("dropped_triangle_closure", "m:2"), ("dropped_triangle_closure", "m:3")] {
        report.zero_area_row_closure.push(json!({"classification": classification, "product": product, "edges": 3}));
    }
    let summary = report.summary();
    for (key, count) in [("zeroAreaRowClosure", 1), ("droppedTriangleClosure", 2)] {
        assert_eq!(summary[key]["count"], count, "{key}");
        assert_eq!(summary[key]["products"].as_array().map(Vec::len), Some(count), "{key}");
    }
}

/// #14048: a wall the analytic walk omitted (its per-product work ran out) and that published
/// with no other source check is unverified, named by the walk's final diagnostic for it.
#[test]
fn an_analytic_omission_reaches_unverified_14048() {
    let text = include_bytes!("../../../../tests/fixtures/synthetic-retained/f-c-extrusion.ifc");
    let mut sources = ifc_lite_processing::extract_analytic_quantity_sources(text, None);
    let walk = "product #12: representation items exceed work budget";
    sources.extrusion_definitions.diagnostics.push("product #12: extrusion instances exceed total output budget".into());
    sources.swept_disk_descriptions.diagnostics.push(walk.into());
    sources.extrusion_definitions.diagnostics.push("product #123: representation items exceed work budget".into());
    let mut report = Report::default();
    report.record_analytic_omission("m:12", &sources, 12, false);
    // Another product's diagnostic is not this one's, and a checked source needs no row.
    report.record_analytic_omission("m:1", &sources, 1, false);
    report.record_analytic_omission("m:123", &sources, 123, true);
    let summary = report.summary();
    assert_eq!(summary["unverified"]["count"], 1, "{}", summary["unverified"]);
    assert_eq!(summary["unverified"]["byFamily"]["analyticSourceOmitted"][walk], 1);
    assert_eq!(summary["unverified"]["gated"], 0, "report-only: the gates are unchanged");
    assert!(report.violations.is_empty());
}

/// A closed axis-aligned box from `lo` to `hi`, outward (or inside out with `inverted`).
fn cuboid_mesh(lo: f64, hi: f64, inverted: bool) -> (Vec<[f64; 3]>, Vec<u32>) {
    let points = (0..8).map(|i| [if i & 1 == 0 { lo } else { hi }, if i & 2 == 0 { lo } else { hi }, if i & 4 == 0 { lo } else { hi }]).collect();
    let mut triangles = vec![0, 2, 1, 1, 2, 3, 4, 5, 6, 5, 7, 6, 0, 1, 4, 1, 5, 4, 2, 6, 3, 3, 6, 7, 0, 4, 2, 2, 4, 6, 1, 3, 5, 3, 7, 5];
    if inverted { for t in triangles.chunks_exact_mut(3) { t.swap(1, 2); } }
    (points, triangles)
}

fn cuboid(lo: f64, hi: f64, inverted: bool) -> Metrics {
    let (points, triangles) = cuboid_mesh(lo, hi, inverted);
    let mut measured = Metrics::default();
    measured.add_mesh(&points, &triangles).unwrap();
    measured
}

/// Gate changes approved by Louis (signed volume, #14048): an inside-out solid used to
/// read as its absolute volume and pass the source and exact volume gates. It now fails.
#[test]
fn an_inside_out_solid_fails_the_volume_gates_14048() {
    let outward = cuboid(0., 2., false);
    assert!((outward.volume - 8.).abs() < 1e-12);
    let inverted = cuboid(0., 2., true);
    assert_eq!((inverted.defects, inverted.volume), (0, -outward.volume));
    let mut report = Report::default();
    report.check_measurements(false, "m:1", false, false, &inverted, Some(&inverted), Some(&outward), Some((8., None)), &tolerances(), false);
    assert!(report.violations.iter().any(|v| v.contains("source volume deviation")), "{:?}", report.violations);
    assert!(report.violations.iter().any(|v| v.contains("exact volumeRelative deviation")), "{:?}", report.violations);
}

/// The other side of the same change: a correctly oriented hollow solid published as an
/// outward shell and its inward-facing cavity shell measures outer minus cavity and passes.
/// The absolute volume added the cavity instead and failed it.
#[test]
fn a_correctly_oriented_solid_with_a_cavity_still_passes_14048() {
    let mut hollow = cuboid(0., 3., false);
    assert!((cuboid(1., 2., true).volume + 1.).abs() < 1e-12, "an inward cavity shell measures negative");
    let (points, inward) = cuboid_mesh(1., 2., true);
    hollow.add_mesh(&points, &inward).unwrap();
    assert_eq!(hollow.defects, 0);
    assert!((hollow.volume - 26.).abs() < 1e-12, "outer 27 minus cavity 1, not 28: {}", hollow.volume);
    let mut report = Report::default();
    report.check_measurements(false, "m:2", false, false, &hollow, Some(&hollow), Some(&hollow), Some((26., Some([0., 0., 0., 3., 3., 3.]))), &tolerances(), false);
    assert!(report.violations.is_empty(), "{:?}", report.violations);
    assert!(report.universe_mismatch.is_empty());
}
