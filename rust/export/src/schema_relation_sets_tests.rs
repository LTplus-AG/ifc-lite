// SPDX-License-Identifier: MPL-2.0
//! #14665: one relation per property set in IFC2X3, in the plain and the merged writer.
use crate::{export_merged_with_stats, export_step_with_diagnostics, MergedModel, MergedOptions, StepOptions};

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
        "#50=IFCRELDEFINESBYPROPERTIES('0BBBBBBBBBBBBBBBBBBB50',$,'after',$,(#1),#12);".to_string(),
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
            assert_eq!(found[0].0, "1AAAAAAAAAAAAAAAAAA040", "the first set stays on the relation of the file");
            assert!(found[1].0 != found[0].0 && found[2].0 != found[0].0 && found[1].0 != found[2].0);
            assert_eq!(stats.written, 12, "ten records and two relations");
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
            let (text, stats) = export_merged_with_stats(&models, &opts);
            let found = relations(&text);
            let sets: Vec<_> = found.iter().map(|(_, related, set)| (related.as_str(), set.as_str())).collect();
            let expected = [("#1,#2", "#12"), ("#1,#2", "#22"), ("#1,#2", "#32"), ("#51,#52", "#62"), ("#51,#52", "#72"), ("#51,#52", "#82")];
            assert_eq!(sets, expected, "{text}");
            assert_eq!((found[0].0.as_str(), found[3].0.as_str()), ("1AAAAAAAAAAAAAAAAAA040", "2AAAAAAAAAAAAAAAAAA040"));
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

/// The relation keeps its first set and the export says which others it could not write.
#[test]
fn a_file_without_a_free_number_reports_the_sets_it_leaves_out_14665() {
    let source = model("IFC4", LIST, 1).replace("#50=", "#4294967295=");
    let opts = StepOptions { schema: Some("IFC2X3".into()), ..Default::default() };
    let (text, _, warnings) = export_step_with_diagnostics(source.as_bytes(), &opts).unwrap();
    assert_eq!(relations(&text).len(), 1);
    assert!(warnings.iter().any(|w| w.starts_with("2 property set(s) lost a relation")), "{warnings:?}");
}
