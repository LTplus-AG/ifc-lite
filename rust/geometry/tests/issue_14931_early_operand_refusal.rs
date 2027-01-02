// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14931: a cutter whose sides have very many segments no longer compares each cut line with
//! every other one before it is refused or cut.

use ifc_lite_geometry::kernel::{budget, mesh_volume::mesh_volume};
use ifc_lite_geometry::{ClippingProcessor, GroupCut, GroupReject, Mesh, Point3, Vector3};

/// The prism over a closed counter-clockwise outline that every corner sees from the first one.
fn prism(outline: &[[f64; 2]], [low, high]: [f64; 2]) -> Mesh {
    let n = outline.len() as u32;
    let mut mesh = Mesh::new();
    for z in [low, high] {
        for p in outline {
            mesh.add_vertex(Point3::new(p[0], p[1], z), Vector3::zeros());
        }
    }
    for i in 1..n - 1 {
        mesh.indices.extend_from_slice(&[0, i + 1, i, n, n + i, n + i + 1]);
    }
    for i in 0..n {
        let j = (i + 1) % n;
        mesh.indices.extend_from_slice(&[i, j, n + j, i, n + j, n + i]);
    }
    mesh
}

/// The issue's cut at any size: a quarter disc of radius 1e7 and height 1 in a flat box. Both
/// start at the same height, and the box is half as high.
fn quarter_disc_cut(segments: usize) -> (Mesh, Mesh) {
    let (r, h) = (1e7, 2e7);
    let mut outline = vec![[0.0, 0.0]];
    outline.extend((0..=segments).map(|i| {
        let angle = std::f64::consts::FRAC_PI_2 * i as f64 / segments as f64;
        [r * angle.cos(), r * angle.sin()]
    }));
    (prism(&[[-h, -h], [h, -h], [h, h], [-h, h]], [0.0, 0.5]), prism(&outline, [0.0, 1.0]))
}

fn volume_of(outcome: &GroupCut) -> f64 {
    match outcome {
        GroupCut::Cut(mesh) => mesh_volume(mesh),
        other => panic!("the cut was refused or changed nothing: {other:?}"),
    }
}

/// The lower half of the disc lies in the host.
fn assert_half_removed(host: &Mesh, disc: &Mesh, outcome: &GroupCut) {
    let share = (mesh_volume(host) - volume_of(outcome)) / mesh_volume(disc);
    assert!((share - 0.5).abs() < 1e-5, "{share} of the disc removed");
}

/// Every pair of pieces of one straight cut line needs an exact check, so the number of checks
/// shows how many pairs were compared. Comparing all of them takes thousands of checks here.
#[test]
fn pieces_of_a_straight_side_are_not_all_compared_14931() {
    let pieces = 100;
    let mut outline = vec![[90.0, 80.0], [10.0, 80.0]];
    outline.extend((0..=pieces).map(|i| [10.0 + 80.0 * i as f64 / pieces as f64, 20.0]));
    let host = prism(&[[0.0, 0.0], [100.0, 0.0], [100.0, 100.0], [0.0, 100.0]], [0.0, 1.0]);
    let _element = budget::enter_element();
    let outcome = ClippingProcessor::new().subtract_operand(&host, &prism(&outline, [-1.0, 2.0]));
    let checks = budget::count();
    assert!(checks < 20 * pieces, "{checks} exact checks for {pieces} pieces");
    assert!((volume_of(&outcome) - 5200.0).abs() < 1e-2, "100 x 100 less 80 x 60");
}

/// The issue's cut stays refused, and its element has no budget left for a cutter that comes
/// after it, although that one is cut in an element of its own.
#[test]
fn a_refused_cutter_still_spends_the_budget_of_its_element_14931() {
    let (host, disc) = quarter_disc_cut(1_536);
    let (_, small) = quarter_disc_cut(64);
    let processor = ClippingProcessor::new();
    {
        let _element = budget::enter_element();
        for cutter in [&disc, &small] {
            let outcome = processor.subtract_operand(&host, cutter);
            assert!(matches!(outcome, GroupCut::Rejected(GroupReject::BudgetTripped)), "{outcome:?}");
        }
    }
    let _element = budget::enter_element();
    assert_half_removed(&host, &small, &processor.subtract_operand(&host, &small));
}

/// A cutter with many segments that stays below the limit is still cut.
#[test]
fn a_disc_with_many_segments_is_still_cut_14931() {
    let (host, disc) = quarter_disc_cut(128);
    let _element = budget::enter_element();
    assert_half_removed(&host, &disc, &ClippingProcessor::new().subtract_operand(&host, &disc));
}

/// #14931. The reported cutter used to reach the exact limit only after
/// processing the triangle pairs. Count work instead of timing the cut.
#[test]
fn oversized_disc_is_refused_before_exact_work_14931() {
    use ifc_lite_geometry::{BoolFailureReason, BoolOp};

    let (host, disc) = quarter_disc_cut(98_304);
    let processor = ClippingProcessor::new();
    let refuse = || {
        let outcome = processor.subtract_operand(&host, &disc);
        assert!(matches!(outcome, GroupCut::Rejected(GroupReject::BudgetTripped)));
        assert!(budget::tripped());
        assert_eq!(budget::count(), 0);
        let failures = processor.take_failures();
        assert_eq!(failures.len(), 1);
        assert_eq!(failures[0].op, BoolOp::Difference);
        assert_eq!(
            failures[0].reason,
            BoolFailureReason::OperandTooLarge { polys_a: 12, polys_b: 393_220 }
        );
    };
    {
        let _element = budget::enter_element();
        refuse();
        assert_eq!(budget::element_count(), 0);
        let (_, small) = quarter_disc_cut(64);
        assert_half_removed(&host, &small, &processor.subtract_operand(&host, &small));
    }
    refuse();
}

/// #14931. Slice the host along X and a diagonal through-trench along Z.
/// The two long vertical sides of each solid contribute four triangles per
/// slice. Their boxes alone yield 512 × 4 × 65 × 4 = 532,480 overlapping
/// pairs, above the 524,288-pair limit, though few reach the other plane.
#[test]
fn diagonal_trench_still_cuts_through_the_slab_14931() {
    use ifc_lite_geometry::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};

    // Remove both interior caps at each join, leaving a single closed shell.
    fn sliced_box(n: i32, point: impl Fn([f64; 3]) -> [f64; 3]) -> Mesh {
        let mut tris = Vec::new();
        for i in 0..n {
            let z = f64::from(i);
            for tri in box_mesh([0.0, 0.0, z], [1.0, 1.0, z + 1.0]) {
                if (i > 0 && tri.iter().all(|p| p[2] == z))
                    || (i + 1 < n && tri.iter().all(|p| p[2] == z + 1.0))
                {
                    continue;
                }
                tris.push(tri.map(&point));
            }
        }
        tris_to_mesh(&tris)
    }

    let host = sliced_box(512, |[y, z, x]| [x / 4.0, 2.0 * y, 2.0 * z]);
    let trench = sliced_box(65, |[u, v, z]| {
        let x = 136.0 * u - 4.0;
        [x, x + v - 1.375, (z - 0.5) / 32.0]
    });
    let _element = budget::enter_element();
    let cut = ClippingProcessor::new().subtract_operand(&host, &trench);
    assert!(!budget::tripped());
    // At every y and z in the slab the removed x interval is
    // [y + 0.375, y + 1.375]. The remaining volume is (128 - 1) × 2 × 2.
    let volume = volume_of(&cut);
    assert!((volume - 508.0).abs() < 1e-3, "remaining volume {volume}");
}
