// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #15089: Rust `step_log` parity with `StepExporter` for carrying pending
//! property and quantity edits across set-record `Name` renames (single-hop,
//! multi-hop `rename -> edit -> rename again`, round-trip rename back, shared
//! occurrence sets, type-owned property and quantity sets, and non-refusable
//! conflicting replay).

use ifc_lite_export::{export_step_with_log, MutationLog, StepOptions};

const GUID_P1: &str = "2CCCCCCCCCCCCCCCCCC011";
const GUID_Q1: &str = "2CCCCCCCCCCCCCCCCCC015";
const GUID_Q2: &str = "2CCCCCCCCCCCCCCCCCC017";
const GUID_TQ1: &str = "2CCCCCCCCCCCCCCCCCC019";

fn source_model() -> String {
    "\
ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [DesignTransferView]'),'2;1');
FILE_NAME('set-rename-15089.ifc','2026-12-29T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCWALL('2CCCCCCCCCCCCCCCCCC001',$,'Wall 1',$,$,$,$,$,$);
#2=IFCWALL('2CCCCCCCCCCCCCCCCCC002',$,'Wall 2',$,$,$,$,$,$);
#3=IFCWALLTYPE('2CCCCCCCCCCCCCCCCCC003',$,'WallType',$,$,(#11,#19),$,$,$,.STANDARD.);
#101=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('a'),$);
#102=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('fromP'),$);
#11=IFCPROPERTYSET('2CCCCCCCCCCCCCCCCCC011',$,'P',$,(#101,#102));
#103=IFCPROPERTYSINGLEVALUE('B',$,IFCLABEL('fromR'),$);
#104=IFCPROPERTYSINGLEVALUE('Shared',$,IFCLABEL('fromR'),$);
#12=IFCPROPERTYSET('2CCCCCCCCCCCCCCCCCC012',$,'R',$,(#103,#104));
#21=IFCRELDEFINESBYPROPERTIES('2CCCCCCCCCCCCCCCCCC021',$,$,$,(#1,#2),#11);
#22=IFCRELDEFINESBYPROPERTIES('2CCCCCCCCCCCCCCCCCC022',$,$,$,(#1),#12);
#111=IFCQUANTITYLENGTH('L',$,$,5.,$);
#112=IFCQUANTITYLENGTH('KeepQ',$,$,3.,$);
#15=IFCELEMENTQUANTITY('2CCCCCCCCCCCCCCCCCC015',$,'Q',$,'m1',(#111,#112));
#113=IFCQUANTITYLENGTH('W',$,$,7.,$);
#17=IFCELEMENTQUANTITY('2CCCCCCCCCCCCCCCCCC017',$,'RQ',$,'m2',(#113));
#115=IFCQUANTITYLENGTH('TL',$,$,4.,$);
#19=IFCELEMENTQUANTITY('2CCCCCCCCCCCCCCCCCC019',$,'TQ',$,'m3',(#115));
#23=IFCRELDEFINESBYPROPERTIES('2CCCCCCCCCCCCCCCCCC023',$,$,$,(#1,#2),#15);
#24=IFCRELDEFINESBYPROPERTIES('2CCCCCCCCCCCCCCCCCC024',$,$,$,(#1),#17);
ENDSEC;
END-ISO-10303-21;
"
    .to_string()
}

fn run(source: &str, mutations_json: &str) -> String {
    let log = MutationLog::from_json(&format!(r#"{{"mutations":[{mutations_json}]}}"#)).expect("log parses");
    let (out, _) = export_step_with_log(source.as_bytes(), &StepOptions::default(), &log).expect("log applies");
    out
}

// These fixtures have no quoted references or owner histories.
fn references(line: &str) -> Vec<u32> {
    line.split_once('=').unwrap().1.split('#').skip(1)
        .map(|r| r.split(|c: char| !c.is_ascii_digit()).next().unwrap().parse().unwrap())
        .collect()
}

fn record(out: &str, id: u32) -> &str {
    let key = format!("#{id}=");
    out.lines().find(|line| line.starts_with(&key)).unwrap()
}

fn attached_sets(out: &str, owner: u32) -> Vec<u32> {
    if owner == 3 {
        return references(record(out, owner));
    }
    out.lines()
        .filter(|line| line.contains("=IFCRELDEFINESBYPROPERTIES("))
        .filter_map(|line| {
            let mut refs = references(line);
            let set = refs.pop()?;
            refs.contains(&owner).then_some(set)
        })
        .collect()
}

#[test]
fn property_and_quantity_edits_survive_set_rename_by_name_and_position() {
    let src = source_model();
    for (p_rename, q_rename) in [
        (
            r#"{"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"RenamedP"}"#,
            r#"{"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":"RenamedQ"}"#,
        ),
        (
            r#"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":11,"attributeName":"@2","newValue":"RenamedP"}"#,
            r#"{"type":"UPDATE_POSITIONAL_ATTRIBUTE","entityId":15,"attributeName":"@2","newValue":"RenamedQ"}"#,
        ),
    ] {
        let out = run(
            &src,
            &format!(
                r#"{{"type":"UPDATE_PROPERTY","entityId":1,"psetName":"P","propName":"N","newValue":"z","valueType":0}},
                   {{"type":"UPDATE_QUANTITY","entityId":1,"psetName":"Q","propName":"L","newValue":7,"quantityType":0}},
                   {p_rename},{q_rename}"#
            ),
        );
        let attached = attached_sets(&out, 1);
        for (kind, name, old, member) in [
            ("IFCPROPERTYSET", "RenamedP", "P", "IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('z'),$)"),
            ("IFCELEMENTQUANTITY", "RenamedQ", "Q", "IFCQUANTITYLENGTH('L',$,$,7.,$)"),
        ] {
            let sets: Vec<_> = attached.iter().map(|id| record(&out, *id))
                .filter(|s| s.contains(&format!("={kind}("))).collect();
            assert!(!sets.iter().any(|s| s.contains(&format!(",'{old}',"))), "{out}");
            let renamed: Vec<_> = sets.iter().filter(|s| s.contains(&format!(",'{name}',"))).collect();
            assert_eq!(renamed.len(), 1, "{out}");
            assert!(references(renamed[0]).iter().any(|id| record(&out, *id).contains(member)), "{out}");
        }
    }
}

#[test]
fn multi_hop_and_round_trip_renames_preserve_property_and_quantity_edits() {
    let src = source_model();
    let multi = run(
        &src,
        r#"{"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"Hop1P"},
           {"type":"UPDATE_PROPERTY","entityId":1,"psetName":"Hop1P","propName":"N","newValue":"hopped","valueType":0},
           {"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"Hop2P"},
           {"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":"Hop1Q"},
           {"type":"UPDATE_QUANTITY","entityId":1,"psetName":"Hop1Q","propName":"L","newValue":9,"quantityType":0},
           {"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":"Hop2Q"}"#,
    );
    assert!(multi.contains("'Hop2P'"), "Hop2P missing:\n{multi}");
    assert!(multi.contains("IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('hopped'),$)"), "multi-hop property edit lost:\n{multi}");
    assert!(multi.contains("'Hop2Q'"), "Hop2Q missing:\n{multi}");
    assert!(multi.contains("IFCQUANTITYLENGTH('L',$,$,9.,$)"), "multi-hop quantity edit lost:\n{multi}");
    assert!(!multi.contains("'Hop1Q'"), "stale intermediate quantity set Hop1Q must not remain:\n{multi}");

    let round_trip = run(
        &src,
        r#"{"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"Hop1P"},
           {"type":"UPDATE_PROPERTY","entityId":1,"psetName":"Hop1P","propName":"N","newValue":"back","valueType":0},
           {"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"P"},
           {"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":"Hop1Q"},
           {"type":"UPDATE_QUANTITY","entityId":1,"psetName":"Hop1Q","propName":"L","newValue":8,"quantityType":0},
           {"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":"Q"}"#,
    );
    assert!(round_trip.contains("IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('back'),$)"), "round-trip property edit lost:\n{round_trip}");
    assert!(round_trip.contains("IFCQUANTITYLENGTH('L',$,$,8.,$)"), "round-trip quantity edit lost:\n{round_trip}");
}

#[test]
fn empty_intermediate_name_keeps_both_pending_edits_15089() {
    let out = run(
        &source_model(),
        r#"{"type":"UPDATE_PROPERTY","entityId":1,"psetName":"P","propName":"N","newValue":"kept","valueType":0},
           {"type":"UPDATE_QUANTITY","entityId":1,"psetName":"Q","propName":"L","newValue":9,"quantityType":0},
           {"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"HopP"},
           {"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":"HopQ"},
           {"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":""},
           {"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":""},
           {"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"P"},
           {"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":"Q"}"#,
    );
    assert!(out.contains("IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('kept'),$)"), "{out}");
    assert!(out.contains("IFCQUANTITYLENGTH('L',$,$,9.,$)"), "{out}");
    assert!(!out.contains("'HopP'") && !out.contains("'HopQ'"), "{out}");
}

#[test]
fn shared_occurrence_and_type_owned_sets_carry_edits_across_renames() {
    let src = source_model();
    let out = run(
        &src,
        r#"{"type":"UPDATE_PROPERTY","entityId":1,"psetName":"P","propName":"N","newValue":"w1","valueType":0},
           {"type":"UPDATE_PROPERTY","entityId":2,"psetName":"P","propName":"N","newValue":"w2","valueType":0},
           {"type":"UPDATE_PROPERTY","entityId":3,"psetName":"P","propName":"N","newValue":"wt","valueType":0},
           {"type":"UPDATE_QUANTITY","entityId":3,"psetName":"TQ","propName":"TL","newValue":44,"quantityType":0},
           {"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"SharedP"},
           {"type":"UPDATE_ATTRIBUTE","entityId":19,"attributeName":"Name","newValue":"Hop1TQ"},
           {"type":"UPDATE_ATTRIBUTE","entityId":19,"attributeName":"Name","newValue":"RenamedTQ"}"#,
    );
    // Follow the links, since the right values on the wrong walls would also
    // leave all three labels in the exported text.
    for (owner, expected) in [(1, "w1"), (2, "w2"), (3, "wt")] {
        let attached = attached_sets(&out, owner);
        let shared: Vec<_> = attached.iter().map(|id| record(&out, *id))
            .filter(|line| line.contains("=IFCPROPERTYSET(") && line.contains(",'SharedP',"))
            .collect();
        assert_eq!(shared.len(), 1, "SharedP for #{owner}: {out}");
        let value = format!("=IFCPROPERTYSINGLEVALUE('N',$,IFCLABEL('{expected}'),");
        assert!(references(shared[0]).iter().any(|id| record(&out, *id).contains(&value)), "{out}");
        if owner == 3 {
            let tq = attached.iter().map(|id| record(&out, *id))
                .find(|line| line.contains("=IFCELEMENTQUANTITY(") && line.contains(",'RenamedTQ',"))
                .expect("type owns its renamed quantity set");
            assert!(references(tq).iter().any(|id| record(&out, *id).contains("IFCQUANTITYLENGTH('TL',$,$,44.,$)")), "{out}");
        }
    }
    assert!(!out.contains(GUID_TQ1), "replaced type-owned quantity set #19 must be withheld:\n{out}");
    let _ = (GUID_P1, GUID_Q1);
}

#[test]
fn type_sibling_reusing_the_same_quantity_address_keeps_both_edits_15089() {
    let src = source_model()
        .replace("(#11,#19)", "(#11,#19,#17)")
        .replace("'m2',(#113)", "'m2',(#113,#114)")
        .replace("#115=", "#114=IFCQUANTITYLENGTH('TL',$,$,2.,$);\n#115=");
    let out = run(
        &src,
        r#"{"type":"UPDATE_QUANTITY","entityId":3,"psetName":"TQ","propName":"TL","newValue":44,"quantityType":0},
           {"type":"CREATE_QUANTITY","entityId":3,"psetName":"TQ","propName":"Extra","newValue":8,"quantityType":0},
           {"type":"UPDATE_ATTRIBUTE","entityId":19,"attributeName":"Name","newValue":"After"},
           {"type":"UPDATE_ATTRIBUTE","entityId":17,"attributeName":"Name","newValue":"TQ"},
           {"type":"UPDATE_QUANTITY","entityId":3,"psetName":"TQ","propName":"TL","newValue":11,"quantityType":0}"#,
    );
    let sets: Vec<_> = attached_sets(&out, 3).into_iter().map(|id| record(&out, id))
        .filter(|line| line.contains("=IFCELEMENTQUANTITY(")).collect();
    assert_eq!(sets.len(), 2, "{out}");
    for (name, expected) in [("After", [("TL", 44), ("Extra", 8)]), ("TQ", [("TL", 11), ("W", 7)])] {
        let set = sets.iter().find(|s| s.contains(&format!(",'{name}',"))).expect("attached type set");
        let members = references(set);
        assert_eq!(members.len(), 2, "{out}");
        for (member, value) in expected {
            let atom = format!("=IFCQUANTITYLENGTH('{member}',$,$,{value}.,$)");
            assert!(members.iter().any(|id| record(&out, *id).contains(&atom)), "{out}");
        }
    }
}

#[test]
fn non_conflicting_rename_onto_existing_qset_namesake_keeps_both_sets() {
    let src = source_model();
    let out = run(
        &src,
        r#"{"type":"UPDATE_QUANTITY","entityId":1,"psetName":"Q","propName":"L","newValue":7,"quantityType":0},
           {"type":"UPDATE_ATTRIBUTE","entityId":15,"attributeName":"Name","newValue":"RQ"}"#,
    );
    assert!(out.contains("IFCQUANTITYLENGTH('L',$,$,7.,$)"), "edited L=7 missing on renamed #15:\n{out}");
    assert!(out.contains(GUID_Q2), "untouched namesake #17 must remain:\n{out}");
    assert!(out.contains("IFCQUANTITYLENGTH('W',$,$,7.,$)"), "untouched W=7 on #17 must remain:\n{out}");
}

#[test]
fn conflicting_replay_warns_and_keeps_the_edit_under_the_original_name() {
    // #15089 condition 2: #12 already owns R.Shared. Replay cannot refuse
    // the rename of #11, but it must neither redirect nor silently lose the edit.
    let src = source_model();
    let rows = r#"{"type":"UPDATE_PROPERTY","entityId":1,"psetName":"P","propName":"Shared","newValue":"edited","valueType":5},
        {"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"R"}"#;
    let log = MutationLog::from_json(&format!(r#"{{"mutations":[{rows}]}}"#)).unwrap();
    let (out, stats) = export_step_with_log(src.as_bytes(), &StepOptions::default(), &log).unwrap();
    assert!(out.lines().any(|line| line.contains(GUID_P1) && line.contains("'R'")), "{out}");
    assert!(out.contains("IFCLABEL('fromR')"), "{out}");
    assert!(
        stats.warnings.iter().any(|warning| {
            warning.contains("set #11")
                && warning.contains("Shared")
                && warning.contains("on #1 ")
                && warning.contains("\"P\"")
                && warning.contains("\"R\"")
        }),
        "{:?}",
        stats.warnings,
    );

    // Returning #11 to P makes its original pending edit visible again.
    let back = run(
        &src,
        &format!(r#"{rows},{{"type":"UPDATE_ATTRIBUTE","entityId":11,"attributeName":"Name","newValue":"P"}}"#),
    );
    assert!(back.contains("IFCLABEL('edited')"), "{back}");
    assert!(back.contains("IFCLABEL('fromR')"), "{back}");
}
