// SPDX-License-Identifier: MPL-2.0
//! Merge warnings for left-out `IfcQuantityNumber` records name the model, with
//! one line per quantity left out, while single-model exports keep their line
//! unchanged (#15066).

use ifc_lite_export::{
    export_merged_models, export_merged_models_to_writer, export_merged_models_with_logs,
    export_step_with_diagnostics, export_step_with_log, MergedModel, MergedOptions, MutationLog,
    StepOptions,
};

fn file(schema: &str, records: &str) -> String {
    format!(
        "ISO-10303-21;\n\
         HEADER;\n\
         FILE_DESCRIPTION((''),'2;1');\n\
         FILE_NAME('t.ifc','',(''),(''),'','','');\n\
         FILE_SCHEMA(('{schema}'));\n\
         ENDSEC;\n\
         DATA;\n\
         #1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n\
         {records}\n\
         ENDSEC;\n\
         END-ISO-10303-21;\n"
    )
}

fn number_log() -> MutationLog {
    serde_json::from_str(
        r#"{"mutations":[{"id":"m1","type":"CREATE_QUANTITY","timestamp":0,"modelId":"m","entityId":8,"psetName":"Qto_New","propName":"Ratio","newValue":0.5,"quantityType":6}]}"#,
    )
    .unwrap()
}

fn quantity_warnings(warnings: &[String]) -> Vec<&String> {
    warnings.iter().filter(|w| w.contains("IfcQuantityNumber")).collect()
}

#[test]
fn merge_names_each_model_for_session_added_quantity_number_15066() {
    let source = file("IFC4", "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);");
    let log = number_log();
    let models = [
        MergedModel { content: source.as_bytes(), id: "a".into(), included: None },
        MergedModel { content: source.as_bytes(), id: "b".into(), included: None },
    ];
    for schema in ["IFC2X3", "IFC4"] {
        let (text, stats) = export_merged_models_with_logs(
            &models,
            &[Some(&log), Some(&log)],
            &MergedOptions { schema: Some(schema.into()), ..Default::default() },
        )
        .unwrap();
        assert!(!text.contains("IFCQUANTITYNUMBER"), "{text}");
        let expected = [
            format!("Model \"a\": Quantity 'Ratio' in 'Qto_New' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because {schema} has no IfcQuantityNumber."),
            format!("Model \"b\": Quantity 'Ratio' in 'Qto_New' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because {schema} has no IfcQuantityNumber."),
        ];
        assert_eq!(quantity_warnings(&stats.warnings), expected.iter().collect::<Vec<_>>(), "{schema}: {:?}", stats.warnings);
    }

    // Single-model export keeps the unprefixed warning line.
    let (_, single_stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
    assert_eq!(
        quantity_warnings(&single_stats.warnings),
        [&"Quantity 'Ratio' in 'Qto_New' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.".to_string()]
    );
}

#[test]
fn empty_model_id_uses_the_same_label_for_omitted_quantities_and_baked_warnings_15066() {
    let source = file(
        "IFC4",
        "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);\n\
         #40=IFCQUANTITYLENGTH('Length',$,$,2.,$);",
    );
    let log: MutationLog = serde_json::from_str(
        r#"{"mutations":[
            {"id":"m1","type":"CREATE_QUANTITY","timestamp":0,"modelId":"m","entityId":8,"psetName":"Qto_New","propName":"Ratio","newValue":0.5,"quantityType":6},
            {"id":"m2","type":"UPDATE_ATTRIBUTE","timestamp":0,"modelId":"m","entityId":40,"attributeName":"LengthValue","newValue":"long"}
        ]}"#,
    )
    .unwrap();
    let models = [
        MergedModel::new(source.as_bytes()),
        MergedModel::new(source.as_bytes()),
        MergedModel { content: source.as_bytes(), id: "0".into(), included: None },
    ];
    let (_, stats) = export_merged_models_with_logs(
        &models,
        &[Some(&log), Some(&log), Some(&log)],
        &MergedOptions { schema: Some("IFC4".into()), ..Default::default() },
    )
    .unwrap();

    assert_eq!(
        quantity_warnings(&stats.warnings),
        [
            &"Model 0: Quantity 'Ratio' in 'Qto_New' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.".to_string(),
            &"Model 1: Quantity 'Ratio' in 'Qto_New' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.".to_string(),
            &"Model \"0\": Quantity 'Ratio' in 'Qto_New' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.".to_string(),
        ]
    );
    let refused: Vec<&String> = stats.warnings.iter().filter(|w| w.contains("not written")).collect();
    assert_eq!(
        refused,
        [
            &"Model 0: entity #40: attribute LengthValue not written - \"long\" is not a number and the slot is REAL-typed".to_string(),
            &"Model 1: entity #40: attribute LengthValue not written - \"long\" is not a number and the slot is REAL-typed".to_string(),
            &"Model \"0\": entity #40: attribute LengthValue not written - \"long\" is not a number and the slot is REAL-typed".to_string(),
        ]
    );
}

#[test]
fn merge_names_each_model_for_in_file_quantity_numbers_including_duplicates_15066() {
    let source_a = file(
        "IFC4X3",
        "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);\n\
         #10=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);\n\
         #11=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);\n\
         #12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_File',$,$,(#10,#11));\n\
         #13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8),#12);",
    );
    let source_b = source_a
        .replace("0OSuGGYUFyIf0LtE29OSuL", "1OSuGGYUFyIf0LtE29OSuL")
        .replace("0OSuGGYUFyIf0LtE29OSuM", "1OSuGGYUFyIf0LtE29OSuM");

    let models = [
        MergedModel { content: source_a.as_bytes(), id: "a".into(), included: None },
        MergedModel { content: source_b.as_bytes(), id: "b".into(), included: None },
    ];
    let opts = MergedOptions { schema: Some("IFC4".into()), ..Default::default() };
    let expected = [
        "Model \"a\": Quantity 'Ratio' in 'Qto_File' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.".to_string(),
        "Model \"a\": Quantity 'Ratio' in 'Qto_File' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.".to_string(),
        "Model \"b\": Quantity 'Ratio' in 'Qto_File' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.".to_string(),
        "Model \"b\": Quantity 'Ratio' in 'Qto_File' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.".to_string(),
    ];

    let (text, stats) = export_merged_models(&models, &opts);
    assert!(!text.contains("IFCQUANTITYNUMBER"), "{text}");
    assert_eq!(quantity_warnings(&stats.warnings), expected.iter().collect::<Vec<_>>(), "{:?}", stats.warnings);

    // Streaming merge writer produces the exact same warnings and bytes.
    let mut streamed = Vec::new();
    let stream_stats = export_merged_models_to_writer(&models, &opts, &mut streamed).unwrap();
    assert_eq!(streamed, text.as_bytes());
    assert_eq!(quantity_warnings(&stream_stats.warnings), expected.iter().collect::<Vec<_>>());

    // Single-model conversion keeps the unprefixed warning line.
    let (_, _, single_warnings) = export_step_with_diagnostics(
        source_a.as_bytes(),
        &StepOptions { schema: Some("IFC4".into()), ..Default::default() },
    )
    .unwrap();
    assert_eq!(
        quantity_warnings(&single_warnings),
        [
            &"Quantity 'Ratio' in 'Qto_File' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.".to_string(),
            &"Quantity 'Ratio' in 'Qto_File' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.".to_string(),
        ]
    );
}
