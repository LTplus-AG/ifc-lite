// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
use super::*;
use crate::scan_segmentation::normals::unit;
use crate::scan_segmentation::voxel::VoxelGrid;
use crate::scan_segmentation::ScanSegmentationOptions;

#[test]
fn issue_14048_pools_strip_cut_partials_of_a_column_high_above_plan_zero() {
    // Two arcs of one r 0.5 m column 20..23 m up, each refused for its arc:
    // a ring seed's fit anchored at plan height 0 with its axis 2 degrees
    // off, and a RANSAC fit anchored at its samples. Their axis lines meet up
    // there but lie 0.75 m apart at height 0, where `pools` compared them, so
    // the column was never pooled and searched again.
    let params = ScanSegmentationOptions::default().validate().unwrap();
    let mut grid = VoxelGrid::new(&params);
    let arc = |from: f64| {
        (0..40).flat_map(move |i| {
            let a = (from + i as f64 * 1.5).to_radians();
            (0..300).flat_map(move |k| [0.5 * a.cos(), 0.5 * a.sin(), 20. + k as f64 * 0.01].map(|v| v as f32))
        })
    };
    let points: Vec<f32> = arc(10.).chain(arc(190.)).collect();
    grid.add(&points).unwrap();
    let voxels = grid.finish();
    let normal = voxels.means.iter().map(|m| unit([m[0], m[1], 0.]).unwrap()).collect();
    let normals = Normals { normal, curvature: vec![0.; voxels.len()] };
    let (upper, lower): (Vec<u32>, Vec<u32>) = (0..voxels.len() as u32).partition(|&i| voxels.means[i as usize][1] > 0.);
    assert!(upper.len() > 20 && lower.len() > 20, "premise: both arcs voxelised");
    let tilt = 2_f64.to_radians();
    let seeded = Cylinder { point: [-21.5 * tilt.tan(), 0., 0.], axis: [tilt.sin(), 0., tilt.cos()], radius: 0.5 };
    let sampled = Cylinder { point: [0., 0., 21.5], axis: [0., 0., 1.], radius: 0.5 };
    let pooled = pools(vec![(seeded, upper.clone()), (sampled, lower.clone())], &[], &voxels, &normals, &params);
    assert_eq!(pooled.len(), 1, "the two arcs are pooled");
    assert_eq!(pooled[0].0.len(), upper.len() + lower.len());
}
