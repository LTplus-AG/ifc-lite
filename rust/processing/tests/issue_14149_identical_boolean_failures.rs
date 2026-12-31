// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14149: two products whose boolean items have identical content, and
//! which each drop that item, report two CSG failures, not one.
//!
//! A product reports each of its failing items once, whether it meshed the item
//! or reused another product's mesh from the shared cache (#4083), and whether
//! or not the product ends up with a mesh (#14192, #14193).

use ifc_lite_processing::{process, process_geometry, Batching, ProcessingRequest, ProcessingResult};

fn streamed(content: &[u8], batch_size: usize) -> ProcessingResult {
    let request = ProcessingRequest::default().batching(Batching::new(batch_size, batch_size));
    process(content, &request, &mut ())
}

/// Two walls, each with an ordinary extruded solid and an `IfcBooleanResult`
/// whose first operand (`IFCSECTIONEDSPINE`) the boolean dispatch cannot
/// mesh. The two boolean items (#30, #50) are byte-for-byte the same content:
/// same unsupported base shape, same 1.0 m cutter. `CUTTER_B` lets a control
/// make them differ.
const TWINS: &str = r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('issue-14149 identical boolean failures'),'2;1');
FILE_NAME('t14149.ifc','2026-12-18T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6f',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#10=IFCWALL('1Twin14149Wall000001',$,'Wall 1',$,$,#11,#12,$,$);
#11=IFCLOCALPLACEMENT($,#5);
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#13=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#14,#30));
#14=IFCEXTRUDEDAREASOLID(#15,#5,#16,3.0);
#15=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,4.0,0.3);
#16=IFCDIRECTION((0.,0.,1.));
#30=IFCBOOLEANRESULT(.DIFFERENCE.,#31,#33);
#31=IFCSECTIONEDSPINE(#32,(#15),(#5));
#32=IFCCOMPOSITECURVE((),$);
#33=IFCEXTRUDEDAREASOLID(#34,#5,#16,1.0);
#34=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,1.0,0.2);
#40=IFCWALL('2Twin14149Wall000002',$,'Wall 2',$,$,#41,#42,$,$);
#41=IFCLOCALPLACEMENT($,#45);
#42=IFCPRODUCTDEFINITIONSHAPE($,$,(#43));
#43=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#44,#50));
#44=IFCEXTRUDEDAREASOLID(#15,#5,#16,3.0);
#45=IFCAXIS2PLACEMENT3D(#46,$,$);
#46=IFCCARTESIANPOINT((10.,0.,0.));
#50=IFCBOOLEANRESULT(.DIFFERENCE.,#51,#53);
#51=IFCSECTIONEDSPINE(#52,(#15),(#5));
#52=IFCCOMPOSITECURVE((),$);
#53=IFCEXTRUDEDAREASOLID(#34,#5,#16,1.0);
ENDSEC;
END-ISO-10303-21;
"#;

const CUTTER_B: &str = "#53=IFCEXTRUDEDAREASOLID(#34,#5,#16,1.0);";

/// Each wall drops its own boolean item.
const FAILING_WALLS: u64 = 2;

fn unsupported_operand_count(result: &ProcessingResult) -> u64 {
    result
        .stats
        .geometry_diagnostics
        .as_ref()
        .and_then(|d| d.failures_by_reason.iter().find(|r| r.reason == "UnsupportedOperand"))
        .map_or(0, |r| r.count)
}

fn assert_each_wall_reports(content: &str, what: &str) {
    for (label, result) in [
        ("non-streaming", process_geometry(content)),
        ("streaming, batch 1", streamed(content.as_bytes(), 1)),
        ("streaming, batch 2", streamed(content.as_bytes(), 2)),
    ] {
        for wall in [10, 40] {
            assert!(
                result.meshes.iter().any(|m| m.express_id == wall),
                "{what}, {label}: wall #{wall}'s other item must still mesh"
            );
        }
        assert_eq!(
            result.stats.total_csg_failures, FAILING_WALLS,
            "{what}, {label}: each wall dropped its own boolean item"
        );
        assert_eq!(
            unsupported_operand_count(&result),
            FAILING_WALLS,
            "{what}, {label}: one UnsupportedOperand per wall"
        );
        assert_eq!(
            result.stats.products_with_failures, FAILING_WALLS,
            "{what}, {label}: each failure names its wall"
        );
    }
}

/// The regression: identical content, two products, two failures.
#[test]
fn identical_twin_booleans_each_report_their_drop() {
    assert_each_wall_reports(TWINS, "identical twins");
}

/// Control: distinct cutters were always counted per wall, so the twin case
/// must agree with it rather than with a dedup of the shared content.
#[test]
fn distinct_twin_booleans_report_the_same_count() {
    let distinct = TWINS.replace(CUTTER_B, "#53=IFCEXTRUDEDAREASOLID(#34,#5,#16,1.5);");
    assert_ne!(distinct, TWINS, "the control must change the second cutter");
    assert_each_wall_reports(&distinct, "distinct cutters");
}

/// Both entry points, whole-model and one or four products at a time.
fn every_entry_point(source: &str) -> [ProcessingResult; 3] {
    [
        process_geometry(source),
        streamed(source.as_bytes(), 1),
        streamed(source.as_bytes(), 4),
    ]
}

/// [`TWINS`] with `records` appended to its data section.
fn with_records(source: &str, records: &str) -> String {
    source.replace("ENDSEC;\nEND-ISO", &format!("{records}ENDSEC;\nEND-ISO"))
}

/// Item #30 through two occurrences, #61 and #62, of one representation map.
const MAPPED: &str = "\
#60=IFCREPRESENTATIONMAP(#5,#63);
#61=IFCMAPPEDITEM(#60,#64);
#62=IFCMAPPEDITEM(#60,#64);
#63=IFCSHAPEREPRESENTATION(#2,'Body','CSG',(#30));
#64=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#4,$,$);
";

/// An opening in wall #10, larger than the wall on every side.
const ENGULFING_OPENING: &str = "\
#70=IFCCARTESIANPOINT((0.,0.,-1.));
#71=IFCAXIS2PLACEMENT3D(#70,$,$);
#72=IFCLOCALPLACEMENT(#11,#71);
#73=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,8.0,2.0);
#74=IFCEXTRUDEDAREASOLID(#73,#5,#16,5.0);
#75=IFCSHAPEREPRESENTATION(#2,'Body','SweptSolid',(#74));
#76=IFCPRODUCTDEFINITIONSHAPE($,$,(#75));
#77=IFCOPENINGELEMENT('1Open14192Wall000001',$,'Opening',$,$,#72,#76,$,.OPENING.);
#78=IFCRELVOIDSELEMENT('1Void14192Wall000001',$,$,$,#10,#77);
";

/// Wall #10 alone, without its twin.
fn one_wall() -> String {
    TWINS.split_once("#40=IFCWALL").unwrap().0.to_owned() + "ENDSEC;\nEND-ISO-10303-21;\n"
}

/// #14193: an authored failure is reported even when it leaves the product
/// without a mesh. A successful sibling item is not a prerequisite.
#[test]
fn empty_wall_keeps_its_unsupported_operand_14193() {
    let one = one_wall();
    for keep_sibling in [true, false] {
        let source = if keep_sibling {
            one.clone()
        } else {
            one.replace("(#14,#30)", "(#30)")
        };
        for result in every_entry_point(&source) {
            assert_eq!(
                result.meshes.iter().any(|m| m.express_id == 10),
                keep_sibling
            );
            assert_eq!(
                result.stats.total_csg_failures, 1,
                "keep_sibling={keep_sibling}"
            );
            assert_eq!(unsupported_operand_count(&result), 1);
        }
    }
}

/// #14192: both products share one failing item, reached either directly or
/// through two occurrences of the same map. One wall also has a valid solid.
/// Each wall reports the item, whichever runs first.
#[test]
fn a_retry_cannot_consume_another_walls_claim_14192() {
    for workers in [1, 2, 4] {
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(workers)
            .build()
            .unwrap();
        pool.install(|| {
            for mapped in [false, true] {
                for empty_first in [true, false] {
                    let (first, last) = if mapped {
                        ("#61", "#62")
                    } else {
                        ("#30", "#30")
                    };
                    let a = if empty_first {
                        first.to_owned()
                    } else {
                        format!("#14,{first}")
                    };
                    let b = if empty_first {
                        format!("#44,{last}")
                    } else {
                        last.to_owned()
                    };
                    let mut source = TWINS
                        .replace("(#14,#30)", &format!("({a})"))
                        .replace("(#44,#50)", &format!("({b})"));
                    if mapped {
                        source = with_records(&source, MAPPED);
                    }
                    for result in every_entry_point(&source) {
                        let context =
                            format!("workers={workers} mapped={mapped} empty_first={empty_first}");
                        assert_eq!(
                            result.meshes.iter().any(|m| m.express_id == 10),
                            !empty_first,
                            "{context}"
                        );
                        assert_eq!(
                            result.meshes.iter().any(|m| m.express_id == 40),
                            empty_first,
                            "{context}"
                        );
                        assert_eq!(result.stats.total_csg_failures, 2, "{context}");
                        assert_eq!(unsupported_operand_count(&result), 2, "{context}");
                    }
                }
            }
        });
    }
}

/// #4083: each wall's boolean loses its cutter but keeps its base, so the mesh is
/// cached and the second wall never runs the boolean. It lost the same cutter
/// and must say so, whether it shares the item or has an identical one, and
/// whether its representation lists the item once or twice.
#[test]
fn a_wall_that_reuses_a_failed_cut_reports_it_4083() {
    let lost_cutter = TWINS
        .replace("(.DIFFERENCE.,#31,#33)", "(.DIFFERENCE.,#14,#31)")
        .replace("(.DIFFERENCE.,#51,#53)", "(.DIFFERENCE.,#14,#31)");
    assert_eq!(lost_cutter.matches("(.DIFFERENCE.,#14,#31)").count(), 2);
    for (case, second) in [
        ("shared", "#30"),
        ("identical", "#50"),
        ("repeated", "#50,#50"),
    ] {
        let source = lost_cutter
            .replace("(#14,#30)", "(#30)")
            .replace("(#44,#50)", &format!("({second})"));
        for workers in [1, 4] {
            let pool = rayon::ThreadPoolBuilder::new()
                .num_threads(workers)
                .build()
                .unwrap();
            for result in pool.install(|| every_entry_point(&source)) {
                for wall in [10, 40] {
                    assert!(
                        result.meshes.iter().any(|m| m.express_id == wall),
                        "{case}: #{wall}"
                    );
                }
                assert_eq!(
                    unsupported_operand_count(&result),
                    2,
                    "{case}, workers={workers}"
                );
                assert_eq!(
                    result.stats.total_csg_failures, 2,
                    "{case}, workers={workers}"
                );
            }
        }
    }
}

/// #14192: the opening consumes the wall, so the product meshes nothing and
/// its second strategy runs. The wall's boolean lost a cutter but is not
/// empty. Met directly, the retry finds it in the cache with its failure; met
/// through a map, the retry meshes and records it again. One loss either way.
#[test]
fn a_consumed_wall_reports_its_lost_cutter_once_14192() {
    let lost_cutter = one_wall().replace("(.DIFFERENCE.,#31,#33)", "(.DIFFERENCE.,#14,#31)");
    for item in ["#30", "#61"] {
        let source = with_records(
            &lost_cutter.replace("(#14,#30)", &format!("({item})")),
            MAPPED,
        );
        for result in every_entry_point(&source) {
            assert!(
                result.meshes.iter().any(|m| m.express_id == 10),
                "{item}: the wall meshes without its opening"
            );
        }
        for result in every_entry_point(&with_records(&source, ENGULFING_OPENING)) {
            assert!(
                !result.meshes.iter().any(|m| m.express_id == 10),
                "{item}: the opening consumes the wall"
            );
            assert_eq!(unsupported_operand_count(&result), 1, "{item}");
        }
    }
}

/// #14192: a voided wall is cut in its site's frame, where the RTC offset
/// reads as zero, and re-meshed uncut in the model's. The failing item it
/// shares with an unvoided wall is one item in both frames: one report per wall.
#[test]
fn a_georeferenced_item_is_reported_once_across_frames_14192() {
    let site = "\
#80=IFCSITE('1Site14192Wall000001',$,'Site',$,$,#81,$,$,.ELEMENT.,$,$,$,$,$);
#81=IFCLOCALPLACEMENT($,#82);
#82=IFCAXIS2PLACEMENT3D(#83,$,$);
#83=IFCCARTESIANPOINT((2600000.,1200000.,400.));
";
    let source = TWINS
        .replace("(#14,#30)", "(#30)")
        .replace("(#44,#50)", "(#44,#30)")
        .replace("#11=IFCLOCALPLACEMENT($,", "#11=IFCLOCALPLACEMENT(#81,")
        .replace("#41=IFCLOCALPLACEMENT($,", "#41=IFCLOCALPLACEMENT(#81,");
    let source = with_records(&with_records(&source, site), ENGULFING_OPENING);
    for workers in [1, 2, 4] {
        let pool = rayon::ThreadPoolBuilder::new()
            .num_threads(workers)
            .build()
            .unwrap();
        for result in pool.install(|| every_entry_point(&source)) {
            let shift = result.metadata.coordinate_info.origin_shift;
            assert!(
                shift[0].abs() > 1_000_000.0,
                "precondition: the model is rebased, got {shift:?}"
            );
            assert!(
                !result.meshes.iter().any(|m| m.express_id == 10),
                "the voided wall has only the failing item"
            );
            assert!(
                result.meshes.iter().any(|m| m.express_id == 40),
                "the other wall meshes"
            );
            assert_eq!(unsupported_operand_count(&result), 2, "workers={workers}");
        }
    }
}

/// Wall #10 whose item #30 loses its first cutter, `DIFFERENCE(#14, #31)`, and
/// then takes off `DIFFERENCE(first, #14)`.
fn lost_cutter_then(first: &str) -> String {
    let records = format!("#35=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#31);\n#36=IFCBOOLEANRESULT(.DIFFERENCE.,{first},#14);\n{MAPPED}");
    let broken = one_wall().replace("(.DIFFERENCE.,#31,#33)", "(.DIFFERENCE.,#35,#36)");
    with_records(&broken, &records)
}

/// The wall's boolean loses one cutter, then the next cutter, a boolean that is
/// its own first operand, ends the item in an error. Every strategy meets the
/// same error: one report, whether the item is reached directly or through a map.
#[test]
fn an_item_that_fails_after_a_lost_cutter_is_reported_once_14192() {
    let source = lost_cutter_then("#36");
    for item in ["#30", "#61"] {
        for siblings in ["", "#14,"] {
            let source = source.replace("(#14,#30)", &format!("({siblings}{item})"));
            for result in every_entry_point(&source) {
                assert_eq!(
                    result.meshes.iter().any(|m| m.express_id == 10),
                    !siblings.is_empty(),
                    "{siblings}{item}: the failed item meshes nothing"
                );
                assert_eq!(unsupported_operand_count(&result), 1, "{siblings}{item}");
                assert_eq!(result.stats.total_csg_failures, 1, "{siblings}{item}");
            }
        }
    }
}

/// #14734: a cutter without a first operand is left out and no longer ends the
/// item. The wall stays, and both lost cutters are on record, once each.
#[test]
fn a_wall_with_two_lost_cutters_stays_and_reports_both_14734() {
    let source = lost_cutter_then("$");
    for item in ["#30", "#61"] {
        let source = source.replace("(#14,#30)", &format!("({item})"));
        for result in every_entry_point(&source) {
            assert!(
                result.meshes.iter().any(|m| m.express_id == 10),
                "{item}: the wall meshes"
            );
            assert_eq!(unsupported_operand_count(&result), 1, "{item}");
            assert_eq!(result.stats.total_csg_failures, 2, "{item}");
        }
    }
}

/// An item that lost three cutters counts all three, for each wall that uses it.
#[test]
fn an_item_with_three_lost_cutters_counts_each_per_wall_4083() {
    let chain = "\
#90=IFCBOOLEANRESULT(.DIFFERENCE.,#14,#31);
#91=IFCBOOLEANRESULT(.DIFFERENCE.,#90,#31);
#92=IFCBOOLEANRESULT(.DIFFERENCE.,#91,#31);
";
    let source = TWINS
        .replace("(#14,#30)", "(#92)")
        .replace("(#44,#50)", "(#92)");
    for result in every_entry_point(&with_records(&source, chain)) {
        assert_eq!(result.stats.total_csg_failures, 6);
        assert_eq!(unsupported_operand_count(&result), 6);
        assert_eq!(result.stats.products_with_failures, 2);
    }
}
