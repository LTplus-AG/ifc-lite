// SPDX-License-Identifier: MPL-2.0
//! #14665: one relation per property set in IFC2X3, in the plain and the merged writer,
//! and one property set per relation.
use ifc_lite_export::{
    deterministic_global_id, export_merged_models, export_step_with_diagnostics, export_step_with_log,
    MergedModel, MergedOptions, MutationLog, StepOptions,
};

const LIST: &str = "(#12,#22,#32)";

/// Two walls on one relation over two property sets and a quantity set; `n`
/// keeps the GlobalIds of two models apart.
fn model(schema: &str, definitions: &str, n: u8) -> String {
    let guid = |tail: &str| format!("'{n}AAAAAAAAAAAAAAAAAA{tail}'");
    let records = [
        format!("#1=IFCWALL({},$,'Wall 1',$,$,$,$,$,$);", guid("001")),
        format!("#2=IFCWALL({},$,'Wall 2',$,$,$,$,$,$);", guid("002")),
        "#10=IFCPROPERTYSINGLEVALUE('Fire',$,IFCLABEL('EI60'),$);".to_string(),
        format!("#12=IFCPROPERTYSET({},$,'Pset_A',$,(#10));", guid("012")),
        "#20=IFCPROPERTYSINGLEVALUE('Other',$,IFCLABEL('o'),$);".to_string(),
        format!("#22=IFCPROPERTYSET({},$,'Pset_B',$,(#20));", guid("022")),
        "#30=IFCQUANTITYLENGTH('Length',$,$,5.,$);".to_string(),
        format!("#32=IFCELEMENTQUANTITY({},$,'Qto_C',$,$,(#30));", guid("032")),
        format!("#40=IFCRELDEFINESBYPROPERTIES({},$,'defs',$,(#1,#2),{definitions});", guid("040")),
        format!("#36=IFCPROPERTYSET({},$,'Pset_D',$,(#10));", guid("036")),
        "#50=IFCRELDEFINESBYPROPERTIES('0BBBBBBBBBBBBBBBBBBB50',$,'after',$,(#1),#36);".to_string(),
    ];
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('{schema}'));\nENDSEC;\nDATA;\n{}\nENDSEC;\nEND-ISO-10303-21;\n",
        records.join("\n")
    )
}

/// The relations named `defs`, each as `(GlobalId, elements, set)`; no two records share a number.
fn relations(text: &str) -> Vec<(String, String, String)> {
    let ids: Vec<&str> = text.lines().filter(|l| l.starts_with('#')).filter_map(|l| l.split('=').next()).collect();
    assert_eq!(ids.iter().collect::<std::collections::HashSet<_>>().len(), ids.len(), "{text}");
    text.lines()
        .filter(|l| l.contains("=IFCRELDEFINESBYPROPERTIES(") && l.contains("'defs'"))
        .map(|l| {
            let (related, set) = l.split_once("$,(").unwrap().1.split_once("),").unwrap();
            (l.split('\'').nth(1).unwrap().to_string(), related.to_string(), set.trim_end_matches(");").to_string())
        })
        .collect()
}

fn spellings() -> [String; 2] {
    [format!("IFCPROPERTYSETDEFINITIONSET({LIST})"), LIST.to_string()]
}

#[test]
fn the_plain_writer_gives_each_set_its_own_relation_14665() {
    for schema in ["IFC4", "IFC4X3_ADD2"] {
        for definitions in spellings() {
            let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
            let (text, stats, warnings) = export_step_with_diagnostics(model(schema, &definitions, 1).as_bytes(), &opts).unwrap();
            let found = relations(&text);
            let sets: Vec<_> = found.iter().map(|(_, related, set)| (related.as_str(), set.as_str())).collect();
            assert_eq!(sets, [("#1,#2", "#12"), ("#1,#2", "#22"), ("#1,#2", "#32")], "{text}");
            let log = MutationLog::from_json(r#"{"mutations":[]}"#).unwrap();
            let source = model(schema, &definitions, 1);
            let (with_log, _) = export_step_with_log(source.as_bytes(), &opts, &log).unwrap();
            assert_eq!(found, relations(&with_log), "including generated GlobalIds");
            assert_eq!(stats.written, 13, "eleven records and two relations");
            assert_eq!(stats.attribute_values_dropped, 0);
            assert!(!warnings.iter().any(|w| w.contains("RelatingPropertyDefinition")), "{warnings:?}");
            // The added ones stand before the relation that follows: a reader takes the sets in that order.
            assert!(text.find("'after'").unwrap() > text.rfind("'defs'").unwrap(), "{text}");
        }
    }
}

#[test]
fn a_merge_gives_each_set_its_own_relation_14665() {
    for schema in ["IFC4", "IFC4X3_ADD2"] {
        for definitions in spellings() {
            let texts = [model(schema, &definitions, 1), model(schema, &definitions, 2)];
            let models: Vec<_> = texts.iter().map(|t| MergedModel::new(t.as_bytes())).collect();
            let opts = MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() };
            let (text, stats) = export_merged_models(&models, &opts);
            let found = relations(&text);
            let sets: Vec<_> = found.iter().map(|(_, related, set)| (related.as_str(), set.as_str())).collect();
            let expected = [("#1,#2", "#12"), ("#1,#2", "#22"), ("#1,#2", "#32"), ("#51,#52", "#62"), ("#51,#52", "#72"), ("#51,#52", "#82")];
            assert_eq!(sets, expected, "{text}");
            let guids: Vec<_> = found.iter().map(|(guid, ..)| guid.clone()).collect();
            assert_eq!(guids, [
                "1AAAAAAAAAAAAAAAAAA040".to_string(),
                deterministic_global_id("rel-split|1AAAAAAAAAAAAAAAAAA040|1,2|22"),
                deterministic_global_id("rel-split|1AAAAAAAAAAAAAAAAAA040|1,2|32"),
                "2AAAAAAAAAAAAAAAAAA040".to_string(),
                deterministic_global_id("rel-split|2AAAAAAAAAAAAAAAAAA040|51,52|72"),
                deterministic_global_id("rel-split|2AAAAAAAAAAAAAAAAAA040|51,52|82"),
            ]);
            let guids: std::collections::HashSet<_> = found.iter().map(|(guid, ..)| guid).collect();
            assert_eq!(guids.len(), 6);
            assert_eq!(stats.written, text.lines().filter(|l| l.starts_with('#')).count());
            assert!(!stats.warnings.iter().any(|w| w.contains("RelatingPropertyDefinition")), "{:?}", stats.warnings);
        }
    }
}

#[test]
fn a_list_of_one_set_is_written_as_that_set_14665() {
    for definitions in ["IFCPROPERTYSETDEFINITIONSET((#22))", "(#22)", "IFCPROPERTYSETDEFINITIONSET((#22,#22))"] {
        let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
        let (text, _, _) = export_step_with_diagnostics(model("IFC4", definitions, 1).as_bytes(), &opts).unwrap();
        assert_eq!(relations(&text), [("1AAAAAAAAAAAAAAAAAA040".into(), "#1,#2".into(), "#22".into())]);
    }
}

/// Reader's case: two relations of a later model share a set. Folding one into
/// the relation that has the shared set must not lose its other set.
#[test]
fn a_merge_keeps_every_set_of_relations_that_share_one_14665() {
    for typed in [true, false] {
        let list = |sets: &str| if typed { format!("IFCPROPERTYSETDEFINITIONSET({sets})") } else { sets.to_string() };
        // The second model repeats the first one's walls and sets, and relates them otherwise.
        let first = model("IFC4", "#12", 1).replace("(#1,#2),#12", "(#1),#12");
        let second = model("IFC4", &list("(#12,#22)"), 1)
            .replace("$,(#1,#2),", "$,(#1),")
            .replace("'0BBBBBBBBBBBBBBBBBBB50',$,'after',$,(#1),#36", &format!("'0BBBBBBBBBBBBBBBBBBB51',$,'defs',$,(#2),{}", list("(#12,#32)")));
        let models = [MergedModel::new(first.as_bytes()), MergedModel::new(second.as_bytes())];
        let opts = MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() };
        let (text, stats) = export_merged_models(&models, &opts);
        let found = relations(&text);
        let sets: Vec<_> = found.iter().map(|(_, related, set)| (related.as_str(), set.as_str())).collect();
        assert_eq!(sets, [("#1,#2", "#12"), ("#1", "#22"), ("#2", "#32")], "{text}");
        assert_eq!(stats.written, text.lines().filter(|l| l.starts_with('#')).count());
    }
}

/// The relation keeps its first set and the export says which others it could not write.
#[test]
fn a_file_without_a_free_number_reports_the_sets_it_leaves_out_14665() {
    let source = model("IFC4", LIST, 1).replace("#50=", "#4294967295=");
    let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (text, _, warnings) = export_step_with_diagnostics(source.as_bytes(), &opts).unwrap();
    assert_eq!(relations(&text).len(), 1);
    assert!(warnings.iter().any(|w| w.starts_with("2 property set(s) lost a relation")), "{warnings:?}");
}

/// The shared fixture's cases without an edit: what `StepExporter` writes, the plain writer writes too.
#[test]
fn the_plain_writer_settles_shared_sets_as_step_exporter_does_14665() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!("fixtures/step_log_parity_vectors.json")).unwrap();
    let text_of = |lines: &serde_json::Value| lines.as_array().unwrap().iter().map(|l| format!("{}\n", l.as_str().unwrap())).collect::<String>();
    // The GlobalId of an added relation is masked in the fixture, so it is left out here.
    let relations = |text: &str| -> Vec<(String, String)> {
        text.lines()
            .filter(|l| l.contains("=IFCRELDEFINESBYPROPERTIES("))
            .map(|l| (l.split('=').next().unwrap().to_string(), l.split_once("',").unwrap().1.to_string()))
            .collect()
    };
    for name in ["shared-sets-to-ifc2x3", "shared-set-left-without-relation"] {
        let case = fixture["cases"].as_array().unwrap().iter().find(|c| c["name"] == name).expect(name);
        let source = text_of(&fixture["sources"][case["source"].as_str().unwrap()]);
        let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
        let (text, stats, _) = export_step_with_diagnostics(source.as_bytes(), &opts).unwrap();
        assert_eq!(relations(&text), relations(&text_of(&case["expected"])), "{name}");
        assert_eq!(stats.written, text.lines().filter(|l| l.starts_with('#')).count(), "{name}");
    }
}

#[test]
fn two_sets_of_one_name_that_change_places_are_named_14665() {
    // The two walls read the same two sets in opposite orders.
    let source = model("IFC4", "(#12,#22)", 1)
        .replace("'Pset_B'", "'Pset_A'")
        .replace("$,(#1,#2),(#12,#22)", "$,(#1),(#12,#22)")
        .replace("'after',$,(#1),#36);", "'defs',$,(#2),IFCPROPERTYSETDEFINITIONSET((#22,#12)));");
    let message = "IFC2X3 lets only one relation name a set, so the property sets named \"Pset_A\" changed places on #2. All of them were written, but an edit by that name can now reach a different one.";
    let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (_, _, warnings) = export_step_with_diagnostics(source.as_bytes(), &opts).unwrap();
    assert!(warnings.iter().any(|w| w == message), "{warnings:?}");
    let opts = MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (_, stats) = export_merged_models(&[MergedModel::new(source.as_bytes())], &opts);
    assert!(stats.warnings.iter().any(|w| w == message), "{:?}", stats.warnings);
}

/// #14834: the later relation can keep the order for wall #1, the only owner
/// that has both sets of this name.
#[test]
fn a_later_home_can_keep_same_name_sets_in_order_14665() {
    let source = model("IFC4", "#22", 1)
        .replace("'Pset_B'", "'Pset_A'")
        .replace("$,(#1,#2),#22", "$,(#2),#22")
        .replace("'after',$,(#1),#36);", "'defs',$,(#1),IFCPROPERTYSETDEFINITIONSET((#12,#22)));");
    let step = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (plain, _, warnings) = export_step_with_diagnostics(source.as_bytes(), &step).unwrap();
    let merge = MergedOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (merged, stats) = export_merged_models(&[MergedModel::new(source.as_bytes())], &merge);
    let actual = relations(&plain);
    let by_owner_and_set: Vec<_> = actual.iter().map(|(_, owners, set)| (owners.as_str(), set.as_str())).collect();
    assert_eq!(by_owner_and_set, [("#1", "#12"), ("#2,#1", "#22")]);
    assert_eq!(actual, relations(&merged));
    assert!(!warnings.iter().chain(&stats.warnings).any(|warning| warning.contains("changed places")));
}

/// #14648: the GlobalId of an added relation is not one any rooted record has.
#[test]
fn an_added_relation_passes_over_the_global_id_of_every_rooted_record_14665() {
    let seed = "rel-split|1AAAAAAAAAAAAAAAAAA040|1,2|22";
    let source = model("IFC4", "(#12,#22)", 1).replace("1AAAAAAAAAAAAAAAAAA036", &deterministic_global_id(seed));
    let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (text, _, _) = export_step_with_diagnostics(source.as_bytes(), &opts).unwrap();
    assert_eq!(relations(&text)[1].0, deterministic_global_id(&format!("{seed}|1")), "{text}");
}
