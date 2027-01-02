// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use crate::{model::*, key_diff::diff_by_key, split_merge::detect_split_merge, split_types::*};
fn wall(key: &str, lo: f64, hi: f64, volume: Option<f64>) -> EntityFingerprint {
    EntityFingerprint { key: key.into(), ifc_type: "IfcWall".into(), data_hash: key.into(),
        geometry_hash: Some(key.into()), aabb: Some(EntityAabb { min: [lo, 0.0, 0.0], max: [hi, 1.0, 1.0] }),
        volume, components: None, container: None, reference: () }
}
#[test]
fn issue_8042_verified_split_is_additive_and_cross_class() {
    let base = [wall("whole", 0.0, 10.0, Some(10.0))];
    let mut head = [wall("z", 0.0, 4.0, Some(4.0)), wall("a", 4.0, 10.0, Some(6.0))];
    head[0].ifc_type = "IfcBuildingElementPart".into();
    let core = diff_by_key(&base, &head, &KeyDiffOptions::default());
    let claims = detect_split_merge(&core.entries, true, SplitSettings::default(), None).unwrap();
    assert_eq!(claims.len(), 1);
    assert_eq!(claims[0].confidence, SplitConfidence::Verified);
    assert!(claims[0].cross_class);
    assert_eq!(claims[0].pieces.iter().map(|p| p.key.as_str().unwrap()).collect::<Vec<_>>(), ["a", "z"]);
    assert_eq!(core.counts.added, 2);
    assert_eq!(core.counts.deleted, 1);
    assert_eq!(core.entries.len(), 3);
    assert!(detect_split_merge(&core.entries, false, SplitSettings::default(), None).is_none());
}
#[test]
fn issue_8042_displaced_match_requires_unique_whole() {
    let head = [wall("p", 20.0, 24.0, Some(4.0)), wall("q", 24.0, 30.0, Some(6.0))];
    let base = [wall("one", 0.0, 10.0, Some(10.0))];
    let core = diff_by_key(&base, &head, &KeyDiffOptions::default());
    let claims = detect_split_merge(&core.entries, true, SplitSettings::default(), None).unwrap();
    assert_eq!(claims.len(), 1);
    assert_eq!(claims[0].confidence, SplitConfidence::Displaced);
    let base = [wall("one", 0.0, 10.0, Some(10.0)), wall("two", 40.0, 50.0, Some(10.0))];
    let core = diff_by_key(&base, &head, &KeyDiffOptions::default());
    assert!(detect_split_merge(&core.entries, true, SplitSettings::default(), None).unwrap().is_empty());
}
#[test]
fn issue_8042_three_equal_claims_all_abstain() {
    let base = [wall("a", 0.0, 10.0, Some(10.0)), wall("b", 0.0, 10.0, Some(10.0)), wall("c", 0.0, 10.0, Some(10.0))];
    let head = [wall("p", 0.0, 4.0, Some(4.0)), wall("q", 4.0, 10.0, Some(6.0))];
    let core = diff_by_key(&base, &head, &KeyDiffOptions::default());
    assert!(detect_split_merge(&core.entries, true, SplitSettings::default(), None).unwrap().is_empty());
}

fn box_part(key: &str, min: [f64; 3], max: [f64; 3], volume: f64) -> EntityFingerprint {
    let mut part = wall(key, min[0], max[0], Some(volume));
    part.aabb = Some(EntityAabb { min, max });
    part
}

// Compare both directions. Only a contradiction between volumes and available
// space rules out a matching total. Boxes alone cannot prove that solids tile.
fn check_partition(whole: EntityFingerprint, pieces: &[EntityFingerprint], expected: Option<SplitConfidence>) {
    let whole = [whole];
    for (base, head) in [(whole.as_slice(), pieces), (pieces, whole.as_slice())] {
        let core = diff_by_key(base, head, &KeyDiffOptions::default());
        let claims = detect_split_merge(&core.entries, true, SplitSettings::default(), None).unwrap();
        assert_eq!(claims.iter().map(|c| c.confidence).collect::<Vec<_>>(), expected.as_slice(),
            "pieces {:?}, base size {}", pieces.iter().map(|p| &p.key).collect::<Vec<_>>(), base.len());
    }
}

#[test]
fn issue_16154_refuses_volumes_that_cannot_fit_together() {
    for dx in [0.0, 20.0] {
        let piece = |key, a, b, v| wall(key, dx + a, dx + b, Some(v));
        // Two copies of the same half, and the same pair after an exclusion.
        let whole = || wall("whole", 0.0, 10.0, Some(10.0));
        check_partition(whole(), &[piece("a", 0.0, 5.0, 5.0), piece("b", 0.0, 5.0, 5.0)], None);
        check_partition(whole(), &[piece("a", 0.0, 5.0, 5.0), piece("b", 0.0, 5.0, 5.0),
            piece("extra", 5.0, 10.0, 2.0)], None);
        // Spare capacity in c masks the impossible pair, even in a moved cluster.
        check_partition(whole(), &[piece("a", 0.0, 4.0, 3.0), piece("b", 0.0, 4.0, 3.0),
            piece("c", 4.0, 10.0, 4.0)], None);
        // Every pair fits but their union holds only 10 m³.
        check_partition(wall("whole", 0.0, 10.0, Some(12.0)), &[piece("a", 0.0, 10.0, 4.0),
            piece("b", 0.0, 10.0, 4.0), piece("c", 0.0, 10.0, 4.0)], None);
    }
    check_partition(box_part("plate", [0.; 3], [10., 10., 0.], 10.), &[
        box_part("a", [0.; 3], [10., 10., 0.], 5.), box_part("b", [0.; 3], [10., 10., 0.], 5.)], None);
}

#[test]
fn issue_16154_retains_real_layers_openings_and_joints() {
    let verified = Some(SplitConfidence::Verified);
    check_partition(box_part("turned", [-0.010, 0., 0.], [9.994, 0.649, 3.], 9.), &[
        box_part("a", [-0.005, 0., 0.], [9.994, 0.499, 3.], 4.5),
        box_part("b", [-0.010, 0.150, 0.], [9.989, 0.649, 3.], 4.5)], verified);
    check_partition(box_part("curved", [0.; 3], [5.15, 5.15, 3.], 7.068), &[
        box_part("inner", [0.; 3], [5., 5., 3.], 3.481),
        box_part("outer", [0.; 3], [5.15, 5.15, 3.], 3.587)], verified);
    check_partition(box_part("door", [0.; 3], [10., 0.2, 3.], 5.4), &[
        box_part("a", [0.; 3], [4.5, 0.2, 3.], 2.7), box_part("b", [5.5, 0., 0.], [10., 0.2, 3.], 2.7)], verified);
    for dx in [0.0, 20.0] {
        let confidence = if dx == 0.0 { verified } else { Some(SplitConfidence::Displaced) };
        check_partition(wall("joint", 0., 4.06, Some(4.)), &[wall("a", dx, dx + 2., Some(2.)),
            wall("b", dx + 2.06, dx + 4.06, Some(2.))], confidence);
    }
    // These overlap or leave a void in projection, but the boxes don't
    // prove solid overlap. The viewer reports only that the volumes match.
    check_partition(wall("wall", 0., 10., Some(10.)), &[wall("a", 0., 6.5, Some(5.)), wall("b", 3.5, 10., Some(5.))], verified);
    check_partition(box_part("corner", [0.; 3], [10., 10., 1.], 50.), &[
        box_part("a", [0.; 3], [5., 5., 1.], 25.), box_part("b", [5., 5., 0.], [10., 10., 1.], 25.)], verified);
}

#[test]
fn issue_16154_counts_triple_overlap_once_at_the_tolerance_boundary() {
    // Two 2×2×2 cubes share 1 m³. The third box lies entirely inside their
    // union, crossing the intersection. Each pair fits, the union is 15 m³.
    for (third, expected) in [(2.65, Some(SplitConfidence::Verified)), (2.66, None)] {
        check_partition(box_part("whole", [0.; 3], [3.; 3], 12.8 + third), &[
            box_part("a", [0.; 3], [2.; 3], 6.4),
            box_part("b", [1.; 3], [3.; 3], 6.4),
            box_part("c", [0., 1., 1.], [3., 2., 2.], third)], expected);
    }
}

#[test]
fn issue_16154_skips_over_budget_groups_instead_of_truncating() {
    for dx in [0., 20.] {
        let pieces: Vec<_> = (0..257).map(|i| {
            let x = f64::from(i) + dx;
            wall(&format!("piece-{i}"), x, x + 1., Some(1.))
        }).collect();
        check_partition(wall("whole", 0., 257., Some(257.)), &pieces, None);
    }
}

#[test]
fn issue_16154_rejects_a_piece_larger_than_its_own_box() {
    // The second box has room to spare, so both the pair and the group fit.
    for dx in [0., 20.] {
        for (width, volume) in [(1., 9.), (0., 5.)] {
            check_partition(wall("whole", 0., 10., Some(10.)), &[
                wall("a", dx, dx + width, Some(volume)),
                wall("b", dx + width, dx + 10., Some(10. - volume))], None);
        }
        let confidence = if dx == 0. { SplitConfidence::Verified } else { SplitConfidence::Displaced };
        check_partition(wall("whole", 0., 10., Some(10.)), &[
            wall("a", dx, dx + 1., Some(1.03)), wall("b", dx + 1., dx + 10., Some(8.97))], Some(confidence));
    }
}
