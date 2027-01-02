// SPDX-License-Identifier: MPL-2.0
use super::super::analytic_plan::RevolutionPlan;
use super::{EvenGrid, FaceGeometry};
use crate::{Point3, TessellationQuality, Vector3};

/// The most vertices one cylindrical or revolved face may have.
const MOST: usize = 262_144;

#[test]
fn issue_14983_an_even_grid_stops_at_the_vertex_limit() {
    let origin = |_: usize, _: usize| Point3::origin();
    let grid = EvenGrid::new(2, MOST / 2, true, (0.0, 0.0, 0.0), &origin).expect("a grid at the limit");
    let (positions, indices) = grid.evaluate();
    assert_eq!((positions.len(), indices.len()), (3 * MOST, 6 * (MOST / 2 - 1)));
    let never = |_: usize, _: usize| -> Point3<f64> { panic!("a refused grid has no points") };
    for (rows, cols) in [(2, MOST / 2 + 1), (3, MOST / 2), (usize::MAX, usize::MAX)] {
        assert!(EvenGrid::new(rows, cols, true, (0.0, 0.0, 0.0), &never).is_none(), "{rows} x {cols}");
    }
}

/// A revolved face with two points on each rim and `stations` along its profile.
fn revolved(stations: usize) -> FaceGeometry {
    let rim = vec![(0.0, 0.0), (1.0, 1.0)];
    FaceGeometry::Revolution(RevolutionPlan {
        axis_origin: Point3::origin(),
        axis_x: Vector3::x(),
        axis_y: Vector3::y(),
        axis_dir: Vector3::z(),
        local_profile: (0..stations).map(|i| (1.0, 0.0, i as f64)).collect(),
        first_rim: rim.clone(),
        second_rim: rim,
        full_turn: false,
        natural_angle: 0.0,
        rtc: (0.0, 0.0, 0.0),
    })
}

#[test]
fn issue_14983_a_revolved_face_too_dense_for_even_steps_keeps_its_own() {
    // One radian takes 6 even steps, so 7 rows of points.
    for (stations, even) in [(MOST / 7, true), (MOST / 7 + 1, false), (MOST / 2, false)] {
        let mut face = revolved(stations);
        face.step_evenly(TessellationQuality::Medium);
        assert_eq!(matches!(face, FaceGeometry::Even(_)), even, "{stations} stations");
        let (positions, _) = face.evaluate().expect("a face within the limit");
        assert_eq!(positions.len(), 3 * stations * if even { 7 } else { 2 });
    }
}
