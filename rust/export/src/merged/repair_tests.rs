// SPDX-License-Identifier: MPL-2.0
//! Compare the deferred writer with the original whole-section passes (#13905).
use super::*;
use crate::merged::{export_merged_models_to_writer, header, output::Body};
use std::io::{self, Write};

fn reference(
    models: &[MergedModel<'_>],
    opts: &MergedOptions,
) -> io::Result<(String, MergedStats)> {
    let schema = header::output_schema(models, opts);
    let setup = MergeSetup::new(models, opts, &schema);
    let mut run = MergeRun::new(&schema);
    let mut body = Body::default();
    let mut stats = MergedStats::new(models.len());
    stats.dropped_container_count = setup.drop_plan.as_ref().map_or(0, |p| p.count);
    for i in 0..models.len() {
        if !run.merge_model(&setup, i, &mut body, &mut stats)? {
            break;
        }
    }
    warnings::push_merge_warnings(
        &mut stats,
        &run.federated_units,
        run.refused_refs_total,
        run.unrepresented_types_kept,
        &schema,
    );
    let mut text = header::merged_header(opts, &schema);
    let data = text.len();
    body.append(&mut text);
    let retyped = warnings::finish_merged_output(
        &mut text,
        &mut stats,
        &schema,
        &run.slot_fill,
        &mut run.checks,
        run.parents,
        &mut run.kept_apart,
        &run.upgrade,
        &run.dropped_shapes,
        run.offset,
        data,
    )?;
    stats
        .warnings
        .extend(run.kept_apart.warnings([&text[data..]], &retyped));
    Ok((text, stats))
}

#[derive(Default)]
struct Sink {
    bytes: Vec<u8>,
    flushes: usize,
    fail: Option<io::ErrorKind>,
}

impl Write for Sink {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if self.fail == Some(io::ErrorKind::BrokenPipe) {
            return Err(io::ErrorKind::BrokenPipe.into());
        }
        // BufWriter forwards a single file-sized write directly to this sink.
        // Each generated fixture exceeds its buffer, but individual rows do not.
        assert!(buf.len() <= 1 << 20, "whole section sent as one write");
        self.bytes.extend_from_slice(buf);
        Ok(buf.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        if self.fail == Some(io::ErrorKind::PermissionDenied) {
            return Err(io::ErrorKind::PermissionDenied.into());
        }
        self.flushes += 1;
        Ok(())
    }
}

fn model(schema: &str, data: &str) -> String {
    format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;\n")
}

fn varying() -> String {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../tests/fixtures/structural_carriers_parity.json"
    ))
    .unwrap();
    let sample = fixture["cases"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| {
            entry["why"]
                .as_str()
                .unwrap()
                .starts_with("a converted varying action:")
        })
        .unwrap();
    model(
        "IFC2X3",
        &format!(
            "{}\n{}",
            fixture["owner"].as_str().unwrap(),
            sample["data"].as_str().unwrap()
        ),
    )
}

fn compare(source: &str, target: &str, marker: &str) {
    compare_models(source, &[], target, marker);
}

fn compare_models(source: &str, rest: &[&str], target: &str, marker: &str) {
    let payload = "x".repeat(48 * 1024);
    let padding: String = (1000..1024)
        .map(|id| format!("#{id}=IFCMATERIAL('{payload}');\n"))
        .collect();
    let padded = source.replace("DATA;\n", &format!("DATA;\n{padding}"));
    let opts = MergedOptions {
        schema: Some(target.into()),
        ..Default::default()
    };
    let mut models = vec![MergedModel::new(padded.as_bytes())];
    models.extend(
        rest.iter()
            .map(|source| MergedModel::new(source.as_bytes())),
    );
    let (text, expected) = reference(&models, &opts).unwrap();
    assert!(text.len() > 1 << 20);
    if marker == "#20=IFCGRID(" {
        assert!(!text.contains("#40=") && !text.contains("#30="));
    }
    assert!(text.contains(marker), "repair did not run: {marker}");
    let mut sink = Sink::default();
    let actual = export_merged_models_to_writer(&models, &opts, &mut sink).unwrap();
    assert_eq!(sink.flushes, 1);
    assert!(sink.bytes == text.as_bytes(), "STEP mismatch for {marker}");
    assert_eq!(actual.models, expected.models);
    assert_eq!(actual.written, expected.written);
    assert_eq!(actual.warnings, expected.warnings);
    assert_eq!(actual.federated_model_count, expected.federated_model_count);
    assert_eq!(actual.unmerged_model_count, expected.unmerged_model_count);
    assert_eq!(actual.unit_rescale_required, expected.unit_rescale_required);
    assert_eq!(
        actual.dropped_container_count,
        expected.dropped_container_count
    );
}

const TYPED: &str = "#1=IFCMATERIAL('B',$,$);\n#2=IFCGENERALMATERIALPROPERTIES(#1,$,$,42.);";

#[test]
fn deferred_upgrades_write_in_chunks_13905() {
    compare(
        &model("IFC2X3", TYPED),
        "IFC4",
        "IFCPROPERTYSINGLEVALUE('MassDensity'",
    );
    compare(
        include_str!("../../tests/fixtures/schema_calendar_dates.ifc"),
        "IFC4",
        "'2024-02-29'",
    );
    compare(
        include_str!("../../tests/fixtures/schema_duration_timeunit.ifc"),
        "IFC4",
        "'PT600S'",
    );
    compare(
        include_str!("../../tests/fixtures/schema_unrooted_upgrade.ifc"),
        "IFC4",
        "#4=IFCGEOMETRICCURVESET((#5));",
    );
    compare(&varying(), "IFC4", "IFCSTRUCTURALLOADCONFIGURATION(");
}

#[test]
fn shared_placement_and_direct_styles_write_in_chunks_13905() {
    let source = model("IFC2X3", "#1=IFCLOCALPLACEMENT($,$);\n#2=IFCWALL('a',$,$,$,$,#1,$,$);\n#3=IFCSLAB('b',$,$,$,$,#1,$,$);\n#4=IFCSURFACESTYLE('s',.BOTH.,());\n#5=IFCSTYLEDITEM($,(#4),'d');");
    compare(
        &source,
        "IFC2X3",
        "#1024=IFCPRESENTATIONSTYLEASSIGNMENT((#4));",
    );
    compare(&source, "IFC2X3", "#1025=IFCLOCALPLACEMENT($,$);");
}

#[test]
fn deferred_io_and_refusal_13905() {
    let opts = MergedOptions {
        schema: Some("IFC4".into()),
        ..Default::default()
    };
    let typed = model("IFC2X3", TYPED);
    for kind in [io::ErrorKind::BrokenPipe, io::ErrorKind::PermissionDenied] {
        let mut sink = Sink {
            fail: Some(kind),
            ..Default::default()
        };
        let result =
            export_merged_models_to_writer(&[MergedModel::new(typed.as_bytes())], &opts, &mut sink);
        assert_eq!(result.err().unwrap().kind(), kind);
    }
    let invalid = varying()
        .replace(",#15,#11,.GLOBAL_COORDS.", ",#15,#9999,.GLOBAL_COORDS.")
        .replace(",#17,(#19,#18)", ",$,$");
    let models = [MergedModel::new(invalid.as_bytes())];
    let expected = reference(&models, &opts)
        .err()
        .expect("missing applied load");
    let mut bytes = Vec::new();
    let error = export_merged_models_to_writer(&models, &opts, &mut bytes)
        .err()
        .unwrap();
    assert_eq!(error.kind(), expected.kind());
    assert_eq!(error.to_string(), expected.to_string());
    assert!(bytes.is_empty());
}

const GRID: &str = "#1=IFCCARTESIANPOINT((0.,0.));
#2=IFCCARTESIANPOINT((12.,0.));
#3=IFCCARTESIANPOINT((0.,8.));
#4=IFCPOLYLINE((#1,#2));
#5=IFCPOLYLINE((#1,#3));
#6=IFCGRIDAXIS('A',#4,.T.);
#7=IFCGRIDAXIS('1',#5,.T.);
#20=IFCGRID('2$abcdefghijklmnopqrst1',$,$,$,$,$,$,(#7),(#6),$);
#30=IFCVIRTUALGRIDINTERSECTION((#7,#6),(4.,5.));
#40=IFCGRIDPLACEMENT(#30,$);
";

#[test]
fn grid_lift_free_and_orphan_13905() {
    for (x, marker) in [
        ("0.", "#50=IFCGRIDPLACEMENT(#30,$);"),
        ("2.", "#1024=IFCCARTESIANPOINT("),
    ] {
        let records = format!("{GRID}#48=IFCCARTESIANPOINT(({x},0.,0.));\n#49=IFCAXIS2PLACEMENT3D(#48,$,$);\n#50=IFCLOCALPLACEMENT(#40,#49);\n#51=IFCCOLUMN('c',$,$,$,$,#50,$,$);");
        compare(&model("IFC2X3", &records), "IFC2X3", marker);
    }
    compare(&model("IFC2X3", GRID), "IFC2X3", "#20=IFCGRID(");
}

#[test]
fn temporal_downgrades_13905() {
    for (source, marker) in [
        (
            include_bytes!("../../tests/fixtures/schema_calendar_dates.ifc").as_slice(),
            "IFCCALENDARDATE(29,2,2024)",
        ),
        (
            include_bytes!("../../tests/fixtures/schema_duration_timeunit.ifc").as_slice(),
            ",10.,",
        ),
    ] {
        let upgraded = crate::export_step(
            source,
            &crate::StepOptions {
                schema: Some("IFC4".into()),
                ..Default::default()
            },
        )
        .unwrap();
        compare(&upgraded, "IFC2X3", marker);
    }
}

#[test]
fn omitted_first_model_and_generated_property_13905() {
    compare_models(
        include_str!("../../tests/fixtures/schema_unrooted_upgrade.ifc"),
        &[
            &model("IFC2X3", TYPED),
            include_str!("../../tests/fixtures/schema_calendar_dates.ifc"),
        ],
        "IFC4",
        "IFCPROPERTYSINGLEVALUE('MassDensity'",
    );
}

#[test]
fn style_projection_excludes_wrapped_items_13905() {
    let records = b"#1=IFCSURFACESTYLE('s',.BOTH.,());\n#2=IFCPRESENTATIONSTYLEASSIGNMENT((#1));\n#3=IFCSTYLEDITEM($,(#2),'wrapped');\n#4=IFCSTYLEDITEM($,(#1),'direct');\n#5=IFCSTYLEDITEM($,(#99),'missing');\n";
    let found = crate::schema_ifc2x3_placements::users(&[records.as_slice()]);
    assert_eq!(found.style_records, std::collections::HashSet::from([1, 4]));
}
