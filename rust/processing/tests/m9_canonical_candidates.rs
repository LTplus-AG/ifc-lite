// SPDX-License-Identifier: MPL-2.0
#![cfg(feature = "retained-runtime")]
//! #7955 M9 / #14048: the retained candidate scan (`canonical_element_jobs`,
//! `canonical_type_maps`) must agree with what the exact pass and the source
//! bundle say about the same bytes: it decodes with the exact pass's strict
//! reals, resolves a reused express id to its last record like the bundle's
//! index, and leaves scan diagnostics to the bundle that already reported them.

use ifc_lite_core::{scan_report_events, IfcType, SourceBundle};
use ifc_lite_processing::element::retained_runtime::{canonical_element_jobs, canonical_type_maps};

/// A valid orphan wall type `#100` (map `#16`), a proxy `#31`, and an orphan
/// boiler type `#500` whose two maps scan readably.
const FIXTURE: &str = include_str!("fixtures/f2_omitted_type_record_8341.ifc");

fn source(text: &str) -> std::sync::Arc<SourceBundle> {
    SourceBundle::new(text.as_bytes().to_vec())
}

fn ids(text: &str) -> Vec<u32> {
    canonical_element_jobs(&source(text)).into_iter().map(|(id, _)| id).collect()
}

#[test]
fn a_type_record_the_exact_pass_refuses_is_no_candidate_14048() {
    // `1.E400` is a REAL no f64 holds: the exact pass's strict decoder refuses
    // the record and omits the type (#8341); a lossless read would keep it.
    let refused = FIXTURE.replace(",INVALID,", ",1.E400,");
    assert_ne!(refused, FIXTURE);
    let without: String = FIXTURE.lines().filter(|l| !l.starts_with("#500=")).map(|l| format!("{l}\n")).collect();
    assert_eq!(ids(&refused), ids(&without));
    assert!(!canonical_type_maps(&source(&refused)).contains_key(&500));
}

#[test]
fn a_reused_express_id_is_its_last_record_14048() {
    let base: String = FIXTURE.lines().filter(|l| !l.starts_with("#500=")).map(|l| format!("{l}\n")).collect();
    let text = base.replace(
        "ENDSEC;\nEND-ISO",
        "#31=IFCSLAB('7777777777777777777731',$,'Slab',$,$,#30,#27,$,$);\n\
         #100=IFCWALLTYPE('7777777777777777777101',$,'Later',$,$,$,(#501),$,$,.NOTDEFINED.);\n\
         ENDSEC;\nEND-ISO",
    );
    let source = source(&text);
    let jobs = canonical_element_jobs(&source);
    let slab: Vec<_> = jobs.iter().filter(|(id, _)| *id == 31).collect();
    assert_eq!(slab, [&(31, IfcType::IfcSlab)], "one candidate, typed by the last #31");
    assert_eq!(canonical_type_maps(&source)[&100], [(501, 1)], "only the last #100's map");
}

#[test]
fn the_candidate_scan_does_not_report_what_the_bundle_reported_14048() {
    let text = FIXTURE.replace("ENDSEC;\nEND-ISO", "#4294967297=IFCWALL('oversized',$,$,$,$,$,$,$,$);\nENDSEC;\nEND-ISO");
    let before = scan_report_events();
    let source = source(&text);
    assert_eq!(scan_report_events() - before, 1, "the bundle reports the refused id once");
    let reported = scan_report_events();
    canonical_element_jobs(&source);
    assert_eq!(scan_report_events(), reported, "the candidate scan reports nothing more");
}
