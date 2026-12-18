// SPDX-License-Identifier: MPL-2.0
//! Tests for `plan.rs`, split out under the house pattern (AGENTS.md).
//!
//! Moved out so the production module stays under the module-size ratchet
//! (`rust/processing/tests/module_size_ratchet.rs`); this file is exempt via
//! the `_tests.rs` suffix convention.

use super::*;

const TWO_STOREYS: &str = "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCPROJECT('p',$,$,$,$,$,$,$,$);\n#2=IFCSITE('s',$,'Site',$,$,$,$,$,$);\n#3=IFCRELAGGREGATES('r',$,$,$,#1,(#2));\nENDSEC;\nEND-ISO-10303-21;\n";

#[test]
fn build_indexes_order_types_and_max() {
    let idx = ModelIndex::build(TWO_STOREYS.as_bytes());
    assert_eq!(idx.order, vec![1, 2, 3]);
    assert_eq!(idx.projects, vec![1]);
    assert_eq!(idx.site_count, 1);
    assert_eq!(idx.type_of.get(&2).map(String::as_str), Some("IFCSITE"));
}

/// EXPORT-MERGE-18 (#7683): with a repeated express id the index kept the
/// LAST record's text but the FIRST record's type and place, so the wall below
/// was classified as an owner history. One record wins whole, the last one,
/// as in core and both STEP writers (`step_index::RecordIndex`), and the
/// earlier one is listed for the merge to report. The losing record's type
/// feeds none of the per-type facts either.
#[test]
fn a_repeated_id_keeps_the_last_record_whole_as_core_does_7683() {
    let content = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#5=IFCOWNERHISTORY(#1,#2,$,.ADDED.,$,$,$,0);\n#1=IFCPROJECT('p',$,$,$,$,$,$,$,$);\n#2=IFCPROJECT('q',$,$,$,$,$,$,$,$);\n#5=IFCWALL('w',$,$,$,$,$,$,$,$);\n#2=IFCSITE('s',$,'Site',$,$,$,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let idx = ModelIndex::build(content);
    assert_eq!(idx.order, vec![1, 5, 2], "each id once, at its last record");
    assert_eq!(idx.type_of.get(&5).map(String::as_str), Some("IFCWALL"));
    assert!(idx.line_str(5).is_some_and(|l| l.starts_with("#5=IFCWALL(")));
    assert_eq!(idx.projects, vec![1], "#2's losing IFCPROJECT record is not a project");
    assert_eq!(idx.site_count, 1);
    let core = ifc_lite_core::build_entity_index(content);
    let (s, _) = core[&5];
    assert!(content[s..].starts_with(b"#5=IFCWALL("), "the record core resolves #5 to");

    let (out, stats) = crate::export_merged_with_stats(&[content], &crate::MergedOptions::default());
    assert!(!out.contains("IFCOWNERHISTORY"), "the losing record is not written:\n{out}");
    assert_eq!(stats.warnings.iter().filter(|w| w.contains("appears more than once")).count(), 2, "{:?}", stats.warnings);
}

#[test]
fn resolve_included_pulls_forward_closure() {
    let idx = ModelIndex::build(TWO_STOREYS.as_bytes());
    // Root at the rel: closure must pull in #1 (relating) and #2 (related).
    let mut refused = 0usize;
    let included = resolve_included(&idx, &Some(vec![3]), Some(&mut refused));
    assert!(included.contains(&3) && included.contains(&1) && included.contains(&2));
    assert_eq!(refused, 0, "no reference in this fixture exceeds u32::MAX");
    // None → everything.
    assert_eq!(resolve_included(&idx, &None, Some(&mut refused)).len(), 3);
}

/// RED for issue #3752: a filtered model whose root references an oversized
/// id must count the refusal, not just silently exclude the closure it
/// would have pulled in (issue #3421 governs the exclusion itself).
#[test]
fn resolve_included_counts_a_refused_oversized_reference() {
    let content = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCWALL('g',$,$,$,$,#4294967297,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let idx = ModelIndex::build(content);
    let mut refused = 0usize;
    let included = resolve_included(&idx, &Some(vec![1]), Some(&mut refused));
    assert!(included.contains(&1));
    assert_eq!(refused, 1, "the oversized reference must be counted (#3752)");
}

/// `None` opts out of counting entirely (used by callers whose own scan of
/// this model is not the one that gets reported, e.g. a pre-pass) — the
/// oversized reference is still excluded, just not counted twice.
#[test]
fn resolve_included_with_no_counter_still_excludes_the_oversized_reference() {
    let content = b"ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCWALL('g',$,$,$,$,#4294967297,$,$,$);\nENDSEC;\nEND-ISO-10303-21;\n";
    let idx = ModelIndex::build(content);
    let included = resolve_included(&idx, &Some(vec![1]), None);
    assert_eq!(included, HashSet::from([1]), "the oversized reference is excluded, not followed");
}

#[test]
fn parse_ref_helpers() {
    assert_eq!(parse_ref_list("(#1,#2,#3)"), vec![1, 2, 3]);
    assert_eq!(parse_ref_list("()"), Vec::<u32>::new());
}

/// PROCESSING-15 / CORE-1 (F4 M-export-b): a reference is `#digits`, a comment
/// is trivia. `trim_start_matches('(') + split(',')` accepted `#+5` and dropped
/// `#5 /* c */`.
#[test]
fn ref_lists_read_through_core() {
    assert_eq!(parse_ref_list("(#1, #2 /* c, ( */ ,#3)"), vec![1, 2, 3]);
    assert_eq!(parse_ref_list("(#+5,#12abc,#7)"), vec![7]);
    assert_eq!(parse_ref_list("#9"), Vec::<u32>::new());
}

fn step_model(data: &str) -> String {
    format!(
        "ISO-10303-21;\nHEADER;\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n{data}\nENDSEC;\nEND-ISO-10303-21;\n"
    )
}

fn entity_rows(out: &str) -> Vec<(&str, &str)> {
    out.lines()
        .filter_map(|line| line.strip_prefix('#'))
        .map(|row| row.split_once('=').expect("entity line"))
        .collect()
}

// The reader accepts #0. Cross-model renumbering must preserve unique identities
// and local references even when a model contains only #0, empty models appear,
// or the prior model sits near u32::MAX (CR #2952).
#[test]
fn zero_ids_do_not_reuse_the_previous_models_last_id() {
    use crate::{export_merged_with_stats, MergedOptions, UnitReconciliation};
    let empty = step_model("");
    let a = step_model("#1=IFCCARTESIANPOINT((0.,0.,0.));");
    let b = step_model("#0=IFCCARTESIANPOINT((1.,0.,0.));");
    let z = step_model("#0=IFCCARTESIANPOINT((0.,0.,0.));");
    let c = step_model("#0=IFCCARTESIANPOINT((2.,0.,0.));\n#1=IFCAXIS2PLACEMENT3D(#0,$,$);");
    for drop_empty_containers in [false, true] {
        let opts = MergedOptions {
            drop_empty_containers,
            unit_reconciliation: UnitReconciliation::AssumeShared,
            ..Default::default()
        };
        for (last, tail) in [(u32::MAX, &b), (u32::MAX - 1, &c)] {
            let record = format!("#{last}=IFCCARTESIANPOINT((0.,0.,0.));");
            let first = step_model(&record);
            let (out, stats) = export_merged_with_stats(&[first.as_bytes(), tail.as_bytes()], &opts);
            assert_eq!(stats.unmerged_model_count, 1, "{out}");
            assert!(stats.warnings.iter().any(|w| w.contains("u32::MAX")), "{:?}", stats.warnings);
            assert_eq!(stats.written, 1);
            assert_eq!(out.lines().filter(|l| l.starts_with('#')).collect::<Vec<_>>(), [record.as_str()]);
        }
        // Exact u32::MAX fit for `#0` after `u32::MAX - 1`, and trailing empty after `u32::MAX`.
        let near_max = step_model(&format!("#{}=IFCCARTESIANPOINT((0.,0.,0.));", u32::MAX - 1));
        let (out, stats) = export_merged_with_stats(&[near_max.as_bytes(), b.as_bytes()], &opts);
        let ids: Vec<_> = entity_rows(&out).into_iter().map(|r| r.0).collect();
        assert_eq!(ids, vec!["4294967294", "4294967295"], "{out}");
        assert_eq!(stats.written, 2);
        assert_eq!(stats.unmerged_model_count, 0);

        let at_max = step_model(&format!("#{}=IFCCARTESIANPOINT((0.,0.,0.));", u32::MAX));
        let (out, stats) = export_merged_with_stats(&[at_max.as_bytes(), empty.as_bytes()], &opts);
        assert_eq!(stats.unmerged_model_count, 0, "{out}");
        assert!(stats.warnings.iter().all(|w| !w.contains("u32::MAX")), "{:?}", stats.warnings);
        assert_eq!(stats.written, 1);

        for (inputs, expected_ids) in [
            (vec![a.as_bytes(), b.as_bytes()], vec!["1", "2"]),
            (vec![z.as_bytes(), b.as_bytes()], vec!["0", "1"]),
            (vec![z.as_bytes(), a.as_bytes()], vec!["0", "1"]),
            (vec![a.as_bytes(), a.as_bytes()], vec!["1", "2"]),
            (vec![a.as_bytes(), b.as_bytes(), c.as_bytes()], vec!["1", "2", "3", "4"]),
            (vec![empty.as_bytes(), z.as_bytes(), b.as_bytes()], vec!["0", "1"]),
            (vec![z.as_bytes(), empty.as_bytes(), b.as_bytes()], vec!["0", "1"]),
            (vec![z.as_bytes(), empty.as_bytes(), a.as_bytes()], vec!["0", "1"]),
        ] {
            let (out, stats) = export_merged_with_stats(&inputs, &opts);
            let rows = entity_rows(&out);
            let ids: Vec<_> = rows.iter().map(|row| row.0).collect();
            assert_eq!(ids, expected_ids, "{out}");
            assert_eq!(stats.written, rows.len(), "{out}");
            assert_eq!(stats.unmerged_model_count, 0);
            if expected_ids == ["1", "2", "3", "4"] {
                let point = rows.iter().find(|row| row.1 == "IFCCARTESIANPOINT((2.,0.,0.));").unwrap();
                let expected = format!("IFCAXIS2PLACEMENT3D(#{},$,$);", point.0);
                assert!(rows.iter().any(|row| row.1 == expected), "{out}");
            }
        }
    }
}

#[test]
fn missing_selection_roots_leave_the_last_id_available_14047() {
    use crate::{export_merged_models, MergedModel, MergedOptions, UnitReconciliation};
    let first = step_model("#4294967294=IFCCARTESIANPOINT((0.,0.,0.));");
    let middle = step_model("#1=IFCCARTESIANPOINT((1.,0.,0.));");
    let last = step_model("#1=IFCCARTESIANPOINT((2.,0.,0.));");
    for drop_empty_containers in [false, true] {
        let opts = MergedOptions {
            drop_empty_containers,
            unit_reconciliation: UnitReconciliation::AssumeShared,
            ..Default::default()
        };
        for missing in [0, 42] {
            let models = [
                MergedModel { content: first.as_bytes(), id: "a".into(), included: None },
                MergedModel { content: middle.as_bytes(), id: "b".into(), included: Some(vec![missing]) },
                MergedModel { content: last.as_bytes(), id: "c".into(), included: None },
            ];
            let (out, stats) = export_merged_models(&models, &opts);
            assert_eq!(stats.unmerged_model_count, 0, "{out}");
            assert_eq!(stats.written, 2);
            assert_eq!(entity_rows(&out), [
                ("4294967294", "IFCCARTESIANPOINT((0.,0.,0.));"),
                ("4294967295", "IFCCARTESIANPOINT((2.,0.,0.));"),
            ]);
        }
    }
}

#[test]
fn dangling_zero_ref_and_zero_model_after_dangling_ref_stay_disjoint() {
    use crate::{export_merged_models, MergedModel, MergedOptions, UnitReconciliation};
    let opts = MergedOptions {
        unit_reconciliation: UnitReconciliation::AssumeShared,
        ..Default::default()
    };
    // Model 1 has only a dangling `#0` ref (no `#0=...` line). Both unfiltered
    // and filtered runs must advance model 1 so `#0` does not target model 0's `#1`.
    let m0 = step_model("#1=IFCWALL('WALL00000000000000000A',$,'W',$,$,$,$,$);");
    let m1_dangling_zero = step_model("#1=IFCAXIS2PLACEMENT3D(#0,$,$);");
    for included in [None, Some(vec![1])] {
        let models = [
            MergedModel { content: m0.as_bytes(), id: "m0".into(), included: None },
            MergedModel { content: m1_dangling_zero.as_bytes(), id: "m1".into(), included: included.clone() },
        ];
        let (out, stats) = export_merged_models(&models, &opts);
        assert_eq!(stats.unmerged_model_count, 0, "included={included:?}\n{out}");
        let rows = entity_rows(&out);
        assert_eq!(rows, vec![
            ("1", "IFCWALL('WALL00000000000000000A',$,'W',$,$,$,$,$);"),
            ("3", "IFCAXIS2PLACEMENT3D(#2,$,$);"),
        ], "included={included:?}\n{out}");
    }

    // Model 0 names a dangling `#50`; model 1's `#0` must clear `#50` (becoming `#51`).
    let m0_dangling_50 = step_model(
        "#1=IFCWALL('WALL00000000000000000A',$,'W',$,$,$,$,$);\n\
         #2=IFCRELASSOCIATESMATERIAL('RELM00000000000000000A',$,$,$,(#1),#50);",
    );
    let m1_zero = step_model("#0=IFCCARTESIANPOINT((1.,0.,0.));");
    for included in [None, Some(vec![1, 2])] {
        let models = [
            MergedModel { content: m0_dangling_50.as_bytes(), id: "m0".into(), included: included.clone() },
            MergedModel { content: m1_zero.as_bytes(), id: "m1".into(), included: None },
        ];
        let (out, stats) = export_merged_models(&models, &opts);
        assert_eq!(stats.unmerged_model_count, 0, "included={included:?}\n{out}");
        let rows = entity_rows(&out);
        assert!(rows.contains(&("51", "IFCCARTESIANPOINT((1.,0.,0.));")), "included={included:?}\n{out}");
        assert!(!rows.iter().any(|(id, _)| *id == "50"), "dangling #50 must stay dangling:\n{out}");
    }
}

#[test]
fn drop_empty_containers_stops_at_zero_id_overflow_and_handles_zero_containers() {
    use crate::{export_merged_with_stats, MergedOptions, UnitReconciliation};
    let opts = MergedOptions {
        drop_empty_containers: true,
        unit_reconciliation: UnitReconciliation::AssumeShared,
        ..Default::default()
    };
    // M0 max = u32::MAX - 2; M1 has `{0, 1, 2}`. Base becomes `u32::MAX - 1`,
    // so `base + 2` overflows. Both emission and drop prepass must stop before M1,
    // dropping M0's empty Site/Building/Storey instead of keeping them alive for M1.
    let m0 = step_model(&format!(
        "#1=IFCPROJECT('APROJ00000000000000000',$,'P',$,$,$,$,$,$);\n\
         #2=IFCSITE('ASITE00000000000000000',$,'Site',$,$,$,$,$,$,$,$,$,$,$);\n\
         #3=IFCBUILDING('ABLDG00000000000000000',$,'Building',$,$,$,$,$,$,$,$,$);\n\
         #4=IFCBUILDINGSTOREY('ASTOREY000000000000000',$,'Level 1',$,$,$,$,$,$,0.);\n\
         #5=IFCRELAGGREGATES('AR00000000000000000000',$,$,$,#1,(#2));\n\
         #6=IFCRELAGGREGATES('AR10000000000000000000',$,$,$,#2,(#3));\n\
         #7=IFCRELAGGREGATES('AR20000000000000000000',$,$,$,#3,(#4));\n\
         #{}=IFCCARTESIANPOINT((0.,0.,0.));",
        u32::MAX - 2
    ));
    let m1 = step_model(
        "#0=IFCWALL('BWALL00000000000000000',$,'W',$,$,$,$,$);\n\
         #1=IFCBUILDINGSTOREY('BSTOREY000000000000000',$,'Level 1',$,$,$,$,$,$,0.);\n\
         #2=IFCRELCONTAINEDINSPATIALSTRUCTURE('BR30000000000000000000',$,$,$,(#0),#1);",
    );
    let (out, stats) = export_merged_with_stats(&[m0.as_bytes(), m1.as_bytes()], &opts);
    assert_eq!(stats.unmerged_model_count, 1, "{out}");
    assert!(stats.warnings.iter().any(|w| w.contains("u32::MAX")), "{:?}", stats.warnings);
    assert_eq!(stats.dropped_container_count, 3, "empty site/building/storey must drop when M1 overflows:\n{out}");
    assert!(!out.contains("=IFCBUILDINGSTOREY(") && !out.contains("=IFCBUILDING(") && !out.contains("=IFCSITE("), "{out}");

    // M1's `#0` wall unifies onto M0's `#0` wall, emptying M1's Mezzanine storey
    // without colliding ids in either emission or drop prepass.
    let zero_wall_model = |tag: &str, storey: &str, elev: &str| {
        step_model(&format!(
            "#0=IFCWALL('0aBcDeFgHiJkLmNoPqRsT1',$,'Wall',$,$,$,$,$,$);\n\
             #1=IFCPROJECT('{tag}PROJ00000000000000000',$,'P',$,$,$,$,$,$);\n\
             #2=IFCSITE('{tag}SITE00000000000000000',$,'Site',$,$,$,$,$,$,$,$,$,$,$);\n\
             #3=IFCBUILDING('{tag}BLDG00000000000000000',$,'Building',$,$,$,$,$,$,$,$,$);\n\
             #4=IFCBUILDINGSTOREY('{tag}STOREY000000000000000',$,'{storey}',$,$,$,$,$,$,{elev});\n\
             #5=IFCRELAGGREGATES('{tag}R0000000000000000000',$,$,$,#1,(#2));\n\
             #6=IFCRELAGGREGATES('{tag}R1000000000000000000',$,$,$,#2,(#3));\n\
             #7=IFCRELAGGREGATES('{tag}R2000000000000000000',$,$,$,#3,(#4));\n\
             #8=IFCRELCONTAINEDINSPATIALSTRUCTURE('{tag}R300000000000000000',$,$,$,(#0),#4);"
        ))
    };
    let z0 = zero_wall_model("A", "Level 0", "0.");
    let z1 = zero_wall_model("B", "Mezzanine", "7000.");
    let (out, stats) = export_merged_with_stats(&[z0.as_bytes(), z1.as_bytes()], &opts);
    assert_eq!(stats.dropped_container_count, 1, "{out}");
    assert!(!out.contains("Mezzanine"), "{out}");
    let ids: Vec<_> = entity_rows(&out).into_iter().map(|r| r.0).collect();
    let unique: HashSet<_> = ids.iter().copied().collect();
    assert_eq!(ids.len(), unique.len(), "duplicate ids in output:\n{out}");
}

#[test]
fn kept_apart_source_labels_cover_zero_and_ordinary_model_boundaries() {
    use crate::{export_merged_models, MergedModel, MergedOptions, UnitReconciliation};
    let opts = MergedOptions {
        unit_reconciliation: UnitReconciliation::AssumeShared,
        ..Default::default()
    };

    // 1. Duplicate property sets across `#0`-first, empty-middle, `#0`-second (lands at `base`),
    //    and ordinary 1-based third (lands at `base + 1`).
    let m0 = step_model(
        "#0=IFCPROPERTYSET('PSET00000000000000000A',$,'Pset_Own',$,(#1));\n\
         #1=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('A'),$);\n\
         #2=IFCWALL('WALL00000000000000000A',$,'W',$,$,$,$,$);\n\
         #3=IFCRELDEFINESBYPROPERTIES('RELP00000000000000000A',$,$,$,(#2),#0);",
    );
    let empty = step_model("");
    let m1 = step_model(
        "#0=IFCPROPERTYSET('PSET00000000000000000A',$,'Pset_Own',$,(#1));\n\
         #1=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('B'),$);\n\
         #2=IFCWALL('WALL00000000000000000A',$,'W',$,$,$,$,$);\n\
         #3=IFCRELDEFINESBYPROPERTIES('RELP00000000000000000B',$,$,$,(#2),#0);",
    );
    let m2 = step_model(
        "#1=IFCPROPERTYSET('PSET00000000000000000A',$,'Pset_Own',$,(#2));\n\
         #2=IFCPROPERTYSINGLEVALUE('Code',$,IFCLABEL('C'),$);\n\
         #3=IFCWALL('WALL00000000000000000A',$,'W',$,$,$,$,$);\n\
         #4=IFCRELDEFINESBYPROPERTIES('RELP00000000000000000C',$,$,$,(#3),#1);",
    );
    let models = [
        MergedModel { content: m0.as_bytes(), id: "m0".into(), included: None },
        MergedModel { content: empty.as_bytes(), id: "empty".into(), included: None },
        MergedModel { content: m1.as_bytes(), id: "m1".into(), included: None },
        MergedModel { content: m2.as_bytes(), id: "m2".into(), included: None },
    ];
    let (out, stats) = export_merged_models(&models, &opts);
    let ids: Vec<_> = entity_rows(&out).into_iter().map(|r| r.0).collect();
    let unique: HashSet<_> = ids.iter().copied().collect();
    assert_eq!(ids.len(), unique.len(), "duplicate ids:\n{out}");
    assert!(
        stats.warnings.iter().any(|w| w.contains(
            "WALL00000000000000000A now carries 3 Pset_Own: from model m0, model m1 and model m2"
        )),
        "expected m0/m1/m2 source labels (#12648), got: {:?}",
        stats.warnings
    );

    // 2. Zero-only first model (`#0`, base = 0, first_id = 0) followed by ordinary
    //    1-based second model (`#1..`, base = 0, first_id = 1): both share `base == 0`,
    //    yet `#0` must attribute to `m0` and `#3` to `m1`.
    let zero_only = step_model("#0=IFCPROPERTYSET('PSET00000000000000000Z',$,'Pset_ZeroOnly',$,());");
    let one_based = step_model(
        "#1=IFCPROPERTYSET('PSET00000000000000000Z',$,'Pset_ZeroOnly',$,());\n\
         #2=IFCPROPERTYSINGLEVALUE('K',$,IFCLABEL('V'),$);\n\
         #3=IFCPROPERTYSET('PSET00000000000000000Z',$,'Pset_ZeroOnly',$,(#2));\n\
         #4=IFCWALL('WALL00000000000000000Z',$,'W',$,$,$,$,$);\n\
         #5=IFCRELDEFINESBYPROPERTIES('RELP00000000000000000Y',$,$,$,(#4),#1);\n\
         #6=IFCRELDEFINESBYPROPERTIES('RELP00000000000000000Z',$,$,$,(#4),#3);",
    );
    let models = [
        MergedModel { content: zero_only.as_bytes(), id: "m0".into(), included: None },
        MergedModel { content: one_based.as_bytes(), id: "m1".into(), included: None },
    ];
    let (out, stats) = export_merged_models(&models, &opts);
    let ids: Vec<_> = entity_rows(&out).into_iter().map(|r| r.0).collect();
    let unique: HashSet<_> = ids.iter().copied().collect();
    assert_eq!(ids.len(), unique.len(), "duplicate ids:\n{out}");
    assert!(
        stats.warnings.iter().any(|w| w.contains(
            "WALL00000000000000000Z now carries two Pset_ZeroOnly: from model m0 and model m1"
        )),
        "expected m0 and m1 across base==0 boundary (#12648), got: {:?}",
        stats.warnings
    );

    // 3. Retyped occurrence (#12741/#12648) where M1's `IfcRelDefinesByType` is at `#0`,
    //    so its final id equals M1's `base`.
    let t0 = step_model(
        "#1=IFCWALL('WALL00000000000000000B',$,'W',$,$,$,$,$);\n\
         #2=IFCWALLTYPE('TYPE00000000000000000A',$,'T1',$,$,$,$,$,$,.STANDARD.);\n\
         #3=IFCRELDEFINESBYTYPE('RELT00000000000000000A',$,$,$,(#1),#2);",
    );
    let t1 = step_model(
        "#0=IFCRELDEFINESBYTYPE('RELT00000000000000000B',$,$,$,(#1),#2);\n\
         #1=IFCWALL('WALL00000000000000000B',$,'W',$,$,$,$,$);\n\
         #2=IFCWALLTYPE('TYPE00000000000000000A',$,'T2',$,$,$,$,$,$,.STANDARD.);",
    );
    let models = [
        MergedModel { content: t0.as_bytes(), id: "m0".into(), included: None },
        MergedModel { content: t1.as_bytes(), id: "m1".into(), included: None },
    ];
    let (out, stats) = export_merged_models(&models, &opts);
    let ids: Vec<_> = entity_rows(&out).into_iter().map(|r| r.0).collect();
    let unique: HashSet<_> = ids.iter().copied().collect();
    assert_eq!(ids.len(), unique.len(), "duplicate ids:\n{out}");
    assert!(
        stats.warnings.iter().any(|w| {
            w.contains("occurrence(s) take a later model's edited type over an earlier model's type (#12648)")
                && w.contains("wall WALL00000000000000000B typed by ")
                && w.ends_with(" from model m1")
        }),
        "expected retype warning attributed to model m1 (#12648), got: {:?}",
        stats.warnings
    );
}
