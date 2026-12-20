// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! Successor identity-map dedup must key on the `(base, here)` tuple. A
//! NUL-joined signature merges `("a\0b", "c")` with `("a", "b\0c")` and drops
//! the second accepted pair; the TS oracle carries the same regression test.
use ifc_lite_diff::identity_map::identity_map_from_successors;
use ifc_lite_diff::model::EntityFingerprint;
use ifc_lite_diff::successor::{SuccessorClaim, SuccessorConfidence};

fn entity(key: &str) -> EntityFingerprint<()> {
    EntityFingerprint { key: key.into(), ifc_type: "IfcWall".into(), data_hash: "d".into(),
        geometry_hash: None, aabb: None, volume: None, components: None, container: None, reference: () }
}

fn pairs(rows: &[EntityFingerprint<()>], claims: &[(usize, usize)]) -> Vec<(String, String)> {
    let accepted: Vec<_> = claims.iter().map(|&(base, head)| SuccessorClaim {
        confidence: SuccessorConfidence::Footprint, base: &rows[base], head: &rows[head],
        overlap: 0.0, distance: 0.0, agreeing_components: None, cross_class: false,
    }).collect();
    identity_map_from_successors(&accepted).iter().map(|e| (e.base.to_string(), e.here.to_string())).collect()
}

fn owned(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
    pairs.iter().map(|&(b, h)| (b.to_owned(), h.to_owned())).collect()
}

#[test]
fn keeps_distinct_pairs_whose_nul_join_collides_in_input_order() {
    let rows = [entity("a\0b"), entity("c"), entity("a"), entity("b\0c")];
    assert_eq!(pairs(&rows, &[(0, 1), (2, 3)]), owned(&[("a\0b", "c"), ("a", "b\0c")]));
    assert_eq!(pairs(&rows, &[(2, 3), (0, 1)]), owned(&[("a", "b\0c"), ("a\0b", "c")]));
}

#[test]
fn still_collapses_a_genuinely_repeated_pair_first_wins() {
    let rows = [entity("a\0b"), entity("c"), entity("a"), entity("b\0c")];
    assert_eq!(pairs(&rows, &[(0, 1), (2, 3), (0, 1), (2, 3)]), owned(&[("a\0b", "c"), ("a", "b\0c")]));
}
