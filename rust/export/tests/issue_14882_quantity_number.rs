// SPDX-License-Identifier: MPL-2.0
//! An IFC2X3 or IFC4 file has no `IfcQuantityNumber`: the export leaves the
//! quantity out, with what it leaves empty, and names it (#14882). Twin of
//! packages/export/src/quantity-number-omission.test.ts.

use ifc_lite_export::{
    export_merged_models, export_merged_models_with_logs, export_step_with_diagnostics, export_step_with_log,
    MergedModel, MergedOptions, MutationLog, StepOptions,
};

fn file(schema: &str, records: &str) -> String {
    format!("ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('t.ifc','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('0OSuGGYUFyIf0LtE29OSuG',$,'P',$,$,$,$,$,$);\n{records}\nENDSEC;\nEND-ISO-10303-21;\n")
}

const RECORDS: &str = "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);
#9=IFCWALL('0OSuGGYUFyIf0LtE29OSuK',$,'Wall',$,$,$,$,$,$);
#10=IFCQUANTITYNUMBER('Ratio',$,$,0.5,$);
#11=IFCQUANTITYLENGTH('Length',$,$,2.,$);
#12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_Mixed',$,$,(#10,#11));
#13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8,#9),#12);
#20=IFCQUANTITYNUMBER('Only',$,$,3.,$);
#21=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuN',$,'Qto_Only',$,$,(#20));
#22=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuO',$,$,$,(#8),#21);
#30=IFCQUANTITYNUMBER('Nested',$,$,7.,$);
#31=IFCPHYSICALCOMPLEXQUANTITY('Layer',$,(#30),'layer',$,$);
#32=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuP',$,'Qto_Type',$,$,(#31));
#33=IFCWALLTYPE('0OSuGGYUFyIf0LtE29OSuI',$,'Type',$,$,(#32),$,$,$,.STANDARD.);";

fn line<'a>(text: &'a str, id: &str) -> &'a str {
    text.lines().find(|line| line.starts_with(id)).unwrap_or_default()
}

fn check(text: &str, warnings: &[String], schema: &str, prefix: &str) {
    assert!(!text.contains("IFCQUANTITYNUMBER"), "{text}");
    for gone in ["#21=", "#22=", "#31=", "#32="] {
        assert_eq!(line(text, gone), "", "{schema}");
    }
    assert!(line(text, "#12=").ends_with(",(#11));"), "{text}");
    assert_ne!(line(text, "#13="), "", "{schema}");
    assert!(line(text, "#33=").contains(",'Type',$,$,$,"), "{text}");
    for expected in [
        format!("{prefix}Quantity 'Ratio' in 'Qto_Mixed' of #8 (0OSuGGYUFyIf0LtE29OSuH) and 1 more: 0.5 was left out, because {schema} has no IfcQuantityNumber."),
        format!("{prefix}Quantity 'Only' in 'Qto_Only' of #8 (0OSuGGYUFyIf0LtE29OSuH): 3 was left out, because {schema} has no IfcQuantityNumber."),
        format!("{prefix}Quantity 'Nested' in 'Qto_Type' of #33 (0OSuGGYUFyIf0LtE29OSuI): 7 was left out, because {schema} has no IfcQuantityNumber."),
    ] {
        assert!(warnings.contains(&expected), "missing {expected}\nin {warnings:#?}");
    }
}

#[test]
fn converting_an_ifc4x3_file_leaves_the_quantity_out_and_names_it_14882() {
    let source = file("IFC4X3", RECORDS);
    for schema in ["IFC2X3", "IFC4"] {
        let options = StepOptions { schema: Some(schema.into()), ..Default::default() };
        let (text, _, warnings) = export_step_with_diagnostics(source.as_bytes(), &options).unwrap();
        check(&text, &warnings, schema, "");

        let models = [MergedModel { content: source.as_bytes(), id: "m".into(), included: None }];
        let (text, stats) = export_merged_models(&models, &MergedOptions { schema: Some(schema.into()), ..Default::default() });
        check(&text, &stats.warnings, schema, "Model \"m\": ");
    }
}

#[test]
fn comments_before_the_name_value_set_and_element_do_not_hide_them_15053() {
    let records = RECORDS.replace("NUMBER('", "NUMBER(/*n*/'").replace("0.5", "/*v*/0.5").replace("$,'Qto_", "$,/*s*/'Qto_").replace("IFCWALL('", "IFCWALL(/*g*/'");
    let options = StepOptions { schema: Some("IFC4".into()), ..Default::default() };
    let (text, _, warnings) = export_step_with_diagnostics(file("IFC4X3", &records).as_bytes(), &options).unwrap();
    check(&text, &warnings, "IFC4", "");
}

fn number_log() -> MutationLog {
    serde_json::from_str(r#"{"mutations":[{"id":"m1","type":"CREATE_QUANTITY","timestamp":0,"modelId":"m","entityId":8,"psetName":"Qto_New","propName":"Ratio","newValue":0.5,"quantityType":6}]}"#).unwrap()
}

#[test]
fn a_quantity_the_log_adds_is_left_out_below_ifc4x3_14882() {
    let source = file("IFC4", "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);\n#2=IFCQUANTITYNUMBER('Kept',$,$,1.5,$);");
    let message = "Quantity 'Ratio' in 'Qto_New' of #8 (0OSuGGYUFyIf0LtE29OSuH): 0.5 was left out, because IFC4 has no IfcQuantityNumber.";

    let (text, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &number_log()).unwrap();
    assert!(!text.contains("'Ratio'") && !text.contains("IFCELEMENTQUANTITY") && !text.contains("IFCRELDEFINESBYPROPERTIES"), "{text}");
    // Nothing is converted, so what already stood in the file stays.
    assert!(text.contains("#2=IFCQUANTITYNUMBER('Kept',$,$,1.5,$);"), "{text}");
    assert!(stats.warnings.iter().any(|warning| warning == message), "{:#?}", stats.warnings);

    let newer = StepOptions { schema: Some("IFC4X3".into()), ..Default::default() };
    let (text, _) = export_step_with_log(source.as_bytes(), &newer, &number_log()).unwrap();
    assert!(text.contains("IFCQUANTITYNUMBER('Ratio',$,$,0.5,$)"), "{text}");
}

#[test]
fn a_quantity_of_the_file_retyped_to_a_number_is_left_out_14882() {
    let source = file("IFC4", "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);
#2=IFCQUANTITYNUMBER('Kept',$,$,1.5,$);
#10=IFCQUANTITYLENGTH('Changed',$,$,2.,$);
#11=IFCQUANTITYLENGTH('Length',$,$,4.,$);
#12=IFCELEMENTQUANTITY('0OSuGGYUFyIf0LtE29OSuL',$,'Qto_File',$,$,(#10,#11));
#13=IFCRELDEFINESBYPROPERTIES('0OSuGGYUFyIf0LtE29OSuM',$,$,$,(#8),#12);");
    let log: MutationLog = serde_json::from_str(r#"{"mutations":[{"id":"m1","type":"UPDATE_ENTITY_TYPE","timestamp":0,"modelId":"m","entityId":10,"oldValue":null,"entityType":"IfcQuantityNumber","newValue":"IfcQuantityNumber"}]}"#).unwrap();
    let (text, stats) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).unwrap();
    assert_eq!(line(&text, "#10="), "", "{text}");
    assert!(line(&text, "#12=").ends_with(",(#11));"), "{text}");
    // The record nobody touched stays exactly as it was.
    assert!(text.contains("#2=IFCQUANTITYNUMBER('Kept',$,$,1.5,$);"), "{text}");
    let message = "Quantity 'Changed' in 'Qto_File' of #8 (0OSuGGYUFyIf0LtE29OSuH): 2 was left out, because IFC4 has no IfcQuantityNumber.";
    assert!(stats.warnings.iter().any(|warning| warning == message), "{:#?}", stats.warnings);
}

#[test]
fn a_merge_decides_by_its_own_schema_14882() {
    let source = file("IFC4", "#8=IFCWALL('0OSuGGYUFyIf0LtE29OSuH',$,'Wall',$,$,$,$,$,$);");
    let log = number_log();
    let models = [MergedModel { content: source.as_bytes(), id: "m".into(), included: None }];
    let merge = |schema: &str| export_merged_models_with_logs(&models, &[Some(&log)], &MergedOptions { schema: Some(schema.into()), ..Default::default() }).unwrap();

    let (text, stats) = merge("IFC4");
    assert!(!text.contains("IFCQUANTITYNUMBER"), "{text}");
    assert!(stats.warnings.iter().any(|warning| warning.starts_with("Model \"m\": Quantity 'Ratio' in 'Qto_New'")), "{:#?}", stats.warnings);
    let (text, _) = merge("IFC4X3");
    assert!(text.contains("IFCQUANTITYNUMBER('Ratio',$,$,0.5,$)"), "{text}");
}
