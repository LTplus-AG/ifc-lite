// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::csg::consolidate::{conform::count_open_boundary_edges_at, tri_is_needle};
use crate::csg::ClippingProcessor;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
use crate::mesh_check::{is_watertight, signed_volume, strictly_paired_at};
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

/// Two buckets lift the same corner from different bases.
#[test]
fn a_neighbour_a_few_steps_off_still_counts() {
    let near = |p: [f64; 3]| [p[0], p[1], f64::from((p[2] as f32).next_up())];
    let mut output = mesh(&[[A, B, D], [near(B), near(C), D], [near(C), near(A), D]]);

    close_needle_gaps(&mut output, &[needle([A, C, B])]);

    assert_eq!(output.triangle_count(), 4);
}

/// The original case: the neighbour has only one of the two rim vertices.
#[test]
fn a_needle_no_neighbour_waits_for_stays_out() {
    let mut output = mesh(&[[A, C, D], [C, A, D]]);
    let before = output.indices.clone();

    close_needle_gaps(&mut output, &[needle([A, C, B])]);

    assert_eq!(output.indices, before);
}

/// #1007: the flap over an opening. Its neighbours meet along one long edge, so
/// it stays out. It also stays out where a neighbour has all three corners: its
/// two rim vertices are 6.6 um apart at 14 m, one point as far as f32 goes.
#[test]
fn issue_1007_the_flap_over_the_opening_stays_out() {
    let [p, q, far] = [
        [4.672253608703613, -1.0, 12.385885238647461],
        [4.672259330749512, -1.0, 12.385882377624512],
        [1.047027587890625, -5.0, 14.07635498046875],
    ];
    let (inner, outer) = ([3.0, 2.0, 12.0], [2.0, -6.0, 12.5]);
    let flap = needle([p, far, q]);
    assert!(tri_is_needle(&flap.0));
    for output in [
        [[far, p, inner], [p, far, outer], [inner, p, outer]],
        [[far, p, inner], [q, far, outer], [p, q, inner]],
    ] {
        let mut output = mesh(&output);
        close_needle_gaps(&mut output, std::slice::from_ref(&flap));
        assert_eq!(output.triangle_count(), 3);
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

/// Two faces of a sheet without thickness close each other. They were never part
/// of the mesh's surface, so they stay out.
#[test]
fn needles_that_only_close_each_other_stay_out() {
    let mut output = mesh(&[[A, C, D], [C, A, D]]);

    close_needle_gaps(&mut output, &[needle([A, C, B]), needle([A, B, C])]);

    assert_eq!(output.triangle_count(), 2);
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

/// Exact in f32 in both units, so no rounding moves an end off its grid cell.
const LENGTH: f64 = 4.5;
/// Cells per metre of the one-micrometre grid the closure is checked on.
const MICROMETRES: f64 = 1.0e6;

/// A 4.5 m flat bar, 100 x 50 mm, whose upper side goes up by `rise` metres
/// `steps` times on its way across. Every riser, and every tread between two of
/// them, is a face `rise` wide and as long as the bar: two needles each. `unit` is
/// how many mesh units make a metre.
fn stepped_bar(rise: f64, steps: usize, unit: f64) -> Mesh {
    let mut section = vec![[0.0, 0.0], [0.1, 0.0], [0.1, 0.05]];
    for step in 0..steps {
        let (x, y) = (0.05 - step as f64 * rise, 0.05 + step as f64 * rise);
        section.extend([[x, y], [x, y + rise]]);
    }
    section.push([0.0, 0.05 + steps as f64 * rise]);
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

/// The steel beam's 0.449 mm, then around the kernel's 15.3 um grid and below
/// 10 um, in a metre file and in a millimetre file. A 0.6 mm riser is above the
/// needle limit in both and shows what the others are held to.
#[test]
fn a_narrow_face_whose_neighbours_need_it_survives_in_metres_and_millimetres() {
    for unit in [1.0, 1000.0] {
        for rise in [600.0e-6, 449.0e-6, 16.0e-6, 15.0e-6, 9.0e-6] {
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
        let output = consolidated(stepped_bar(449.0e-6, 2, unit), unit);
        assert!(strictly_paired_at(&output, MICROMETRES / unit), "1 m = {unit} units");
    }
}

/// Known limit: the source cleanup in metres drops triangles lower than
/// `SNAP_GRID`, 15.3 um, whoever needs them. A riser just above it stays.
#[test]
fn the_source_cleanup_still_opens_a_face_narrower_than_its_grid() {
    for unit in [1.0, 1000.0] {
        for (rise, stays) in [(16.0e-6, true), (15.0e-6, false)] {
            let mut output = consolidated(stepped_bar(rise, 1, unit), unit);
            crate::router::processing::scale_positions(&mut output, 1.0 / unit);
            output.clean_degenerate_watertight();
            assert_eq!(strictly_paired_at(&output, MICROMETRES), stays, "{rise} m, 1 m = {unit} units");
        }
    }
}

/// The bar's far end cut off at a slope, then an opening through its lower half.
/// The riser runs past both, and the opening stays open.
#[test]
fn a_narrow_face_survives_a_sloped_cut_and_an_opening() {
    for unit in [1.0, 1000.0] {
        let clipper = ClippingProcessor::with_unit_scale(1.0 / unit);
        let scaled = |mut tris: Vec<[[f64; 3]; 3]>, slope: f64| {
            for p in tris.iter_mut().flatten() {
                *p = [p[0] * unit, p[1] * unit, (p[2] + slope * p[0]) * unit];
            }
            tris_to_mesh(&tris)
        };
        let cut = |host: &Mesh, cutter: &Mesh| {
            let mut out = clipper.subtract_mesh(host, cutter).into_mesh().expect("the cutter meets the bar");
            let raw = out.clone();
            crate::router::processing::scale_positions(&mut out, 1.0 / unit);
            assert!(is_watertight(&out), "1 m = {unit} units");
            assert!(riser_area(&out) > 0.95 * 460.0e-6 * 4.4, "{} m2", riser_area(&out));
            (raw, signed_volume(&out))
        };
        let end = scaled(box_mesh([-1.0, -1.0, 4.4], [1.0, 1.0, 6.0]), 0.2);
        let opening = scaled(box_mesh([0.06, -0.1, 1.0], [0.09, 0.2, 2.0]), 0.0);

        let (sloped, before) = cut(&stepped_bar(460.0e-6, 1, unit), &end);
        let (_, after) = cut(&sloped, &opening);

        assert!((before - after - 0.03 * 0.05).abs() < 5.0e-6, "the opening is {} m3", before - after);
    }
}

/// Area of the faces on the plane x = 50 mm of a mesh in metres.
fn riser_area(mesh: &Mesh) -> f64 {
    let corner = |i: u32| Point3::from([0, 1, 2].map(|k| f64::from(mesh.positions[i as usize * 3 + k])));
    mesh.indices
        .chunks_exact(3)
        .map(|t| [corner(t[0]), corner(t[1]), corner(t[2])])
        .filter(|t| t.iter().all(|p| (p.x - 0.05).abs() < 1.0e-4))
        .map(|t| 0.5 * (t[1] - t[0]).cross(&(t[2] - t[0])).norm())
        .sum()
}
