// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::*;
use crate::scan_segmentation::grow::refit;
use crate::scan_segmentation::ring;
use crate::scan_segmentation::voxel::VoxelGrid;
use crate::scan_segmentation::ScanSegmentationOptions;

const CENTRE: P2 = [1.3, 0.7];
const APOTHEM: f64 = 0.45;

/// Vertical faces tangent to a circle of `APOTHEM` about `CENTRE` (plus
/// `push[i]` outward) at outward normal angles `angles` (ascending), each
/// running between its neighbours' crossings; an end face runs as far past
/// its tangent point as to its one crossing, plus `extend[i]`.
fn tangent_faces(angles: &[f64], push: &[f64], extend: &[f64]) -> Vec<(P2, P2)> {
    let normal = |a: f64| [a.cos(), a.sin()];
    let line = |i: usize| (normal(angles[i]), APOTHEM + push[i]);
    let cross = |i: usize, j: usize| {
        let ((a, p), (b, q)) = (line(i), line(j));
        let det = a[0] * b[1] - a[1] * b[0];
        [CENTRE[0] + (p * b[1] - q * a[1]) / det, CENTRE[1] + (a[0] * q - b[0] * p) / det]
    };
    let k = angles.len();
    let tangent = |i: usize| {
        let (n, d) = line(i);
        [CENTRE[0] + d * n[0], CENTRE[1] + d * n[1]]
    };
    let beyond = |i: usize, corner: P2| {
        let t = tangent(i);
        let (dx, dy) = (t[0] - corner[0], t[1] - corner[1]);
        let length = dx.hypot(dy);
        let reach = 1. + extend[i] / length;
        [corner[0] + reach * 2. * dx, corner[1] + reach * 2. * dy]
    };
    (0..k)
        .map(|i| {
            let start = if i == 0 { beyond(0, cross(0, 1)) } else { cross(i - 1, i) };
            let end = if i + 1 == k { beyond(k - 1, cross(k - 2, k - 1)) } else { cross(i, i + 1) };
            (start, end)
        })
        .collect()
}

/// Voxelised faces (1 cm samples, 0..2.7 m, no noise), one plane region per
/// face (its voxels nearest it), and the rings among them.
fn rings_of(faces: &[(P2, P2)]) -> (VoxelSet, Vec<Region>, Params, Plan, Vec<Ring>) {
    let params = ScanSegmentationOptions::default().validate().unwrap();
    let mut grid = VoxelGrid::new(&params);
    let mut points = Vec::new();
    for (a, b) in faces {
        let n = ((b[0] - a[0]).hypot(b[1] - a[1]) / 0.01) as usize;
        for i in 0..=n {
            let s = i as f64 / n as f64;
            for z in 0..=135 {
                points.extend([a[0] + s * (b[0] - a[0]), a[1] + s * (b[1] - a[1]), z as f64 * 0.02].map(|v| v as f32));
            }
        }
    }
    grid.add(&points).unwrap();
    let voxels = grid.finish();
    let distance = |p: Vec3, (a, b): &(P2, P2)| {
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let length = dx.hypot(dy);
        let t = (((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / length).clamp(0., length);
        (p[0] - a[0] - t * dx / length).hypot(p[1] - a[1] - t * dy / length)
    };
    let mut members = vec![Vec::new(); faces.len()];
    for (i, &p) in voxels.means.iter().enumerate() {
        let nearest = (0..faces.len()).min_by(|&x, &y| distance(p, &faces[x]).total_cmp(&distance(p, &faces[y]))).unwrap();
        members[nearest].push(i as u32);
    }
    let regions: Vec<Region> = members
        .into_iter()
        .map(|m| {
            let fit = refit(&voxels, &m).unwrap();
            Region { voxels: m, normal: fit.normal, centroid: fit.centroid }
        })
        .collect();
    let plan = Plan::new(params.up);
    let rings = ring::find(&regions, &voxels, &params, &plan);
    (voxels, regions, params, plan, rings)
}

/// The faceted column the faces make, if any (None also when they are not one ring).
fn faceted(faces: &[(P2, P2)]) -> Option<Found> {
    let (voxels, regions, params, plan, rings) = rings_of(faces);
    let [ring] = rings.as_slice() else { return None };
    (ring.faces.len() == faces.len()).then(|| prism(ring, &regions, &voxels, &params, &plan)).flatten()
}

fn octagon(steps: &[f64]) -> Vec<f64> {
    steps.iter().map(|k| 0.2 + k * std::f64::consts::FRAC_PI_4).collect()
}

#[test]
fn issue_6893_half_an_octagon_is_an_eight_sided_column() {
    let angles = octagon(&[0., 1., 2., 3.]);
    let column = faceted(&tangent_faces(&angles, &[0.; 4], &[0.; 4])).expect("faceted");
    let facets = column.out.faceted.expect("facets");
    assert_eq!(facets.faces, 8);
    assert!((facets.apothem - APOTHEM).abs() < 0.005, "{facets:?}");
    assert!((column.out.radius - APOTHEM / (PI / 8.).cos()).abs() < 0.005, "{}", column.out.radius);
    let off = column.out.axis_start[0] - CENTRE[0];
    assert!(off.abs() < 0.005 && (column.out.axis_start[1] - CENTRE[1]).abs() < 0.005);
}

#[test]
fn issue_6893_three_faces_of_an_octagon_turn_too_little() {
    // 90 degrees in all: a 135 degree bay window from outside, or a pier.
    let angles = octagon(&[0., 1., 2.]);
    assert!(faceted(&tangent_faces(&angles, &[0.; 3], &[0.; 3])).is_none());
    // Four turn 135 degrees: a column.
    let angles = octagon(&[0., 1., 2., 3.]);
    assert!(faceted(&tangent_faces(&angles, &[0.; 4], &[0.; 4])).is_some());
}

#[test]
fn issue_6893_irregular_turns_are_not_a_regular_polygon() {
    // Steps of 45, 30, 45 and 45 degrees, every face tangent to one circle.
    let degrees: [f64; 5] = [0., 45., 75., 120., 165.];
    let angles: Vec<f64> = degrees.iter().map(|d| 0.2 + d.to_radians()).collect();
    assert!(faceted(&tangent_faces(&angles, &[0.; 5], &[0.; 5])).is_none());
}

#[test]
fn issue_6893_a_face_off_the_common_apothem_is_not_a_polygon() {
    let angles = octagon(&[0., 1., 2., 3., 4.]);
    assert!(faceted(&tangent_faces(&angles, &[0.; 5], &[0.; 5])).is_some());
    // One face 5 cm out: the ring keeps it (15 % plus twice the tolerance),
    // the polygon's 2 cm does not.
    assert!(faceted(&tangent_faces(&angles, &[0., 0., 0.05, 0., 0.], &[0.; 5])).is_none());
}

#[test]
fn issue_6893_an_end_face_running_on_as_a_wall_is_not_a_side() {
    // The last face continues 1 m: a wall leaving a polygonal corner.
    let angles = octagon(&[0., 1., 2., 3.]);
    assert!(faceted(&tangent_faces(&angles, &[0.; 4], &[0., 0., 0., 1.])).is_none());
}

#[test]
fn issue_14048_three_faces_of_a_square_are_not_a_faceted_column() {
    // Ring links refuse a 90 degree turn, but rings about one centre join
    // without that test, so build the joined ring by hand: faces tangent to
    // the circle at 0, 90 and 180 degrees passed as a 4-sided "faceted"
    // column although faceted columns have six or more sides.
    let angles: Vec<f64> = (0..3).map(|i| 0.2 + i as f64 * std::f64::consts::FRAC_PI_2).collect();
    let (voxels, regions, params, plan, _) = rings_of(&tangent_faces(&angles, &[0.; 3], &[0.; 3]));
    let (.., octagon_rings) = rings_of(&tangent_faces(&octagon(&[0., 1., 2., 3.]), &[0.; 4], &[0.; 4]));
    let faces = angles
        .iter()
        .enumerate()
        .map(|(plane, &a)| {
            let mut face = octagon_rings[0].faces[0].clone();
            face.plane = plane;
            face.normal = [a.cos(), a.sin()];
            face.mid = [CENTRE[0] + APOTHEM * a.cos(), CENTRE[1] + APOTHEM * a.sin()];
            face
        })
        .collect();
    let square = Ring { faces, centre: CENTRE, apothem: APOTHEM };
    assert!(prism(&square, &regions, &voxels, &params, &plan).is_none());
}

#[test]
fn issue_14048_a_prism_and_a_tilted_round_fit_of_one_high_column_are_one_cylinder() {
    use crate::scan_segmentation::cylinder_merge::suppress_duplicates;
    use crate::scan_segmentation::report::{AxisOrientation, ScanCylinder};
    use crate::scan_segmentation::ScanSegmentationStats;
    // One r 0.5 m column 20..23 m up: a prism anchors its axis at plan height
    // 0, RANSAC 1.5 m along a 2 degree tilted axis. Their axis lines meet up
    // there, but 20 m below they are 0.7 m apart, so both were reported.
    let found = |start: Vec3, axis: Vec3, point_at: f64, voxels: u32, faceted: bool| {
        let at = |t: f64| -> Vec3 { std::array::from_fn(|k| start[k] + t * axis[k]) };
        let out = ScanCylinder {
            axis_start: at(0.),
            axis_end: at(3.),
            axis_direction: axis,
            radius: 0.5,
            length: 3.,
            height_range: [at(0.)[2], at(3.)[2]],
            arc_degrees: 360.,
            inlier_points: u64::from(voxels) * 10,
            inlier_voxels: voxels,
            rms_metres: 0.003,
            orientation: AxisOrientation::Vertical,
            faceted: faceted.then_some(ScanFacets { faces: 8, face_normal: [1., 0., 0.], apothem: 0.46 }),
        };
        Found { out, cylinder: Cylinder { point: at(point_at), axis, radius: 0.5 }, inliers: vec![voxels] }
    };
    let tilt = 2_f64.to_radians();
    let round = found([0., 0., 20.], [tilt.sin(), 0., tilt.cos()], 1.5, 100, false);
    let prism = found([0., 0., 20.], [0., 0., 1.], -20., 80, true);
    let mut stats = ScanSegmentationStats::default();
    let kept = suppress_duplicates(vec![prism, round], 0.2, 0.03, [0., 0., 1.], &mut stats);
    assert_eq!(kept.len(), 1);
    assert_eq!(stats.cylinders_rejected_as_duplicates, 1);
    assert!(kept[0].out.faceted.is_none(), "the better supported round fit stays");
}

#[test]
fn issue_14048_one_surface_found_twice_is_reported_once_with_a_non_zero_origin() {
    use crate::scan_segmentation::cylinder_merge::suppress_duplicates;
    use crate::scan_segmentation::report::{AxisOrientation, ScanCylinder};
    use crate::scan_segmentation::ScanSegmentationStats;
    // `relation` anchored each fit at the middle of its report, which is
    // shifted by `origin`, while the fit itself is not. With origin
    // (0, 0, 400) a prism and a 2 degree tilted round fit of one r 0.5 m
    // column 1..4 m up were 14 m apart, and with a georeferenced origin two
    // fits of a horizontal r 0.08 m pipe 0.05 degrees apart were 2.3 km
    // apart, so each surface was reported twice.
    struct Fit {
        start: Vec3,
        axis: Vec3,
        radius: f64,
        point_at: f64,
        voxels: u32,
        orientation: AxisOrientation,
        faceted: bool,
    }
    let found = |origin: Vec3, f: Fit| {
        let at = |t: f64| -> Vec3 { std::array::from_fn(|k| f.start[k] + t * f.axis[k]) };
        let shifted = |t: f64| -> Vec3 { std::array::from_fn(|k| at(t)[k] + origin[k]) };
        let out = ScanCylinder {
            axis_start: shifted(0.),
            axis_end: shifted(3.),
            axis_direction: f.axis,
            radius: f.radius,
            length: 3.,
            height_range: [shifted(0.)[2], shifted(3.)[2]],
            arc_degrees: 360.,
            inlier_points: u64::from(f.voxels) * 10,
            inlier_voxels: f.voxels,
            rms_metres: 0.003,
            orientation: f.orientation,
            faceted: f.faceted.then_some(ScanFacets { faces: 8, face_normal: [1., 0., 0.], apothem: 0.46 }),
        };
        Found { out, cylinder: Cylinder { point: at(f.point_at), axis: f.axis, radius: f.radius }, inliers: vec![f.voxels] }
    };
    let (tilt, skew) = (2_f64.to_radians(), 0.05_f64.to_radians());
    let vertical = AxisOrientation::Vertical;
    let horizontal = AxisOrientation::Horizontal;
    for origin in [[0., 0., 400.], [2_600_000., 1_200_000., 400.]] {
        let fits = [
            Fit { start: [0., 0., 1.], axis: [tilt.sin(), 0., tilt.cos()], radius: 0.5, point_at: 1.5, voxels: 100, orientation: vertical, faceted: false },
            Fit { start: [0., 0., 1.], axis: [0., 0., 1.], radius: 0.5, point_at: -1., voxels: 80, orientation: vertical, faceted: true },
            Fit { start: [1., 2., 1.5], axis: [1., 0., 0.], radius: 0.08, point_at: 1.5, voxels: 60, orientation: horizontal, faceted: false },
            Fit { start: [1., 2., 1.5], axis: [skew.cos(), skew.sin(), 0.], radius: 0.08, point_at: 0.5, voxels: 40, orientation: horizontal, faceted: false },
        ];
        let mut stats = ScanSegmentationStats::default();
        let kept = suppress_duplicates(fits.map(|f| found(origin, f)).into(), 0.2, 0.03, [0., 0., 1.], &mut stats);
        assert_eq!(kept.len(), 2, "origin {origin:?}: one column and one pipe");
        assert_eq!(stats.cylinders_rejected_as_duplicates, 2, "origin {origin:?}");
        assert_eq!(stats.cylinders_joined_across_gaps, 0, "origin {origin:?}");
    }
}
