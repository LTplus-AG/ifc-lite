// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15104: quantity edits on an `IfcTypeObject` reach the quantity sets it owns
//! through `HasPropertySets`, matching the TypeScript STEP exporter.

use std::io::ErrorKind;

use ifc_lite_export::{export_step_with_log, export_step_with_log_to_writer, MutationLog, StepOptions};

const HEADER_IFC4: &str = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');\nFILE_NAME('src.ifc','2024-05-01T10:00:00',('Author'),('Org'),'Tool 1.0','Tool','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
const FOOTER: &str = "ENDSEC;\nEND-ISO-10303-21;\n";

fn ifc4(body: &str) -> String {
    format!("{HEADER_IFC4}{body}{FOOTER}")
}

fn export(source: &str, log_json: &str, opts: &StepOptions) -> (String, ifc_lite_export::LogExportStats) {
    let log = MutationLog::from_json(log_json).expect("log parses");
    export_step_with_log(source.as_bytes(), opts, &log).expect("export succeeds")
}

#[test]
fn noop_edit_on_type_owned_quantity_records_zero_modifications() {
    // A no-op must not normalize the whitespace in HasPropertySets (#15104).
    let source = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,( #20 ),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n",
    );
    let log = r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","newValue":4,"quantityType":0}]}"#;
    let (out, stats) = export(&source, log, &StepOptions::default());

    assert_eq!(stats.modified_entities, 0);
    assert_eq!(stats.new_entities, 0);
    assert!(out.contains("#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));"), "{out}");
    assert!(
        out.contains("#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,( #20 ),$,$,$,.STANDARD.);"),
        "{out}"
    );
}

const CREATE_LENGTH_SET: &str = r#"{"type":"CREATE_QUANTITY","entityId":10,"psetName":"Q_New","newValue":[{"name":"Length","quantityType":0,"value":10,"unit":"mm"}]}"#;
const MILLIMETRES: &str = "#40=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n";

fn type_in_metre_project(extra: &str) -> String {
    ifc4(&format!(
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#2=IFCUNITASSIGNMENT((#1));\n\
#3=IFCPROJECT('0ProjectGlobalId000003',$,'Project',$,$,$,$,$,#2);\n\
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Basic Wall',$,$,$,$,$,$,.STANDARD.);\n\
{extra}"
    ))
}

#[test]
fn recreating_a_deleted_type_set_keeps_the_row_unit() {
    // #14918, #14673: the set made again after a deletion keeps the unit it names.
    let source = type_in_metre_project(MILLIMETRES);
    let delete = r#"{"type":"DELETE_QUANTITY_SET","entityId":10,"psetName":"Q_New"}"#;
    let log = format!(r#"{{"mutations":[{CREATE_LENGTH_SET},{delete},{CREATE_LENGTH_SET}]}}"#);
    let (out, stats) = export(&source, &log, &StepOptions::default());
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    assert_eq!(out.matches("=IFCQUANTITYLENGTH('Length',$,#40,10.,$);").count(), 1, "{out}");
}

#[test]
fn a_changed_type_owned_quantity_keeps_the_unit_of_the_file() {
    // The project uses metres. The type states its length in a foot of 0.3 m,
    // which no standard unit matches, so only record #42 can carry it.
    let source = type_in_metre_project(
        "#40=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
#41=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3),#1);\n\
#42=IFCCONVERSIONBASEDUNIT(#40,.LENGTHUNIT.,'FOOT',#41);\n\
#21=IFCQUANTITYLENGTH('Length',$,#42,30.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n",
    )
    .replace("'Basic Wall',$,$,$,", "'Basic Wall',$,$,(#20),");
    for unit in ["", r#","unit":"ft","unitFromFile":true,"unitSiScale":0.3"#] {
        let log = format!(
            r#"{{"mutations":[{{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0{unit}}}]}}"#
        );
        let (out, stats) = export(&source, &log, &StepOptions::default());
        assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
        assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,#42,31.,$);"), "{unit}: {out}");
    }
}

#[test]
fn relationship_attached_type_quantity_edits_are_refused() {
    let related = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,$,$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q_Rel',$,$,(#21));\n\
#22=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000022',$,$,$,(#10),#20);\n",
    );
    let log_rel = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q_Rel","propName":"Length","newValue":9,"quantityType":0}]}"#,
    )
    .unwrap();
    let err = export_step_with_log(related.as_bytes(), &StepOptions::default(), &log_rel).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidInput);
    assert!(err.to_string().contains("Relationship-attached Type quantity edits are unsupported"), "{err}");

    let multi_set = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,$,$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q_Rel',$,$,(#21));\n\
#31=IFCQUANTITYVOLUME('Volume',$,$,3.,$);\n\
#30=IFCELEMENTQUANTITY('0QsetGlobalId000000030',$,'Q_Other',$,$,(#31));\n\
#22=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000022',$,$,$,(#10),IFCPROPERTYSETDEFINITIONSET((#20,#30)));\n",
    );
    let err = export_step_with_log(multi_set.as_bytes(), &StepOptions::default(), &log_rel).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidInput);
    assert!(err.to_string().contains("Relationship-attached Type quantity edits are unsupported"), "{err}");
}

#[test]
fn relationship_attached_type_unit_edits_preserve_noop_identity() {
    let opts = StepOptions::default();
    for rel_line in [
        "#22=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000022',$,$,$,(#10),#20);\n",
        "#22=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000022',$,$,$,(#10),IFCPROPERTYSETDEFINITIONSET((#30,#20)));\n",
    ] {
        let src = ifc4(&format!(
            "#40=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,$,$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,#40,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q_Rel',$,$,(#21));\n\
#31=IFCQUANTITYVOLUME('Volume',$,$,3.,$);\n\
#30=IFCELEMENTQUANTITY('0QsetGlobalId000000030',$,'Q_Other',$,$,(#31));\n\
{rel_line}"
        ));
        for refusal_json in [
            r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q_Rel","propName":"Length","oldValue":4,"newValue":4,"quantityType":0,"unitRemoved":true}]}"#,
            r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q_Rel","propName":"Length","oldValue":4,"newValue":4,"quantityType":0,"unit":"cm"}]}"#,
        ] {
            let log = MutationLog::from_json(refusal_json).unwrap();
            let err = export_step_with_log(src.as_bytes(), &opts, &log).unwrap_err();
            assert_eq!(err.kind(), ErrorKind::InvalidInput);
            assert!(err.to_string().contains("Relationship-attached Type quantity edits are unsupported"), "{err}");
        }
        let (out_noop, stats_noop) = export(
            &src,
            r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q_Rel","propName":"Length","oldValue":4,"newValue":4,"quantityType":0,"unit":"mm","unitFromFile":true}]}"#,
            &opts,
        );
        assert_eq!(stats_noop.modified_entities, 0, "{out_noop}");
        assert_eq!(stats_noop.new_entities, 0, "{out_noop}");
        assert!(out_noop.contains("#20=IFCELEMENTQUANTITY("), "{out_noop}");
    }
}

#[test]
fn recorded_unit_scales_are_checked_against_the_file() {
    let opts = StepOptions::default();
    // Cross-file unitSiScale mismatch (0.3 m custom foot vs 0.3048 m international foot) is refused; matching 0.3 m foot keeps #42.
    let foot_file = |factor: &str| {
        ifc4(&format!(
            "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#40=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
#41=IFCMEASUREWITHUNIT(IFCLENGTHMEASURE({factor}),#1);\n\
#42=IFCCONVERSIONBASEDUNIT(#40,.LENGTHUNIT.,'FOOT',#41);\n\
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Basic Wall',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,#42,30.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n"
        ))
    };
    let log_odd = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0,"unit":"ft","unitFromFile":true,"unitSiScale":0.3}]}"#,
    ).unwrap();
    let err_scale = export_step_with_log(foot_file("0.3048").as_bytes(), &opts, &log_odd).unwrap_err();
    assert_eq!(err_scale.kind(), ErrorKind::InvalidInput);
    assert!(err_scale.to_string().contains(r#"the recorded "ft" is 0.3 in SI units"#), "{err_scale}");

    // Invalid unitSiScale (0 or -1) is refused for both unitFromFile:true and repeated named units (never silently dropped to None).
    for invalid_log in [
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0,"unit":"ft","unitFromFile":true,"unitSiScale":0}]}"#,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0,"unit":"ft","unitFromFile":true,"unitSiScale":-1}]}"#,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0,"unit":"ft","unitSiScale":0}]}"#,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":30,"newValue":31,"quantityType":0,"unit":"ft","unitSiScale":-1}]}"#,
    ] {
        let log = MutationLog::from_json(invalid_log).unwrap();
        let err = export_step_with_log(foot_file("0.3048").as_bytes(), &opts, &log).unwrap_err();
        assert_eq!(err.kind(), ErrorKind::InvalidInput);
        assert!(err.to_string().contains("Cannot restore the unit of quantity"), "{err}");
    }
    let (out_odd_ok, stats_odd_ok) = export_step_with_log(foot_file("0.3").as_bytes(), &opts, &log_odd).unwrap();
    assert!(stats_odd_ok.warnings.is_empty(), "{:?}", stats_odd_ok.warnings);
    assert!(out_odd_ok.contains("#43=IFCQUANTITYLENGTH('Length',$,#42,31.,$);"), "{out_odd_ok}");
}

#[test]
fn unidentified_type_quantity_edits_are_refused() {
    let unidentified = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY($,$,'Q1',$,$,(#21));\n",
    );
    let log_unid = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","newValue":9,"quantityType":0}]}"#,
    )
    .unwrap();
    let err = export_step_with_log(unidentified.as_bytes(), &StepOptions::default(), &log_unid).unwrap_err();
    assert_eq!(err.kind(), ErrorKind::InvalidInput);
    assert!(err.to_string().contains("Native type quantity definition identity is missing or ambiguous"), "{err}");
}

#[test]
fn update_quantity_in_type_owned_set_repoints_has_property_sets() {
    let source = ifc4(
        "#1=IFCPERSON($,'Doe','Jane',$,$,$,$,$);\n\
#2=IFCORGANIZATION($,'Org',$,$,$);\n\
#3=IFCPERSONANDORGANIZATION(#1,#2,$);\n\
#4=IFCAPPLICATION(#2,'1.0','Tool','Tool');\n\
#5=IFCOWNERHISTORY(#3,#4,$,.ADDED.,$,$,$,1714557600);\n\
#10=IFCWALLTYPE('0WallTypeGlobalId00010',#5,'Basic Wall',$,$,(#20,#30),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length','orig desc',$,4.,'L');\n\
#22=IFCQUANTITYAREA('Area',$,$,12.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',#5,'Q1','q1 desc','q1 method',(#21,#22));\n\
#31=IFCQUANTITYVOLUME('Volume',$,$,3.,$);\n\
#30=IFCELEMENTQUANTITY('0QsetGlobalId000000030',#5,'Q2',$,$,(#31));\n",
    );
    let log_json = r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","newValue":9,"quantityType":0}]}"#;
    let opts = StepOptions { time_stamp: Some("2020-01-01T00:00:00".into()), ..StepOptions::default() };
    let (out, stats) = export(&source, log_json, &opts);

    assert_eq!(stats.modified_entities, 1);
    assert_eq!(stats.new_entities, 2);
    assert!(out.contains("Re-exported by ifc-lite, 3 modifications"), "{out}");
    assert!(!out.contains("#20="), "replaced source set #20 must be withheld:\n{out}");
    assert!(!out.contains("IFCRELDEFINESBYPROPERTIES"), "type-owned quantity edit must not emit a relation:\n{out}");
    assert!(out.contains("#30=IFCELEMENTQUANTITY('0QsetGlobalId000000030',#5,'Q2',$,$,(#31));"), "{out}");
    assert!(out.contains("#32=IFCQUANTITYLENGTH('Length','orig desc',$,9.,'L');"), "{out}");
    assert!(out.contains(",#5,'Q1','q1 desc','q1 method',(#32,#22));"), "{out}");
    assert!(!out.contains("0QsetGlobalId000000020"), "copied type quantity set must get a fresh GlobalId:\n{out}");
    assert!(
        out.contains("#10=IFCWALLTYPE('0WallTypeGlobalId00010',#5,'Basic Wall',$,$,(#33,#30),$,$,$,.STANDARD.);"),
        "HasPropertySets must repoint #20 -> #33 in place:\n{out}"
    );

    let log = MutationLog::from_json(log_json).unwrap();
    let mut streamed = Vec::new();
    export_step_with_log_to_writer(source.as_bytes(), &opts, &log, &mut streamed).unwrap();
    assert_eq!(out.as_bytes(), streamed.as_slice());
}

#[test]
fn update_quantity_in_shared_type_owned_set_keeps_other_type_intact() {
    let source = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20),$,$,$,.STANDARD.);\n\
#11=IFCWALLTYPE('0WallTypeGlobalId00011',$,'Type B',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#22=IFCQUANTITYAREA('Area',$,$,12.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21,#22));\n",
    );
    let log = r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","newValue":7,"quantityType":0}]}"#;
    let (out, _) = export(&source, log, &StepOptions::default());

    assert!(
        out.contains("#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21,#22));"),
        "shared #20 stays for #11:\n{out}"
    );
    assert!(out.contains("#11=IFCWALLTYPE('0WallTypeGlobalId00011',$,'Type B',$,$,(#20),$,$,$,.STANDARD.);"), "{out}");
    assert!(out.contains("#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#24),$,$,$,.STANDARD.);"), "{out}");
    assert!(out.contains("#23=IFCQUANTITYLENGTH('Length',$,$,7.,$);"), "{out}");
    assert!(out.contains("(#23,#22));"), "{out}");
}

#[test]
fn update_quantity_and_property_on_same_type_compose_in_has_property_sets() {
    let source = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#15,#20),$,$,$,.STANDARD.);\n\
#14=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('1HR'),$);\n\
#15=IFCPROPERTYSET('0PsetGlobalId000000015',$,'Pset_Wall',$,(#14));\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#22=IFCQUANTITYAREA('Area',$,$,12.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21,#22));\n",
    );
    let log = r#"{"mutations":[
        {"type":"UPDATE_PROPERTY","entityId":10,"psetName":"Pset_Wall","propName":"FireRating","newValue":"2HR","valueType":0},
        {"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","newValue":8,"quantityType":0}
    ]}"#;
    let (out, stats) = export(&source, log, &StepOptions::default());

    assert_eq!(stats.modified_entities, 1);
    assert!(!out.contains("#15="), "{out}");
    assert!(!out.contains("#20="), "{out}");
    assert!(!out.contains("IFCRELDEFINESBYPROPERTIES"), "{out}");
    assert!(out.contains("#23=IFCPROPERTYSINGLEVALUE('FireRating',$,IFCLABEL('2HR'),$);"), "{out}");
    assert!(out.contains("#24=IFCPROPERTYSET('0PsetGlobalId000000015',$,'Pset_Wall',$,(#23));"), "{out}");
    assert!(out.contains("#25=IFCQUANTITYLENGTH('Length',$,$,8.,$);"), "{out}");
    assert!(out.contains("#26=IFCELEMENTQUANTITY("), "{out}");
    assert!(
        out.contains("#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#24,#26),$,$,$,.STANDARD.);"),
        "{out}"
    );
}

#[test]
fn delete_quantity_and_complex_member_retention_on_type_owned_set() {
    let source = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20,#30),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q_Simple',$,$,(#21));\n\
#31=IFCQUANTITYLENGTH('Width',$,$,2.,$);\n\
#32=IFCQUANTITYLENGTH('Part',$,$,1.,$);\n\
#33=IFCPHYSICALCOMPLEXQUANTITY('Group',$,(#32),'Usage',$,$);\n\
#30=IFCELEMENTQUANTITY('0QsetGlobalId000000030',$,'Q_Complex',$,$,(#31,#33));\n",
    );
    let log = r#"{"mutations":[
        {"type":"DELETE_QUANTITY","entityId":10,"psetName":"Q_Simple","propName":"Length"},
        {"type":"DELETE_QUANTITY","entityId":10,"psetName":"Q_Complex","propName":"Width"}
    ]}"#;
    let (out, _) = export(&source, log, &StepOptions::default());

    assert!(!out.contains("#20="), "emptied simple set #20 must be withheld:\n{out}");
    assert!(!out.contains("#30="), "replaced complex set #30 must be withheld:\n{out}");
    assert!(out.contains("#33=IFCPHYSICALCOMPLEXQUANTITY('Group',$,(#32),'Usage',$,$);"), "{out}");
    assert!(out.contains("#34=IFCELEMENTQUANTITY("), "{out}");
    assert!(out.contains(",$,'Q_Complex',$,$,(#33));"), "complex member #33 must survive:\n{out}");
    assert!(out.contains("#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#34),$,$,$,.STANDARD.);"), "{out}");
}

#[test]
fn create_new_and_delete_type_owned_quantity_sets() {
    let source = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q_Old',$,$,(#21));\n",
    );
    let log = r#"{"mutations":[
        {"type":"DELETE_QUANTITY_SET","entityId":10,"psetName":"Q_Old"},
        {"type":"CREATE_QUANTITY","entityId":10,"psetName":"Q_New","propName":"Area","newValue":6,"quantityType":1}
    ]}"#;
    let (out, _) = export(&source, log, &StepOptions::default());

    assert!(!out.contains("#20="), "{out}");
    assert!(!out.contains("#21="), "{out}");
    assert!(!out.contains("IFCRELDEFINESBYPROPERTIES"), "{out}");
    assert!(out.contains("#22=IFCQUANTITYAREA('Area',$,$,6.,$);"), "{out}");
    assert!(out.contains(",$,'Q_New',$,$,(#22));"), "{out}");
    assert!(out.contains("#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#23),$,$,$,.STANDARD.);"), "{out}");

    // #14918 and #15104: same-name recreation starts empty even for a type.
    let recreated = log.replace("Q_New", "Q_Old");
    let (out, _) = export(&source, &recreated, &StepOptions::default());
    assert_eq!(out.matches("=IFCELEMENTQUANTITY(").count(), 1, "{out}");
    assert!(!out.contains("IFCQUANTITYLENGTH("), "{out}");
    assert!(!out.contains("IFCRELDEFINESBYPROPERTIES"), "{out}");
    assert!(out.contains("#22=IFCQUANTITYAREA('Area',$,$,6.,$);"), "{out}");
    assert!(out.contains(",$,'Q_Old',$,$,(#22));"), "{out}");
    assert!(out.contains("#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#23),$,$,$,.STANDARD.);"), "{out}");
}

#[test]
fn same_name_type_owned_sets_replace_only_claiming_set() {
    let source = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20,#30),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Twin',$,$,(#21));\n\
#31=IFCQUANTITYLENGTH('Width',$,$,2.,$);\n\
#30=IFCELEMENTQUANTITY('0QsetGlobalId000000030',$,'Twin',$,$,(#31));\n",
    );
    let log = r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Twin","propName":"Width","newValue":5,"quantityType":0}]}"#;
    let (out, _) = export(&source, log, &StepOptions::default());

    assert!(
        out.contains("#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Twin',$,$,(#21));"),
        "first set untouched:\n{out}"
    );
    assert!(!out.contains("#30="), "second set replaced:\n{out}");
    assert!(out.contains("#32=IFCQUANTITYLENGTH('Width',$,$,5.,$);"), "{out}");
    assert!(
        out.contains("#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20,#33),$,$,$,.STANDARD.);"),
        "{out}"
    );
}

#[test]
fn ifc2x3_door_style_and_ifc4_to_ifc2x3_conversion_handle_type_quantities() {
    let ifc2x3 = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION(('ViewDefinition [CoordinationView_V2.0]'),'2;1');\nFILE_NAME('src.ifc','2024-05-01T10:00:00',('A'),('B'),'Tool','Tool','');\nFILE_SCHEMA(('IFC2X3'));\nENDSEC;\nDATA;\n\
#10=IFCDOORSTYLE('0DoorStyleGlobalId0010',$,'Door style',$,$,(#20),$,$,.SINGLE_SWING_LEFT.,.WOOD.,.F.,.F.);\n\
#21=IFCQUANTITYLENGTH('Height','h',$,2.1);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'BaseQuantities',$,$,(#21));\n\
ENDSEC;\nEND-ISO-10303-21;\n";
    let log = r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"BaseQuantities","propName":"Height","newValue":2.4,"quantityType":0}]}"#;
    let (out2x3, _) = export(ifc2x3, log, &StepOptions::default());
    assert!(!out2x3.contains("#20="), "{out2x3}");
    assert!(out2x3.contains("#22=IFCQUANTITYLENGTH('Height','h',$,2.4);"), "{out2x3}");
    assert!(out2x3.contains("#10=IFCDOORSTYLE('0DoorStyleGlobalId0010',$,'Door style',$,$,(#23),$,$,.SINGLE_SWING_LEFT.,.WOOD.,.F.,.F.);"), "{out2x3}");

    let ifc4_door = ifc4(
        "#10=IFCDOORTYPE('0DoorTypeGlobalId00010',$,'Door type',$,$,(#20),$,$,$,.DOOR.,.SINGLE_SWING_LEFT.,.F.,$);\n\
#21=IFCQUANTITYLENGTH('Height','h',$,2.1,'H');\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'BaseQuantities',$,$,(#21));\n",
    );
    let (converted, _) =
        export(&ifc4_door, log, &StepOptions { schema: Some("IFC2X3".into()), ..StepOptions::default() });
    assert!(
        converted.contains("#22=IFCQUANTITYLENGTH('Height','h',$,2.4);"),
        "Formula trimmed for IFC2X3:\n{converted}"
    );
    assert!(
        converted.contains("#10=IFCDOORSTYLE('0DoorTypeGlobalId00010',"),
        "IFCDOORTYPE converted to IFCDOORSTYLE:\n{converted}"
    );
    assert!(converted.contains(",(#23),"), "{converted}");
}

#[test]
fn unit_preservation_removal_noop_and_warnings_on_type_owned_quantities() {
    let source = ifc4(
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#2=IFCUNITASSIGNMENT((#1));\n\
#3=IFCPROJECT('0ProjectGlobalId000003',$,'Project',$,$,$,$,$,#2);\n\
#40=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n\
#41=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);\n\
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Basic Wall',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length','orig desc',#40,4000.,'L');\n\
#22=IFCQUANTITYAREA('Area',$,#41,1200.,$);\n\
#23=IFCQUANTITYLENGTH('Raw',$,#99,5.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1','q1 desc','q1 method',(#21,#22,#23));\n",
    );
    let opts = StepOptions::default();

    // 1. Plain value edit with unitFromFile:true keeps unassigned #40 (mm) and #41 (cm²).
    let (out_mm, stats_mm) = export(
        &source,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":4000,"newValue":9000,"quantityType":0,"unit":"mm","unitFromFile":true}]}"#,
        &opts,
    );
    assert!(stats_mm.warnings.is_empty(), "{:?}", stats_mm.warnings);
    assert!(out_mm.contains("#42=IFCQUANTITYLENGTH('Length','orig desc',#40,9000.,'L');"), "{out_mm}");

    let (out_area, stats_area) = export(
        &source,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Area","oldValue":1200,"newValue":2400,"quantityType":1,"unit":"cm²","unitFromFile":true}]}"#,
        &opts,
    );
    assert!(stats_area.warnings.is_empty(), "{:?}", stats_area.warnings);
    assert!(out_area.contains("#42=IFCQUANTITYAREA('Area',$,#41,2400.,$);"), "{out_area}");

    // 2. Repeating the old value and unit (with or without unitFromFile) is a no-op.
    for log_noop in [
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":4000,"newValue":4000,"quantityType":0,"unit":"mm","unitFromFile":true}]}"#,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":4000,"newValue":4000,"quantityType":0,"unit":"mm"}]}"#,
    ] {
        let (out_noop, stats_noop) = export(&source, log_noop, &opts);
        assert_eq!(stats_noop.modified_entities, 0, "{out_noop}");
        assert_eq!(stats_noop.new_entities, 0, "{out_noop}");
        assert!(out_noop.contains("#20=IFCELEMENTQUANTITY("), "{out_noop}");
    }

    // 3. Explicit unitRemoved:true clears #40 (and unreadable #99) to $, and survives a later value edit.
    let (out_rm, stats_rm) = export(
        &source,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":4000,"newValue":4000,"quantityType":0,"unitRemoved":true},{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":4000,"newValue":5000,"quantityType":0}]}"#,
        &opts,
    );
    assert!(stats_rm.warnings.is_empty(), "{:?}", stats_rm.warnings);
    assert!(out_rm.contains("#42=IFCQUANTITYLENGTH('Length','orig desc',$,5000.,'L');"), "{out_rm}");

    let (out_raw_rm, stats_raw_rm) = export(
        &source,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Raw","oldValue":5,"newValue":5,"quantityType":0,"unitRemoved":true}]}"#,
        &opts,
    );
    assert!(stats_raw_rm.warnings.is_empty(), "{:?}", stats_raw_rm.warnings);
    assert!(out_raw_rm.contains("#42=IFCQUANTITYLENGTH('Raw',$,$,5.,$);"), "{out_raw_rm}");

    // 4. Kind change drops native unit with warning; unwritable named unit writes $ with warning.
    let (out_kind, stats_kind) = export(
        &source,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":4000,"newValue":12,"quantityType":1}]}"#,
        &opts,
    );
    assert!(out_kind.contains("#42=IFCQUANTITYAREA('Length','orig desc',$,12.,'L');"), "{out_kind}");
    assert!(
        stats_kind.warnings.iter().any(|w| w.contains(r#"The unit "mm" could not be written"#)),
        "{:?}",
        stats_kind.warnings
    );

    let (out_bad, stats_bad) = export(
        &source,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":4000,"newValue":9,"quantityType":0,"unit":"furlongs"}]}"#,
        &opts,
    );
    assert!(out_bad.contains("#42=IFCQUANTITYLENGTH('Length','orig desc',$,9.,'L');"), "{out_bad}");
    assert!(
        stats_bad.warnings.iter().any(|w| w.contains(r#"The unit "furlongs" could not be written"#)),
        "{:?}",
        stats_bad.warnings
    );

    // 5. unitFromFile:"unused" on a kind change warns for the dropped native unit (not silent removal).
    let (out_unused, stats_unused) = export(
        &source,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":4000,"newValue":12,"quantityType":1,"unitFromFile":"unused"}]}"#,
        &opts,
    );
    assert!(out_unused.contains("#42=IFCQUANTITYAREA('Length','orig desc',$,12.,'L');"), "{out_unused}");
    assert!(
        stats_unused.warnings.iter().any(|w| w.contains(r#"The unit "mm" could not be written"#)),
        "{:?}",
        stats_unused.warnings
    );

    // 6. unitFromFile:"unused" replayed on another file that already has the target kind clears its unit rather than inheriting it.
    let (out_unused_same, stats_unused_same) = export(
        &source,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Area","oldValue":1200,"newValue":7,"quantityType":1,"unitFromFile":"unused"}]}"#,
        &opts,
    );
    assert!(stats_unused_same.warnings.is_empty(), "{:?}", stats_unused_same.warnings);
    assert!(out_unused_same.contains("#42=IFCQUANTITYAREA('Area',$,$,7.,$);"), "{out_unused_same}");

    // 7. Same-file unresolved units (Raw #99, mismatched UnitType Odd #41 cm² on length, and $-factor FOOT #42) keep their reference when unitFromFile:true omits unit.
    let (out_raw_keep, stats_raw_keep) = export(
        &source,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Raw","oldValue":5,"newValue":8,"quantityType":0,"unitFromFile":true}]}"#,
        &opts,
    );
    assert!(stats_raw_keep.warnings.is_empty(), "{:?}", stats_raw_keep.warnings);
    assert!(out_raw_keep.contains("#42=IFCQUANTITYLENGTH('Raw',$,#99,8.,$);"), "{out_raw_keep}");

    let unresolved_src = ifc4(
        "#40=IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0);\n\
#41=IFCSIUNIT(*,.AREAUNIT.,.CENTI.,.SQUARE_METRE.);\n\
#42=IFCCONVERSIONBASEDUNIT(#40,.LENGTHUNIT.,'FOOT',$);\n\
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Basic Wall',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Odd',$,#41,6.,$);\n\
#22=IFCQUANTITYLENGTH('BadFoot',$,#42,10.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21,#22));\n",
    );
    let (out_odd, stats_odd) = export(
        &unresolved_src,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Odd","oldValue":6,"newValue":7,"quantityType":0,"unitFromFile":true}]}"#,
        &opts,
    );
    assert!(stats_odd.warnings.is_empty(), "{:?}", stats_odd.warnings);
    assert!(out_odd.contains("#43=IFCQUANTITYLENGTH('Odd',$,#41,7.,$);"), "{out_odd}");

    let (out_bad_foot, stats_bad_foot) = export(
        &unresolved_src,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"BadFoot","oldValue":10,"newValue":12,"quantityType":0,"unitFromFile":true}]}"#,
        &opts,
    );
    assert!(stats_bad_foot.warnings.is_empty(), "{:?}", stats_bad_foot.warnings);
    assert!(out_bad_foot.contains("#43=IFCQUANTITYLENGTH('BadFoot',$,#42,12.,$);"), "{out_bad_foot}");
}

#[test]
fn cross_file_unit_without_a_matching_reference_warns_or_refuses() {
    let opts = StepOptions::default();

    // Cross-file standard unitFromFile:true onto a metre file synthesizes the missing mm unit (#14673);
    // a non-standard unit absent from the file warns instead of silently writing 9000 m.
    let metre_only = ifc4(
        "#1=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
#2=IFCUNITASSIGNMENT((#1));\n\
#3=IFCPROJECT('0ProjectGlobalId000003',$,'Project',$,$,$,$,$,#2);\n\
#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Basic Wall',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n",
    );
    let (out_synth, stats_synth) = export(
        &metre_only,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":4000,"newValue":9000,"quantityType":0,"unit":"mm","unitFromFile":true,"unitSiScale":0.001}]}"#,
        &opts,
    );
    assert!(stats_synth.warnings.is_empty(), "{:?}", stats_synth.warnings);
    assert!(out_synth.contains("#22=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);"), "{out_synth}");
    assert!(out_synth.contains("#23=IFCQUANTITYLENGTH('Length',$,#22,9000.,$);"), "{out_synth}");
    assert!(out_synth.find("#22=").unwrap() < out_synth.find("#23=").unwrap(), "{out_synth}");

    let (out_warn, stats_warn) = export(
        &metre_only,
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","oldValue":4000,"newValue":9000,"quantityType":0,"unit":"SPAN","unitFromFile":true}]}"#,
        &opts,
    );
    assert!(out_warn.contains("#22=IFCQUANTITYLENGTH('Length',$,$,9000.,$);"), "{out_warn}");
    assert!(
        stats_warn.warnings.iter().any(|w| w.contains(r#"The unit "SPAN" could not be written"#)),
        "{:?}",
        stats_warn.warnings
    );

    // Unreadable unitFromFile:true (no symbol) onto a file with $ is refused.
    let log_no_sym = MutationLog::from_json(
        r#"{"mutations":[{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","newValue":9,"quantityType":0,"unitFromFile":true}]}"#,
    ).unwrap();
    let err_no_sym = export_step_with_log(metre_only.as_bytes(), &opts, &log_no_sym).unwrap_err();
    assert_eq!(err_no_sym.kind(), ErrorKind::InvalidInput);
    assert!(err_no_sym.to_string().contains("the record has no symbol for it"), "{err_no_sym}");
}

#[test]
fn whole_type_set_keeps_the_row_unit_through_a_value_update() {
    let opts = StepOptions::default();
    let source = type_in_metre_project(MILLIMETRES);
    let create = format!(r#"{{"mutations":[{CREATE_LENGTH_SET}]}}"#);
    let (out, stats) = export(&source, &create, &opts);
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,#40,10.,$);"), "{out}");
    assert!(!out.contains("IFCRELDEFINESBYPROPERTIES"), "{out}");

    let update = r#"{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q_New","propName":"Length","newValue":12,"quantityType":0}"#;
    let edited = format!(r#"{{"mutations":[{CREATE_LENGTH_SET},{update}]}}"#);
    let (out, stats) = export(&source, &edited, &opts);
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,#40,12.,$);"), "{out}");

    // Standard unit absent from a metre project is synthesized before the quantity (#14673).
    let (out, stats) = export(&type_in_metre_project(""), &create, &opts);
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    assert!(out.contains("#11=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);"), "{out}");
    assert!(out.contains("#12=IFCQUANTITYLENGTH('Length',$,#11,10.,$);"), "{out}");
    assert!(out.find("#11=").unwrap() < out.find("#12=").unwrap(), "{out}");

    // Unknown unit cannot be synthesized: writes $ and warns.
    let create_bad = create.replace(r#""unit":"mm""#, r#""unit":"furlongs""#);
    let (out_bad, stats_bad) = export(&type_in_metre_project(""), &create_bad, &opts);
    assert!(out_bad.contains("=IFCQUANTITYLENGTH('Length',$,$,10.,$);"), "{out_bad}");
    assert!(stats_bad.warnings.iter().any(|w| w.contains(r#"The unit "furlongs" could not be written"#)), "{:?}", stats_bad.warnings);
}

#[test]
fn a_copied_type_set_never_names_a_deleted_unit() {
    // `Length` is edited and `Width` is not. Both are stated in #40, which the log deletes.
    let source = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length','edited',#40,4.,'L');\n\
#22=IFCQUANTITYLENGTH('Width','keep',#40,2.,'W');\n\
#23=IFCQUANTITYAREA('Area',$,$,12.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21,#22,#23));\n\
#40=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n",
    );
    let log = r#"{"mutations":[
        {"type":"DELETE_ENTITY","entityId":40},
        {"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","newValue":9,"quantityType":0}
    ]}"#;
    let (out, stats) = export(&source, log, &StepOptions::default());
    assert!(!out.contains("#40"), "no written record may name the deleted unit:\n{out}");
    assert!(out.contains("=IFCQUANTITYLENGTH('Length','edited',$,9.,'L');"), "{out}");
    assert!(out.contains("=IFCQUANTITYLENGTH('Width','keep',$,2.,'W');"), "{out}");
    assert!(out.contains("#23=IFCQUANTITYAREA('Area',$,$,12.,$);"), "{out}");
    assert_eq!(out.matches("=IFCQUANTITYLENGTH(").count(), 2, "{out}");
    assert!(
        stats.warnings.iter().any(|w| w.contains("A unit without a readable name could not be written for 2 values")),
        "{:?}",
        stats.warnings
    );
}

#[test]
fn a_related_set_attached_twice_does_not_block_an_owned_edit() {
    let source = |guid: &str, second: &str| {
        ifc4(&format!(
            "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n\
#31=IFCQUANTITYAREA('Area',$,$,12.,$);\n\
#30=IFCELEMENTQUANTITY('0QsetGlobalId000000030',$,'Q1',$,$,(#31));\n\
#41=IFCQUANTITYVOLUME('Volume',$,$,3.,$);\n\
#40=IFCELEMENTQUANTITY('{guid}',$,'Q1',$,$,(#41));\n\
#50=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000050',$,$,$,(#10),#30);\n\
#51=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000051',$,$,$,(#10),{second});\n"
        ))
    };
    let edit = r#"{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","newValue":9,"quantityType":0}"#;
    let plain = format!(r#"{{"mutations":[{edit}]}}"#);
    let twice = source("0QsetGlobalId000000040", "#30");
    let (out, _) = export(&twice, &plain, &StepOptions::default());
    assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,$,9.,$);"), "{out}");
    assert!(out.contains("#30=IFCELEMENTQUANTITY('0QsetGlobalId000000030',$,'Q1',$,$,(#31));"), "{out}");
    assert!(out.contains("#50=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000050',$,$,$,(#10),#30);"), "{out}");
    assert!(out.contains("#51=IFCRELDEFINESBYPROPERTIES('0RelGlobalId0000000051',$,$,$,(#10),#30);"), "{out}");

    // Still refused: an edit of the second relation, and two sets that share a GlobalId.
    let rename = r#"{"type":"UPDATE_ATTRIBUTE","entityId":51,"attributeName":"Name","newValue":"Renamed"}"#;
    let edited_relation = format!(r#"{{"mutations":[{rename},{edit}]}}"#);
    for (src, log) in [(&twice, &edited_relation), (&source("0QsetGlobalId000000030", "#40"), &plain)] {
        let log = MutationLog::from_json(log).unwrap();
        let err = export_step_with_log(src.as_bytes(), &StepOptions::default(), &log).unwrap_err();
        assert!(err.to_string().contains("Relationship-attached Type quantity edits are unsupported"), "{err}");
    }
}

const DETACH: &str = r#"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":10,"attributeName":"@5","newValue":null}"#;
const RENAME: &str = r#"{"type":"UPDATE_ATTRIBUTE","entityId":20,"attributeName":"Name","newValue":"Q2"}"#;
const EDIT_LENGTH: &str = r#"{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Length","newValue":9,"quantityType":0}"#;
const CREATE_WIDTH: &str = r#"{"type":"CREATE_QUANTITY","entityId":10,"psetName":"Q1","propName":"Width","newValue":2,"quantityType":0}"#;

/// Type #10 owns set #20 `Q1`, which holds `Length` 4.
fn export_owned(edits: &[&str]) -> (String, ifc_lite_export::LogExportStats) {
    let source = ifc4(
        "#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,(#20),$,$,$,.STANDARD.);\n\
#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n",
    );
    export(&source, &format!(r#"{{"mutations":[{}]}}"#, edits.join(",")), &StepOptions::default())
}

fn assert_type_lists(out: &str, sets: &str) {
    let line = format!("#10=IFCWALLTYPE('0WallTypeGlobalId00010',$,'Type A',$,$,{sets},$,$,$,.STANDARD.);");
    assert!(out.contains(&line), "{line}\n{out}");
}

#[test]
fn a_quantity_created_after_its_type_set_was_detached_gets_a_new_set_15104() {
    let (out, stats) = export_owned(&[DETACH, CREATE_WIDTH]);
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    assert!(out.contains("#22=IFCQUANTITYLENGTH('Width',$,$,2.,$);"), "{out}");
    assert!(out.contains(",$,'Q1',$,$,(#22));"), "{out}");
    assert_type_lists(&out, "(#23)");
}

#[test]
fn a_quantity_created_after_its_type_set_was_renamed_gets_a_new_set_15104() {
    let (out, stats) = export_owned(&[RENAME, CREATE_WIDTH]);
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    assert!(out.contains("#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q2',$,$,(#21));"), "{out}");
    assert!(out.contains("#22=IFCQUANTITYLENGTH('Width',$,$,2.,$);"), "{out}");
    assert!(out.contains(",$,'Q1',$,$,(#22));"), "{out}");
    assert_type_lists(&out, "(#20,#23)");
}

#[test]
fn detaching_an_edited_type_set_does_not_write_it_again_15104() {
    let (out, _) = export_owned(&[EDIT_LENGTH, DETACH]);
    assert!(!out.contains("#22="), "no record is added:\n{out}");
    assert!(!out.contains(",9.,"), "{out}");
    assert_type_lists(&out, "$");
}

#[test]
fn renaming_an_edited_type_set_does_not_add_one_under_the_old_name_15104() {
    // A real edit follows Q2 (#15089). Only the replacement is listed (#15104).
    let (out, stats) = export_owned(&[EDIT_LENGTH, RENAME]);
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    assert_eq!(out.matches("=IFCELEMENTQUANTITY(").count(), 1, "{out}");
    assert!(!out.contains("'Q1'"), "{out}");
    assert!(out.contains("#22=IFCQUANTITYLENGTH('Length',$,$,9.,$);"), "{out}");
    assert!(out.contains(",$,'Q2',$,$,(#22));"), "{out}");
    assert_type_lists(&out, "(#23)");
}

#[test]
fn renaming_a_type_set_after_a_noop_keeps_the_source_records_15104() {
    let same = EDIT_LENGTH.replace(r#""newValue":9"#, r#""newValue":4"#);
    let (out, _) = export_owned(&[&same, RENAME]);
    assert!(out.contains("#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q2',$,$,(#21));"), "{out}");
    assert!(out.contains("#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);"), "{out}");
    assert!(!out.contains("#22="), "no record is added:\n{out}");
    assert_type_lists(&out, "(#20)");
}

#[test]
fn a_set_made_after_a_detachment_leaves_out_earlier_edits_15104() {
    let (out, stats) = export_owned(&[EDIT_LENGTH, DETACH, CREATE_WIDTH]);
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    assert!(!out.contains(",9.,"), "{out}");
    assert!(out.contains("#22=IFCQUANTITYLENGTH('Width',$,$,2.,$);"), "{out}");
    assert!(out.contains(",$,'Q1',$,$,(#22));"), "{out}");
    assert_type_lists(&out, "(#23)");
}

#[test]
fn a_quantity_made_after_a_detachment_does_not_take_the_old_unit_15104() {
    // The project uses metres and the detached length states millimetres.
    let source = type_in_metre_project(&format!(
        "{MILLIMETRES}#21=IFCQUANTITYLENGTH('Length',$,#40,4000.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n"
    ))
    .replace("'Basic Wall',$,$,$,", "'Basic Wall',$,$,(#20),");
    let (out, stats) = export(&source, &format!(r#"{{"mutations":[{DETACH},{EDIT_LENGTH}]}}"#), &StepOptions::default());
    assert!(stats.warnings.is_empty(), "{:?}", stats.warnings);
    assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,$,9.,$);"), "{out}");
}

#[test]
fn a_quantity_made_after_its_type_set_was_lost_does_not_take_the_edited_kind_or_unit_15104() {
    let update = |set: &str| {
        format!(r#"{{"type":"UPDATE_QUANTITY","entityId":10,"psetName":"{set}","propName":"Length","newValue":7}}"#)
    };
    let (q1, q2) = (update("Q1"), update("Q2"));
    let lost: [&[&str]; 5] = [
        &[EDIT_LENGTH, DETACH, &q1],
        &[EDIT_LENGTH, DETACH, CREATE_WIDTH, &q1],
        &[EDIT_LENGTH, RENAME, &q1],
        &[EDIT_LENGTH, RENAME, DETACH, &q2],
        &[EDIT_LENGTH, RENAME, &q2, DETACH, &q2],
    ];
    for edits in lost {
        let (out, _) = export_owned(edits);
        assert!(out.contains("=IFCQUANTITYCOUNT('Length',$,$,7"), "{edits:?}\n{out}");
        assert!(!out.contains("=IFCQUANTITYLENGTH('Length',$,$,7"), "{edits:?}\n{out}");
    }

    // The type object has the set again, or still has it under the new name.
    let attach = r##"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":10,"attributeName":"@5","newValue":["#20"]}"##;
    let kept: [&[&str]; 2] = [&[EDIT_LENGTH, DETACH, attach, &q1], &[EDIT_LENGTH, RENAME, &q2]];
    for edits in kept {
        let (out, _) = export_owned(edits);
        assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,$,7.,$);"), "{edits:?}\n{out}");
    }

    // A unit named by an edit of the lost set stays with that set too.
    let source = type_in_metre_project(&format!(
        "{MILLIMETRES}#21=IFCQUANTITYLENGTH('Length',$,$,4.,$);\n\
#20=IFCELEMENTQUANTITY('0QsetGlobalId000000020',$,'Q1',$,$,(#21));\n"
    ))
    .replace("'Basic Wall',$,$,$,", "'Basic Wall',$,$,(#20),");
    let in_mm = EDIT_LENGTH.replace(r#""newValue":9"#, r#""newValue":4000,"unit":"mm""#);
    let (out, _) =
        export(&source, &format!(r#"{{"mutations":[{in_mm},{DETACH},{EDIT_LENGTH}]}}"#), &StepOptions::default());
    assert!(out.contains("=IFCQUANTITYLENGTH('Length',$,$,9.,$);"), "{out}");
}
