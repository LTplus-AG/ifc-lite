// SPDX-License-Identifier: MPL-2.0
//! Property writes that several patches of one plan make, through public
//! `plan::execute` (#14048):
//!
//! - type-scoped writes through several occurrences of one type land in
//!   plan order, while one object's occurrence writes still meet as one;
//! - a later write naming no unit keeps the unit an earlier one set;
//! - a leaf shared with a container the plan removes is edited in place;
//! - resolving many refused writes costs time linear in their number.
//!
//! The scenes are the module's own `test_fixtures`, included as source.

/// What `test_fixtures` takes from the crate's private `step_text`.
mod step_text {
    pub fn quoted(s: &str) -> String {
        format!("'{}'", ifc_lite_export::escape_step_string(s))
    }
}

// Nested modules below resolve against the module's own directory.
#[path = "../src/plan"]
mod plan {
    use std::collections::HashMap;
    use std::time::{Duration, Instant};

    use ifc_lite_core::EntityScanner;
    use ifc_lite_export::plan::{execute, Disposition, ExportPlan, ObjectRef, Patch, PropScope, PropWrite, PsetKind, WriteReport};

    // The shared fixture module re-exports scene helpers the crate's own tests
    // import. This integration test uses only a subset, so those re-exports
    // are unused here (#14048).
    #[allow(dead_code, unused_imports)]
    #[path = "test_fixtures.rs"]
    mod test_fixtures;

    use test_fixtures::{gid, wall, wall_with_own_pset, wall_with_type_owned_pset, two_walls_sharing_a_pset};

    const SCHEMAS: [&str; 2] = ["IFC2X3", "IFC4"];
    const END: &str = "ENDSEC;\nEND-ISO-10303-21;";

    fn with(content: Vec<u8>, extra: &str) -> Vec<u8> {
        let text = String::from_utf8(content).unwrap();
        assert!(text.contains(END), "fixture footer");
        text.replacen(END, &format!("{extra}{END}"), 1).into_bytes()
    }

    fn label(pset: &str, prop: &str, literal: &str, scope: PropScope) -> PropWrite {
        PropWrite::new(pset, prop, "IFCLABEL", literal, PsetKind::Property, scope)
    }

    fn patch(id: u32, psets: Vec<PropWrite>) -> (ObjectRef, Disposition) {
        (ObjectRef::Id(id), Disposition::Patch(Patch::new().with_psets(psets)))
    }

    fn run(source: &[u8], dispositions: Vec<(ObjectRef, Disposition)>) -> (WriteReport, HashMap<u32, String>) {
        let mut out = Vec::new();
        let report = execute(source, &ExportPlan::new(dispositions), &mut out).expect("execute");
        let mut lines = HashMap::new();
        let mut scanner = EntityScanner::new(&out);
        while let Some((id, _, start, end)) = scanner.next_entity() {
            lines.insert(id, String::from_utf8_lossy(&out[start..end]).trim_end().to_string());
        }
        (report, lines)
    }

    fn records<'a>(after: &'a HashMap<u32, String>, needle: &str) -> Vec<(&'a u32, &'a String)> {
        let mut found: Vec<_> = after.iter().filter(|(_, l)| l.contains(needle)).collect();
        found.sort();
        found
    }

    /// The fixture's wall `#10` and type `#40` (`Pset_WallCommon.FireRating`
    /// `#41` in `#42`), with a second wall `#11` of the type.
    fn two_walls_of_one_type(schema: &str) -> Vec<u8> {
        let text = String::from_utf8(with(wall_with_type_owned_pset(schema), &wall(schema, 11, "Wall 2", 20))).unwrap();
        let text = text.replacen("(#10),#40)", "(#10,#11),#40)", 1);
        assert!(text.contains("(#10,#11),#40)"), "fixture type relationship");
        text.into_bytes()
    }

    /// Writes to the type's existing `FireRating` through `#10`, `#11`, `#10`
    /// (and the rotation) land in plan order: the last wins. The patches of
    /// one wall that also write its own new set make that set once.
    #[test]
    fn the_last_type_scoped_write_in_the_plan_wins() {
        for schema in SCHEMAS {
            let source = two_walls_of_one_type(schema);
            for (a, b) in [(10, 11), (11, 10)] {
                let typed = |literal| label("Pset_WallCommon", "FireRating", literal, PropScope::Type);
                let note = |literal| label("Pset_Custom", "Note", literal, PropScope::Occurrence);
                let plan = vec![patch(a, vec![typed("'first'"), note("'n1'")]), patch(b, vec![typed("'middle'")]), patch(a, vec![typed("'last'"), note("'n2'")])];
                let (report, after) = run(&source, plan);
                assert!(report.refusals.is_empty(), "{schema}: {:?}", report.refusals);
                assert_eq!(report.patched, 3, "{schema}");
                assert!(after[&41].contains("IFCLABEL('last')"), "{schema} {a}/{b}: {}", after[&41]);
                assert_eq!(records(&after, "'Pset_Custom'").len(), 1, "{schema} {a}/{b}: one new set");
                let notes = records(&after, "'Note'");
                assert!(notes.len() == 1 && notes[0].1.contains("IFCLABEL('n2')"), "{schema} {a}/{b}: {notes:?}");
            }
        }
    }

    /// A property the type's set lacks, added through `#10`, `#11`, `#10`:
    /// one member, carrying the last value.
    #[test]
    fn a_property_added_to_a_type_set_through_several_occurrences_is_one_member() {
        for schema in SCHEMAS {
            let source = two_walls_of_one_type(schema);
            for (a, b) in [(10, 11), (11, 10)] {
                let typed = |literal| label("Pset_WallCommon", "Reference", literal, PropScope::Type);
                let (report, after) = run(&source, vec![patch(a, vec![typed("'first'")]), patch(b, vec![typed("'middle'")]), patch(a, vec![typed("'last'")])]);
                assert!(report.refusals.is_empty(), "{schema}: {:?}", report.refusals);
                let added = records(&after, "IFCPROPERTYSINGLEVALUE('Reference'");
                assert_eq!(added.len(), 1, "{schema} {a}/{b}: {added:?}");
                assert!(added[0].1.contains("IFCLABEL('last')"), "{schema}: {added:?}");
                assert!(after[&42].contains(&format!("(#41,#{})", added[0].0)), "{schema}: {}", after[&42]);
            }
        }
    }

    #[test]
    fn type_units_survive_replacement_in_plan_order_14184() {
        let width = |v: &str| PropWrite::new("Pset_WallCommon", "Width", "IFCLENGTHMEASURE", v, PsetKind::Property, PropScope::Type);
        for schema in SCHEMAS {
            let source = with(two_walls_of_one_type(schema), "#36=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n");
            for (a, b) in [(10, 11), (11, 10)] {
                for override_unit in [false, true] {
                    let mut later = Vec::new();
                    if override_unit {
                        later.push(width("1.1").with_unit("#51"));
                    }
                    later.push(width("1200."));
                    let (report, after) = run(&source, vec![patch(a, vec![width("1000.").with_unit("#36")]), patch(b, later)]);
                    assert!(report.refusals.is_empty(), "{schema}: {:?}", report.refusals);
                    let added = records(&after, "IFCPROPERTYSINGLEVALUE('Width'");
                    assert_eq!(added.len(), 1, "{schema}: {added:?}");
                    let expected = if override_unit { "#51" } else { "#36" };
                    assert!(added[0].1.ends_with(&format!("IFCLENGTHMEASURE(1200.),{expected});")), "{schema}: {added:?}");
                    assert!(after[&42].contains(&format!("(#41,#{})", added[0].0)), "{schema}: {}", after[&42]);
                }
            }
        }
    }

    /// A length `Width` (`#35`, in metres `#51`) in `content`'s set `#31`,
    /// and a millimetre unit `#36`.
    fn with_width(content: Vec<u8>) -> Vec<u8> {
        let text = String::from_utf8(content).unwrap().replacen("(#30));", "(#30,#35));", 1);
        assert!(text.contains("(#30,#35));"), "fixture set");
        with(text.into_bytes(), "#35=IFCPROPERTYSINGLEVALUE('Width',$,IFCLENGTHMEASURE(1.),#51);\n#36=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n")
    }

    #[test]
    fn a_replacement_cannot_inherit_a_deleted_unit_14184() {
        let width = |scope, value: &str| PropWrite::new("Pset_WallCommon", "Width", "IFCLENGTHMEASURE", value, PsetKind::Property, scope);
        for schema in SCHEMAS {
            let sources = [
                (with_width(wall_with_own_pset(schema)), PropScope::Occurrence, 10, "#51"),
                (with_width(two_walls_sharing_a_pset(schema)), PropScope::Occurrence, 10, "#51"),
                (with(two_walls_of_one_type(schema), "#36=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n"), PropScope::Type, 11, "$"),
            ];
            for (source, scope, second, expected) in sources {
                let (report, after) = run(&source, vec![
                    patch(10, vec![width(scope, "1000.").with_unit("#36")]),
                    patch(second, vec![width(scope, "1200.")]),
                    (ObjectRef::Id(36), Disposition::Delete),
                ]);
                assert!(report.refusals.is_empty(), "{schema}: {:?}", report.refusals);
                assert!(!after.contains_key(&36));
                let values = records(&after, "IFCLENGTHMEASURE(1200.)");
                assert_eq!(values.len(), 1, "{schema}: {values:?}");
                assert!(values[0].1.ends_with(&format!("IFCLENGTHMEASURE(1200.),{expected});")), "{schema}: {values:?}");
                assert!(!after.values().any(|line| line.contains(",#36);")), "{schema}: dangling unit");
            }
        }
    }

    /// A width set to `1000.` millimetres, then to `1200.` naming no unit,
    /// ends as `1200.` millimetres, as writing them one after the other
    /// leaves it: in the wall's own set, and in the clone of a shared one.
    #[test]
    fn a_later_write_naming_no_unit_keeps_the_earlier_unit() {
        let width = |literal: &str| PropWrite::new("Pset_WallCommon", "Width", "IFCLENGTHMEASURE", literal, PsetKind::Property, PropScope::Occurrence);
        for schema in SCHEMAS {
            for (content, shared) in [(with_width(wall_with_own_pset(schema)), false), (with_width(two_walls_sharing_a_pset(schema)), true)] {
                let apart = vec![patch(10, vec![width("1000.").with_unit("#36")]), patch(10, vec![width("1200.")])];
                let together = vec![patch(10, vec![width("1000.").with_unit("#36"), width("1200.")])];
                for plan in [apart, together] {
                    let (report, after) = run(&content, plan);
                    assert!(report.refusals.is_empty(), "{schema}: {:?}", report.refusals);
                    let widths: Vec<_> = records(&after, "'Width'").into_iter().filter(|(&id, _)| !shared || id != 35).collect();
                    assert_eq!(widths.len(), 1, "{schema} shared={shared}: {widths:?}");
                    assert!(widths[0].1.ends_with("IFCLENGTHMEASURE(1200.),#36);"), "{schema} shared={shared}: {}", widths[0].1);
                }
            }
        }
    }

    /// The wall's leaf `#30` also listed by complex property `#60`, whose
    /// only set `#61` the plan deletes: `#60` goes with it, so the patch
    /// edits `#30` in place instead of leaving it named by nothing.
    #[test]
    fn a_leaf_shared_with_a_removed_container_is_edited_in_place() {
        for schema in SCHEMAS {
            let history = if schema == "IFC2X3" { "#5" } else { "$" };
            let extra = format!("#60=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#30));\n#61=IFCPROPERTYSET('{}',{history},'Pset_Other',$,(#60));\n", gid(61));
            let content = with(wall_with_own_pset(schema), &extra);
            let write = label("Pset_WallCommon", "FireRating", "'2HR'", PropScope::Occurrence);
            let (report, after) = run(&content, vec![(ObjectRef::Id(61), Disposition::Delete), patch(10, vec![write])]);
            let findings: Vec<_> = report.findings.iter().filter(|f| !f.message.starts_with("no ExportingApplication")).collect();
            assert!(findings.is_empty(), "{schema}: {findings:?}");
            assert!(!after.contains_key(&60) && !after.contains_key(&61), "{schema}: the complex property goes with its set");
            assert!(after[&30].contains("IFCLABEL('2HR')"), "{schema}: {}", after[&30]);
            assert_eq!(records(&after, "'FireRating'").len(), 1, "{schema}: no copy of the leaf");
        }
    }

    #[test]
    fn a_complex_property_reused_by_a_clone_keeps_its_leaf_14184() {
        for schema in SCHEMAS {
            let history = if schema == "IFC2X3" { "#5" } else { "$" };
            // The delete releases #61 and #60. Patching the shared set for
            // wall #11 reuses #60, which must still see the original #30.
            let extra = format!(
                "{}{}#60=IFCCOMPLEXPROPERTY('Group',$,'Usage',(#30));\n\
                 #61=IFCPROPERTYSET('{}',{history},'Pset_Other',$,(#60));\n\
                 #62=IFCRELDEFINESBYPROPERTIES('{}',{history},$,$,(#11,#12),#61);\n",
                wall(schema, 11, "Wall 2", 20), wall(schema, 12, "Wall 3", 20), gid(61), gid(62)
            );
            let source = with(wall_with_own_pset(schema), &extra);
            for reverse in [false, true] {
                let mut plan = vec![
                    patch(10, vec![label("Pset_WallCommon", "FireRating", "'2HR'", PropScope::Occurrence)]),
                    patch(11, vec![label("Pset_Other", "Note", "'added'", PropScope::Occurrence)]),
                ];
                if reverse {
                    plan.reverse();
                }
                plan.push((ObjectRef::Id(62), Disposition::Delete));
                let (report, after) = run(&source, plan);
                assert!(report.refusals.is_empty(), "{schema}: {:?}", report.refusals);
                assert!(!after.contains_key(&62));
                assert!(after[&60].contains("(#30)"), "{schema}: {}", after[&60]);
                assert!(after[&30].contains("IFCLABEL('1HR')"), "{schema}: {}", after[&30]);
                let updated = records(&after, "IFCLABEL('2HR')");
                assert_eq!(updated.len(), 1, "{schema}: {updated:?}");
                assert!(after[&31].contains(&format!("(#{})", updated[0].0)), "{schema}: {}", after[&31]);
            }
        }
    }

    /// The fastest of three runs of one patch of `n` type-scoped writes to a
    /// wall with no type: every one refused.
    fn refused_writes(n: usize) -> Duration {
        let content = wall_with_own_pset("IFC4");
        let writes: Vec<PropWrite> = (0..n).map(|i| label("Pset_X", &format!("P{i}"), "'x'", PropScope::Type)).collect();
        (0..3)
            .map(|_| {
                let start = Instant::now();
                let (report, _) = run(&content, vec![patch(10, writes.clone())]);
                let elapsed = start.elapsed();
                assert_eq!(report.refusals.len(), n);
                elapsed
            })
            .min()
            .unwrap_or_default()
    }

    /// Eight times the refused writes take about eight times as long, not
    /// sixty-four: no step rescans the batch per write. The ratio of two
    /// sizes on one machine, not a wall-clock budget.
    #[test]
    fn refused_writes_cost_linear_time() {
        let (small, large) = (refused_writes(2_000), refused_writes(16_000));
        let ratio = large.as_secs_f64() / small.as_secs_f64().max(1e-6);
        eprintln!("refused writes: 2000 in {small:?}, 16000 in {large:?}, ratio {ratio:.1}; 8000 in {:?}", refused_writes(8_000));
        assert!(ratio < 24.0, "16000 refused writes took {ratio:.1}x 2000's ({small:?} -> {large:?})");
    }
}
