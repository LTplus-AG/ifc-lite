// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::{Point3, Vector3};

const HOST: [[f64; 3]; 2] = [[-3.0, -3.0, -0.4], [3.0, 3.0, 0.0]];
/// The pair of #14976: two boxes level at top and bottom that overlap.
const FIRST: [[f64; 3]; 2] = [[-0.25, -0.25, -0.3], [0.05, 0.25, -0.088]];
const SECOND: [[f64; 3]; 2] = [[-0.05, -0.2, -0.3], [0.25, 0.2, -0.088]];

fn union_of(boxes: &[[[f64; 3]; 2]]) -> Mesh {
    let boxes: Vec<Mesh> =
        boxes.iter().map(|&[lo, hi]| GeometryRouter::make_box_mesh(Point3::from(lo), Point3::from(hi))).collect();
    let refs: Vec<&Mesh> = boxes.iter().collect();
    ClippingProcessor::consolidate_coplanar(crate::kernel::mesh_bridge::union_many(&refs))
}

fn cut_out(host: &Mesh, union: &Mesh) -> Mesh {
    mesh_to_keep(ClippingProcessor::new().subtract_mesh(host, union), host).expect("a cut")
}

/// A slab with its faces split as `refine_dense_host` leaves them, 192 triangles.
fn dense_slab() -> Mesh {
    union_of(&[HOST]).subdivided(2)
}

#[test]
fn a_whole_cavity_is_kept_though_the_split_faces_are_merged_14976() {
    let (mut host, union) = (dense_slab(), union_of(&[FIRST, SECOND]));
    let cut = cut_out(&host, &union);
    assert!(!cut_retains_triangles(host.triangle_count(), &cut), "{} triangles", cut.triangle_count());
    assert!(hollows_out(&host, &union, &cut));
    assert!(!accept_cut(&mut host, cut, f64::INFINITY), "the count alone refuses it");
}

#[test]
fn a_cut_that_lacks_part_of_the_cavity_is_refused_14976() {
    let (host, union) = (dense_slab(), union_of(&[FIRST, SECOND]));
    let short = [[-0.05, -0.2, -0.299], [0.25, 0.2, -0.089]];
    for (what, cavity) in [
        ("the first box is missing", union_of(&[SECOND])),
        ("the second box is missing", union_of(&[FIRST])),
        ("the second box ends 1 mm short", union_of(&[FIRST, short])),
    ] {
        let cut = cut_out(&host, &cavity);
        assert!(hollows_out(&host, &cavity, &cut), "{what}: a sound cut of its own cavity");
        assert!(!hollows_out(&host, &union, &cut), "{what}");
    }
    let mut torn = cut_out(&host, &union);
    torn.indices.truncate(torn.indices.len() - 3);
    assert!(!hollows_out(&host, &union, &torn), "a face is missing");
    assert!(!hollows_out(&host, &union, &host), "nothing was cut");
    assert!(!hollows_out(&host, &union, &union_of(&[HOST])), "nothing was cut and the faces are merged");
}

/// 60 boxes in a row, 0.2 by 0.5 by 0.212 m each, the middle one `longer` at
/// both ends. With 0.0 they join into one long box of 12 triangles.
fn row(longer: f64) -> Mesh {
    let boxes: Vec<_> = (0..60)
        .map(|k| {
            let (x, more) = (f64::from(k - 30) * 0.2, if k == 30 { longer } else { 0.0 });
            [[x, -0.25, -0.3 - more], [x + 0.2, 0.25, -0.088 + more]]
        })
        .collect();
    union_of(&boxes)
}

/// 1 mm at the ends of one box is less than what rounding may add up to over
/// the 17 m² of a long cavity. The corners still show it.
#[test]
fn a_box_1_mm_off_in_a_long_row_is_refused_14976() {
    let host = union_of(&[[[-7.0, -3.0, -0.4], [7.0, 3.0, 0.0]]]).subdivided(2);
    let even = row(0.0);
    assert!(hollows_out(&host, &even, &cut_out(&host, &even)));
    for (what, drawn, cavity) in [
        ("one box ends short", row(0.0), row(-0.001)),
        ("one box should end further out", row(0.001), row(0.0)),
    ] {
        let cut = cut_out(&host, &cavity);
        assert!(hollows_out(&host, &cavity, &cut), "{what}: a sound cut of its own cavity");
        assert!(!hollows_out(&host, &drawn, &cut), "{what}");
    }
}

/// A refused cut leaves the host as it was, so the boxes are then cut one after
/// another, as they were before there was a check.
#[test]
fn a_refused_cut_changes_nothing_14976() {
    let (mut host, clipper) = (dense_slab(), ClippingProcessor::new());
    let before = host.clone();
    // Two pockets, open at the top.
    let cands: Vec<UnionCand> = [FIRST, SECOND]
        .iter()
        .enumerate()
        .map(|(idx, &[lo, [x, y, _]])| {
            let mesh = union_of(&[[lo, [x, y, 0.0]]]);
            UnionCand { idx, mesh, dir: Vector3::z(), lo, hi: [x, y, 0.0] }
        })
        .collect();
    assert!(!subtract(&mut host, &cands, &[0, 1], &clipper));
    assert_eq!((&host.positions, &host.normals, &host.indices), (&before.positions, &before.normals, &before.indices));
    assert_eq!(clipper.failure_count(), 0);
}

#[test]
fn a_union_that_reaches_a_face_of_the_host_is_left_to_the_count_14976() {
    let host = dense_slab();
    // Through the top, level with it, and under it by less than the band.
    for top in [0.1, 0.0, -0.0005] {
        let union = union_of(&[[FIRST[0], [0.05, 0.25, top]]]);
        assert!(!hollows_out(&host, &union, &cut_out(&host, &union)), "top at {top}");
    }
}
