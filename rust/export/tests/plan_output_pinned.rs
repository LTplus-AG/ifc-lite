// SPDX-License-Identifier: MPL-2.0
//! Pins `plan::execute`'s complete result, output bytes and report alike, on
//! a synthetic model and a spread of plans: renames, placement rewrites,
//! in-place/folded/copy-on-write/type-scoped property writes, body geometry
//! replacement, delete cascades
//! up and down the reference graph, refusals, and the malformed-but-legal
//! record shapes of the model's quirks block (mixed-case keywords, a
//! multi-line record, a duplicated id, descending ids, a dangling reference,
//! a duplicated GlobalId, a comment holding an unbalanced quote).
//!
//! The digests below were recorded from the whole-file-index executor, and
//! re-recorded since: once when the quirks block's doubly declared point
//! moved to its last declaration's position and began to be reported as a
//! finding (output length unchanged), once when delete stopped pruning
//! objects the plan did not name (the comments below say which moved), and
//! once when a patch whose every part is refused stopped counting as patched
//! (quirks: two refused placements; output bytes unchanged), and once when
//! IFC2X3 output began placing one product per placement (#9209): every
//! IFC2X3 scenario but `delete_storey_placement` gains one 37-byte copy of the
//! placement two products share; IFC4 is unchanged, and once when the finding on
//! a repeated id got a shorter text (#14870; every scenario reports it, output
//! bytes unchanged). Any implementation change that alters
//! a single output byte, a count, a refusal or a finding fails here.
//!
//! To re-record after an intended output change:
//! `PLAN_PIN_PRINT=1 cargo test -p ifc-lite-export --test plan_output_pinned -- --nocapture`

#[path = "../examples/plan_memory/plans.rs"]
mod plans;
#[path = "../examples/plan_memory/synth.rs"]
mod synth;

use ifc_lite_export::plan::{execute, WriteReport};

const WALLS: u32 = 120;

fn fnv1a(bytes: &[u8], mut h: u64) -> u64 {
    for &b in bytes {
        h ^= u64::from(b);
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// One digest over everything a caller can observe. Findings are sorted
/// first: callers may not rely on their order across objects. The finding
/// that these plans name no `ExportingApplication` is left out: the pins
/// then show a plan without one writes the bytes it always did.
fn digest(output: &[u8], report: &WriteReport) -> String {
    let mut findings: Vec<String> = report
        .findings
        .iter()
        .filter(|f| !f.message.starts_with("no ExportingApplication"))
        .map(|f| format!("{:?}|{}", f.express_id, f.message))
        .collect();
    findings.sort();
    let summary = format!(
        "{}/{}/{}/{}/{}|{:?}|{:?}",
        report.total, report.written, report.deleted, report.patched, report.added, report.refusals, findings
    );
    let h = fnv1a(summary.as_bytes(), fnv1a(output, 0xcbf2_9ce4_8422_2325));
    format!("{h:016x}:{}", output.len())
}

fn run_all() -> Vec<(String, String)> {
    let mut out = Vec::new();
    for schema in ["IFC2X3", "IFC4"] {
        let layout = synth::Layout { walls: WALLS, storeys: 3, quirks: true };
        let mut model = Vec::new();
        synth::write_model(&mut model, schema, &layout).expect("write the model");
        for (name, plan) in plans::scenarios(&layout) {
            let mut bytes = Vec::new();
            let report = execute(&model, &plan, &mut bytes).expect(name);
            out.push((format!("{schema}/{name}"), digest(&bytes, &report)));
        }
    }
    out
}

const PINNED: &[(&str, &str)] = &[
    ("IFC2X3/preserve", "a146077589aa2c21:124226"),
    ("IFC2X3/rename_by_guid", "7614c049bc865df8:124242"),
    ("IFC2X3/placements", "7c2fa30c167de5c6:125102"),
    // `props` and `benchmark` each write one IfcQuantityLength value. It is
    // written bare (`7.`), not as `IFCLENGTHMEASURE(7.)`: LengthValue is the
    // defined type itself, not a SELECT. 18 bytes shorter per scenario.
    ("IFC2X3/props", "0c8cff0848574141:124790"),
    ("IFC2X3/delete_with_opening_and_boundary", "a3bb5b9828c784c8:121900"),
    ("IFC2X3/delete_storey", "10741596dee69982:123820"),
    // `delete_storey_placement` reaches the quirks block's dangling reference.
    // It names no record, so it is not counted in `deleted`. It and
    // `delete_whole_group` also delete every wall bounding one space. The
    // space used to be pruned with its last boundary; as an object the plan
    // did not delete it now stays (one 70-byte IFCSPACE line more in each,
    // nothing else moved).
    ("IFC2X3/delete_storey_placement", "8efef7870afd3f65:84042"),
    ("IFC2X3/delete_whole_group", "9ccb16818f3712b0:75049"),
    ("IFC2X3/delete_type", "6398885880b191f5:123868"),
    // `delete_wins_and_unknowns` includes an Add keyed by a wall that
    // already exists. It is refused and writes nothing, so the output bytes
    // are unchanged; only the report moved (a refusal, `added` 0).
    ("IFC2X3/delete_wins_and_unknowns", "422788ce5908ee95:123027"),
    ("IFC2X3/quirks", "d1f27489cb5f894f:124432"),
    // `benchmark` deletes a wall from a shared-pset group and patches
    // another wall of the SAME group in one plan. The delete's own list
    // rewrite and the patch's copy-on-write detach used to be resolved
    // independently and land on the same relationship's RelatedObjects,
    // so whichever ran last silently discarded the other's strip — the
    // patched wall kept a stray reference to the old relationship on top
    // of its new one, and the validator flagged the resulting duplicate
    // `Pset_Shared`. Composing both strips into one rewrite drops that
    // stray reference (6 fewer bytes) and the finding along with it.
    ("IFC2X3/benchmark", "c41a0e899bf1257c:129181"),
    // New bodies for eight walls (one with an opening, one with a space
    // boundary), each replacing an extruded solid and its profile chain.
    ("IFC2X3/geometry", "4177f17caca414c2:136426"),
    // Two of three storeys and every wall they contain.
    ("IFC2X3/bulk_delete", "e9fe1404f4417d8a:45415"),
    ("IFC4/preserve", "e95640098077b269:124703"),
    ("IFC4/rename_by_guid", "297c2241746dee28:124719"),
    ("IFC4/placements", "eb6dc41c6d8180bf:125579"),
    ("IFC4/props", "53bb001fbca9f406:125267"),
    ("IFC4/delete_with_opening_and_boundary", "351404bd0d5e9cc3:122367"),
    ("IFC4/delete_storey", "4ac92bbc80a8a43f:124297"),
    // Same space as in IFC2X3, see above.
    ("IFC4/delete_storey_placement", "a8af53eb04a965ee:84378"),
    ("IFC4/delete_whole_group", "1845612485c51e21:75316"),
    ("IFC4/delete_type", "ff2d008d5efc8b9a:124345"),
    ("IFC4/delete_wins_and_unknowns", "ebf159ab6136fa10:123498"),
    ("IFC4/quirks", "20c9c6f43e9eb744:124907"),
    // Same fix, same scenario, IFC4: see the IFC2X3 comment above.
    ("IFC4/benchmark", "c47dd02060d212a1:129644"),
    ("IFC4/geometry", "40e153ccf39cfeeb:125923"),
    ("IFC4/bulk_delete", "28e87658841fdcf1:45556"),
];

#[test]
fn executor_output_matches_the_pinned_digests() {
    let got = run_all();
    if std::env::var_os("PLAN_PIN_PRINT").is_some() {
        for (name, d) in &got {
            println!("    (\"{name}\", \"{d}\"),");
        }
        return;
    }
    assert_eq!(got.len(), PINNED.len(), "scenario count changed");
    let mut mismatched = Vec::new();
    for ((name, d), (pinned_name, pinned)) in got.iter().zip(PINNED) {
        assert_eq!(name, pinned_name, "scenario order changed");
        if d != pinned {
            mismatched.push(format!("{name}: got {d}, pinned {pinned}"));
        }
    }
    assert!(mismatched.is_empty(), "output drifted:\n{}", mismatched.join("\n"));
}
