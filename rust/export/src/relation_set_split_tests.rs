// SPDX-License-Identifier: MPL-2.0
use super::*;
use crate::deterministic_global_id;

const GUID: &str = "1EEEEEEEEEEEEEEEEEEE40";
const GUID2: &str = "1EEEEEEEEEEEEEEEEEEE45";

fn relation_with(id: u32, guid: &str, related: &str, definition: &str) -> String {
    format!("#{id}=IFCRELDEFINESBYPROPERTIES('{guid}',#9,'defs',$,({related}),{definition});")
}

fn relation(definition: &str) -> String {
    relation_with(40, GUID, "#1,#2", definition)
}

fn cut_to(first: u32, sets: &[u32]) -> Option<Cut> {
    Some(Cut {
        line: relation(&format!("#{first}")),
        sets: sets.to_vec(),
    })
}

#[test]
fn a_typed_or_bare_list_is_cut_to_its_first_set_14665() {
    assert_eq!(
        cut(&relation("IFCPROPERTYSETDEFINITIONSET((#12,#22))")),
        cut_to(12, &[12, 22])
    );
    assert_eq!(cut(&relation("(#12,#22,#32)")), cut_to(12, &[12, 22, 32]));
    assert_eq!(
        cut(&relation("ifcPropertySetDefinitionSet((#32,#12))")),
        cut_to(32, &[32, 12])
    );
    // Each set once, in the order the list names them.
    assert_eq!(cut(&relation("(#12,#22,#12)")), cut_to(12, &[12, 22]));
}

#[test]
fn a_list_of_one_becomes_a_plain_reference_14665() {
    assert_eq!(cut(&relation("(#12)")), cut_to(12, &[12]));
    assert_eq!(
        cut(&relation("IFCPROPERTYSETDEFINITIONSET((#12))")),
        cut_to(12, &[12])
    );
}

#[test]
fn nothing_else_is_cut_14665() {
    assert_eq!(
        cut(&relation("#12")),
        None,
        "a set named by reference already"
    );
    assert_eq!(cut(&relation("$")), None);
    assert_eq!(
        cut(&relation("()")),
        None,
        "a list naming no set is the converter's to report"
    );
    assert_eq!(
        cut(&relation("(#12,'x')")),
        None,
        "a list holding anything but references"
    );
    assert_eq!(
        cut("#5=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',$,'W',$,$,$,$,$,$);"),
        None
    );
    assert_eq!(
        cut("#5=IFCPROPERTYSET('1AAAAAAAAAAAAAAAAAAAA1',$,'(#12,#22)',$,(#10,#11));"),
        None
    );
}

fn derived(guid: &str, related: &str, set: u32) -> String {
    deterministic_global_id(&format!("rel-split|{guid}|{related}|{set}"))
}

#[test]
fn settle_splits_multi_set_relation_with_derived_global_ids_14665() {
    let records = vec![RelationRecord {
        id: 40,
        line: relation("IFCPROPERTYSETDEFINITIONSET((#12,#22,#32))"),
        multi_sets: None,
    }];
    let plan = settle(
        &records,
        &HashSet::new(),
        true,
        |_| None,
        HashSet::new,
        &mut IdAllocator::after(40),
    );
    assert!(plan.drop.is_empty());
    assert!(plan.warnings.is_empty());
    let settled = plan.keep.get(&40).expect("relation settled");
    assert_eq!(
        apply_settled(&records[0].line, settled).as_deref(),
        Some(relation("#12").as_str())
    );
    assert_eq!(
        settled.added,
        [
            (
                41,
                format!(
                    "#41=IFCRELDEFINESBYPROPERTIES('{}',#9,'defs',$,(#1,#2),#22);",
                    derived(GUID, "1,2", 22)
                )
            ),
            (
                42,
                format!(
                    "#42=IFCRELDEFINESBYPROPERTIES('{}',#9,'defs',$,(#1,#2),#32);",
                    derived(GUID, "1,2", 32)
                )
            ),
        ]
    );
}

#[test]
fn settle_passes_over_existing_global_ids_14665() {
    let records = vec![RelationRecord {
        id: 40,
        line: relation("(#12,#22)"),
        multi_sets: None,
    }];
    let taken: HashSet<String> = [derived(GUID, "1,2", 22)].into();
    let plan = settle(
        &records,
        &HashSet::new(),
        true,
        |_| None,
        || taken,
        &mut IdAllocator::after(40),
    );
    let next = deterministic_global_id(&format!("rel-split|{GUID}|1,2|22|1"));
    assert_eq!(
        plan.keep[&40].added,
        [(
            41,
            format!("#41=IFCRELDEFINESBYPROPERTIES('{next}',#9,'defs',$,(#1,#2),#22);")
        )],
    );
}

#[test]
fn settle_merges_shared_set_between_multi_and_single_relations_14665() {
    let records = vec![
        RelationRecord {
            id: 40,
            line: relation_with(40, GUID, "#1", "#12"),
            multi_sets: Some(vec![12, 22]),
        },
        RelationRecord {
            id: 45,
            line: relation_with(45, GUID2, "#2", "#22"),
            multi_sets: None,
        },
    ];
    let plan = settle(
        &records,
        &HashSet::new(),
        false,
        |_| None,
        HashSet::new,
        &mut IdAllocator::after(45),
    );
    assert!(plan.drop.is_empty());
    assert_eq!(
        apply_settled(&records[0].line, &plan.keep[&40]).as_deref(),
        Some(relation_with(40, GUID, "#1", "#12").as_str())
    );
    assert!(
        plan.keep[&40].added.is_empty(),
        "#45 takes #22 so no new relation is needed"
    );
    assert_eq!(
        apply_settled(&records[1].line, &plan.keep[&45]).as_deref(),
        Some(relation_with(45, GUID2, "#1,#2", "#22").as_str())
    );
}

#[test]
fn settle_counts_sets_with_no_id_left_14665() {
    let records = vec![RelationRecord {
        id: 40,
        line: relation("(#12,#22,#32)"),
        multi_sets: None,
    }];
    let plan = settle(
        &records,
        &HashSet::new(),
        true,
        |_| None,
        HashSet::new,
        &mut IdAllocator::after(u32::MAX - 1),
    );
    assert_eq!(plan.keep[&40].added.len(), 1);
    assert!(plan.keep[&40].added[0]
        .1
        .starts_with("#4294967295=IFCRELDEFINESBYPROPERTIES("));
    assert!(plan
        .warnings
        .iter()
        .any(|w| w.contains("1 property set(s)")));
    assert_eq!(refused_warning(0), None);
}

#[test]
fn set_name_from_line_reads_pset_and_quantity_names_14665() {
    assert_eq!(
        set_name_from_line("#12=IFCPROPERTYSET('1DDDDDDDDDDDDDDDDDDD12',#9,'Pset_A',$,(#10));"),
        Some("property sets named \"Pset_A\"".to_owned()),
    );
    assert_eq!(
        set_name_from_line(
            "#32=IFCELEMENTQUANTITY('1DDDDDDDDDDDDDDDDDDD32',#9,/* c */'Qto_C',$,$,(#30));"
        ),
        Some("quantity sets named \"Qto_C\"".to_owned()),
    );
    assert_eq!(
        set_name_from_line("#1=IFCWALL('1AAAAAAAAAAAAAAAAAAAA1',$,'Wall',$,$,$,$,$,$);"),
        None
    );
}
