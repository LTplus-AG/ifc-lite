// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::csg::GroupCut;
use crate::kernel::arrangement::box_mesh;
use crate::kernel::mesh_bridge::{subtract_with_change, tris_to_mesh};

type P = [f64; 3];

/// A slab of 4 x 2 x 0.4 m. Two thin triangles in its top meet at a corner that lies
/// `off` beside the line between the other two, half a step from the grid. `under`
/// turns the slab over; `at` moves it.
fn slab(off: f64, under: bool, at: P) -> Mesh {
    let g = SNAP_GRID;
    let [a, b, c, e] = [[0.0, 0.0], [1.0, g], [0.5, g / 2.0 + off], [2.0, 2.25 * g]].map(|[x, y]| [x, y, 0.0]);
    let rim = [[-1.0, -1.0], [3.0, -1.0], [3.0, 1.0], [-1.0, 1.0]].map(|[x, y]| [x, y, 0.0]);
    let low = rim.map(|[x, y, _]| [x, y, -0.4]);
    let [p, q, r, s] = rim;
    let mut tris = vec![
        [a, c, e], [a, b, c], [b, e, c], [p, q, b], [p, b, a], [q, e, b], [q, r, e], [e, r, s],
        [e, s, a], [s, p, a], [low[0], low[3], low[2]], [low[0], low[2], low[1]],
    ];
    for i in 0..4 {
        let j = (i + 1) % 4;
        tris.push([low[i], low[j], rim[j]]);
        tris.push([low[i], rim[j], rim[i]]);
    }
    for tri in &mut tris {
        if under {
            tri.swap(1, 2);
        }
        *tri = tri.map(|[x, y, z]| [x + at[0], y + at[1], if under { -z } else { z } + at[2]]);
    }
    tris_to_mesh(&tris)
}

/// A recess of 0.15 m from the face with the thin triangles, over `x` and `y`.
fn recess([x0, x1]: [f64; 2], [y0, y1]: [f64; 2], under: bool, at: P) -> Mesh {
    let [z0, z1] = if under { [-0.1, 0.15] } else { [-0.15, 0.1] };
    tris_to_mesh(&box_mesh([x0 + at[0], y0 + at[1], z0 + at[2]], [x1 + at[0], y1 + at[1], z1 + at[2]]))
}

fn open_edges(mesh: &Mesh) -> usize {
    let edges = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    let open = edges.edges().filter(|&(a, b)| edges.net(a, b) != 0).count();
    open
}

/// The same cut without a second attempt.
fn first_cut(clipper: &ClippingProcessor, host: &Mesh, cutter: &Mesh) -> Mesh {
    let (raw, changed, _) = subtract_with_change(host, cutter, true);
    assert!(changed);
    let batch = Pairing { host, cutters: &[cutter], live: 1 };
    let Ok((cut, _)) = clipper.first_accepted(clipper.consolidate_cut(raw, true, batch, false)) else {
        panic!("the first cut passes the checks");
    };
    cut
}

/// Every distance from 1 µm down to nothing an f32 can hold, cut along the line and
/// across it, from above and from below. The second cut never leaves more open than
/// the first, and closes every cut of folded triangles at the origin.
#[test]
fn a_cut_through_folded_triangles_is_never_worse_and_mostly_closed_14980() {
    let g = SNAP_GRID;
    let cuts = [
        ("along the line, beyond", [0.3, 1.5], [0.0, 0.3]),
        ("along the line, before", [0.3, 1.5], [-0.3, 0.0]),
        ("one step off, beyond", [0.3, 1.5], [g, 0.3]),
        ("one step off, before", [0.3, 1.5], [-0.3, g]),
        ("across", [0.3, 1.5], [-0.3, 0.3]),
        ("across the corner", [0.4, 0.6], [-0.3, 0.3]),
        ("from the corner on", [0.5, 1.5], [-0.3, 0.3]),
    ];
    let clipper = ClippingProcessor::for_openings(true);
    let mut closed_by_the_second = 0;
    for at in [[0.0; 3], [3.7, -5.2, 1.3]] {
        for (name, x, y) in cuts {
            for (under, d) in [false, true].into_iter().flat_map(|u| (20..=45).map(move |d| (u, d))) {
                let host = slab(2f64.powi(-d), under, at);
                let cutter = recess(x, y, under, at);
                let what = format!("{name}, 2^-{d}, under {under}, at {at:?}");
                let before = open_edges(&first_cut(&clipper, &host, &cutter));
                let GroupCut::Cut(cut) = clipper.subtract_mesh(&host, &cutter) else {
                    panic!("{what}: not cut");
                };
                let after = open_edges(&cut);
                assert!(after <= before, "{what}: {after} open edges, {before} with one cut");
                if at == [0.0; 3] && folds_on_grid(&host) {
                    assert_eq!(after, 0, "{what}");
                }
                closed_by_the_second += usize::from(before > 0 && after == 0);
                let left = 3.2 - (x[1] - x[0]) * (y[1] - y[0]) * 0.15;
                let volume = signed_volume_about(&cut, &volume_reference(&host));
                assert!((volume - left).abs() < 20.8 * g, "{what}: {volume} m3 for {left}");
            }
        }
    }
    assert!(closed_by_the_second > 0, "no cut needed the second attempt");
}

/// A closed first cut stands, whatever folded.
#[test]
fn a_closed_first_cut_is_not_made_again_14980() {
    let clipper = ClippingProcessor::for_openings(true);
    let host = slab(2f64.powi(-26), false, [0.0; 3]);
    let cutter = recess([0.3, 1.5], [-0.3, 0.3], false, [0.0; 3]);
    assert!(folds_on_grid(&host));
    let first = first_cut(&clipper, &host, &cutter);
    assert!(is_closed(&first));
    let batch = Pairing { host: &host, cutters: &[&cutter], live: 1 };
    assert!(clipper.recut_folded(&first, batch).is_none());
    // With one corner of one face a step off it is, and the second cut closes it.
    let mut open = first;
    open.positions[0] += SNAP_GRID as f32;
    assert!(!is_closed(&open));
    let (second, _) = clipper.recut_folded(&open, batch).expect("a second cut");
    assert!(is_closed(&second));
}

/// Closed is not enough: a piece too much or too little is refused.
#[test]
fn a_closed_cut_of_the_wrong_volume_is_refused_14980() {
    let solid = |parts: &[[P; 2]]| {
        tris_to_mesh(&parts.iter().flat_map(|&[lo, hi]| box_mesh(lo, hi)).collect::<Vec<_>>())
    };
    let host = solid(&[[[0.0; 3], [4.0, 1.0, 1.0]]]);
    let cutter = solid(&[[[1.0, -1.0, -1.0], [2.0, 2.0, 2.0]]]);
    let left = solid(&[[[0.0; 3], [1.0; 3]], [[2.0, 0.0, 0.0], [4.0, 1.0, 1.0]]]);
    let one_piece = solid(&[[[2.0, 0.0, 0.0], [4.0, 1.0, 1.0]]]);
    let small = solid(&[[[1.0, 0.0, 0.0], [1.5, 1.0, 1.0]]]);
    let larger = solid(&[[[0.0; 3], [5.0, 1.0, 1.0]]]);
    for mesh in [&left, &one_piece, &host, &larger] {
        assert!(is_closed(mesh));
    }
    assert!(fits(&left, &left, &host, &[&cutter]));
    assert!(!fits(&one_piece, &left, &host, &[&cutter]), "a missing piece");
    assert!(!fits(&host, &left, &host, &[&cutter]), "nothing removed");
    // The bounds hold on their own, also where the first cut is just as wrong.
    let mut inside_out = left.clone();
    inside_out.indices.chunks_exact_mut(3).for_each(|t| t.swap(0, 1));
    assert!(!fits(&inside_out, &inside_out, &small, &[&host]), "inside out");
    assert!(!fits(&larger, &larger, &host, &[&cutter]), "more than before");
    assert!(!fits(&one_piece, &one_piece, &host, &[&small]), "less than without the cutter");
}

/// The kernel leaves out a broken triangle of a cutter. The second cut needs the
/// cutter's volume, which would panic on it, so the first cut stands.
#[test]
fn a_cutter_with_a_broken_triangle_is_cut_once_14980() {
    let clipper = ClippingProcessor::for_openings(true);
    let host = slab(2f64.powi(-26), false, [0.0; 3]);
    let sound = recess([0.3, 1.5], [-0.3, 0.0], false, [0.0; 3]);
    let first = first_cut(&clipper, &host, &sound);
    assert!(!is_closed(&first));
    let again = |first: &Mesh, cutter: &Mesh| {
        clipper.recut_folded(first, Pairing { host: &host, cutters: &[cutter], live: 1 })
    };
    assert!(again(&first, &sound).is_some());
    assert!(again(&Mesh::new(), &sound).is_none(), "nothing to improve on");
    let mut no_vertex = sound.clone();
    no_vertex.indices.extend([0, 1, u32::MAX]);
    let mut incomplete = sound.clone();
    incomplete.indices.extend([0, 1]);
    let mut not_a_number = sound.clone();
    let next = not_a_number.vertex_count() as u32;
    not_a_number.positions.extend([f32::NAN; 3]);
    not_a_number.normals.extend([0.0, 0.0, 1.0]);
    not_a_number.indices.extend([0, 1, next]);
    for (what, cutter) in [("no vertex", no_vertex), ("incomplete", incomplete), ("not a number", not_a_number)] {
        assert!(again(&first, &cutter).is_none(), "{what}");
        let GroupCut::Cut(cut) = clipper.subtract_mesh(&host, &cutter) else { panic!("{what}: not cut") };
        assert_eq!(cut.positions, first.positions, "{what}");
        let GroupCut::Cut(cut) = clipper.subtract_mesh_many(&host, &[&cutter]) else { panic!("{what}: not cut") };
        assert_eq!(cut.positions, first.positions, "{what}, as a group");
    }
}

/// Turned over or flattened is a fold. Corners that fall together are a weld.
#[test]
fn a_fold_is_told_from_a_weld_14980() {
    let g = SNAP_GRID;
    let folds = |tri: [[f64; 2]; 3]| folds_on_grid(&tris_to_mesh(&[tri.map(|[x, y]| [x, y, 0.0])]));
    assert!(folds([[0.0, 0.0], [0.5, 0.6 * g], [2.0, 2.45 * g]]), "turned over");
    assert!(folds([[0.0, 0.0], [1.0, 0.4 * g], [0.5, 0.45 * g]]), "flattened");
    assert!(!folds([[0.0, 0.0], [1.0, 0.0], [0.0, 1.0]]), "a healthy triangle");
    assert!(!folds([[0.0, 0.0], [0.2 * g, 0.0], [0.0, 1.0]]), "a weld");
    assert!(!folds([[0.0, 0.0], [1.0, 0.0], [2.0, 0.0]]), "flat before");
}
