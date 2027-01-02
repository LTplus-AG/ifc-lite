// SPDX-License-Identifier: MPL-2.0
use super::*;

fn source(points: Vec<Vec<f64>>) -> ImportedSource {
    ImportedSource::Mesh(RawMesh {
        points, face_vertex_indices: vec![0., 1., 2.], face_vertex_counts: None, normals: None,
    })
}

fn shift(x: f64) -> Matrix {
    [1.,0.,0.,0., 0.,1.,0.,0., 0.,0.,1.,0., x,0.,0.,1.]
}

#[test]
fn twenty_thousand_spokes_keep_their_own_positions_and_drop_aliases_16156() {
    let mesh = source(vec![vec![0.,0.,0.], vec![1.,0.,0.], vec![0.,0.,1.]]);
    let mut seen = Placements::default();
    for i in 0..20_000 {
        let (s, c) = (std::f64::consts::TAU * f64::from(i) / 20_000.).sin_cos();
        let rotation = [c,s,0.,0., -s,c,0.,0., 0.,0.,1.,0., 0.,0.,0.,1.];
        assert!(seen.admit("fin".into(), Some(rotation), Some(&mesh)).unwrap());
        assert!(!seen.admit("fin".into(), Some(rotation), Some(&mesh)).unwrap());
    }
}

#[test]
fn large_mesh_roundoff_aliases_fit_the_comparison_budget_16156() {
    let mesh = source((0..50_000).map(|i| vec![f64::from(i), 0., 1.]).collect());
    let mut seen = Placements::default();
    assert!(seen.admit("rail".into(), Some(shift(0.3)), None).unwrap());
    for _ in 0..4_000 {
        assert!(!seen.admit("rail".into(), Some(shift(0.1 + 0.2)), Some(&mesh)).unwrap());
    }
}

#[test]
fn box_corner_off_a_diagonal_is_not_proof_of_a_distinct_part_16156() {
    let mesh = source(vec![vec![0.,0.,0.], vec![1.,1.,0.], vec![1.,1.,1.]]);
    let mut seen = Placements::default();
    assert!(seen.admit("panel".into(), None, None).unwrap());
    let mut shear = shift(0.);
    shear[0] = 2.;
    shear[4] = -1.;
    assert!(!seen.admit("panel".into(), Some(shear), Some(&mesh)).unwrap());
    shear[8] = 0.000002;
    assert!(seen.admit("panel".into(), Some(shear), Some(&mesh)).unwrap());
}

#[test]
fn exhausted_comparison_budget_keeps_unproven_occurrences_16156() {
    let mesh = source(vec![vec![0.,0.,0.], vec![1.,0.,0.], vec![0.,1.,0.]]);
    let mut seen = Placements::default();
    assert!(seen.admit("wall".into(), None, None).unwrap());
    seen.comparisons = MAX_WORK - 4;
    // The first corner matches. The rest of the check would exceed the budget.
    assert!(seen.admit("wall".into(), Some(shift(0.0000001)), Some(&mesh)).unwrap());
    assert!(seen.admit("wall".into(), Some(shift(1.)), Some(&mesh)).unwrap());
}

#[test]
fn aliases_meet_across_the_cell_border_at_zero_16156() {
    // The sampled corner (1, 0, 0) lands just below zero, then just above it.
    let mesh = source(vec![vec![0.,0.,0.], vec![1.,0.,0.], vec![0.,0.5,0.]]);
    for (first, second) in [(-1.0000003, -0.9999997), (-0.9999997, -1.0000003)] {
        let mut seen = Placements::default();
        assert!(seen.admit("slat".into(), Some(shift(first)), None).unwrap());
        assert!(!seen.admit("slat".into(), Some(shift(second)), Some(&mesh)).unwrap());
        assert!(seen.admit("slat".into(), Some(shift(second + 0.000004)), Some(&mesh)).unwrap());
    }
}

#[test]
fn negative_zero_is_the_same_cell_as_zero_16156() {
    assert_eq!(cell_key([-0., 0., -0.]), cell_key([0., -0., 0.]));
    assert_ne!(cell_key([-1., 0., 0.]), cell_key([1., 0., 0.]));
}
