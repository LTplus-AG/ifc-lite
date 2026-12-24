// SPDX-License-Identifier: MPL-2.0
//! #14625: what a relation naming several sets becomes when an edit takes an
//! element off some of them. The files both writers save for such relations are
//! pinned by `tests/fixtures/step_log_parity_vectors.json`; the cases here are
//! the ones a file does not show.

use super::*;

fn relation(related: &[u32], set_ids: &[u32]) -> DefinedRelation {
    DefinedRelation { related: related.to_vec(), set_ids: set_ids.to_vec() }
}

fn split(from: &DefinedRelation, detached: &[(u32, &[u32])], gone: &[u32], by_set: bool) -> Option<RelationSplit> {
    let detached: DetachedBySet = detached.iter().map(|(set, ids)| (*set, ids.iter().copied().collect())).collect();
    split_relation(from, &detached, &|id| !gone.contains(&id), &mut |_| "G".to_string(), by_set)
}

#[test]
fn a_relation_is_read_in_every_spelling_14625() {
    for definition in ["(#12,#22)", "IFCPROPERTYSETDEFINITIONSET((#12,#22,#12))", " ( #12 /* a */ , #22 ) "] {
        let line = format!("#40=IFCRELDEFINESBYPROPERTIES('g',#5,$,$,(#1,#2),{definition});");
        assert_eq!(read_relation(&line), Some(relation(&[1, 2], &[12, 22])), "{definition}");
    }
    for definition in ["#12", "(#12)", "/* set */ #12 /* end */"] {
        let line = format!("#40=IFCRELDEFINESBYPROPERTIES('g',#5,$,$,(#1,#2),{definition});");
        assert_eq!(read_relation(&line), Some(relation(&[1, 2], &[12])), "{definition}");
    }
    assert_eq!(read_relation("#40=IFCRELDEFINESBYPROPERTIES('g',#5,$,$,(#1),$);"), None);
}

#[test]
fn elements_that_lost_the_same_sets_share_a_relation_14625() {
    let got = split(&relation(&[1, 2, 3, 4], &[12, 22]), &[(12, &[1, 3]), (22, &[4])], &[], false).expect("elements are left");
    assert_eq!(got.leaving, HashSet::from([1, 3, 4]));
    assert_eq!(got.set_ids, None, "the untouched element keeps the relation with every set");
    let parts: Vec<DefinedRelation> = got.parts.into_iter().map(|(_, part)| part).collect();
    assert_eq!(parts, vec![relation(&[1, 3], &[22]), relation(&[4], &[12])]);
}

#[test]
fn an_element_that_is_not_written_gets_no_relation_14625() {
    assert_eq!(split(&relation(&[1, 2], &[12, 22]), &[(12, &[1])], &[1, 2], false), None);
    let got = split(&relation(&[1, 2], &[12, 22]), &[(12, &[1])], &[2], false).expect("#1 is left");
    // With no untouched element, the original serves the edited one.
    assert_eq!((got.set_ids, got.parts.len()), (Some(vec![22]), 0));
}

#[test]
fn ifc2x3_gets_one_relation_for_each_set_that_has_elements_14625() {
    let got = split(&relation(&[1, 2], &[12, 22, 32]), &[(12, &[1, 2]), (22, &[1])], &[], true).expect("elements are left");
    assert_eq!((got.leaving, got.set_ids), (HashSet::from([1]), Some(vec![22])));
    assert_eq!(got.parts, vec![("G".to_string(), relation(&[1, 2], &[32]))]);
}
