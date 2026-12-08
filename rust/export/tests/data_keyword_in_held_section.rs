// SPDX-License-Identifier: MPL-2.0
//! A conversion holds its DATA section, HEADER already written, and finishes
//! it with deferred passes. A `DATA(...)` record there is not a marker to skip
//! to: each pass still reads the records before it (#12500 follow-up). The
//! same holds for a source read without its HEADER, and a source HEADER
//! longer than 256 KiB is skipped, not read as records.

use ifc_lite_export::{MergedModel, MergedOptions, MutationLog, StepOptions};

/// `file` with `records` at the end of its DATA section.
fn before_endsec(file: &str, records: &str) -> String {
    let at = file.rfind("ENDSEC;").expect("a DATA section");
    format!("{}{records}{}", &file[..at], &file[at..])
}

/// `file` with a `DATA(...)` record after every record a pass must read.
fn with_data_record(file: &str) -> String {
    before_endsec(file, "#9999=DATA('x');\n")
}

/// An IFC2X3 file holding `data`.
fn ifc2x3(data: &str) -> String {
    format!("ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n{data}ENDSEC;\nEND-ISO-10303-21;\n")
}

/// The direct, logged and merged exports of `source` to IFC4, each with its warnings.
fn exports(source: &str) -> Vec<(String, Vec<String>)> {
    let options = StepOptions { schema: Some("IFC4".into()), ..Default::default() };
    let (direct, _, direct_warnings) = ifc_lite_export::export_step_with_diagnostics(source.as_bytes(), &options).unwrap();
    let (logged, log) = ifc_lite_export::export_step_with_log(source.as_bytes(), &options, &MutationLog::default()).unwrap();
    let (merged, merge) = ifc_lite_export::export_merged_models(&[MergedModel::new(source.as_bytes())], &MergedOptions { schema: options.schema, ..Default::default() });
    vec![(direct, direct_warnings), (logged, log.warnings), (merged, merge.warnings)]
}

#[test]
fn typed_properties_are_rewritten_before_a_data_record() {
    let source = with_data_record(&ifc2x3("#1=IFCMATERIAL('B',$,$);\n#2=IFCGENERALMATERIALPROPERTIES(#1,$,$,42.);\n"));
    for (output, _) in exports(&source) {
        assert!(output.contains("#2=IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#"), "{output}");
        assert!(output.contains("IFCPROPERTYSINGLEVALUE('MassDensity',$,IFCMASSDENSITYMEASURE(42.),$);"), "{output}");
        assert!(output.contains("#9999=DATA('x');"), "{output}");
    }
}

#[test]
fn calendar_dates_are_finished_before_a_data_record() {
    let source = with_data_record(include_str!("fixtures/schema_calendar_dates.ifc"));
    for (output, _) in exports(&source) {
        assert!(output.contains("#1=IFCCLASSIFICATION('Source','1','2024-02-29','Classification',$,$,$);"), "{output}");
        assert!(output.contains("#7=IFCCOSTVALUE('Estimate',$,$,$,'2024-02-29','2024-03-01','Materials',$,$,$);"), "{output}");
        assert!(!output.contains("IFCCALENDARDATE("), "{output}");
    }
}

/// A date record a written record still names is kept, not pruned.
#[test]
fn a_date_named_before_a_data_record_is_kept() {
    let source = with_data_record(&before_endsec(include_str!("fixtures/schema_calendar_dates.ifc"), "#9=IFCPROPERTYREFERENCEVALUE('d',$,$,#8);\n"));
    for (output, warnings) in exports(&source) {
        assert!(output.contains("#8=IFCCALENDARDATE(1,3,2024);"), "{output}");
        assert!(warnings.iter().any(|warning| warning.contains("1 legacy IFC2X3 date record(s) are still referenced")), "{warnings:?}");
    }
}

#[test]
fn work_control_durations_are_scaled_before_a_data_record() {
    let source = with_data_record(include_str!("fixtures/schema_duration_timeunit.ifc"));
    for (output, warnings) in exports(&source) {
        assert!(output.contains(",'id',$,$,$,'PT600S',"), "{output}");
        assert!(!warnings.iter().any(|warning| warning.contains("assumed seconds")), "{warnings:?}");
    }
}

#[test]
fn removed_types_are_pruned_before_a_data_record() {
    let source = with_data_record(include_str!("fixtures/schema_unrooted_upgrade.ifc"));
    for (output, warnings) in exports(&source) {
        for dropped in ["#3=", "#6=", "#7=", "#19=", "#21=", "#22="] {
            assert!(!output.lines().any(|line| line.starts_with(dropped)), "{output}");
        }
        assert!(output.contains("#4=IFCGEOMETRICCURVESET((#5));"), "{output}");
        assert!(warnings.iter().any(|warning| warning.contains("#3 (IFCBEZIERCURVE) was omitted")), "{warnings:?}");
    }
}

#[test]
fn varying_actions_are_converted_before_a_data_record() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!("fixtures/structural_carriers_parity.json")).unwrap();
    let sample = fixture["cases"].as_array().unwrap().iter()
        .find(|entry| entry["why"].as_str().unwrap().starts_with("a converted varying action:")).unwrap();
    let source = with_data_record(&ifc2x3(&format!("{}\n{}\n", fixture["owner"].as_str().unwrap(), sample["data"].as_str().unwrap())));
    // A subset defers the conversion to the held section.
    let options = StepOptions { schema: Some("IFC4".into()), included: Some([30, 20, 9999].into_iter().collect()), ..Default::default() };
    let output = ifc_lite_export::export_step(source.as_bytes(), &options).unwrap();
    assert!(output.contains("#30=IFCSTRUCTURALCURVEACTION("), "{output}");
    assert!(output.contains("IFCSTRUCTURALLOADCONFIGURATION($,(#11,#19,#18),$);"), "{output}");
    assert!(!output.contains("IFCSTRUCTURALLINEARACTIONVARYING("), "{output}");
    assert!(output.contains("'Causes',$,(#20),$,#30);"), "{output}");
}

/// The merged export hands those passes what follows its `DATA` marker: a
/// record named in a header string is not read as one.
#[test]
fn a_record_named_in_a_merged_header_is_not_rewritten() {
    let record = "#2=IFCGENERALMATERIALPROPERTIES(#1,$,$,42.);";
    let source = ifc2x3(&format!("#1=IFCMATERIAL('B',$,$);\n{record}\n"));
    let options = MergedOptions { schema: Some("IFC4".into()), description: record.into(), ..Default::default() };
    let (output, _) = ifc_lite_export::export_merged_models(&[MergedModel::new(source.as_bytes())], &options);
    assert!(output.contains(&format!("FILE_DESCRIPTION(('{record}'),")), "{output}");
    assert!(output.contains("#2=IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#3),#1);"), "{output}");
}

/// A merged downgrade keeps a `DATA(...)` record it cannot convert, so the
/// written project's time unit before it must still scale the durations.
#[test]
fn a_merged_downgrade_reads_the_time_unit_before_a_data_record() {
    let minutes = ifc_lite_export::export_step(include_str!("fixtures/schema_duration_timeunit.ifc").as_bytes(),
        &StepOptions { schema: Some("IFC4".into()), ..Default::default() }).unwrap();
    let source = with_data_record(&minutes);
    let (merged, stats) = ifc_lite_export::export_merged_models(&[MergedModel::new(source.as_bytes())],
        &MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() });
    assert!(merged.contains("#9999=DATA('x');"), "{merged}");
    assert!(merged.lines().any(|line| line.contains("IFCWORKPLAN(") && line.contains(",10.,")), "{merged}");
    assert!(!stats.warnings.iter().any(|warning| warning.contains("assumed seconds")), "{:?}", stats.warnings);
}

/// The merged export takes its `DATA` offset from where its header ends,
/// however long that is (#12748 follow-up).
#[test]
fn a_record_named_in_a_merged_header_past_256_kib_is_not_rewritten() {
    let record = "#2=IFCGENERALMATERIALPROPERTIES(#1,$,$,42.);";
    let description = format!("{}{record}", "x".repeat(ifc_lite_core::parser::header::MAX_HEADER_BYTES));
    let source = ifc2x3(&format!("#1=IFCMATERIAL('B',$,$);\n{record}\n"));
    let options = MergedOptions { schema: Some("IFC4".into()), description: description.clone(), ..Default::default() };
    let (output, _) = ifc_lite_export::export_merged_models(&[MergedModel::new(source.as_bytes())], &options);
    assert!(output.starts_with("ISO-10303-21;\nHEADER;\n"), "{}", &output[..output.len().min(200)]);
    assert!(output.contains(&format!("FILE_DESCRIPTION(('{description}'),")), "the header is kept as written");
    let data = &output[output.find("ENDSEC;\nDATA;\n").unwrap()..];
    assert!(data.contains("#2=IFCMATERIALPROPERTIES('Pset_MaterialCommon',$,(#3),#1);"), "{data}");
}

/// A source handed over without its HEADER: a `DATA(...)` record in it does
/// not hide the records before it from the export that reads it (#12748
/// follow-up).
#[test]
fn a_source_without_a_header_keeps_the_records_before_a_data_record() {
    let source = "#1=IFCSLAB('2O2Fr$t4X7Zf8NOew3FLOJ',$,$,$,$,$,$,$,$);\n#7=DATA('x');\n#5=IFCWALL('2O2Fr$t4X7Zf8NOew3FLOH',$,$,$,$,$,$,$,$);\n";
    for (output, _) in exports(source) {
        assert!(output.contains("#1=IFCSLAB("), "{output}");
        assert!(output.contains("IFCWALL('2O2Fr$t4X7Zf8NOew3FLOH'"), "{output}");
    }
}

const LONG: usize = ifc_lite_core::parser::header::MAX_HEADER_BYTES;

/// A source whose header string, past 256 KiB, names a record: the record is
/// not read from the header (#12846 follow-up).
#[test]
fn a_record_named_in_a_source_header_past_256_kib_is_not_read() {
    let wall = "IFCWALL('2O2Fr$t4X7Zf8NOew3FLOH',$,$,$,$,$,$,$,$);";
    let source = format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('{}#5={wall}'),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCSLAB('2O2Fr$t4X7Zf8NOew3FLOJ',$,$,$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n",
        "x".repeat(LONG)
    );
    for (output, _) in exports(&source) {
        let data = &output[output.find("ENDSEC;\nDATA;\n").expect("a DATA section")..];
        assert!(data.contains("=IFCSLAB("), "{data}");
        assert!(!data.contains("IFCWALL("), "{data}");
    }
}

/// An IFC4 model with a length unit of `prefix` metres and `header` as its
/// description, or no HEADER at all for `None`.
fn unit_model(prefix: &str, header: Option<&str>, tail: &str) -> String {
    let data = format!("#1=IFCPROJECT('2O2Fr$t4X7Zf8NOew3FLOP',$,$,$,$,$,$,$,#2);\n#2=IFCUNITASSIGNMENT((#3));\n#3=IFCSIUNIT(*,.LENGTHUNIT.,{prefix},.METRE.);\n{tail}");
    match header {
        Some(description) => format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('{description}'),'2;1');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{data}ENDSEC;\nEND-ISO-10303-21;\n"),
        None => data,
    }
}

/// The merge of a metre model and `second`: its output and how many models it federated.
fn merge_after_metre(second: &str) -> (String, usize) {
    let metre = unit_model("$", Some(""), "");
    let (output, stats) = ifc_lite_export::export_merged_with_stats(&[metre.as_bytes(), second.as_bytes()], &MergedOptions::default());
    (output, stats.federated_model_count)
}

const MILLIMETRE: &str = "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)";

/// A millimetre model handed over without its HEADER keeps its unit when a
/// `DATA(...)` record follows it, so it is federated with that unit (#12748
/// follow-up).
#[test]
fn a_merged_model_without_a_header_keeps_its_unit_before_a_data_record() {
    let (output, federated) = merge_after_metre(&unit_model(".MILLI.", None, "#7=DATA('x');\n"));
    assert_eq!(federated, 1);
    assert!(output.contains(MILLIMETRE), "{output}");
}

/// A metre model whose header string, past 256 KiB, names a millimetre project
/// is still metres (#12846 follow-up).
#[test]
fn a_merged_model_takes_its_unit_from_its_data_not_a_long_header() {
    let decoy = format!("{};#90=IFCPROJECT($,$,$,$,$,$,$,$,#91);#91=IFCUNITASSIGNMENT((#92));#92={MILLIMETRE};", "x".repeat(LONG));
    let (output, federated) = merge_after_metre(&unit_model("$", Some(&decoy), ""));
    assert_eq!(federated, 0);
    let data = &output[output.find("ENDSEC;\nDATA;\n").expect("a DATA section")..];
    assert!(!data.contains(MILLIMETRE), "{}", &data[..data.len().min(400)]);
}
