// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use std::collections::HashSet;

use super::ParentClaims;

const A: &str = "#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#6,#7),#9);";
const B: &str = "#51=IFCRELDEFINESBYTYPE('b',$,$,$,(#6),#50);";
const C: &str = "#61=IFCRELDEFINESBYTYPE('c',$,$,$,(#6),#60);";

/// Claims `rels` in merge order (the first without dedupe) with #50 and #60
/// written apart as edited types, and returns the claims and the written text.
fn claimed(rels: &[&str]) -> (ParentClaims, String) {
    let mut parents = ParentClaims::new(false);
    parents.separate_ids.extend([50, 60]);
    let mut out = String::new();
    for (i, rel) in rels.iter().enumerate() {
        let line = parents.claim("IFCRELDEFINESBYTYPE", (*rel).to_string(), i > 0).expect("a retyping rel is written");
        out.push_str(&line);
        out.push('\n');
    }
    (parents, out)
}

fn apply(parents: &ParentClaims, out: &mut String) -> (Vec<(u32, u32, u32)>, usize) {
    let mut written = out.lines().count();
    let retyped = parents.apply_retypes(out, 0, &mut written);
    (retyped, written)
}

/// #12741: the later rel to an edited type keeps the occurrence, and the
/// earlier rel loses it once the output is final.
#[test]
fn an_edited_types_rel_takes_the_occurrence_from_the_earlier_one() {
    let (parents, mut out) = claimed(&[A, B]);
    assert_eq!(apply(&parents, &mut out), (vec![(6, 50, 51)], 2));
    assert_eq!(out, format!("#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#7),#9);\n{B}\n"));
}

/// An earlier rel left with no occurrence is not written; a third model's
/// edited type takes the occurrence from the second.
#[test]
fn the_last_edited_type_wins_and_emptied_rels_are_not_written() {
    let a = "#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#6),#9);";
    let (parents, mut out) = claimed(&[a, B, C]);
    assert_eq!(apply(&parents, &mut out), (vec![(6, 60, 61)], 1));
    assert_eq!(out, format!("{C}\n"));
}

/// A retype whose later rel is not written is cancelled: the occurrence goes
/// back to the rel it was taken from, which a later edited type can take it from.
#[test]
fn a_released_retype_gives_the_occurrence_back() {
    let (mut parents, out) = claimed(&[A, B]);
    parents.release_omitted(&HashSet::from([51]));
    let mut out = out.replace(&format!("{B}\n"), "");
    assert_eq!(apply(&parents, &mut out), (Vec::new(), 1));
    assert_eq!(out, format!("{A}\n"));

    let line = parents.claim("IFCRELDEFINESBYTYPE", C.to_string(), true).unwrap();
    out.push_str(&line);
    out.push('\n');
    assert_eq!(apply(&parents, &mut out), (vec![(6, 60, 61)], 2));
    assert_eq!(out, format!("#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#7),#9);\n{C}\n"));
}

/// Releasing the last retype of a chain leaves the one before it standing.
#[test]
fn releasing_the_last_retype_leaves_the_earlier_one() {
    let (mut parents, out) = claimed(&[A, B, C]);
    parents.release_omitted(&HashSet::from([61]));
    let mut out = out.replace(&format!("{C}\n"), "");
    assert_eq!(apply(&parents, &mut out), (vec![(6, 50, 51)], 2));
    assert_eq!(out, format!("#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#7),#9);\n{B}\n"));
}

/// A later rel folded into the edited type's owning rel: the owner types the
/// occurrence, so it is the retype's rel.
#[test]
fn a_folded_retype_names_the_owning_rel() {
    let b = "#51=IFCRELDEFINESBYTYPE('b',$,$,$,(#8),#50);";
    let (mut parents, mut out) = claimed(&[A, b]);
    assert_eq!(parents.claim("IFCRELDEFINESBYTYPE", "#61=IFCRELDEFINESBYTYPE('c',$,$,$,(#7),#50);".into(), true), None);
    assert_eq!(apply(&parents, &mut out), (vec![(7, 50, 51)], 2));
    assert_eq!(out, format!("#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#6),#9);\n{b}\n"));
}

/// A later rel that is not written and folds nothing (its type's owner
/// already names the occurrence) takes nothing from the earlier rel.
#[test]
fn a_skipped_rel_takes_nothing() {
    let (mut parents, out) = claimed(&["#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#6),#9);", B]);
    parents.release_omitted(&HashSet::from([51]));
    let mut out = out.replace(&format!("{B}\n"), "");
    assert_eq!(parents.claim("IFCRELDEFINESBYTYPE", C.replace("#60", "#50"), true), None);
    assert_eq!(apply(&parents, &mut out), (Vec::new(), 1));
    assert_eq!(out, "#10=IFCRELDEFINESBYTYPE('a',$,$,$,(#6),#9);\n");
}
