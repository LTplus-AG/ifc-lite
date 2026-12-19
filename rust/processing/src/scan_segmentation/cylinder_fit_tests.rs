// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::*;

/// Points on a circle of radius `r` about (cx, cy) over `arc` radians, with a
/// fixed alternating radial perturbation of `wobble`.
fn arc_points(cx: f64, cy: f64, r: f64, arc: f64, n: usize, wobble: f64) -> Vec<[f64; 2]> {
    (0..n)
        .map(|i| {
            let angle = arc * i as f64 / (n - 1) as f64;
            let radius = r + if i % 2 == 0 { wobble } else { -wobble };
            [cx + radius * angle.cos(), cy + radius * angle.sin()]
        })
        .collect()
}

#[test]
fn issue_6870_circle_fit_recovers_centre_and_radius_from_a_partial_arc() {
    let (centre, radius) = fit_circle(&arc_points(4.5, 2.5, 0.3, 100_f64.to_radians(), 60, 0.002)).unwrap();
    assert!((centre[0] - 4.5).abs() < 2e-3 && (centre[1] - 2.5).abs() < 2e-3, "{centre:?}");
    assert!((radius - 0.3).abs() < 1e-3, "{radius}");
}

#[test]
fn issue_6870_axis_is_the_direction_all_normals_are_perpendicular_to() {
    let tilt = 0.2_f64;
    let axis = [tilt.sin(), 0., tilt.cos()];
    let (u, v) = plane_basis(axis);
    let normals = (0..40).map(|i| {
        let a = i as f64 * 0.05;
        std::array::from_fn(|k| a.cos() * u[k] + a.sin() * v[k])
    });
    let found = axis_from_normals(normals).unwrap();
    assert!(dot(found, axis).abs() > 1. - 1e-9, "{found:?}");
    // Parallel normals (a plane strip) define no axis.
    assert!(axis_from_normals((0..10).map(|_| [1., 0., 0.])).is_none());
}

#[test]
fn issue_6870_a_sphere_fits_sphere_points_and_not_a_long_cylinder() {
    let sphere: Vec<Vec3> = (0..400)
        .map(|i| {
            let z = -1. + 2. * (i as f64 + 0.5) / 400.;
            let a = i as f64 * 2.399_963; // golden angle
            let r = (1. - z * z).sqrt();
            [1. + 0.25 * r * a.cos(), 2. + 0.25 * r * a.sin(), 3. + 0.25 * z]
        })
        .collect();
    assert!(sphere_rms(&sphere).unwrap() < 1e-9);
    let column: Vec<Vec3> = (0..400).map(|i| {
        let a = i as f64 * 0.7;
        [0.3 * a.cos(), 0.3 * a.sin(), i as f64 * 0.007]
    }).collect();
    assert!(sphere_rms(&column).unwrap() > 0.1, "a 2.8 m column is far from any sphere");
}

#[test]
fn issue_6870_arc_coverage_measures_the_widest_gap() {
    let cylinder = Cylinder { point: [0.; 3], axis: [0., 0., 1.], radius: 1. };
    let (u, v) = plane_basis(cylinder.axis);
    let ring = |from: f64, to: f64| {
        (0..200).map(move |i| {
            let a = (from + (to - from) * i as f64 / 199.).to_radians();
            std::array::from_fn(|k| a.cos() * u[k] + a.sin() * v[k])
        })
    };
    assert!((arc_degrees(&cylinder, ring(0., 359.)) - 360.).abs() <= 5.);
    let sixty = arc_degrees(&cylinder, ring(10., 70.));
    assert!((55. ..=70.).contains(&sixty), "{sixty}");
    // Two opposite 30 degree patches leave two 150 degree gaps: 210 covered.
    let split = arc_degrees(&cylinder, ring(0., 30.).chain(ring(180., 210.)));
    assert!((200. ..=220.).contains(&split), "{split}");
}

/// Voxels of a whole vertical r 0.3 m, 2 m surface about the z axis, with
/// radial normals, and the default parameters.
fn column() -> (VoxelSet, Normals, crate::scan_segmentation::options::Params) {
    use crate::scan_segmentation::voxel::VoxelGrid;
    let params = crate::scan_segmentation::ScanSegmentationOptions::default().validate().unwrap();
    let mut grid = VoxelGrid::new(&params);
    let points: Vec<f32> = (0..189)
        .flat_map(|i| {
            let a = i as f64 / 189. * std::f64::consts::TAU;
            (0..200).flat_map(move |k| [0.3 * a.cos(), 0.3 * a.sin(), k as f64 * 0.01].map(|v| v as f32))
        })
        .collect();
    grid.add(&points).unwrap();
    let voxels = grid.finish();
    let normal = voxels.means.iter().map(|m| unit([m[0], m[1], 0.]).unwrap()).collect();
    let curvature = vec![0.; voxels.len()];
    (voxels, Normals { normal, curvature }, params)
}

#[test]
fn issue_14048_ransac_judges_voxels_without_a_normal_on_distance_alone() {
    // Plane borders without a normal (zero vector, infinite curvature) reach
    // ring groups and pools; RANSAC scored every one a miss, as if it pointed
    // 90 degrees off radial, while `refine` counts it.
    let (voxels, mut normals, params) = column();
    for k in (0..voxels.len()).step_by(2) {
        normals.normal[k] = [0.; 3];
        normals.curvature[k] = f64::INFINITY;
    }
    let members: Vec<u32> = (0..voxels.len() as u32).collect();
    let c = params.cylinders.as_ref().unwrap();
    let (cylinder, share) = ransac(&members, &voxels, &normals, c, 2. * voxels.size, params.distance).expect("candidate");
    assert!((cylinder.radius - 0.3).abs() < 0.02, "{}", cylinder.radius);
    assert!(share > 0.9, "share {share}");
}

#[test]
fn issue_14048_a_seed_that_does_not_refit_leaves_the_group_to_ransac() {
    use crate::scan_segmentation::cylinder::detect_seeded;
    use crate::scan_segmentation::ScanSegmentationStats;
    // A ring centre 5 m off the surface: the seed fits no voxel. The search
    // stopped there, never drawing a candidate from the group itself.
    let (voxels, normals, params) = column();
    let members: Vec<u32> = (0..voxels.len() as u32).collect();
    let seed = Cylinder { point: [5., 0., 0.], axis: [0., 0., 1.], radius: 0.3 };
    let planar = vec![false; voxels.len()];
    let mut stats = ScanSegmentationStats::default();
    let found = detect_seeded(&voxels, &normals, &planar, &params, vec![(members, seed)], &mut stats);
    assert_eq!(found.len(), 1, "{stats:?}");
    assert!((found[0].out.radius - 0.3).abs() < 0.02, "{}", found[0].out.radius);
    assert!(stats.cylinder_refits_failed >= 1, "the seed's refit failure is still counted");
}

#[test]
fn issue_14048_a_seed_under_the_inlier_share_leaves_the_group_to_ransac() {
    use crate::scan_segmentation::cylinder::detect_seeded;
    use crate::scan_segmentation::voxel::VoxelGrid;
    use crate::scan_segmentation::ScanSegmentationStats;
    // A group holding a short r 0.3 m column at x = 0 and a tall one at
    // x = 3, seeded with the short one's axis. The seed refits, but to under
    // `min_fraction` of the group, and the search stopped there instead of
    // drawing a candidate from the group itself.
    let params = crate::scan_segmentation::ScanSegmentationOptions::default().validate().unwrap();
    let mut grid = VoxelGrid::new(&params);
    let ring = |cx: f64, layers: usize| {
        (0..189).flat_map(move |i| {
            let a = i as f64 / 189. * std::f64::consts::TAU;
            (0..layers).flat_map(move |k| [cx + 0.3 * a.cos(), 0.3 * a.sin(), k as f64 * 0.01].map(|v| v as f32))
        })
    };
    let points: Vec<f32> = ring(0., 50).chain(ring(3., 200)).collect();
    grid.add(&points).unwrap();
    let voxels = grid.finish();
    let centre = |m: &[f64; 3]| if m[0] > 1.5 { 3. } else { 0. };
    let normal = voxels.means.iter().map(|m| unit([m[0] - centre(m), m[1], 0.]).unwrap()).collect();
    let normals = Normals { normal, curvature: vec![0.; voxels.len()] };
    let members: Vec<u32> = (0..voxels.len() as u32).collect();
    let short = members.iter().filter(|&&i| voxels.means[i as usize][0] < 1.5).count();
    let c = params.cylinders.as_ref().unwrap();
    assert!((short as f64) < c.min_fraction * members.len() as f64, "premise: the seed's column is under the share");
    let seed = Cylinder { point: [0., 0., 0.], axis: [0., 0., 1.], radius: 0.3 };
    let planar = vec![false; voxels.len()];
    let mut stats = ScanSegmentationStats::default();
    let found = detect_seeded(&voxels, &normals, &planar, &params, vec![(members, seed)], &mut stats);
    assert!(stats.cylinder_candidates_below_share >= 1, "the seed's share failure is still counted: {stats:?}");
    let tall = found.iter().find(|f| (f.out.axis_start[0] - 3.).abs() < 0.05);
    assert!(tall.is_some_and(|f| (f.out.radius - 0.3).abs() < 0.02), "RANSAC finds the tall column: {stats:?}");
}
