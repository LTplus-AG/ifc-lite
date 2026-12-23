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

    close_needle_gaps(&mut output, &[gap]);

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
        close_needle_gaps(&mut output, &[needle(gap)]);
        let after = open_both_ways(&output);
        assert!(after[0] <= before[0] && after[1] <= before[1], "{before:?} open edges became {after:?}");
    }
}

/// The last cleanup of an element drops a triangle 100,000 times as long as its
/// short edge, unless the mesh is closed. Of three needles side by side it would
/// leave the middle one, with more open edges than without any of them.
#[test]
fn a_chain_the_last_cleanup_would_break_stays_out() {
    let far = [0.0, 0.0, 40.0];
    let [p, q, r, s] = [0.0, 0.3e-3, 0.9e-3, 1.2e-3].map(|y| [0.0, y, 0.0]);
    let d = [-1.0, 0.0, 20.0];
    let gaps = [needle([p, far, q]), needle([q, far, r]), needle([r, far, s])];
    let sides = [[p, q, d], [q, r, d], [r, s, d], [s, far, d], [far, p, d]];
    let loose = [[5.0, 0.0, 0.0], [6.0, 0.0, 0.0], [5.0, 1.0, 0.0]];
    let cleaned = |tris: &[[[f64; 3]; 3]], gaps: &[Needle]| {
        let mut output = mesh(tris);
        close_needle_gaps(&mut output, gaps);
        output.drop_degenerate_triangles_unless_closed();
        (output.triangle_count(), open_both_ways(&output)[0])
    };

    assert_eq!(cleaned(&sides, &gaps), (8, 0), "a mesh that ends up closed keeps all three");
    let open = [&sides[..], &[loose]].concat();
    assert_eq!(cleaned(&open, &[]), (6, 8));
    assert_eq!(cleaned(&open, &gaps), (6, 8), "elsewhere open, it gets none of them");
}

/// A needle's own reversed copy in the mesh is no neighbour that waits for it.
#[test]
fn a_needle_beside_its_reversed_copy_stays_out() {
    let mut output = mesh(&[[A, B, C]]);

    close_needle_gaps(&mut output, &[needle([A, C, B])]);

    assert_eq!(output.triangle_count(), 1);
}

/// `count` needles side by side from a rim to one far corner, and their neighbours.
fn fan(count: usize) -> (Vec<Needle>, Vec<[[f64; 3]; 3]>) {
    let rim = |i: usize| [i as f64, 0.0, 0.0];
    let (far, d) = ([0.0, 0.0, 65536.0], [0.0, -65536.0, 0.0]);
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
    close_needle_gaps(&mut output, &needles);
    assert_eq!((output.triangle_count(), open_both_ways(&output)[0]), (10_002, 0));

    let mut output = mesh(&sides[..sides.len() - 1]);
    let before = output.indices.clone();
    close_needle_gaps(&mut output, &needles);
    assert_eq!(output.indices, before);
}

/// The original case: the neighbour has only one of the two rim vertices.
#[test]
fn a_needle_no_neighbour_waits_for_stays_out() {
    let mut output = mesh(&[[A, C, D], [C, A, D]]);
    let before = output.indices.clone();

    close_needle_gaps(&mut output, &[needle([A, C, B])]);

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
    close_needle_gaps(&mut output, &[flap]);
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

/// With a face on each of its edges the same needle is no flap: its neighbours lie
/// along both long sides, and without it the mesh has a gap 6 um wide. It closes
/// the mesh, or the last cleanup of an element would take it out again.
#[test]
fn issue_1007_the_same_needle_closes_a_gap_its_neighbours_leave() {
    for by in [AS_MODELLED, NEAR_THE_ORIGIN] {
        let added = added_by_the_1007_needle(by, |[p, q, far, inner, _]| {
            [[far, p, inner], [q, far, inner], [p, q, inner]]
        });
        assert_eq!(added, 1, "moved by {by:?}");
    }
}

/// The rim is open, but one long edge already has both its triangles.
#[test]
fn a_needle_never_becomes_the_third_triangle_on_an_edge() {
    let mut output = mesh(&[[A, B, D], [B, C, D], [C, A, D], [A, C, D]]);

    close_needle_gaps(&mut output, &[needle([A, C, B])]);

    assert_eq!(output.triangle_count(), 4);
}

/// Side by side, two needles close one gap, and neither closes it alone.
#[test]
fn neighbouring_needles_close_a_gap_together() {
    let pair = [needle([A, C, E]), needle([E, C, B])];
    let sides = [[A, E, D], [E, B, D], [B, C, D], [C, A, D]];
    let mut output = mesh(&sides);
    close_needle_gaps(&mut output, &pair);
    assert_eq!((output.triangle_count(), open_edges(&output)), (6, 0));

    let mut output = mesh(&sides);
    close_needle_gaps(&mut output, &pair[..1]);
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
        close_needle_gaps(&mut output, &dropped);
        assert_eq!((output.triangle_count(), open_edges(&output)), (4, 0));
    }
}

/// Two faces of a sheet without thickness close each other: every edge is used
/// once each way, and none of them by the mesh, which has the corners but no edge
/// between two of them. They were never part of its surface, so they stay out.
#[test]
fn needles_that_only_close_each_other_stay_out() {
    let mut output = mesh(&[[A, D, E], [B, E, D], [C, D, E]]);

    close_needle_gaps(&mut output, &[needle([A, C, B]), needle([A, B, C])]);

    assert_eq!(output.triangle_count(), 3);
}

/// One plane tag per triangle, or none (`Mesh::plane_tags`).
#[test]
fn a_filled_gap_clears_the_plane_tags() {
    let mut output = tris_to_mesh(&[[A, B, D], [B, C, D], [C, A, D]]);
    assert!(output.plane_tags.is_some());

    close_needle_gaps(&mut output, &[needle([A, C, B])]);

    assert_eq!(output.triangle_count(), 4);
    assert!(output.plane_tags.is_none());
}

// ---- whole consolidations ----

/// These, and every rise that is a power of two, are exact in f32 in both units, so
/// two faces that meet store the same corners.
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

/// From about the steel beam's 0.45 mm down to near the kernel's 15.3 um grid, in a
/// metre file and in a millimetre file. A 0.98 mm riser is above the needle limit in
/// both and shows what the others are held to. Below the grid only the millimetre file keeps
/// the face: in metres the conformed result, closed at 0.1 mm, is taken before any
/// needle is looked at, as on main.
#[test]
fn a_narrow_face_whose_neighbours_need_it_survives_in_metres_and_millimetres() {
    let rises = [10, 11, 13, 15, 17].map(|power| 0.5f64.powi(power));
    for (unit, rises) in [(1.0, &rises[..4]), (1000.0, &rises[..])] {
        for &rise in rises {
            let output = consolidated(stepped_bar(rise, 1, unit), unit);
            assert!(
                strictly_paired_at(&output, MICROMETRES / unit),
                "a {} um riser, 1 m = {unit} units: {} triangles",
                rise * 1.0e6,
                output.triangle_count()
            );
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

/// Known limit: the source cleanup in metres drops triangles lower than
/// `SNAP_GRID`, 15.3 um, whoever needs them. A riser of 30.5 um stays.
#[test]
fn the_source_cleanup_still_opens_a_face_narrower_than_its_grid() {
    for unit in [1.0, 1000.0] {
        for (rise, stays) in [(0.5f64.powi(15), true), (0.5f64.powi(17), false)] {
            let mut output = consolidated(stepped_bar(rise, 1, unit), unit);
            crate::router::processing::scale_positions(&mut output, 1.0 / unit);
            output.clean_degenerate_watertight();
            assert_eq!(strictly_paired_at(&output, MICROMETRES), stays, "{rise} m, 1 m = {unit} units");
        }
    }
}

/// Known limit: every face computes its corners on its own, so two that meet can
/// store them a rounding step apart, wide faces too. A needle between two such faces
/// shares no edge with them and stays out (#14824). The mesh is then as without it.
#[test]
fn corners_a_rounding_step_apart_keep_a_narrow_face_open() {
    for unit in [1.0, 1000.0] {
        for (rise, closed) in [(600.0e-6, true), (449.0e-6, false)] {
            let output = consolidated(stepped_bar_of(0.1, rise, 1, unit), unit);
            assert!(open_both_ways(&output)[0] > 0, "{rise} m, 1 m = {unit} units: the corners agree");
            assert_eq!(strictly_paired_at(&output, MICROMETRES / unit), closed, "{rise} m, 1 m = {unit} units");
        }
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
            assert!(riser_area(&out) > 0.95 * RISE * 4.375, "{} m2", riser_area(&out));
            (raw, signed_volume(&out))
        };
        let end = scaled(box_mesh([-1.0, -1.0, 4.375], [1.0, 1.0, 6.0]));
        let opening = scaled(box_mesh([0.078125, -0.125, 1.0], [0.109375, 0.25, 2.0]));

        let (shortened, before) = cut(&stepped_bar(RISE, 1, unit), &end);
        let (_, after) = cut(&shortened, &opening);

        assert!((before - after - 0.03125 * 0.0625).abs() < 5.0e-6, "the opening is {} m3", before - after);
    }
}

/// Area of the faces on the plane x = 62.5 mm of a mesh in metres.
fn riser_area(mesh: &Mesh) -> f64 {
    let corner = |i: u32| Point3::from([0, 1, 2].map(|k| f64::from(mesh.positions[i as usize * 3 + k])));
    mesh.indices
        .chunks_exact(3)
        .map(|t| [corner(t[0]), corner(t[1]), corner(t[2])])
        .filter(|t| t.iter().all(|p| (p.x - 0.5 * WIDTH).abs() < 1.0e-4))
        .map(|t| 0.5 * (t[1] - t[0]).cross(&(t[2] - t[0])).norm())
        .sum()
}
