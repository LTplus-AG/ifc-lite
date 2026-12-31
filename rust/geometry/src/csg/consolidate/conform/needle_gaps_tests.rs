// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14623: a dropped needle whose neighbours keep all three edges left a gap.

use super::*;
use crate::csg::consolidate::{
    conform::{count_open_boundary_edges_at, dropped_needles, emit_plans},
    plan::append_baseline_plan,
    plane_merge::PlaneTri,
    plans::ConsolidationUse,
    tri_is_needle,
};
use crate::csg::ClippingProcessor;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
use crate::mesh_check::{is_watertight, signed_volume, strictly_paired_at, Degenerate, EdgeLedger, VertexKey};
use nalgebra::Point2;

/// The flange corner of beam #796414 in `S_Office`, in millimetres: `A`-`B` is the
/// short piece of the cut's rim, `C` the far corner, `D` closes the solid.
const A: [f64; 3] = [125.0, -125.0, 4577.585];
const B: [f64; 3] = [125.0, -124.573, 4577.722];
const C: [f64; 3] = [125.0, -99.7, 125.001];
const D: [f64; 3] = [-125.0, -110.0, 2000.0];
/// Between `A` and `B`, 0.21 mm from one and 0.24 mm from the other.
const E: [f64; 3] = [125.0, -124.8, 4577.649];

fn needle(v: [[f64; 3]; 3]) -> Needle {
    (v.map(Point3::from), Vector3::x())
}

fn mesh(tris: &[[[f64; 3]; 3]]) -> Mesh {
    let mut mesh = Mesh::new();
    for t in tris {
        supported_cells::append(&mut mesh, &t.map(Point3::from), &Vector3::x());
    }
    mesh
}

fn open_edges(mesh: &Mesh) -> usize {
    count_open_boundary_edges_at(mesh, 1.0e4)
}

#[test]
fn a_needle_whose_three_edges_are_open_closes_the_gap() {
    let gap = needle([A, C, B]);
    assert!(tri_is_needle(&gap.0));
    let mut output = mesh(&[[A, B, D], [B, C, D], [C, A, D]]);
    assert_eq!(open_edges(&output), 3);

    close_needle_gaps(&mut output, &[gap], 1.0);

    assert_eq!((output.triangle_count(), open_edges(&output)), (4, 0));
}

/// Open edges with the corners as they are stored, and on the 0.1 mm grid.
fn open_both_ways(mesh: &Mesh) -> [usize; 2] {
    let exact = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    [exact.unbalanced().count(), open_edges(mesh)]
}

/// Neighbours whose corners are a rounding step off share no edge with the needle.
/// It would close nothing and bring open edges of its own.
#[test]
fn a_needle_never_adds_an_open_edge() {
    let near = |p: [f64; 3]| [p[0], p[1], f64::from((p[2] as f32).next_up())];
    // Another part 2 mm beside a 6 mm by 80 m needle, 8 km from the origin.
    let [a, b, c] = [[8000.0, 0.0, 0.0], [8000.0, 0.006, 0.0], [8000.0, 0.0, 80.0]];
    let (beside, d) = (|p: [f64; 3]| [8000.002, p[1], p[2]], [7990.0, 3.0, 40.0]);
    for (gap, tris) in [
        ([A, C, B], vec![[A, B, D], [near(B), near(C), D], [near(C), near(A), D]]),
        ([a, c, b], vec![[beside(a), beside(b), d], [beside(b), beside(c), d], [beside(c), beside(a), d]]),
    ] {
        let mut output = mesh(&tris);
        let before = open_both_ways(&output);
        close_needle_gaps(&mut output, &[needle(gap)], 1.0);
        let after = open_both_ways(&output);
        assert!(after[0] <= before[0] && after[1] <= before[1], "{before:?} open edges became {after:?}");
    }
}

/// `far` to four points on a rim, `widths` apart: three needles side by side, and the
/// faces that close the solid.
fn three_in_a_row(far: f64, widths: [f64; 3]) -> (Vec<Needle>, Vec<[[f64; 3]; 3]>) {
    let [q, r, s] = [widths[0], widths[0] + widths[1], widths[0] + widths[1] + widths[2]].map(|y| [0.0, y, 0.0]);
    let (p, far, d) = ([0.0; 3], [0.0, 0.0, far], [-0.5 * far, 0.0, 0.5 * far]);
    (
        vec![needle([p, far, q]), needle([q, far, r]), needle([r, far, s])],
        vec![[p, q, d], [q, r, d], [r, s, d], [s, far, d], [far, p, d]],
    )
}

/// The last cleanup of an element drops a triangle 100,000 times as long as its
/// short edge, unless the mesh is closed. Of three needles side by side it would
/// leave the middle one, with more open edges than without any of them. The mesh can
/// be closed here and get an open part before that cleanup.
#[test]
fn a_chain_the_last_cleanup_would_break_stays_out() {
    let (gaps, sides) = three_in_a_row(40.0, [0.3e-3, 0.6e-3, 0.3e-3]);
    let loose = mesh(&[[[5.0, 0.0, 0.0], [6.0, 0.0, 0.0], [5.0, 1.0, 0.0]]]);
    let cleaned = |gaps: &[Needle], loose_first: bool| {
        let mut output = mesh(&sides);
        if loose_first {
            output.merge(&loose);
        }
        close_needle_gaps(&mut output, gaps, 1.0);
        if !loose_first {
            output.merge(&loose);
        }
        output.drop_degenerate_triangles_unless_closed();
        (output.triangle_count(), open_both_ways(&output)[0])
    };
    for loose_first in [true, false] {
        assert_eq!(cleaned(&[], loose_first), (6, 8));
        assert_eq!(cleaned(&gaps, loose_first), (6, 8), "the open part comes first: {loose_first}");
    }
    // Without the narrow ones at its sides the middle one fits.
    let (gaps, sides) = three_in_a_row(40.0, [0.9e-3; 3]);
    let mut output = mesh(&sides);
    close_needle_gaps(&mut output, &gaps, 1.0);
    output.merge(&loose);
    output.drop_degenerate_triangles_unless_closed();
    assert_eq!((output.triangle_count(), open_both_ways(&output)[0]), (9, 3), "only the open part is open");
}

/// The source cleanup drops what is lower than its 15.3 um grid. Of three needles
/// side by side it would leave the middle one, with one open edge more than without
/// any. It runs in metres, after a file in millimetres is scaled.
#[test]
fn a_chain_the_source_cleanup_would_thin_out_stays_out() {
    for unit in [1.0, 1000.0] {
        let cleaned = |widths: [f64; 3], put_back: bool| {
            let (gaps, sides) = three_in_a_row(0.5 * unit, widths.map(|w| w * 1.0e-6 * unit));
            let mut output = mesh(&sides);
            if put_back {
                close_needle_gaps(&mut output, &gaps, 1.0 / unit);
            }
            let triangles = output.triangle_count();
            crate::router::processing::scale_positions(&mut output, 1.0 / unit);
            output.clean_degenerate_watertight();
            (triangles, open_both_ways(&output)[0])
        };
        let without = cleaned([10.0, 40.0, 10.0], false);
        assert_eq!(cleaned([10.0, 40.0, 10.0], true), without, "1 m = {unit} units");
        assert_eq!(cleaned([40.0; 3], true), (8, 0), "1 m = {unit} units");
    }
}

/// How many edges are open once `tris`, in millimetres, got their needles and a loose
/// part, were scaled to metres, placed `metres_away` along each axis, and cleaned.
fn open_edges_in_the_end(
    tris: &[[[f64; 3]; 3]],
    gaps: &[Needle],
    metres_away: f32,
    clean: fn(&mut Mesh),
) -> usize {
    let mut output = mesh(tris);
    close_needle_gaps(&mut output, gaps, 0.001);
    output.merge(&mesh(&[[[5000.0, 0.0, 0.0], [6000.0, 0.0, 0.0], [5000.0, 1000.0, 0.0]]]));
    crate::router::processing::scale_positions(&mut output, 0.001);
    output.positions.iter_mut().for_each(|c| *c += metres_away);
    clean(&mut output);
    open_both_ways(&output)[0]
}

/// Scaling to metres rounds every corner, and so does placing the element. A needle
/// that fits before can then be the third triangle on an edge, or one of a chain the
/// cleanups break. None may leave more open edges than the mesh has without it.
#[test]
fn a_needle_the_rounding_to_metres_would_spoil_stays_out() {
    // Two gaps 0.03 mm apart, 512 m from the origin, are one in metres.
    let y = 512_000.0;
    let at = |step: f64| [[0.0, y + step, 0.0], [0.0, y + 0.34375 + step, 0.0], [0.0, y + step, 4500.0]];
    let ([a, b, c], [a1, b1, c1]) = (at(0.03125), at(0.0625));
    let (d, e) = ([-1000.0, y, 2250.0], [1000.0, y, 2250.0]);
    let twins = vec![[a, b, d], [b, c, d], [c, a, d], [b1, a1, e], [c1, b1, e], [a1, c1, e]];

    // The outer two of three are just within 100,000 times their short edge.
    let shifted = |(gaps, tris): (Vec<Needle>, Vec<[[f64; 3]; 3]>), by: f64| {
        let moved = |p: [f64; 3]| [p[0], p[1] + by, p[2]];
        let gaps: Vec<_> = gaps.iter().map(|(v, _)| needle(v.map(|p| moved([p.x, p.y, p.z])))).collect();
        (gaps, tris.iter().map(|t| t.map(moved)).collect::<Vec<_>>())
    };
    let (long_gaps, long) = shifted(three_in_a_row(40_500.0, [0.40625, 0.625, 0.40625]), 100_000.0);

    // The outer two are 31 um high in millimetres, and too low for the grid in metres.
    let rim = |x: f64, up: f64| [x, y + up, 0.0];
    let [p, q, r, s] = [rim(0.0, 0.03125), rim(0.01, 0.0625), rim(0.04, 0.15625), rim(0.05, 0.1875)];
    let (f, g) = ([0.0, y + 0.03125, 1500.0], [-750.0, y + 0.03125, 750.0]);
    let low = vec![[p, q, g], [q, r, g], [r, s, g], [s, f, g], [f, p, g]];
    let low_gaps = [needle([p, f, q]), needle([q, f, r]), needle([r, f, s])];

    // The outer two are 93,000 times their short edge, and 131,000 times 300 m away.
    let (placed_gaps, placed) = three_in_a_row(4_000.0, [0.043, 0.1, 0.043]);

    let last: fn(&mut Mesh) = Mesh::drop_degenerate_triangles_unless_closed;
    let source: fn(&mut Mesh) = Mesh::clean_degenerate_watertight;
    let mut worse = Vec::new();
    for (case, tris, gaps, metres_away, clean) in [
        ("twins", &twins, &[needle([a, c, b])][..], 0.0, last),
        ("long", &long, &long_gaps[..], 0.0, last),
        ("low", &low, &low_gaps[..], 0.0, source),
        ("placed", &placed, &placed_gaps[..], 300.0, last),
    ] {
        let without = open_edges_in_the_end(tris, &[], metres_away, clean);
        let with = open_edges_in_the_end(tris, gaps, metres_away, clean);
        if with > without {
            worse.push((case, without, with));
        }
    }
    assert!(worse.is_empty(), "open edges without and with the needles: {worse:?}");
}

/// Three needles side by side between the rim points `y` and `far`, and their faces.
fn row_to(y: [f64; 4], far: f64) -> (Vec<Needle>, Vec<[[f64; 3]; 3]>) {
    let ([p, q, r, s], far, d) = (y.map(|y| [0.0, y, 0.0]), [0.0, 0.0, far], [-0.25, 0.0, 0.0]);
    (
        vec![needle([p, far, q]), needle([q, far, r]), needle([r, far, s])],
        vec![[p, q, d], [q, r, d], [r, s, d], [s, far, d], [far, p, d]],
    )
}

/// Open edges on both grids of `signed_boundary_worse`, and exactly.
fn open_three_ways(mesh: &Mesh) -> [usize; 3] {
    let [exact, _] = open_both_ways(mesh);
    [count_open_boundary_edges_at(mesh, 1.0e3), count_open_boundary_edges_at(mesh, 1.0e4), exact]
}

/// What the steps after a consolidation do to a needle: placement, a mapped item's
/// own scale per axis, a second item with the same face, and the coarse grids. In
/// metres. None may leave more open edges than the mesh has without its needles.
#[test]
fn a_needle_the_steps_after_it_would_spoil_stays_out() {
    let loose = [[5.0, 0.0, 0.0], [6.0, 0.0, 0.0], [5.0, 1.0, 0.0]];
    let (u, e) = (0.5f64.powi(15), 0.5f64.powi(21));
    let placed = row_to([0.5 + e, 2.5 - e, 5.5 + e, 7.5 - e].map(|y| y * u), 99_999.75 * u);
    let w = 1.0 / 8192.0;
    let mapped = row_to([0.0, w, 3.0 * w, 4.0 * w], 4.0);
    let (a, b, c, d) = ([0.0; 3], [0.0, 0.0001, 0.0], [0.0, 0.0, 4.0], [-0.25, 0.0, 0.0]);
    let shared = (vec![needle([a, c, b])], vec![[a, b, d], [b, c, d], [c, a, d]]);
    let gap = |x: f64, y: f64| [[x, 0.0, 0.0], [x, y, 0.0], [x, 0.0, 40.0]];
    let ([a1, b1, c1], [a2, b2, c2]) = (gap(0.0, 0.00082), gap(0.00002, 0.00078));
    let (d1, d2) = ([-1.0, 0.0, 0.0], [1.0, 0.0, 0.0]);
    let grids = (
        vec![needle([a1, c1, b1]), needle([a2, b2, c2])],
        vec![[a1, b1, d1], [b1, c1, d1], [c1, a1, d1], [b2, a2, d2], [c2, b2, d2], [a2, c2, d2]],
    );
    let mut worse = Vec::new();
    for (case, (gaps, tris), scale, away, later) in [
        ("placed", &placed, 1.0f32, 300.0f32, loose),
        ("mapped", &mapped, 4.0, 0.0, loose),
        ("shared", &shared, 1.0, 0.0, [a, c, b]),
        ("grids", &grids, 1.0, 0.0, loose),
    ] {
        let [without, with] = [&[][..], &gaps[..]].map(|gaps| {
            let mut output = mesh(tris);
            close_needle_gaps(&mut output, gaps, 1.0);
            output.merge(&mesh(&[later]));
            for p in output.positions.chunks_exact_mut(3) {
                p[2] *= scale;
                p.iter_mut().for_each(|c| *c += away);
            }
            output.drop_degenerate_triangles_unless_closed();
            open_three_ways(&output)
        });
        println!("CASE {case}: open edges at 1 mm, 0.1 mm, exact: {without:?} -> {with:?}");
        if (0..3).any(|k| with[k] > without[k]) {
            worse.push((case, without, with));
        }
    }
    assert!(worse.is_empty(), "open edges without and with the needles: {worse:?}");

    // Reversed merge order (`later.merge(&output)`) must drop the extra restored
    // face too, without deduplicating two original copies of the same face.
    let (gaps, tris) = &shared;
    let mut restored_part = mesh(tris);
    close_needle_gaps(&mut restored_part, gaps, 1.0);
    let mut merged_rev = mesh(&[[a, c, b]]);
    merged_rev.merge(&restored_part);
    merged_rev.drop_degenerate_triangles_unless_closed();
    assert_eq!(open_three_ways(&merged_rev), [1, 0, 0], "reversed merge drops extra restored face");
    assert_eq!(merged_rev.triangle_count(), 4);
}

/// The last cleanup lays no second sheet on a lone thin strip, while a real gap
/// in a larger face whose dropped needles are put back closes cleanly.
#[test]
fn the_last_cleanup_lays_no_second_sheet_on_a_thin_strip() {
    let [a, b, c, d] = [[0.0; 3], [0.0, 0.002, 0.0], [0.0, 0.002, 21.5], [0.0, 0.0, 21.5]];
    let after = |tris: &[[[f64; 3]; 3]], dropped: &[Needle]| {
        let mut m = mesh(tris);
        close_needle_gaps(&mut m, dropped, 1.0);
        m.drop_degenerate_triangles_unless_closed();
        (m.triangle_count(), open_both_ways(&m)[0])
    };
    let far = [-0.3, 0.001, 10.0];
    let around = [[a, b, far], [b, c, far], [c, d, far], [d, a, far]];
    let gap = [needle([a, d, c]), needle([a, c, b])];
    let results = [
        after(&[[a, b, c]], &[needle([a, c, b])]),
        after(&[[a, b, c], [a, c, d]], &gap),
        after(&around, &gap),
    ];
    assert_eq!(results, [(1, 3), (2, 4), (6, 0)]);
}

/// Beside a triangle that the last cleanup may drop or keep, a needle would be the
/// third on its edge in one of the two cases.
#[test]
fn a_needle_beside_a_triangle_the_last_cleanup_may_drop_stays_out() {
    let at = |i: f64| [[i, 0.0, 0.0], [i, 0.001, 0.0], [i, 0.0, 40.0], [i - 1.0, 0.0, 20.0]];
    let (mut tris, mut gaps) = (Vec::new(), Vec::new());
    for i in [0.0, 10.0] {
        let [a, b, c, d] = at(i);
        tris.extend([[a, b, d], [b, c, d], [c, a, d]]);
        gaps.push(needle([a, c, b]));
    }
    let [a, _, c, _] = at(10.0);
    tris.push([a, c, [10.0002, 0.0, 0.0]]);
    let mut output = mesh(&tris);

    close_needle_gaps(&mut output, &gaps, 1.0);

    assert_eq!(output.triangle_count(), tris.len() + 1, "only the first solid gets its needle back");
    let exact = EdgeLedger::build(&output, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle);
    assert!(exact.edges().all(|(a, b)| {
        let (one_way, other_way) = exact.directed_uses(a, b);
        one_way + other_way <= 2
    }));
}

/// A needle's own reversed copy in the mesh is no neighbour that waits for it.
#[test]
fn a_needle_beside_its_reversed_copy_stays_out() {
    let mut output = mesh(&[[A, B, C]]);

    close_needle_gaps(&mut output, &[needle([A, C, B])], 1.0);

    assert_eq!(output.triangle_count(), 1);
}

/// `count` needles side by side from a rim to one far corner, and their neighbours.
fn fan(count: usize) -> (Vec<Needle>, Vec<[[f64; 3]; 3]>) {
    let rim = |i: usize| [i as f64, 0.0, 0.0];
    let (far, d) = ([0.0, 0.0, 32768.0], [0.0, -32768.0, 0.0]);
    let mut sides: Vec<_> = (0..count).map(|i| [rim(i), rim(i + 1), d]).collect();
    sides.extend([[far, rim(0), d], [rim(count), far, d]]);
    ((0..count).map(|i| needle([rim(i), far, rim(i + 1)])).collect(), sides)
}

/// With one side missing a chain comes off one needle per round. It stops at the
/// limit and leaves the mesh as it was; the same chain with both sides goes back.
#[test]
fn a_long_chain_goes_back_whole_or_not_at_all() {
    let (needles, sides) = fan(5000);
    let mut output = mesh(&sides);
    close_needle_gaps(&mut output, &needles, 1.0);
    assert_eq!((output.triangle_count(), open_both_ways(&output)[0]), (10_002, 0));

    let mut output = mesh(&sides[..sides.len() - 1]);
    let before = output.indices.clone();
    close_needle_gaps(&mut output, &needles, 1.0);
    assert_eq!(output.indices, before);
}

/// The original case: the neighbour has only one of the two rim vertices.
#[test]
fn a_needle_no_neighbour_waits_for_stays_out() {
    let mut output = mesh(&[[A, C, D], [C, A, D]]);
    let before = output.indices.clone();

    close_needle_gaps(&mut output, &[needle([A, C, B])], 1.0);

    assert_eq!(output.indices, before);
}

/// The #1007 flap sat alone on its plane, so it is no candidate at all: the plane
/// never becomes a region, and only regions report what they drop. Two needles on
/// one plane do report.
#[test]
fn issue_1007_a_needle_alone_on_its_plane_is_never_a_candidate() {
    let dropped = |tris: &[[[f64; 3]; 3]]| {
        let tris: Vec<PlaneTri> = tris
            .iter()
            .map(|t| {
                let v = t.map(Point3::from);
                PlaneTri { v, normal: (v[1] - v[0]).cross(&(v[2] - v[0])).normalize(), tag: None }
            })
            .collect();
        let mut plans = Vec::new();
        append_baseline_plan(&tris, false, &mut 0, 1.0, &mut plans, ConsolidationUse::ClosedOutput);
        let (output, complete) = emit_plans(&mut plans, false);
        assert!(complete);
        (output.triangle_count(), dropped_needles(&plans).len())
    };

    let [p, q, far] = FLAP;
    assert_eq!(dropped(&[[p, far, q]]), (0, 0), "dropped, and not reported");

    // A strip 0.449 x 4500 mm.
    let [a, b, c, d] = [[0.0, 0.0], [0.449, 0.0], [0.449, 4500.0], [0.0, 4500.0]].map(|[y, z]| [0.0, y, z]);
    assert_eq!(dropped(&[[a, b, c], [a, c, d]]), (0, 2), "a region reports its needles");
}

/// The #1007 flap: two rim vertices 5.7 um apart in x, and the far corner.
const FLAP: [[f64; 3]; 3] = [
    [4.672253608703613, -1.0, 12.385885238647461],
    [4.672259330749512, -1.0, 12.385882377624512],
    [1.047027587890625, -5.0, 14.07635498046875],
];

/// How many triangles the #1007 needle adds between the given faces, after a move
/// by `by`. The faces are over `p`, `q`, `far` and two corners `inner`, `outer`.
fn added_by_the_1007_needle(by: [f64; 3], faces: fn([[f64; 3]; 5]) -> [[[f64; 3]; 3]; 3]) -> usize {
    let moved = |c: [f64; 3]| [c[0] + by[0], c[1] + by[1], c[2] + by[2]];
    let [p, q, far] = FLAP.map(moved);
    let (inner, outer) = (moved([3.0, 2.0, 12.0]), moved([2.0, -6.0, 12.5]));
    let flap = needle([p, far, q]);
    assert!(tri_is_needle(&flap.0));
    let mut output = mesh(&faces([p, q, far, inner, outer]));
    close_needle_gaps(&mut output, &[flap], 1.0);
    output.triangle_count() - 3
}

/// Where the model has it, and moved to within 2.1 m of the origin, where f32 tells
/// its corners apart best.
const AS_MODELLED: [f64; 3] = [0.0; 3];
const NEAR_THE_ORIGIN: [f64; 3] = [-3.0, 3.0, -12.0];

/// Two faces that meet along a long edge of the #1007 needle need no third one
/// there, however far the model is from the origin.
#[test]
fn issue_1007_a_needle_on_an_edge_two_faces_share_stays_out() {
    for by in [AS_MODELLED, NEAR_THE_ORIGIN] {
        let added = added_by_the_1007_needle(by, |[p, _, far, inner, outer]| {
            [[far, p, inner], [p, far, outer], [inner, p, outer]]
        });
        assert_eq!(added, 0, "moved by {by:?}");
    }
}

/// With a face on each of its edges the same needle is no flap. It is 700,000 times
/// as long as its short edge, though, so the last cleanup of an element would take it
/// out again wherever the mesh is not closed.
#[test]
fn issue_1007_a_needle_the_last_cleanup_would_drop_stays_out() {
    for by in [AS_MODELLED, NEAR_THE_ORIGIN] {
        let added = added_by_the_1007_needle(by, |[p, q, far, inner, _]| {
            [[far, p, inner], [q, far, inner], [p, q, inner]]
        });
        assert_eq!(added, 0, "moved by {by:?}");
    }
}

/// The rim is open, but one long edge already has both its triangles.
#[test]
fn a_needle_never_becomes_the_third_triangle_on_an_edge() {
    let mut output = mesh(&[[A, B, D], [B, C, D], [C, A, D], [A, C, D]]);

    close_needle_gaps(&mut output, &[needle([A, C, B])], 1.0);

    assert_eq!(output.triangle_count(), 4);
}

/// Side by side, two needles close one gap, and neither closes it alone.
#[test]
fn neighbouring_needles_close_a_gap_together() {
    let pair = [needle([A, C, E]), needle([E, C, B])];
    let sides = [[A, E, D], [E, B, D], [B, C, D], [C, A, D]];
    let mut output = mesh(&sides);
    close_needle_gaps(&mut output, &pair, 1.0);
    assert_eq!((output.triangle_count(), open_edges(&output)), (6, 0));

    let mut output = mesh(&sides);
    close_needle_gaps(&mut output, &pair[..1], 1.0);
    assert_eq!(output.triangle_count(), 4);
}

/// Two consolidations of one input can report the same needle, and a needle that
/// does not fit can share an edge with the one that does.
#[test]
fn other_dropped_needles_do_not_keep_the_right_one_out() {
    let (fits, does_not) = (needle([A, C, B]), needle([A, C, E]));
    for dropped in [
        vec![fits, fits],
        vec![needle([C, B, A]), fits],
        vec![does_not, fits],
        vec![fits, does_not],
    ] {
        let mut output = mesh(&[[A, B, D], [B, C, D], [C, A, D]]);
        close_needle_gaps(&mut output, &dropped, 1.0);
        assert_eq!((output.triangle_count(), open_edges(&output)), (4, 0));
    }
}

/// Two faces of a sheet without thickness close each other: every edge is used
/// once each way, and none of them by the mesh, which has the corners but no edge
/// between two of them. They were never part of its surface, so they stay out.
#[test]
fn needles_that_only_close_each_other_stay_out() {
    let mut output = mesh(&[[A, D, E], [B, E, D], [C, D, E]]);

    close_needle_gaps(&mut output, &[needle([A, C, B]), needle([A, B, C])], 1.0);

    assert_eq!(output.triangle_count(), 3);
}

/// One plane tag per triangle, or none (`Mesh::plane_tags`).
#[test]
fn a_filled_gap_clears_the_plane_tags() {
    let mut output = tris_to_mesh(&[[A, B, D], [B, C, D], [C, A, D]]);
    assert!(output.plane_tags.is_some());

    close_needle_gaps(&mut output, &[needle([A, C, B])], 1.0);

    assert_eq!(output.triangle_count(), 4);
    assert!(output.plane_tags.is_none());
}

// ---- whole consolidations ----

/// These, and every rise that is a power of two, are exact in f32 in both units.
const LENGTH: f64 = 4.5;
const WIDTH: f64 = 0.125;
/// Cells per metre of the one-micrometre grid the closure is checked on.
const MICROMETRES: f64 = 1.0e6;

/// A 4.5 m flat bar, 125 x 62.5 mm, whose upper side goes up by `rise` metres
/// `steps` times on its way across. Every riser, and every tread between two of
/// them, is a face `rise` wide and as long as the bar: two needles each. `unit` is
/// how many mesh units make a metre.
fn stepped_bar(rise: f64, steps: usize, unit: f64) -> Mesh {
    stepped_bar_of(WIDTH, rise, steps, unit)
}

fn stepped_bar_of(width: f64, rise: f64, steps: usize, unit: f64) -> Mesh {
    let half = 0.5 * width;
    let mut section = vec![[0.0, 0.0], [width, 0.0], [width, half]];
    for step in 0..steps {
        let (x, y) = (half - step as f64 * rise, half + step as f64 * rise);
        section.extend([[x, y], [x, y + rise]]);
    }
    section.push([0.0, half + steps as f64 * rise]);
    let at = |i: usize, z: f64| [section[i][0] * unit, section[i][1] * unit, z * unit];
    let outline: Vec<Point2<f64>> = section.iter().map(|p| Point2::new(p[0], p[1])).collect();
    let (points, caps) = crate::cdt::triangulate_constrained(&outline, &[]).expect("a simple outline");
    assert_eq!(points, outline, "the caps use the outline's own corners");
    let mut tris = Vec::new();
    for t in caps.chunks_exact(3) {
        tris.push([at(t[0], LENGTH), at(t[1], LENGTH), at(t[2], LENGTH)]);
        tris.push([at(t[0], 0.0), at(t[2], 0.0), at(t[1], 0.0)]);
    }
    for i in 0..section.len() {
        let j = (i + 1) % section.len();
        tris.push([at(i, 0.0), at(j, 0.0), at(j, LENGTH)]);
        tris.push([at(i, 0.0), at(j, LENGTH), at(i, LENGTH)]);
    }
    let mut bar = tris_to_mesh(&tris);
    bar.plane_tags = None; // as the output of a cut
    assert!(strictly_paired_at(&bar, MICROMETRES / unit), "the bar itself is closed");
    bar
}

fn consolidated(bar: Mesh, unit: f64) -> Mesh {
    ClippingProcessor::with_unit_scale(1.0 / unit).consolidate(bar)
}

/// From about the steel beam's 0.45 mm down to 61 um (`2^-14`, above `2 * SNAP_GRID`),
/// in a metre file and in a millimetre file: every riser keeps paired edges and the
/// intended step height and volume. A 15.3 um (`2^-16`) riser lies below `2 * SNAP_GRID`
/// so its needles stay out.
#[test]
fn a_narrow_face_whose_neighbours_need_it_survives_in_metres_and_millimetres() {
    for unit in [1.0, 1000.0] {
        for (power, closed) in [(10, true), (11, true), (13, true), (14, true), (16, false)] {
            let rise = 0.5f64.powi(power);
            let output = consolidated(stepped_bar(rise, 1, unit), unit);
            assert_eq!(
                strictly_paired_at(&output, MICROMETRES / unit),
                closed,
                "a {} um riser, 1 m = {unit} units: {} triangles",
                rise * 1.0e6,
                output.triangle_count()
            );
            if closed {
                let expected_vol = (WIDTH * (0.5 * WIDTH) + (0.5 * WIDTH) * rise) * LENGTH;
                let actual_vol = crate::mesh_check::signed_volume(&output) / (unit * unit * unit);
                assert!(
                    (actual_vol - expected_vol).abs() < 1.0e-6,
                    "volume mismatch for {} um riser, 1 m = {unit}: {actual_vol} vs {expected_vol}",
                    rise * 1.0e6,
                );
                let max_y = output
                    .positions
                    .chunks_exact(3)
                    .map(|p| p[1] as f64 / unit)
                    .fold(f64::NEG_INFINITY, f64::max);
                assert!(
                    (max_y - (0.5 * WIDTH + rise)).abs() < 1.0e-6,
                    "step height lost for {} um riser, 1 m = {unit}: max_y={max_y}",
                    rise * 1.0e6,
                );
            }
        }
    }
}

/// Three narrow faces side by side: each needs the next one's needles.
#[test]
fn narrow_faces_in_a_row_survive_together() {
    for unit in [1.0, 1000.0] {
        let output = consolidated(stepped_bar(0.5f64.powi(11), 2, unit), unit);
        assert!(strictly_paired_at(&output, MICROMETRES / unit), "1 m = {unit} units");
    }
}

/// #14824: every face computed its corners on its own, so two that meet stored them a
/// rounding step apart and a needle between them shared no edge with either. None of
/// these lengths is a power of two, unlike those above.
#[test]
fn a_narrow_face_shares_its_corners_with_its_neighbours() {
    for unit in [1.0, 1000.0] {
        for rise in [600.0e-6, 449.0e-6] {
            let output = consolidated(stepped_bar_of(0.1, rise, 1, unit), unit);
            assert_eq!(open_both_ways(&output)[0], 0, "{rise} m, 1 m = {unit} units: edges open bit for bit");
            assert!(strictly_paired_at(&output, MICROMETRES / unit), "{rise} m, 1 m = {unit} units");
        }
    }
}

/// A bar of 100 x 50 mm with one corner in the origin, turned about its length by the
/// angle with this cosine and sine.
fn turned_bar([cos, sin]: [f64; 2], unit: f64) -> Mesh {
    let turn = |[x, y, z]: [f64; 3]| [cos * x - sin * y, sin * x + cos * y, z].map(|c| c * unit);
    let tris: Vec<_> = box_mesh([0.0; 3], [0.1, 0.05, LENGTH]).iter().map(|t| t.map(turn)).collect();
    let mut bar = tris_to_mesh(&tris);
    bar.plane_tags = None; // as the output of a cut
    bar
}

/// #14824: wide faces too. Each corner comes out where the kernel stored it.
#[test]
fn wide_faces_that_meet_store_the_same_corners() {
    let stored = |mesh: &Mesh| -> std::collections::BTreeSet<Key3> {
        mesh.positions.chunks_exact(3).map(|p| bits_zero_folded([p[0], p[1], p[2]])).collect()
    };
    for unit in [1.0, 1000.0] {
        for turn in [[1.0, 0.0], [0.8, 0.6], [5.0 / 13.0, 12.0 / 13.0]] {
            let bar = turned_bar(turn, unit);
            let corners = stored(&bar);
            let output = consolidated(bar, unit);
            assert_eq!(stored(&output), corners, "{turn:?}, 1 m = {unit} units");
            assert_eq!(open_both_ways(&output)[0], 0, "{turn:?}, 1 m = {unit} units");
        }
    }
}

/// #14824 after a real cut: the faces around the cut end share their corners bit for
/// bit, as cut and once scaled to metres.
#[test]
fn faces_that_meet_at_a_cut_store_the_same_corners() {
    for unit in [1.0, 1000.0] {
        let bar = turned_bar([1.0, 0.0], unit);
        let end = tris_to_mesh(&box_mesh([-unit, -unit, 4.1 * unit], [unit, unit, 6.0 * unit]));
        let clipper = ClippingProcessor::with_unit_scale(1.0 / unit);
        let mut cut = clipper.subtract_mesh(&bar, &end).into_mesh().expect("the cutter meets the bar");
        assert_eq!(open_both_ways(&cut)[0], 0, "as cut, 1 m = {unit} units");
        crate::router::processing::scale_positions(&mut cut, 1.0 / unit);
        assert_eq!(open_both_ways(&cut)[0], 0, "in metres, 1 m = {unit} units");
        // The kernel's 15.3 um grid may move each side by half a step.
        assert!((signed_volume(&cut) - 0.1 * 0.05 * 4.1).abs() < 2.0e-5, "{} m3", signed_volume(&cut));
    }
}

/// The bar's far end cut off square, then an opening through its lower half. The
/// riser runs past both, and the opening stays open. (After a sloped cut the raw
/// kernel mesh is the cleaner one and is kept, so no needle is dropped there.)
#[test]
fn a_narrow_face_survives_a_square_cut_and_an_opening() {
    const RISE: f64 = 1.0 / 2048.0;
    for unit in [1.0, 1000.0] {
        let clipper = ClippingProcessor::with_unit_scale(1.0 / unit);
        let scaled = |mut tris: Vec<[[f64; 3]; 3]>| {
            for p in tris.iter_mut().flatten() {
                *p = p.map(|c| c * unit);
            }
            tris_to_mesh(&tris)
        };
        let cut = |host: &Mesh, cutter: &Mesh| {
            let mut out = clipper.subtract_mesh(host, cutter).into_mesh().expect("the cutter meets the bar");
            let raw = out.clone();
            crate::router::processing::scale_positions(&mut out, 1.0 / unit);
            assert!(is_watertight(&out), "1 m = {unit} units");
            let area = riser_area_at(&out, 0.5 * WIDTH);
            assert!(area > 0.95 * RISE * 4.375, "{area} m2");
            (raw, signed_volume(&out))
        };
        let end = scaled(box_mesh([-1.0, -1.0, 4.375], [1.0, 1.0, 6.0]));
        let opening = scaled(box_mesh([0.078125, -0.125, 1.0], [0.109375, 0.25, 2.0]));

        let (shortened, before) = cut(&stepped_bar(RISE, 1, unit), &end);
        let (_, after) = cut(&shortened, &opening);

        assert!((before - after - 0.03125 * 0.0625).abs() < 5.0e-6, "the opening is {} m3", before - after);
    }
}

/// #14657: cut the actual 100 × 50 mm section and the unaffected 125 mm
/// control. Feeding the raw sloped end to the opening is part of the case.
fn cut_stepped_bar_twice(width: f64, unit: f64) {
    use crate::csg::GroupCut;
    use crate::exact_topology::strict_closed_mesh;

    const RISE: f64 = 460.0 / MICROMETRES;
    const CM3_PER_M3: f64 = 1_000_000.0;
    let half = width / 2.0;
    let clipper = ClippingProcessor::with_unit_scale(1.0 / unit);
    let cutter = |min: [f64; 3], max: [f64; 3], slope: f64| {
        let at = |p: [f64; 3]| [p[0] * unit, p[1] * unit, (p[2] + slope * p[0]) * unit];
        let tris: Vec<_> = box_mesh(min, max).into_iter().map(|t| t.map(at)).collect();
        tris_to_mesh(&tris)
    };
    let bar = stepped_bar_of(width, RISE, 1, unit);
    let end = cutter([-1.0, -1.0, 4.4], [1.0, 1.0, 6.0], 0.2);
    let opening = cutter([0.06, -0.1, 1.0], [0.09, 0.2, 2.0], 0.0);
    let cut = |host: &Mesh, tool: &Mesh, stage: &str, riser_length: f64| {
        let GroupCut::Cut(result) = clipper.subtract_mesh(host, tool) else {
            panic!("{stage} did not cut the {width} m bar, unit {unit}");
        };
        assert!(
            strict_closed_mesh(&result),
            "open after {stage}, width {width}, unit {unit}"
        );
        assert!(
            strictly_paired_at(&result, MICROMETRES / unit),
            "unpaired at 1 µm after {stage}, unit {unit}"
        );
        let mut physical = result.clone();
        crate::router::processing::scale_positions(&mut physical, 1.0 / unit);
        crate::router::voids::hygiene::clean_void_output(&mut physical);
        physical.drop_degenerate_triangles_unless_closed();
        assert!(
            strict_closed_mesh(&physical),
            "open after {stage} cleanup, width {width}, unit {unit}"
        );
        let area = riser_area_at(&physical, half);
        assert!(
            (area - RISE * riser_length).abs() < 0.05 * RISE * riser_length,
            "riser after {stage}: {area} m², width {width}, unit {unit}"
        );
        let removed = (signed_volume(host) - signed_volume(&result)) / unit.powi(3);
        (result, removed)
    };
    let kernel_cut = |host: &Mesh, tool: &Mesh| {
        crate::kernel::budget::begin();
        let (raw, changed, _) = crate::kernel::mesh_bridge::subtract_with_change(host, tool, true);
        assert!(changed && !crate::kernel::budget::tripped());
        raw
    };

    // Integrate the removed length 0.1 - 0.2*x across the section and its step.
    let length = 4.4 + 0.2 * half;
    let (shortened, trimmed) = cut(&bar, &end, "slope", length);
    let integral = |x: f64| 0.1 * x - 0.1 * x * x;
    let expected = half * integral(width) + RISE * integral(half);
    // The first cut snaps the full bar to the kernel grid. Allow 5 cm³
    // there and 1 cm³ for the opening through the already snapped bar.
    assert!((trimmed - expected).abs() * CM3_PER_M3 < 5.0, "trimmed {trimmed} m³");
    if width == 0.1 {
        let raw = kernel_cut(&bar, &end);
        assert!(
            shortened.positions == raw.positions && shortened.indices == raw.indices,
            "the opening must start from the raw sloped cut, unit {unit}"
        );
    }
    // Only the wider control has its riser inside the one-metre opening.
    let overlap = (half - 0.06).clamp(0.0, 0.03);
    let remaining = if overlap > 0.0 { length - 1.0 } else { length };
    let (opened, removed) = cut(&shortened, &opening, "opening", remaining);
    let expected = 0.03 * half + overlap * RISE;
    assert!((removed - expected).abs() * CM3_PER_M3 < 1.0, "opening {removed} m³");
    if width == WIDTH {
        // A well-paired merge should still save triangles on the wider section.
        let raw = kernel_cut(&shortened, &opening);
        assert!(
            opened.triangle_count() < raw.triangle_count(),
            "lost the clean merge, unit {unit}"
        );
    }
}

#[test]
fn second_cut_after_a_raw_slope_in_metres_14657() {
    cut_stepped_bar_twice(0.1, 1.0);
}

#[test]
fn second_cut_after_a_raw_slope_in_millimetres_14657() {
    cut_stepped_bar_twice(0.1, 1000.0);
}

#[test]
fn wider_bar_keeps_its_cut_and_narrow_face_14657() {
    for unit in [1.0, 1000.0] {
        cut_stepped_bar_twice(WIDTH, unit);
    }
}

/// Area of the narrow step on the plane x = half, in metres.
fn riser_area_at(mesh: &Mesh, half: f64) -> f64 {
    let corner = |i: u32| Point3::from([0, 1, 2].map(|k| f64::from(mesh.positions[i as usize * 3 + k])));
    mesh.indices
        .chunks_exact(3)
        .map(|t| [corner(t[0]), corner(t[1]), corner(t[2])])
        .filter(|t| t.iter().all(|p| (p.x - half).abs() < 100.0 / MICROMETRES))
        .map(|t| 0.5 * (t[1] - t[0]).cross(&(t[2] - t[0])).norm())
        .sum()
}
