// SPDX-License-Identifier: MPL-2.0
//! Which loops give a round face its rims (#14983).
use super::*;
use crate::processors::advanced_face::edge_loop::BoundaryPoint;

const UP: [f64; 5] = [0.0, 0.25, 0.5, 0.75, 1.0];

/// A loop round a quarter of the cylinder with the radius 1: out along `lower`, back
/// along `upper`, each as `(angle, height)`. The last point of each starts a straight
/// edge.
fn ring(lower: &[(f64, f64)], upper: &[(f64, f64)]) -> BoundaryLoop {
    let way = |way: Vec<(f64, f64)>| {
        let last = way.len() - 1;
        way.into_iter().enumerate().map(move |(k, (angle, z))| BoundaryPoint {
            point: Point3::new(angle.cos(), angle.sin(), z),
            follows_curve: k != last,
        })
    };
    way(lower.to_vec()).chain(way(upper.iter().rev().copied().collect())).collect()
}

/// The rims that a face takes on a cylinder with the radius 1, in units of `unit` metres.
fn rims_in(ring: BoundaryLoop, unit: f64) -> Option<EdgeRims> {
    let level = vec![(0.0, 0.0), (1.0, 1.0)];
    let mut rims = RimSteps { first: level.clone(), second: level, full_turn: false, bare: false };
    let authored: Vec<_> = ring.iter().map(|p| p.point).collect();
    let taken = take(&[ring], &authored, &mut rims, 1.0, unit)?;
    assert_eq!([rims.first.len(), rims.second.len()], [taken.points[0].len(), taken.points[1].len()]);
    Some(taken)
}

/// The heights of the two rims that a face takes.
fn taken(ring: BoundaryLoop) -> Option<[Vec<f64>; 2]> {
    Some(rims_in(ring, 1.0)?.points.map(|rim| rim.iter().map(|p| p.z).collect()))
}

fn at(heights: [f64; 5]) -> Vec<(f64, f64)> {
    UP.into_iter().zip(heights).collect()
}

#[test]
fn a_face_takes_the_points_of_both_its_ways_14983() {
    let (level, slope) = (at([0.0; 5]), at([2.0, 2.1, 2.2, 2.3, 2.4]));
    let expected = Some([vec![0.0; 5], vec![2.0, 2.1, 2.2, 2.3, 2.4]]);
    assert_eq!(taken(ring(&level, &slope)), expected);
    assert_eq!(taken(ring(&slope, &level)), expected, "the upper way first");
    let mut back = ring(&level, &slope);
    back.rotate_left(3);
    assert_eq!(taken(back), expected, "another point first");
}

#[test]
fn a_face_keeps_its_rims_if_its_ways_are_no_rims_14983() {
    let (level, slope) = (at([0.0; 5]), at([2.0, 2.1, 2.2, 2.3, 2.4]));
    let turned: Vec<_> = [0.0, 0.5, 0.25, 0.75, 1.0].into_iter().zip([2.0; 5]).collect();
    let short: Vec<_> = [0.0, 0.25, 0.5, 0.75, 0.9].into_iter().zip([2.0; 5]).collect();
    assert_eq!(taken(ring(&level, &turned)), None, "a way that turns back");
    assert_eq!(taken(ring(&level, &short)), None, "a way that ends early");
    assert_eq!(taken(ring(&level, &at([2.0, 1.0, -1.0, 1.0, 2.0]))), None, "ways that cross");
    assert_eq!(taken(ring(&level, &at([2.0, 1.0, 1.0, 1.0, 0.0]))), None, "ways that meet at an end");
    let mut third = ring(&level, &slope);
    third[2].follows_curve = false;
    assert_eq!(taken(third), None, "a third straight edge");
}

/// A point of an edge may be 0.025 mm beside the cylinder, whatever the unit.
#[test]
fn a_face_keeps_its_rims_if_an_edge_is_not_at_the_cylinder_14983() {
    for unit in [1.0, 0.001, 0.3048] {
        let beside = |off: f64| {
            let mut ring = ring(&at([0.0; 5]), &at([2.0; 5]));
            for c in [0, 1] {
                ring[2].point[c] *= 1.0 + off / unit;
            }
            rims_in(ring, unit).is_some()
        };
        for side in [1.0, -1.0] {
            assert!(beside(side * 2.49e-5), "{unit} m a unit, just below");
            assert!(!beside(side * 2.51e-5), "{unit} m a unit, just above");
        }
    }
}

/// Level rims at 0, 1 and 2. All round, one more step leads from 2 back to 0.
fn round_face(full_turn: bool) -> CylinderPlan {
    let rim = vec![(0.0, 0.5), (1.0, 1.5), (2.0, 2.5)];
    CylinderPlan {
        radius: 3.0,
        axis_transform: nalgebra::Matrix4::identity(),
        min_z: 0.0,
        max_z: 1.0,
        bottom_rim: rim.clone(),
        top_rim: rim,
        interior_heights: Vec::new(),
        start_mid_heights: Vec::new(),
        end_mid_heights: Vec::new(),
        full_turn,
        bare: false,
        level_at_slope: false,
        edge_rims: None,
        rtc: (0.0, 0.0, 0.0),
    }
}

/// A step of the single numbers is less than a millionth here.
fn assert_off(plan: &CylinderPlan, positions: &[f32], indices: &[u32], expected: f64) {
    let off = plan.off(positions, indices);
    assert!((off - expected).abs() < 1e-6, "{off} for {expected}");
}

#[test]
fn a_face_is_as_far_off_as_its_widest_side_14983() {
    for (full_turn, widest) in [(false, 1.0_f64), (true, 2.0)] {
        let plan = round_face(full_turn);
        let (positions, indices) = plan.clone().evaluate().unwrap();
        assert_off(&plan, &positions, &indices, 3.0 * (1.0 - (widest / 2.0).cos()));
    }
}

/// The frame of the cylinder leans, and it is far from zero. What the file is moved by is
/// not in the stored numbers.
#[test]
fn a_face_is_measured_in_the_frame_of_its_cylinder_14983() {
    let mut plan = round_face(false);
    plan.axis_transform = nalgebra::Matrix4::new_translation(&nalgebra::Vector3::new(1.0e5, 2.0e5, 3.0e5))
        * nalgebra::Matrix4::from_euler_angles(0.3, 0.4, 0.5);
    plan.rtc = (1.0e5, 2.0e5, 3.0e5);
    let (positions, indices) = plan.clone().evaluate().unwrap();
    assert_off(&plan, &positions, &indices, 3.0 * (1.0 - 0.5_f64.cos()));
}

/// A corner counts on both sides of the cylinder. One that no triangle uses does not.
#[test]
fn a_corner_that_is_moved_is_off_by_as_much_14983() {
    let plan = round_face(false);
    for (scale, expected) in [(1.5, 1.5), (0.5, 1.5)] {
        let (mut positions, indices) = plan.clone().evaluate().unwrap();
        for c in &mut positions[..2] {
            *c *= scale;
        }
        assert_off(&plan, &positions, &indices, expected);
        let without: Vec<u32> = indices.as_chunks::<3>().0.iter().filter(|t| !t.contains(&0)).flatten().copied().collect();
        assert_off(&plan, &positions, &without, 3.0 * (1.0 - 0.5_f64.cos()));
    }
}

#[test]
fn a_face_may_come_out_further_off_by_its_points_and_a_step_14983() {
    for unit in [1.0, 0.001, 0.3048] {
        let grow = |beside: f64, step: f64| may_grow(beside / unit, step / unit, unit) * unit;
        for (beside, step, expected) in [(0.0, 1e-7, 1e-7), (1e-5, 1e-6, 1.1e-5), (2.35e-5, 1e-6, 2.4e-5), (0.0, 1.0, 2.4e-5)] {
            assert!((grow(beside, step) - expected).abs() < 1e-15, "{beside} and {step}, {unit} m a unit");
        }
    }
}

#[test]
fn only_a_second_try_has_more_steps_14983() {
    let loops = [ring(&at([0.0; 5]), &at([1.0; 5]))];
    assert_eq!((seeds(16), following(&loops)), (16, None));
    with_edge_points(|| assert_eq!((seeds(16), following(&loops).map(|points| points.len())), (24, Some(10))));
    let thrown = std::panic::catch_unwind(|| with_edge_points(|| panic!("in the second try")));
    assert!(thrown.is_err() && seeds(16) == 16);
}
