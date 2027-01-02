// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// #16156. One f32 step at this distance is 250 mm.
use ifc_lite_imported_geometry::{
    execute, plan, stage_transform, ImportIdentity, ImportedDefinition, ImportedOutput,
    ImportedSource, RawMatrix, RawMesh,
};

const FAR: f64 = 2_600_000.0;

fn shift(x: f64) -> RawMatrix {
    vec![
        vec![1., 0., 0., 0.],
        vec![0., 1., 0., 0.],
        vec![0., 0., 1., 0.],
        vec![x, 0., 0., 1.],
    ]
}

fn triangle(x: f64) -> RawMesh {
    RawMesh {
        points: vec![vec![x, 0., 0.], vec![x + 1., 0., 0.], vec![x, 1., 0.]],
        face_vertex_indices: vec![0., 1., 2.],
        face_vertex_counts: None,
        normals: None,
    }
}

fn placed(source: ImportedSource, transform_stack: Vec<RawMatrix>) -> ImportedOutput {
    let op = plan(ImportedDefinition {
        identity: ImportIdentity::default(),
        source,
        transform_stack,
    });
    execute(&op).unwrap().output().clone()
}

#[test]
fn two_placements_keep_the_fraction_of_the_parent() {
    let stack = vec![shift(FAR + 0.125), shift(-FAR)];
    let ImportedOutput::Mesh(mesh) = placed(ImportedSource::Mesh(triangle(0.)), stack) else {
        panic!("expected a mesh");
    };
    assert_eq!(mesh.positions, [0.125, 0., 0., 1.125, 0., 0., 0.125, 0., -1.]);
}

#[test]
fn three_exact_inputs_must_not_round_the_intermediate_product_to_identity() {
    let stack = vec![shift(FAR), shift(0.125), shift(-FAR)];
    assert_eq!(stage_transform(&stack, true).unwrap()[12], 0.125);
    let ImportedOutput::Mesh(mesh) = placed(ImportedSource::Mesh(triangle(0.)), stack) else {
        panic!("expected a mesh");
    };
    assert_eq!(mesh.positions[0], 0.125);
    assert!(stage_transform(&[shift(FAR), shift(-FAR)], true).is_none());
}

#[test]
fn thirty_degree_rotation_cancels_the_long_arm_before_rounding() {
    let c = 3_f64.sqrt() / 2.;
    let rotate = vec![
        vec![c, 0.5, 0., 0.],
        vec![-0.5, c, 0., 0.],
        vec![0., 0., 1., 0.],
        vec![-FAR * c, -FAR / 2., 0., 1.],
    ];
    let stack = vec![rotate, shift(FAR)];
    let ImportedOutput::Mesh(mesh) = placed(ImportedSource::Mesh(triangle(0.)), stack) else {
        panic!("expected a mesh");
    };
    let c = c as f32;
    assert_eq!(mesh.positions, [0., 0., 0., c, 0., -0.5, -0.5, 0., -c]);
    assert_eq!(mesh.normals, [0., 1., 0.].repeat(3));
}

#[test]
fn mirrored_far_points_preserve_winding_and_authored_normals() {
    let mut mirror = shift(FAR + 0.125);
    mirror[0][0] = -1.;
    let mut raw = triangle(FAR);
    raw.normals = Some(vec![vec![0., 0., 1.]; 3]);
    let ImportedOutput::Mesh(mesh) = placed(ImportedSource::Mesh(raw), vec![mirror]) else {
        panic!("expected a mesh");
    };
    assert_eq!(mesh.positions, [0.125, 0., 0., -0.875, 0., 0., 0.125, 0., -1.]);
    assert_eq!(mesh.indices, [0, 1, 2]);
    // The authored normal opposes the reflected face. Recomputing it would reverse it.
    assert_eq!(mesh.normals, [0., 1., 0.].repeat(3));
}

#[test]
fn cloud_bounds_follow_the_returned_points_after_cancellation() {
    let source = ImportedSource::Points(vec![FAR + 0.125, 2., 3., FAR + 0.375, 4., 1.]);
    let ImportedOutput::Points(cloud) = placed(source, vec![shift(-FAR)]) else {
        panic!("expected a point cloud");
    };
    assert_eq!(cloud.positions, [0.125, 3., -2., 0.375, 1., -4.]);
    assert_eq!(cloud.min, [0.125, 1., -4.]);
    assert_eq!(cloud.max, [0.375, 3., -2.]);
}

#[test]
fn normal_keeps_the_small_component_of_a_nearly_identity_shear() {
    let mut shear = shift(0.);
    let delta = 2_f64.powi(-25);
    shear[0][1] = 1. + delta;
    let mut raw = triangle(0.);
    raw.normals = Some(vec![vec![1., 1., 0.]; 3]);
    let ImportedOutput::Mesh(mesh) = placed(ImportedSource::Mesh(raw), vec![shear]) else {
        panic!("expected a mesh");
    };
    // Inverse transpose sends (1, 1, 0) to (-delta, 1, 0).
    assert_eq!(mesh.normals[0], -delta as f32);
}
