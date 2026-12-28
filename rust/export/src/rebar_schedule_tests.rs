// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;

const REBAR: &str = include_str!("../../geometry/tests/fixtures/swept_disk_composite_arc_ubar.ifc");
const MAPPED: &str = include_str!("../../geometry/tests/fixtures/swept_disk_trimmed_line.ifc");
const CRANK: &str = include_str!("../../geometry/tests/fixtures/swept_disk_composite_arc_crankbar.ifc");

#[test]
fn issue_6305_preflight_equality_failures_and_mm_geometry() {
    let options = SweptDiskCheckOptions::default();
    let loose = RebarPreflightLimits {
        min_inside_bend_radius_m: 0.0,
        min_straight_segment_length_m: 0.0,
        max_developed_centreline_length_m: Some(10.0),
    };
    let first = build_rebar_schedule_with_preflight(REBAR.as_bytes(), None, &options, &loose).unwrap();
    let sweep = &first.rows[&125].sweeps[0];
    let comparisons = sweep.preflight.as_ref().unwrap().comparisons.as_ref().unwrap();
    let bend = comparisons.iter().find(|item| item.kind == "inside_bend_radius").unwrap();
    let straight = comparisons.iter().filter(|item| item.kind == "straight_segment_length")
        .min_by(|left, right| left.measured_m.total_cmp(&right.measured_m)).unwrap();
    let length = comparisons.iter().find(|item| item.kind == "developed_centreline_length").unwrap();
    assert!((bend.measured_m - 0.087).abs() < 1e-12);
    assert_eq!(bend.segment_index, Some(1));
    let equal = RebarPreflightLimits {
        min_inside_bend_radius_m: bend.measured_m,
        min_straight_segment_length_m: straight.measured_m,
        max_developed_centreline_length_m: Some(length.measured_m),
    };
    let schedule = build_rebar_schedule_with_preflight(REBAR.as_bytes(), None, &options, &equal).unwrap();
    let row = &schedule.rows[&125];
    assert!(row.sweeps[0].preflight.as_ref().unwrap().comparisons.as_ref().unwrap().iter().all(|item| item.passed));
    assert!(!row.authored.contains_key("BarLength"));
    assert!(row.sweeps[0].directrix_metrics.is_some());
    let strict = RebarPreflightLimits {
        min_inside_bend_radius_m: bend.measured_m + 0.001,
        min_straight_segment_length_m: straight.measured_m + 0.001,
        max_developed_centreline_length_m: Some(length.measured_m - 0.001),
    };
    let schedule = build_rebar_schedule_with_preflight(REBAR.as_bytes(), None, &options, &strict).unwrap();
    let failed = schedule.rows[&125].sweeps[0].preflight.as_ref().unwrap().comparisons
        .as_ref().unwrap().iter().filter(|item| !item.passed).collect::<Vec<_>>();
    assert!(failed.iter().any(|item| item.kind == "inside_bend_radius" && item.segment_index.is_some()));
    assert!(failed.iter().any(|item| item.kind == "straight_segment_length" && item.segment_index.is_some()));
    assert!(failed.iter().any(|item| item.kind == "developed_centreline_length" && item.segment_index.is_none()));
    assert!(build_rebar_schedule_with_preflight(CRANK.as_bytes(), None, &options, &loose)
        .unwrap().rows[&79].sweeps[0].preflight.as_ref().unwrap().comparisons.as_ref().unwrap().len() >= 5);
    let line_only = build_rebar_schedule_with_preflight(MAPPED.as_bytes(), None, &options, &loose).unwrap();
    let report = line_only.rows[&50].sweeps[0].preflight.as_ref().unwrap();
    assert!(report.unassessed_reasons.iter().any(|reason| reason.contains("no arc segments")));
    let arc_only = REBAR.replace(
        "#71=IFCCOMPOSITECURVE((#48,#55,#60,#65,#70),.F.);",
        "#71=IFCCOMPOSITECURVE((#55),.F.);",
    );
    let schedule = build_rebar_schedule_with_preflight(arc_only.as_bytes(), None, &options, &loose).unwrap();
    let report = schedule.rows[&125].sweeps[0].preflight.as_ref().unwrap();
    assert!(report.unassessed_reasons.iter().any(|reason| reason.contains("no line segments")));
}

#[test]
fn issue_6305_preflight_explains_missing_modified_and_invalid_inputs() {
    let options = SweptDiskCheckOptions::default();
    let limits = RebarPreflightLimits {
        min_inside_bend_radius_m: 0.0,
        min_straight_segment_length_m: 0.0,
        max_developed_centreline_length_m: None,
    };
    let absent = REBAR.replace("#33,#124,$,$,29.", "#33,$,$,$,29.");
    let row = &build_rebar_schedule_with_preflight(absent.as_bytes(), None, &options, &limits)
        .unwrap().rows[&125];
    assert!(row.sweeps.is_empty());
    assert_eq!(
        row.preflight_skipped_reason.as_deref(),
        Some("no swept-disk source in selected body representation"),
    );
    let modified = MAPPED.replace(
        "#44=IFCSHAPEREPRESENTATION(#16,'Body','AdvancedSweptSolid',(#43));",
        "#1001=IFCBOOLEANRESULT(.UNION.,#43,#43);\n#44=IFCSHAPEREPRESENTATION(#16,'Body','AdvancedSweptSolid',(#1001));",
    );
    let schedule = build_rebar_schedule_with_preflight(modified.as_bytes(), None, &options, &limits).unwrap();
    for sweep in &schedule.rows[&50].sweeps {
        let report = sweep.preflight.as_ref().unwrap();
        assert!(report.skipped_reason.as_ref().unwrap().contains("modified"));
        assert!(report.comparisons.is_none());
    }
    let unsupported = MAPPED.replace(
        "#46=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#10,$,$);",
        "#46=IFCCARTESIANTRANSFORMATIONOPERATOR3DNONUNIFORM($,$,#10,$,$,2.,1.);",
    );
    let schedule = build_rebar_schedule_with_preflight(unsupported.as_bytes(), None, &options, &limits).unwrap();
    let report = schedule.rows[&50].sweeps[0].preflight.as_ref().unwrap();
    assert!(report.skipped_reason.as_ref().unwrap().contains("unsupported"));
    assert!(report.comparisons.is_none());
    for invalid in [f64::NAN, -1.0, f64::INFINITY] {
        let bad = RebarPreflightLimits { min_inside_bend_radius_m: invalid, ..limits };
        assert!(build_rebar_schedule_with_preflight(REBAR.as_bytes(), Some(&HashSet::new()), &options, &bad).is_err());
    }
}

#[test]
fn issue_6305_preflight_assesses_zero_and_negative_inside_bend_radius() {
    let options = SweptDiskCheckOptions::default();
    let limits = RebarPreflightLimits::new(0.0, 0.0, None).unwrap();
    for (outer_radius_mm, expected_m, passed) in [(101.5, 0.0, true), (102.5, -0.001, false)] {
        let file = REBAR.replace(
            "#72=IFCSWEPTDISKSOLID(#71,14.5,$,0.,820.826726273522);",
            &format!("#72=IFCSWEPTDISKSOLID(#71,{outer_radius_mm},$,0.,820.826726273522);"),
        );
        let schedule = build_rebar_schedule_with_preflight(file.as_bytes(), None, &options, &limits).unwrap();
        let sweep = &schedule.rows[&125].sweeps[0];
        let report = sweep.preflight.as_ref().unwrap();
        let bend = report.comparisons.as_ref().unwrap().iter().find(|item|
            item.kind == "inside_bend_radius" && item.segment_index == Some(1)).unwrap();
        assert!((bend.measured_m - expected_m).abs() < 1e-12);
        assert_eq!(bend.passed, passed);
        assert!(!report.unassessed_reasons.iter().any(|reason| reason.contains("inside bend radius")));
        assert!(sweep.checks.findings.iter().any(|finding|
            finding.code == ifc_lite_processing::SweptDiskFindingCode::ArcRadiusNotGreaterThanDiskRadius));
    }
}

#[test]
fn issue_5759_zero_authored_area_is_retained_and_diagnosed() {
    // This authored IFC2X3 fixture uses 0 for CrossSectionArea, not `$`.
    let schedule = build_rebar_schedule(
        REBAR.as_bytes(), None, &SweptDiskCheckOptions::default(),
    ).unwrap();
    let row = &schedule.rows[&125];
    assert_eq!(
        row.authored["CrossSectionArea"].value,
        AuthoredRebarValue::Measure {
            value_file_units: 0.0,
            value_si: 0.0,
            si_unit: "m2",
        },
    );
    assert!(row.diagnostics.iter().any(|message| message ==
        "CrossSectionArea on occurrence: authored zero retained; physical section area is not established"));
}

#[test]
fn issue_6305_preflight_skips_disconnected_and_degenerate_source_paths() {
    use ifc_lite_processing::SweptDiskFindingCode;

    let options = SweptDiskCheckOptions::default();
    let limits = RebarPreflightLimits::new(0.0, 0.0, Some(10.0)).unwrap();
    let cases = [
        (
            REBAR.replace(
                "#56=IFCCARTESIANPOINT((101.5,0.,-423.5));",
                "#56=IFCCARTESIANPOINT((102.5,0.,-423.5));",
            ),
            SweptDiskFindingCode::ConsecutiveGap,
        ),
        (
            REBAR.replace(
                "(IFCPARAMETERVALUE(322.)),.T.,.PARAMETER.",
                "(IFCPARAMETERVALUE(0.0000001)),.T.,.PARAMETER.",
            ),
            SweptDiskFindingCode::ZeroLengthSegment,
        ),
    ];
    for (source, expected) in cases {
        let schedule = build_rebar_schedule_with_preflight(
            source.as_bytes(), None, &options, &limits,
        ).unwrap();
        let sweep = &schedule.rows[&125].sweeps[0];
        assert!(sweep.checks.findings.iter().any(|finding| finding.code == expected));
        if expected == SweptDiskFindingCode::ConsecutiveGap {
            let joins = sweep.checks.findings.iter()
                .filter(|finding| finding.code == SweptDiskFindingCode::ConsecutiveGap)
                .map(|finding| (finding.segment_index, finding.next_segment_index))
                .collect::<Vec<_>>();
            // Moving the middle line's start opens both adjacent joins, one finding per join.
            assert_eq!(joins, [(1, Some(2)), (2, Some(3))]);
        }
        let preflight = sweep.preflight.as_ref().unwrap();
        assert!(preflight.skipped_reason.is_some());
        assert!(preflight.comparisons.is_none());
    }
}

#[test]
fn issue_5759_revit_snowdon_schedule_preserves_authored_and_measured_lengths() {
    // Revit 24.2.0.63 / IFC 24.2.0.63, from the catalogued structural model.
    let Some(content) = crate::test_support::fixture_opt(
        "various/01_Snowdon_Towers_Sample_Structural(1).ifc",
    ) else {
        return; // fixture_opt reports the `pnpm fixtures` command.
    };
    let ids = HashSet::from([132347, 132418, 132562]);
    let schedule = build_rebar_schedule(&content, Some(&ids), &SweptDiskCheckOptions::default())
        .unwrap();
    assert_eq!(schedule.rows.keys().copied().collect::<Vec<_>>(),
        vec![132347, 132418, 132562]);
    assert_eq!(schedule.bar_entity_count, 3);
    assert_eq!(schedule.represented_sweep_count, 3);

    let bar = &schedule.rows[&132347];
    let AuthoredRebarValue::Measure { value_si: authored_m, .. } =
        &bar.authored["BarLength"].value else {
        panic!("Revit BarLength must remain an authored measure");
    };
    let metrics = bar.sweeps[0].directrix_metrics.as_ref().unwrap();
    assert!((authored_m - 3.6068).abs() < 1e-6);
    assert!((metrics.total_length - 3.61642001695).abs() < 1e-6);
    assert_eq!(metrics.segments.len(), 11);
    assert_eq!(metrics.segments.iter().filter(|part| part.bend_angle.is_some()).count(), 5);
    assert!((metrics.total_length - authored_m).abs() > 0.009);
    let preflight = build_rebar_schedule_with_preflight(&content, Some(&ids),
        &SweptDiskCheckOptions::default(), &RebarPreflightLimits {
            min_inside_bend_radius_m: 0.0,
            min_straight_segment_length_m: 0.0,
            max_developed_centreline_length_m: None,
        }).unwrap();
    let report = preflight.rows[&132347].sweeps[0].preflight.as_ref().unwrap();
    assert!(report.skipped_reason.is_none());
    let bend = report.comparisons.as_ref().unwrap().iter().find(|item|
        item.kind == "inside_bend_radius" && item.segment_index == Some(1)).unwrap();
    assert!((bend.measured_m - 0.05715).abs() < 1e-6);
    let straight = report.comparisons.as_ref().unwrap().iter().find(|item|
        item.kind == "straight_segment_length" && item.segment_index == Some(0)).unwrap();
    assert!((straight.measured_m - 0.122300732366).abs() < 1e-6);
    let miter = &preflight.rows[&132562].sweeps[0];
    assert!(miter.checks.findings.iter().any(|finding|
        finding.code == ifc_lite_processing::SweptDiskFindingCode::TangentDiscontinuity));
    assert!(miter.preflight.as_ref().unwrap().skipped_reason.is_none());
    assert_eq!(preflight.rows[&132347].authored["BarLength"].value, bar.authored["BarLength"].value);
}

#[test]
fn issue_5759_keeps_authored_and_derived_lengths_separate() {
    let authored = REBAR.replace(
        "#125=IFCREINFORCINGBAR('0Test0000000000000Ubar',$,'U-bar',$,$,#33,#124,$,$,29.,0.,$,.NOTDEFINED.,$);",
        "#125=IFCREINFORCINGBAR('0Test0000000000000Ubar',$,'U-bar',$,$,#33,#124,'T1','B500B',29.,0.00066,900.,.MAIN.,$);",
    );
    let schedule =
        build_rebar_schedule(authored.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert_eq!(schedule.bar_entity_count, 1);
    assert_eq!(schedule.represented_sweep_count, 1);
    assert!((schedule.length_unit_scale - 0.001).abs() < 1e-12);
    let row = &schedule.rows[&125];
    assert_eq!(row.GlobalId.as_deref(), Some("0Test0000000000000Ubar"));
    assert_eq!(row.Name.as_deref(), Some("U-bar"));
    let serialized = serde_json::to_value(row).unwrap();
    assert_eq!(serialized["GlobalId"], "0Test0000000000000Ubar");
    assert_eq!(serialized["Name"], "U-bar");
    assert!(serialized.get("global_id").is_none());
    assert!(serialized.get("name").is_none());
    assert_eq!(row.authored["Tag"].source, RebarSource::Occurrence);
    assert_eq!(
        row.authored["BarLength"].value,
        AuthoredRebarValue::Measure {
            value_file_units: 900.0,
            value_si: 0.9,
            si_unit: "m",
        }
    );
    // This IFC declares millimetres for LENGTHUNIT but square metres for
    // AREAUNIT. The latter must not be multiplied by the length scale twice.
    assert_eq!(
        row.authored["CrossSectionArea"].value,
        AuthoredRebarValue::Measure {
            value_file_units: 0.00066,
            value_si: 0.00066,
            si_unit: "m2",
        }
    );
    assert!((row.sweeps[0].radius_m - 0.0145).abs() < 1e-12);
    assert!(
        (row.sweeps[0]
            .directrix_metrics
            .as_ref()
            .unwrap()
            .total_length
            - 0.9)
            .abs()
            > 1e-3
    );
    assert!(row.sweeps[0].checks.findings.is_empty());
}

#[test]
fn issue_5759_unresolved_declared_area_unit_does_not_invent_si_area() {
    let source = REBAR
        .replace(
            "#7=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);",
            "#7=IFCCONVERSIONBASEDUNIT($,.AREAUNIT.,'UNKNOWN_AREA',$);",
        )
        .replace("29.,0.,$,.NOTDEFINED.", "29.,0.00066,$,.NOTDEFINED.");
    let schedule =
        build_rebar_schedule(source.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    let row = &schedule.rows[&125];
    assert!(!row.authored.contains_key("CrossSectionArea"));
    assert!(row
        .diagnostics
        .iter()
        .any(|message| message == "CrossSectionArea on occurrence: unresolved project area unit"));
    assert_eq!(row.sweeps.len(), 1);
}

/// EXPORT-DATA-9 (#7775): the length scale comes from the same `ProjectUnits`
/// as the area scale. A length unit with an unusable factor keeps main's
/// value (the data path never refuses) but is no longer silent: the schedule
/// says its lengths are not in metres, as it already does for the area unit.
#[test]
fn export_data_9_unresolved_length_unit_is_diagnosed_not_silent() {
    let source = REBAR.replace(
        "#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);",
        "#6=IFCCONVERSIONBASEDUNIT($,.LENGTHUNIT.,'CUSTOM',#990);\n#990=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(1.E400),#991);\n#991=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);",
    );
    let schedule =
        build_rebar_schedule(source.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert!(
        schedule.diagnostics.iter().any(|message| message.starts_with("project length unit unresolved: ConversionFactor #990")),
        "{:?}",
        schedule.diagnostics
    );
    // A usable millimetre unit stays silent, with the 0.001 scale.
    let clean = build_rebar_schedule(REBAR.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert!(!clean.diagnostics.iter().any(|message| message.starts_with("project length unit")));
    assert_eq!(clean.length_unit_scale, 0.001);
}

#[test]
fn issue_5759_type_fallback_conflict_and_missing_geometry() {
    let source = REBAR.replace("FILE_SCHEMA(('IFC2X3'))", "FILE_SCHEMA(('IFC4'))").replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        "#9000=IFCREINFORCINGBARTYPE('type',$,'Type',$,$,$,$,$,$,.SHEAR.,32.,$,800.,$,'S1',$);\n\
         #9001=IFCRELDEFINESBYTYPE('rel',$,$,$,(#125),#9000);\n\
         ENDSEC;\nEND-ISO-10303-21;",
    );
    let schedule =
        build_rebar_schedule(source.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    let row = &schedule.rows[&125];
    assert_eq!(row.type_id, Some(9000));
    assert_eq!(
        row.authored["NominalDiameter"].source,
        RebarSource::Occurrence
    );
    assert_eq!(row.authored["BarLength"].source, RebarSource::Type);
    assert!(row
        .diagnostics
        .iter()
        .any(|message| message.starts_with("NominalDiameter differs")));

    let absent = source.replace("#33,#124,$,$,29.", "#33,$,$,$,29.");
    let schedule =
        build_rebar_schedule(absent.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert!(schedule.rows[&125].sweeps.is_empty());
    assert!(schedule.rows[&125].geometry_unavailable_reason.is_some());
}

#[test]
fn issue_5759_invalid_first_type_assignment_does_not_hide_valid_type_metadata() {
    let file = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
        #1=IFCREINFORCINGBAR('bar',$,'Bar',$,$,$,$,$,$,$,$,$,$,$);\n\
        #2=IFCREINFORCINGBARTYPE('type',$,'Type',$,$,$,$,$,$,.MAIN.,12.,$,900.,$,$,$);\n\
        #3=IFCREINFORCINGBARTYPE('other',$,'Other',$,$,$,$,$,$,.SHEAR.,16.,$,800.,$,$,$);\n\
        #4=IFCRELDEFINESBYTYPE('invalid',$,$,$,(#1),#99);\n\
        #5=IFCRELDEFINESBYTYPE('valid',$,$,$,(#1),#2);\n\
        #6=IFCRELDEFINESBYTYPE('conflict',$,$,$,(#1),#3);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let schedule = build_rebar_schedule(file, None, &SweptDiskCheckOptions::default()).unwrap();
    let row = &schedule.rows[&1];
    assert_eq!(row.type_id, Some(2));
    assert_eq!(row.authored["BarLength"].source_id, 2);
    assert_eq!(row.authored["BarLength"].value,
        AuthoredRebarValue::Measure { value_file_units: 900.0, value_si: 900.0, si_unit: "m" });
    assert!(row.diagnostics.iter().any(|message| message.contains("assigned type #99")));
    assert!(row.diagnostics.iter().any(|message| message.contains("#2 and #3")));
}

#[test]
fn issue_5759_malformed_type_links_report_lost_authored_bar_length_with_bounded_diagnostics() {
    let prefix = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
        #1=IFCREINFORCINGBAR('bar',$,'Bar',$,$,$,$,$,$,$,$,$,$,$);\n\
        #2=IFCREINFORCINGBARTYPE('type',$,'Type',$,$,$,$,$,$,.MAIN.,12.,$,900.,$,$,$);\n";
    let suffix = "ENDSEC;\nEND-ISO-10303-21;\n";
    let valid = format!("{prefix}#3=IFCRELDEFINESBYTYPE('rel',$,$,$,(#1),#2);\n{suffix}");
    let schedule = build_rebar_schedule(valid.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert_eq!(schedule.rows[&1].authored["BarLength"].source, RebarSource::Type);
    let unreadable_type = valid.replace("900.", "?");
    let schedule = build_rebar_schedule(unreadable_type.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert!(!schedule.rows[&1].authored.contains_key("BarLength"));
    assert!(schedule.diagnostics.iter().any(|message| message == "type #2: cannot decode"));
    assert!(schedule.rows[&1].diagnostics.iter().any(|message| message == "assigned type #2 could not decode"));
    for (related, relating, expected) in [
        ("$", "#2", "RelatedObjects is not a reference list"),
        ("(#1,$)", "#2", "RelatedObjects contains a non-reference"),
        ("(#1)", "$", "RelatingType is not a reference"),
        ("()", "#2", "RelatedObjects is empty"),
    ] {
        let file = format!(
            "{prefix}#3=IFCRELDEFINESBYTYPE('rel',$,$,$,{related},{relating});\n{suffix}"
        );
        let schedule = build_rebar_schedule(file.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
        assert!(!schedule.rows[&1].authored.contains_key("BarLength"));
        assert!(schedule.diagnostics.iter().any(|message| message.contains(expected)));
    }
    let undecodable = format!("{prefix}#3=IFCRELDEFINESBYTYPE('rel',$,$,$,(#1),?);\n{suffix}");
    let schedule = build_rebar_schedule(undecodable.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert!(!schedule.rows[&1].authored.contains_key("BarLength"));
    assert!(schedule.diagnostics.iter().any(|message| message == "type relationship #3: cannot decode"));
    let mut file = prefix.to_string();
    for id in 3..133 {
        file.push_str(&format!("#{id}=IFCRELDEFINESBYTYPE('rel',$,$,$,$,#2);\n"));
    }
    file.push_str(suffix);
    let schedule = build_rebar_schedule(file.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert_eq!(schedule.diagnostics.iter().filter(|message| message.starts_with("type relationship #")).count(), 128);
    assert!(schedule.diagnostics.iter().any(|message| message == "further type-link diagnostics omitted"));
}

/// EXPORT-DATA-26 (#7681): attribute positions are schema-specific. The
/// attribute export resolves the first `FILE_SCHEMA` entry it recognises and
/// fails closed without one; the schedule defaulted to IFC4 instead, so an
/// IFC2X3-layout bar with no declaration read `BarRole` as `PredefinedType`,
/// and it gave up on a declaration whose first entry was unrecognised. Both
/// features must now resolve the same schema, or none.
#[test]
fn export_data_26_schema_resolution_matches_the_attribute_export() {
    let bar = "#1=IFCREINFORCINGBAR('bar',$,'Bar',$,$,$,$,'T1','B500B',12.,113.,1500.,.MAIN.,.PLAIN.);\n";
    let file = |header: &str| format!("ISO-10303-21;\nHEADER;\n{header}ENDSEC;\nDATA;\n{bar}ENDSEC;\nEND-ISO-10303-21;\n");
    let attributes = |ifc: &str| {
        let opts = crate::ModelOptions::default().with_attributes(true);
        let model = crate::build_export_model_with_options(ifc.as_bytes(), &opts);
        let row = model.entities.into_iter().find(|r| r.express_id == 1).expect("bar row");
        row.attributes.into_iter().map(|a| a.name).collect::<HashSet<_>>()
    };

    let undeclared = file("");
    let schedule = build_rebar_schedule(undeclared.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert!(schedule.rows[&1].authored.is_empty(), "{:?}", schedule.rows[&1].authored);
    assert!(schedule.diagnostics.iter().any(|m| m.contains("authored attributes omitted")), "{:?}", schedule.diagnostics);
    assert!(attributes(&undeclared).is_empty());

    let second_entry = file("FILE_SCHEMA(('NOT_A_SCHEMA','IFC2X3'));\n");
    let schedule = build_rebar_schedule(second_entry.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    let row = &schedule.rows[&1];
    assert_eq!(row.authored["BarRole"].value, AuthoredRebarValue::Text { value: "MAIN".into() });
    assert!(!row.authored.contains_key("PredefinedType"));
    let names = attributes(&second_entry);
    assert!(names.contains("BarRole") && !names.contains("PredefinedType"), "{names:?}");
}

#[test]
fn issue_5759_ifc2x3_uses_barrole_not_predefinedtype() {
    let file = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
        #1=IFCREINFORCINGBAR('bar',$,'Bar',$,$,$,$,'T1','B500B',12.,113.,1500.,.MAIN.,.PLAIN.);\n\
        ENDSEC;\nEND-ISO-10303-21;\n";
    let schedule = build_rebar_schedule(file, None, &SweptDiskCheckOptions::default()).unwrap();
    let row = &schedule.rows[&1];
    assert_eq!(
        row.authored["BarRole"].value,
        AuthoredRebarValue::Text {
            value: "MAIN".into()
        }
    );
    assert!(!row.authored.contains_key("PredefinedType"));
    assert!(row.sweeps.is_empty());
}

#[test]
fn issue_5759_reused_mapping_and_csg_operands_remain_occurrence_distinct() {
    let source = MAPPED.replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        "#51=IFCREINFORCINGBAR('0000000000000000000003',$,'Bar 2',$,$,#30,#49,'BAR-2',$,29.,0.,$,.NOTDEFINED.,$);\n\
         ENDSEC;\nEND-ISO-10303-21;",
    );
    let schedule =
        build_rebar_schedule(source.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert_eq!(schedule.bar_entity_count, 2);
    assert_eq!(schedule.represented_sweep_count, 2);
    for id in [50, 51] {
        assert_eq!(schedule.rows[&id].sweeps[0].mapping_path, vec![47]);
        assert_eq!(schedule.rows[&id].sweeps[0].solid_id, 43);
        assert!(schedule.rows[&id].sweeps[0].source.is_some());
    }
    assert_eq!(schedule.rows[&50].sweeps[0].source,
        schedule.rows[&51].sweeps[0].source);

    let modified = MAPPED.replace(
        "#44=IFCSHAPEREPRESENTATION(#16,'Body','AdvancedSweptSolid',(#43));",
        "#1001=IFCBOOLEANRESULT(.UNION.,#43,#43);\n\
         #44=IFCSHAPEREPRESENTATION(#16,'Body','AdvancedSweptSolid',(#1001));",
    );
    let schedule =
        build_rebar_schedule(modified.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    let sweeps = &schedule.rows[&50].sweeps;
    assert_eq!(sweeps.len(), 2);
    assert_eq!(
        [sweeps[0].occurrence_index, sweeps[1].occurrence_index],
        [0, 1]
    );
    assert!(sweeps
        .iter()
        .all(|sweep| sweep.source_modified && sweep.checks.source_modified));
    assert_eq!(sweeps[0].source, sweeps[1].source);
}

#[test]
fn issue_5759_invalid_authored_measures_are_reported_and_omitted() {
    let source = REBAR.replace("29.,0.,$,.NOTDEFINED.", "0.,-1.,0.,.NOTDEFINED.");
    let schedule =
        build_rebar_schedule(source.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    let row = &schedule.rows[&125];
    for name in ["NominalDiameter", "CrossSectionArea", "BarLength"] {
        assert!(!row.authored.contains_key(name));
        assert!(row
            .diagnostics
            .iter()
            .any(|message| message.starts_with(name)));
    }
    assert_eq!(row.sweeps.len(), 1);
}

#[test]
fn issue_5759_type_relation_work_budget_acts_and_reports() {
    let refs = vec!["#999"; MAX_TYPE_RELATION_REFERENCES].join(",");
    let source = format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
         #1=IFCREINFORCINGBAR('bar',$,'Bar',$,$,$,$,$,$,12.,$,$,.MAIN.,$);\n\
         #2=IFCREINFORCINGBARTYPE('type',$,'Type',$,$,$,$,$,$,.MAIN.,12.,$,900.,$,$,$);\n\
         #3=IFCRELDEFINESBYTYPE('rel',$,$,$,({refs},#1),#2);\n\
         ENDSEC;\nEND-ISO-10303-21;\n"
    );
    let schedule =
        build_rebar_schedule(source.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert_eq!(schedule.rows[&1].type_id, None);
    assert!(schedule
        .diagnostics
        .iter()
        .any(|message| message.contains("work budget")));
}

#[test]
fn unreadable_project_is_not_a_conversion_factor_15025() {
    let source = REBAR.replace("(#21),#15);", "(#21),#999);");
    let schedule = build_rebar_schedule(source.as_bytes(), None, &SweptDiskCheckOptions::default()).unwrap();
    assert!(schedule.diagnostics.iter().any(|message| {
        message.contains("length unit cannot be read") && message.contains("IfcProject #22")
    }), "{:?}", schedule.diagnostics);
    assert!(!schedule.diagnostics.iter().any(|message| message.contains("ConversionFactor #22")));
}
