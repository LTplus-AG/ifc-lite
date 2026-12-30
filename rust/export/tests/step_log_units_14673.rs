// SPDX-License-Identifier: MPL-2.0
//! Regression tests for #14673: Rust STEP mutation-log writer unit parity
//! (preserving edited quantity units, resolving/synthesizing named units,
//! emitting TS-parity warnings) and preserving edited property-set Description.
//!
//! Imports ONLY base public APIs from `ifc_lite_export` so CI's revert-oracle
//! compiles and fails cleanly against unfixed main.

use ifc_lite_export::{
    export_merged_models_with_logs, export_step_with_log, export_step_with_log_to_writer, MergedModel,
    MergedOptions, MutationLog, StepOptions,
};

const SOURCE: &str = "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('src.ifc','2024-05-01T10:00:00',('Author'),('Org'),'Tool 1.0','Tool','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0ProjectGlobalId000001',$,'Project',$,$,$,$,$,#9);
#2=IFCBUILDINGSTOREY('0StoreyGlobalId0000002',$,'Level 1',$,$,$,$,$,.ELEMENT.,0.);
#3=IFCRELAGGREGATES('0RelAggGlobalId0000003',$,$,$,#1,(#2));
#4=IFCRELCONTAINEDINSPATIALSTRUCTURE('0RelCntGlobalId0000004',$,$,$,(#20),#2);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCSIUNIT(*,.AREAUNIT.,$,.SQUARE_METRE.);
#8=IFCSIUNIT(*,.MASSUNIT.,.KILO.,.GRAM.);
#9=IFCUNITASSIGNMENT((#6,#7,#8));
#10=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#11=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);
#12=IFCDIMENSIONALEXPONENTS(0,0,0,0,0,0,0);
#13=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);
#14=IFCMEASUREWITHUNIT(IFCPLANEANGLEMEASURE(0.017453292519943295),#13);
#15=IFCCONVERSIONBASEDUNIT(#12,.PLANEANGLEUNIT.,'DEGREE',#14);
#16=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);
#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#6);
#18=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'SPAN',#17);
#19=IFCCONTEXTDEPENDENTUNIT(#16,.LENGTHUNIT.,'COURSES');
#20=IFCBEAM('0BeamGlobalId000000020',$,'Beam',$,$,$,$,$,.BEAM.);
#21=IFCSIUNIT(*,.VOLUMEUNIT.,$,.CUBIC_METRE.);
#22=IFCSIUNIT(*,.TIMEUNIT.,$,.SECOND.);
#23=IFCDERIVEDUNITELEMENT(#21,1);
#24=IFCDERIVEDUNITELEMENT(#22,-1);
#25=IFCDERIVEDUNIT((#23,#24),.VOLUMETRICFLOWRATEUNIT.,$);
#26=IFCMONETARYUNIT('EUR');
#30=IFCQUANTITYLENGTH('Length',$,#10,30.,$);
#31=IFCQUANTITYAREA('Area',$,#11,25.,$);
#32=IFCQUANTITYLENGTH('Courses',$,#19,4.,$);
#33=IFCELEMENTQUANTITY('0QsetGlobalId000000033',$,'Qto_Own','Measured','Standard',(#30,#31,#32));
#34=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000034',$,$,$,(#20),#33);
#40=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);
#41=IFCPROPERTYSET('0PsetGlobalId000000041',$,'Pset_WallCommon','Fire protection data',(#40));
#42=IFCRELDEFINESBYPROPERTIES('0RelPsetGlobalId000042',$,$,$,(#20),#41);
#43=IFCPROPERTYSINGLEVALUE('Alpha',$,IFCLABEL('A'),$);
#44=IFCPROPERTYSET('0PsetTwinAGlobalId0044',$,'Pset_SameDesc','Shared description',(#43));
#45=IFCRELDEFINESBYPROPERTIES('0RelTwinAGlobalId00045',$,$,$,(#20),#44);
#46=IFCPROPERTYSINGLEVALUE('Beta',$,IFCLABEL('B'),$);
#47=IFCPROPERTYSET('0PsetTwinBGlobalId0047',$,'Pset_SameDesc','Shared description',(#46));
#48=IFCRELDEFINESBYPROPERTIES('0RelTwinBGlobalId00048',$,$,$,(#20),#47);
#49=IFCPROPERTYSINGLEVALUE('One',$,IFCLABEL('1'),$);
#50=IFCPROPERTYSET('0PsetDiffAGlobalId0050',$,'Pset_DiffDesc','First description',(#49));
#51=IFCRELDEFINESBYPROPERTIES('0RelDiffAGlobalId00051',$,$,$,(#20),#50);
#52=IFCPROPERTYSINGLEVALUE('Two',$,IFCLABEL('2'),$);
#53=IFCPROPERTYSET('0PsetDiffBGlobalId0053',$,'Pset_DiffDesc','Second description',(#52));
#54=IFCRELDEFINESBYPROPERTIES('0RelDiffBGlobalId00054',$,$,$,(#20),#53);
ENDSEC;
END-ISO-10303-21;
";

fn export_from(source: &str, log_json: &str) -> std::io::Result<(String, Vec<String>)> {
    let log = MutationLog::from_json(log_json).expect("log parses");
    export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).map(|(out, stats)| (out, stats.warnings))
}

fn export(log_json: &str) -> (String, Vec<String>) {
    export_from(SOURCE, log_json).expect("export succeeds")
}

#[test]
fn edited_quantity_keeps_source_unit_including_context_dependent_unit() {
    let (out, warnings) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 30, "newValue": 31, "quantityType": 0 },
                { "id": "m2", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Courses", "oldValue": 4, "newValue": 6, "quantityType": 0 }
            ]
        }"#,
    );
    assert!(warnings.is_empty(), "expected no warnings, got: {warnings:?}");
    assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,#10,31.,$);"), "missing kept #10:\n{out}");
    assert!(out.contains("=IFCQUANTITYLENGTH('Courses',$,#19,6.,$);"), "missing kept #19:\n{out}");
    assert!(out.contains("=IFCELEMENTQUANTITY('0QsetGlobalId000000033',$,'Qto_Own','Measured','Standard',("), "qset text lost:\n{out}");
}

#[test]
fn edited_quantity_unit_removed_clears_unit_without_warning() {
    let (out, warnings) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 30, "newValue": 0.03, "quantityType": 0, "unitRemoved": true }
            ]
        }"#,
    );
    assert!(warnings.is_empty(), "expected no warnings, got: {warnings:?}");
    assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,$,0.03,$);"), "unit was not cleared:\n{out}");
}

#[test]
fn edited_quantity_changing_kind_drops_unit_and_warns_with_ts_wording() {
    let (out, warnings) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 30, "newValue": 2, "quantityType": 1 },
                { "id": "m2", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Courses", "oldValue": 4, "newValue": 5, "quantityType": 1 }
            ]
        }"#,
    );
    assert!(out.contains("=IFCQUANTITYAREA('Length',$,$,2.,$);"), "expected Length dropped to $:\n{out}");
    assert!(out.contains("=IFCQUANTITYAREA('Courses',$,$,5.,$);"), "expected Courses dropped to $:\n{out}");
    assert_eq!(
        warnings,
        vec![
            "The unit \"mm\" could not be written for Qto_Own.Length of IfcBeam \"Beam\" (#20). The value was saved without a unit and will be read in the project's unit.",
            "A unit without a readable name could not be written for Qto_Own.Courses of IfcBeam \"Beam\" (#20). The value was saved without a unit and will be read in the project's unit.",
        ]
    );
}

#[test]
fn deleted_then_recreated_quantity_set_neither_keeps_nor_warns_about_old_unit() {
    let (out, warnings) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "DELETE_QUANTITY_SET", "entityId": 20, "psetName": "Qto_Own" },
                { "id": "m2", "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "newValue": [{ "name": "Length", "value": 2, "quantityType": 1 }] }
            ]
        }"#,
    );
    assert!(warnings.is_empty(), "expected no warnings, got: {warnings:?}");
    assert!(out.contains("=IFCQUANTITYAREA('Length',$,$,2.,$);"), "unexpected quantity line:\n{out}");
}

#[test]
fn named_units_reuse_existing_file_records_across_all_unit_classes() {
    let before_si = SOURCE.matches("=IFCSIUNIT(").count();
    let (out, warnings) = export(
        r##"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Units", "propName": "Len", "newValue": 30, "valueType": 1, "dataType": "IfcLengthMeasure", "unit": "mm" },
                { "id": "m2", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Units", "propName": "Angle", "newValue": 45, "valueType": 1, "dataType": "IfcPlaneAngleMeasure", "unit": "°" },
                { "id": "m3", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Units", "propName": "CustomLen", "newValue": 2, "valueType": 1, "dataType": "IfcLengthMeasure", "unit": "SPAN" },
                { "id": "m4", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Units", "propName": "Flow", "newValue": 1.5, "valueType": 1, "dataType": "IfcVolumetricFlowRateMeasure", "unit": "m³/s" },
                { "id": "m5", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Units", "propName": "Cost", "newValue": 100, "valueType": 1, "dataType": "IfcMonetaryMeasure", "unit": "€" },
                { "id": "m6", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Units", "propName": "ByRef", "newValue": 5, "valueType": 1, "dataType": "IfcLengthMeasure", "unit": "#19" },
                { "id": "m7", "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Qto_Units", "propName": "AreaQ", "newValue": 25, "quantityType": 1, "unit": "cm²" },
                { "id": "m8", "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Qto_Units", "propName": "WeightQ", "newValue": 12, "quantityType": 4, "unit": "kg" }
            ]
        }"##,
    );
    assert!(warnings.is_empty(), "expected no warnings, got: {warnings:?}");
    assert_eq!(out.matches("=IFCSIUNIT(").count(), before_si, "should reuse existing SI units:\n{out}");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('Len',$,IFCLENGTHMEASURE(30.),#10);"), "{out}");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('Angle',$,IFCPLANEANGLEMEASURE(45.),#15);"), "{out}");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('CustomLen',$,IFCLENGTHMEASURE(2.),#18);"), "{out}");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('Flow',$,IFCVOLUMETRICFLOWRATEMEASURE(1.5),#25);"), "{out}");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('Cost',$,IFCMONETARYMEASURE(100.),#26);"), "{out}");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('ByRef',$,IFCLENGTHMEASURE(5.),#19);"), "{out}");
    assert!(out.contains("=IFCQUANTITYAREA('AreaQ',$,#11,25.,$);"), "{out}");
    assert!(out.contains("=IFCQUANTITYWEIGHT('WeightQ',$,#8,12.,$);"), "{out}");
}

#[test]
fn standard_si_and_conversion_units_are_synthesized_deduplicated_and_ordered_before_set() {
    let (out, warnings) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Synth", "propName": "Load", "newValue": 10, "valueType": 1, "dataType": "IfcForceMeasure", "unit": "kN" },
                { "id": "m2", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Synth", "propName": "Span", "newValue": 12, "valueType": 1, "dataType": "IfcLengthMeasure", "unit": "ft" },
                { "id": "m3", "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Qto_Synth", "propName": "SpanQ", "newValue": 12, "quantityType": 0, "unit": "FOOT" }
            ]
        }"#,
    );
    assert!(warnings.is_empty(), "expected no warnings, got: {warnings:?}");
    // Property #55 allocates kN unit #56; property #57 allocates ft conversion (#58..#61); Pset #62, Rel #63.
    // Quantity SpanQ reuses #61 without allocating a second FOOT unit!
    assert_eq!(out.matches("=IFCCONVERSIONBASEDUNIT(").count(), SOURCE.matches("=IFCCONVERSIONBASEDUNIT(").count() + 1, "FOOT should be deduplicated:\n{out}");
    assert!(out.contains("#56=IFCSIUNIT(*,.FORCEUNIT.,.KILO.,.NEWTON.);"), "{out}");
    assert!(out.contains("#58=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);"), "{out}");
    assert!(out.contains("#59=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);"), "{out}");
    assert!(out.contains("#60=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#59);"), "{out}");
    assert!(out.contains("#61=IFCCONVERSIONBASEDUNIT(#58,.LENGTHUNIT.,'FOOT',#60);"), "{out}");
    assert!(out.contains("#55=IFCPROPERTYSINGLEVALUE('Load',$,IFCFORCEMEASURE(10.),#56);"), "{out}");
    assert!(out.contains("#57=IFCPROPERTYSINGLEVALUE('Span',$,IFCLENGTHMEASURE(12.),#61);"), "{out}");
    assert!(out.contains("#64=IFCQUANTITYLENGTH('SpanQ',$,#61,12.,$);"), "{out}");
    let unit_pos = out.find("#56=IFCSIUNIT(").unwrap();
    let prop_pos = out.find("#55=IFCPROPERTYSINGLEVALUE(").unwrap();
    assert!(unit_pos < prop_pos, "synthesized unit lines must precede the property set:\n{out}");
}

#[test]
fn unwritable_units_batch_warnings_and_count_quantities_reject_units() {
    let (out, warnings) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Bad", "propName": "A", "newValue": 1, "valueType": 1, "dataType": "IfcLengthMeasure", "unit": "furlongs" },
                { "id": "m2", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Bad", "propName": "B", "newValue": 2, "valueType": 1, "dataType": "IfcLengthMeasure", "unit": "furlongs" },
                { "id": "m3", "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Qto_Bad", "propName": "C", "newValue": 3, "quantityType": 0, "unit": "furlongs" },
                { "id": "m4", "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Qto_Bad", "propName": "D", "newValue": 4, "quantityType": 0, "unit": "furlongs" },
                { "id": "m5", "type": "CREATE_QUANTITY", "entityId": 20, "psetName": "Qto_Bad", "propName": "Items", "newValue": 5, "quantityType": 3, "unit": "mm" }
            ]
        }"#,
    );
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('A',$,IFCLENGTHMEASURE(1.),$);"), "{out}");
    assert!(out.contains("=IFCQUANTITYCOUNT('Items',$,$,5.,$);"), "{out}");
    assert_eq!(
        warnings,
        vec![
            "The unit \"furlongs\" could not be written for 4 values: Pset_Bad.A of IfcBeam \"Beam\" (#20), Pset_Bad.B of IfcBeam \"Beam\" (#20), Qto_Bad.C of IfcBeam \"Beam\" (#20) and 1 more. The values were saved without a unit and will be read in the project's unit.",
            "The unit \"mm\" could not be written for Qto_Bad.Items of IfcBeam \"Beam\" (#20). The value was saved without a unit and will be read in the project's unit.",
        ]
    );
}

#[test]
fn edited_property_set_preserves_description_session_edits_and_agreement_rules() {
    // 1. Source description preserved on ordinary property edit.
    let (out, _) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_PROPERTY", "entityId": 20, "psetName": "Pset_WallCommon", "propName": "FireRating", "oldValue": "2HR", "newValue": "3HR", "valueType": 5 }
            ]
        }"#,
    );
    assert!(
        out.contains("=IFCPROPERTYSET('0PsetGlobalId000000041',$,'Pset_WallCommon','Fire protection data',("),
        "source pset Description was dropped:\n{out}"
    );

    // 2. Session-edited Description on the pset record wins over source text.
    let (out_edited, _) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_ATTRIBUTE", "entityId": 41, "attributeName": "Description", "newValue": "Revised fire data" },
                { "id": "m2", "type": "UPDATE_PROPERTY", "entityId": 20, "psetName": "Pset_WallCommon", "propName": "FireRating", "oldValue": "2HR", "newValue": "3HR", "valueType": 5 }
            ]
        }"#,
    );
    assert!(
        out_edited.contains("=IFCPROPERTYSET('0PsetGlobalId000000041',$,'Pset_WallCommon','Revised fire data',("),
        "session-edited pset Description was lost:\n{out_edited}"
    );

    // 3. Same-named source sets agreeing on Description keep it; disagreeing sets drop to $.
    let (out_twins, _) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_PROPERTY", "entityId": 20, "psetName": "Pset_SameDesc", "propName": "Alpha", "oldValue": "A", "newValue": "A2", "valueType": 5 },
                { "id": "m2", "type": "UPDATE_PROPERTY", "entityId": 20, "psetName": "Pset_DiffDesc", "propName": "One", "oldValue": "1", "newValue": "1B", "valueType": 5 }
            ]
        }"#,
    );
    assert!(out_twins.contains("'Pset_SameDesc','Shared description',("), "agreeing descriptions should be kept:\n{out_twins}");
    for description in ["First description", "Second description"] {
        assert!(out_twins.contains(&format!("'Pset_DiffDesc','{description}',(")), "each set keeps its own description:\n{out_twins}");
    }
}

#[test]
fn streaming_writer_and_merged_export_match_unit_and_description_behavior() {
    let log_json = r#"{
        "modelId": "m",
        "mutations": [
            { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 30, "newValue": 35, "quantityType": 0 },
            { "id": "m2", "type": "UPDATE_PROPERTY", "entityId": 20, "psetName": "Pset_WallCommon", "propName": "FireRating", "oldValue": "2HR", "newValue": "4HR", "valueType": 5 }
        ]
    }"#;
    let log = MutationLog::from_json(log_json).unwrap();
    let (whole, _) = export_step_with_log(SOURCE.as_bytes(), &StepOptions::default(), &log).unwrap();
    let mut streamed = Vec::new();
    export_step_with_log_to_writer(SOURCE.as_bytes(), &StepOptions::default(), &log, &mut streamed).unwrap();
    assert_eq!(whole.as_bytes(), streamed.as_slice());

    let mut m = MergedModel::new(SOURCE.as_bytes());
    m.id = "m0".to_string();
    let (merged, _) = export_merged_models_with_logs(&[m], &[Some(&log)], &MergedOptions::default()).unwrap();
    assert!(merged.contains("'Pset_WallCommon','Fire protection data',("), "merged dropped pset Description:\n{merged}");
    let unit = length_unit(&merged, "Length", 35);
    assert_eq!(referenced(&merged, unit), "IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);");
    assert!(merged.contains("=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('4HR'),$);"), "{merged}");
}

#[test]
fn omitted_quantity_type_keeps_current_kind_and_unit_removal_persists() {
    // First value-only edit without quantityType preserves Length (#10), never downgrading to Count.
    let (out, warnings) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 30, "newValue": 35 }
            ]
        }"#,
    );
    assert!(warnings.is_empty(), "expected no warnings, got: {warnings:?}");
    assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,#10,35.,$);"), "omitted quantityType changed kind or unit:\n{out}");

    // Explicit unitRemoved: true persists across a subsequent value-only edit.
    let (out_removed, warnings_removed) = export(
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 30, "newValue": 0.03, "quantityType": 0, "unitRemoved": true },
                { "id": "m2", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 0.03, "newValue": 0.04 }
            ]
        }"#,
    );
    assert!(warnings_removed.is_empty(), "expected no warnings, got: {warnings_removed:?}");
    assert!(out_removed.contains("=IFCQUANTITYLENGTH('Length',$,$,0.04,$);"), "unit removal did not persist:\n{out_removed}");
}

#[test]
fn unit_from_file_and_si_scale_keep_size_across_same_and_different_files() {
    let mm_log = r#"{
        "modelId": "m",
        "mutations": [
            { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 30, "newValue": 31, "quantityType": 0, "unit": "mm", "unitSiScale": 0.001, "unitFromFile": true }
        ]
    }"#;

    // 1. Same file (Qto_Own.Length has #10 = mm, 0.001): keeps #10.
    let (same_out, same_warnings) = export_from(SOURCE, mm_log).expect("same file succeeds");
    assert!(same_warnings.is_empty(), "same file warnings: {same_warnings:?}");
    assert!(same_out.contains("=IFCQUANTITYLENGTH('Length',$,#10,31.,$);"), "{same_out}");

    // 2. File where Qto_Own.Length states no unit ($): writes recorded "mm" (#10) as a named unit.
    let no_unit_src = SOURCE.replace("#30=IFCQUANTITYLENGTH('Length',$,#10,30.,$);", "#30=IFCQUANTITYLENGTH('Length',$,$,30.,$);");
    let (no_unit_out, no_unit_warnings) = export_from(&no_unit_src, mm_log).expect("file without unit succeeds");
    assert!(no_unit_warnings.is_empty(), "no-unit warnings: {no_unit_warnings:?}");
    assert!(no_unit_out.contains("=IFCQUANTITYLENGTH('Length',$,#10,31.,$);"), "{no_unit_out}");

    // 3. File where Qto_Own.Length states metres (#6) instead of mm: must write mm (#10), never silently #6 (31 m)!
    let metre_src = SOURCE.replace("#30=IFCQUANTITYLENGTH('Length',$,#10,30.,$);", "#30=IFCQUANTITYLENGTH('Length',$,#6,30.,$);");
    let (metre_out, metre_warnings) = export_from(&metre_src, mm_log).expect("file with another unit succeeds");
    assert!(metre_warnings.is_empty(), "another-unit warnings: {metre_warnings:?}");
    assert!(metre_out.contains("=IFCQUANTITYLENGTH('Length',$,#10,31.,$);"), "must write mm, not metre #6:\n{metre_out}");

    // 4. File with another size for the same symbol (custom 0.3 m FOOT shown as "ft"): both unitFromFile and repeated named symbol refuse!
    let custom_ft_src = SOURCE
        .replace("#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#6);", "#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3),#6);")
        .replace("#18=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'SPAN',#17);", "#18=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'FOOT',#17);")
        .replace("#30=IFCQUANTITYLENGTH('Length',$,#10,30.,$);", "#30=IFCQUANTITYLENGTH('Length',$,#18,10.,$);");
    let ft_from_file_log = r#"{
        "modelId": "m",
        "mutations": [
            { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 10, "newValue": 12, "quantityType": 0, "unit": "ft", "unitSiScale": 0.3048, "unitFromFile": true }
        ]
    }"#;
    let err1 = export_from(&custom_ft_src, ft_from_file_log).expect_err("conflicting unitFromFile size must refuse");
    assert!(err1.to_string().contains("would have another size in this file"), "unexpected error: {err1}");

    let ft_repeated_log = r#"{
        "modelId": "m",
        "mutations": [
            { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 10, "newValue": 12, "quantityType": 0, "unit": "ft", "unitSiScale": 0.3048 }
        ]
    }"#;
    let err2 = export_from(&custom_ft_src, ft_repeated_log).expect_err("conflicting repeated named unit size must refuse");
    assert!(err2.to_string().contains("would have another size in this file"), "unexpected error: {err2}");

    // 5. Unreadable file unit (no symbol, unitFromFile: true): kept on same file (#19), refused on file without unresolved unit.
    let unreadable_log = r#"{
        "modelId": "m",
        "mutations": [
            { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Courses", "oldValue": 4, "newValue": 7, "quantityType": 0, "unitFromFile": true }
        ]
    }"#;
    let (ok_unreadable, ok_w) = export_from(SOURCE, unreadable_log).expect("matching unresolved unit succeeds");
    assert!(ok_w.is_empty(), "{ok_w:?}");
    assert!(ok_unreadable.contains("=IFCQUANTITYLENGTH('Courses',$,#19,7.,$);"), "{ok_unreadable}");
    let resolved_courses_src = SOURCE.replace("#32=IFCQUANTITYLENGTH('Courses',$,#19,4.,$);", "#32=IFCQUANTITYLENGTH('Courses',$,#10,4.,$);");
    let err3 = export_from(&resolved_courses_src, unreadable_log).expect_err("missing unresolved unit must refuse");
    assert!(err3.to_string().contains("the record has no symbol for it"), "unexpected error: {err3}");

    // 6. unitFromFile: "unused": warns and drops on a file whose quantity is still Length,
    //    and clears silently (never inheriting cm²) on a file whose quantity is already Area!
    let unused_log = r#"{
        "modelId": "m",
        "mutations": [
            { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 30, "newValue": 2, "quantityType": 1, "unitFromFile": "unused" }
        ]
    }"#;
    let (unused_same, unused_same_w) = export_from(SOURCE, unused_log).expect("unused on different-kind file succeeds");
    assert!(unused_same.contains("=IFCQUANTITYAREA('Length',$,$,2.,$);"), "{unused_same}");
    assert_eq!(unused_same_w.len(), 1, "expected dropped-unit warning: {unused_same_w:?}");

    let already_area_src = SOURCE.replace("#30=IFCQUANTITYLENGTH('Length',$,#10,30.,$);", "#30=IFCQUANTITYAREA('Length',$,#11,30.,$);");
    let (unused_other, unused_other_w) = export_from(&already_area_src, unused_log).expect("unused on same-kind file succeeds");
    assert!(unused_other_w.is_empty(), "expected no warning when unused clears target unit: {unused_other_w:?}");
    assert!(unused_other.contains("=IFCQUANTITYAREA('Length',$,$,2.,$);"), "must not inherit #11 cm²:\n{unused_other}");
}

#[test]
fn offset_units_project_unit_invalid_ref_and_escaped_description() {
    // Offset conversion unit reuse vs equal-scale/different-offset ambiguity, invalid #999 ref,
    // project unit reuse (#6), and cleared/escaped pset Description.
    let offset_src = SOURCE.replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        "#55=IFCSIUNIT(*,.THERMODYNAMICTEMPERATUREUNIT.,$,.KELVIN.);\n\
         #56=IFCDIMENSIONALEXPONENTS(0,0,0,0,1,0,0);\n\
         #57=IFCMEASUREWITHUNIT(IFCTHERMODYNAMICTEMPERATUREMEASURE(0.5555555555555556),#55);\n\
         #58=IFCCONVERSIONBASEDUNITWITHOFFSET(#56,.THERMODYNAMICTEMPERATUREUNIT.,'FAHRENHEIT',#57,-459.67);\n\
         ENDSEC;\nEND-ISO-10303-21;",
    );
    let (out, warnings) = export_from(
        &offset_src,
        r##"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Extra", "propName": "Temp", "newValue": 70, "valueType": 1, "dataType": "IfcThermodynamicTemperatureMeasure", "unit": "FAHRENHEIT" },
                { "id": "m2", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Extra", "propName": "ProjM", "newValue": 2, "valueType": 1, "dataType": "IfcLengthMeasure", "unit": "m" },
                { "id": "m3", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Extra", "propName": "MissingRef", "newValue": 3, "valueType": 1, "dataType": "IfcLengthMeasure", "unit": "#999" },
                { "id": "m4", "type": "UPDATE_ATTRIBUTE", "entityId": 41, "attributeName": "Description", "newValue": "O'Neill's note" },
                { "id": "m5", "type": "UPDATE_PROPERTY", "entityId": 20, "psetName": "Pset_WallCommon", "propName": "FireRating", "oldValue": "2HR", "newValue": "5HR", "valueType": 5 },
                { "id": "m6", "type": "UPDATE_ATTRIBUTE", "entityId": 44, "attributeName": "Description", "newValue": "$" },
                { "id": "m7", "type": "UPDATE_ATTRIBUTE", "entityId": 47, "attributeName": "Description", "newValue": "$" },
                { "id": "m8", "type": "UPDATE_PROPERTY", "entityId": 20, "psetName": "Pset_SameDesc", "propName": "Alpha", "oldValue": "A", "newValue": "A3", "valueType": 5 }
            ]
        }"##,
    )
    .expect("offset/extra export succeeds");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('Temp',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(70.),#58);"), "{out}");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('ProjM',$,IFCLENGTHMEASURE(2.),#6);"), "{out}");
    assert!(out.contains("=IFCPROPERTYSINGLEVALUE('MissingRef',$,IFCLENGTHMEASURE(3.),$);"), "{out}");
    assert!(out.contains("'Pset_WallCommon','O''Neill''s note',("), "escaped description lost:\n{out}");
    assert!(out.contains("'Pset_SameDesc',$,("), "cleared description should become $:\n{out}");
    assert_eq!(
        warnings,
        vec!["The unit \"#999\" could not be written for Pset_Extra.MissingRef of IfcBeam \"Beam\" (#20). The value was saved without a unit and will be read in the project's unit."]
    );

    // Equal-scale, different-offset temperature units must be treated as ambiguous ($ + warning).
    let ambig_offset_src = offset_src.replace(
        "ENDSEC;\nEND-ISO-10303-21;",
        "#59=IFCCONVERSIONBASEDUNITWITHOFFSET(#56,.THERMODYNAMICTEMPERATUREUNIT.,'FAHRENHEIT',#57,-400.);\n\
         ENDSEC;\nEND-ISO-10303-21;",
    );
    let (ambig_out, ambig_w) = export_from(
        &ambig_offset_src,
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "CREATE_PROPERTY", "entityId": 20, "psetName": "Pset_Ambig", "propName": "Temp", "newValue": 70, "valueType": 1, "dataType": "IfcThermodynamicTemperatureMeasure", "unit": "FAHRENHEIT" }
            ]
        }"#,
    )
    .expect("ambiguous offset export succeeds");
    assert!(ambig_out.contains("=IFCPROPERTYSINGLEVALUE('Temp',$,IFCTHERMODYNAMICTEMPERATUREMEASURE(70.),$);"), "{ambig_out}");
    assert_eq!(ambig_w.len(), 1, "expected ambiguity warning: {ambig_w:?}");
}

#[test]
fn split_same_named_quantity_sets_keep_kind_and_unit_size_checks_on_later_set() {
    // First Qto_Own (#33) holds only Area (#31); second Qto_Own (#35) on #20 holds Length (#30) and Courses (#32).
    let split_src = SOURCE.replace(
        "#33=IFCELEMENTQUANTITY('0QsetGlobalId000000033',$,'Qto_Own','Measured','Standard',(#30,#31,#32));\n\
         #34=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000034',$,$,$,(#20),#33);",
        "#33=IFCELEMENTQUANTITY('0QsetGlobalId000000033',$,'Qto_Own','Measured','Standard',(#31));\n\
         #34=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000034',$,$,$,(#20),#33);\n\
         #35=IFCELEMENTQUANTITY('0QsetGlobalId000000035',$,'Qto_Own','Measured','Standard',(#30,#32));\n\
         #36=IFCRELDEFINESBYPROPERTIES('0RelQsetGlobalId000036',$,$,$,(#20),#35);",
    );
    assert_ne!(split_src, SOURCE, "split fixture must rewrite #33/#34");

    // 1. Value-only Length edit with omitted quantityType finds #30 in the second Qto_Own and keeps #10 (mm),
    //    leaving the first Qto_Own (#33 with #31 Area) untouched.
    let (len_out, len_w) = export_from(
        &split_src,
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 30, "newValue": 35 }
            ]
        }"#,
    )
    .expect("split omitted quantityType succeeds");
    assert!(len_w.is_empty(), "expected no warnings: {len_w:?}");
    assert!(len_out.contains("=IFCQUANTITYLENGTH('Length',$,#10,35.,$);"), "later set lost kind/unit:\n{len_out}");
    assert!(
        len_out.contains("#33=IFCELEMENTQUANTITY('0QsetGlobalId000000033',$,'Qto_Own','Measured','Standard',(#31));"),
        "first Qto_Own must stay unchanged:\n{len_out}"
    );

    // 2. Symbol-less Courses (#19) in the second Qto_Own keeps #19 without a spurious error.
    let (courses_out, courses_w) = export_from(
        &split_src,
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Courses", "oldValue": 4, "newValue": 7, "quantityType": 0, "unitFromFile": true }
            ]
        }"#,
    )
    .expect("split symbol-less Courses succeeds");
    assert!(courses_w.is_empty(), "expected no warnings: {courses_w:?}");
    assert!(courses_out.contains("=IFCQUANTITYLENGTH('Courses',$,#19,7.,$);"), "{courses_out}");
    assert!(
        courses_out.contains("#33=IFCELEMENTQUANTITY('0QsetGlobalId000000033',$,'Qto_Own','Measured','Standard',(#31));"),
        "first Qto_Own must stay unchanged:\n{courses_out}"
    );

    // 3. Custom 0.3 m FOOT in the second Qto_Own must refuse both unitFromFile: true and repeated named 0.3048 m ft.
    let split_custom_ft = split_src
        .replace("#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.2286),#6);", "#17=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3),#6);")
        .replace("#18=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'SPAN',#17);", "#18=IFCCONVERSIONBASEDUNIT(#16,.LENGTHUNIT.,'FOOT',#17);")
        .replace("#30=IFCQUANTITYLENGTH('Length',$,#10,30.,$);", "#30=IFCQUANTITYLENGTH('Length',$,#18,10.,$);");
    let err_from_file = export_from(
        &split_custom_ft,
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 10, "newValue": 12, "quantityType": 0, "unit": "ft", "unitSiScale": 0.3048, "unitFromFile": true }
            ]
        }"#,
    )
    .expect_err("split custom FOOT must refuse unitFromFile size conflict");
    assert!(err_from_file.to_string().contains("would have another size in this file"), "{err_from_file}");

    let err_repeated = export_from(
        &split_custom_ft,
        r#"{
            "modelId": "m",
            "mutations": [
                { "id": "m1", "type": "UPDATE_QUANTITY", "entityId": 20, "psetName": "Qto_Own", "propName": "Length", "oldValue": 10, "newValue": 12, "quantityType": 0, "unit": "ft", "unitSiScale": 0.3048 }
            ]
        }"#,
    )
    .expect_err("split custom FOOT must refuse repeated named size conflict");
    assert!(err_repeated.to_string().contains("would have another size in this file"), "{err_repeated}");
}

// Follow the actual exported references. Merging can renumber every record.
fn length_unit<'a>(out: &'a str, name: &str, value: u32) -> &'a str {
    let prefix = format!("=IFCQUANTITYLENGTH('{name}',$,");
    let suffix = format!(",{value}.,$);");
    out.lines()
        .find_map(|line| line.split_once(&prefix)?.1.strip_suffix(&suffix))
        .unwrap_or_else(|| panic!("missing {name} = {value}:\n{out}"))
}

fn referenced<'a>(out: &'a str, reference: &str) -> &'a str {
    assert!(reference.starts_with('#'), "expected a reference, got {reference}");
    out.lines()
        .find_map(|line| line.strip_prefix(reference)?.strip_prefix('='))
        .unwrap_or_else(|| panic!("missing record {reference}:\n{out}"))
}

#[test]
fn recorded_foot_scale_survives_projection_and_value_edits() {
    // The second factor passes the rounded standard-name lookup but fails the
    // tighter recorded-scale comparison. The source Length has no own unit.
    for factor in ["0.5", "0.30480001"] {
        let source = SOURCE
            .replace("0.2286", factor)
            .replace("'SPAN'", "'FOOT'")
            .replace("'Length',$,#10,30.", "'Length',$,$,30.");
        let log = r#"{"mutations":[
            {"type":"UPDATE_QUANTITY","entityId":20,"psetName":"Qto_Own","propName":"Length","newValue":12,"quantityType":0,"unit":"ft","unitSiScale":0.3048},
            {"type":"CREATE_QUANTITY","entityId":20,"psetName":"Qto_Own","propName":"Width","newValue":8,"quantityType":0,"unit":"ft","unitSiScale":0.3048},
            {"type":"CREATE_QUANTITY","entityId":20,"psetName":"New","propName":"Span","newValue":3,"quantityType":0,"unit":"ft","unitSiScale":0.3048},
            {"type":"UPDATE_QUANTITY","entityId":20,"psetName":"New","propName":"Span","newValue":4}
        ]}"#;
        let (out, warnings) = export_from(&source, log).unwrap();
        assert!(warnings.is_empty(), "{warnings:?}");
        for (name, value) in [("Length", 12), ("Width", 8), ("Span", 4)] {
            let foot = referenced(&out, length_unit(&out, name, value));
            let (_, measure) = foot.split_once(",.LENGTHUNIT.,'FOOT',").expect("foot conversion");
            let record = referenced(&out, measure.strip_suffix(");").unwrap());
            let metre = record
                .strip_prefix("IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),")
                .and_then(|s| s.strip_suffix(");"))
                .unwrap_or_else(|| panic!("{name} used {record}"));
            assert_eq!(referenced(&out, metre), "IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);");
        }
    }
}

#[test]
fn recreated_property_set_does_not_copy_deleted_description() {
    let (out, _) = export(
        r#"{"mutations":[
            {"type":"DELETE_PROPERTY_SET","entityId":20,"psetName":"Pset_WallCommon"},
            {"type":"CREATE_PROPERTY_SET","entityId":20,"psetName":"Pset_WallCommon","newValue":[{"name":"NewRating","type":5,"value":"3HR"}]}
        ]}"#,
    );
    let member = out.lines()
        .find_map(|line| line.strip_suffix("=IFCPROPERTYSINGLEVALUE('NewRating',$,IFCLABEL('3HR'),$);"))
        .expect("new member");
    assert!(out.contains(&format!(",'Pset_WallCommon',$,({member}));")), "{out}");
}

#[test]
fn removed_unit_survives_set_rename_until_explicitly_replaced() {
    for (unit, expected) in [("", "$"), (r#","unit":"m""#, "#6")] {
        let (out, warnings) = export(&format!(
            r#"{{"mutations":[
                {{"type":"UPDATE_QUANTITY","entityId":20,"psetName":"Qto_Own","propName":"Length","newValue":31,"quantityType":0,"unitRemoved":true}},
                {{"type":"UPDATE_ATTRIBUTE","entityId":33,"attributeName":"Name","newValue":"R"}},
                {{"type":"UPDATE_QUANTITY","entityId":20,"psetName":"R","propName":"Length","newValue":32,"quantityType":0{unit}}}
            ]}}"#
        ));
        assert!(warnings.is_empty(), "{warnings:?}");
        assert!(out.contains(",'R','Measured','Standard',("), "{out}");
        assert_eq!(length_unit(&out, "Length", 32), expected, "{out}");
    }
}
