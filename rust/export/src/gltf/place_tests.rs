// SPDX-License-Identifier: MPL-2.0
use super::*;

const P: [f32; 12] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 2.0, 0.0, 0.0, 0.0, 3.0];
const N: [f32; 12] = [0.0, 0.0, -1.0, 0.0, 0.0, -1.0, 0.0, 0.0, -1.0, 1.0, 0.0, 0.0];
const I: [u32; 6] = [0, 2, 1, 0, 1, 3];

fn meta(transform: [f64; 16]) -> InstanceMeta {
    InstanceMeta { transform, local_transform: None, canonical_transform: None, rep_identity: 7, instanceable: true }
}

/// `P` placed the way the baker does it: f64 matrix, f32 positions, swapped
/// corners when it mirrors.
fn bake(m: &[f64; 16], origin: [f64; 3]) -> (Vec<f32>, Vec<f32>, Vec<u32>) {
    let turn = |values: &[f32], point: bool| -> Vec<f32> {
        values.chunks(3).flat_map(|c| {
            let v = [c[0] as f64, c[1] as f64, c[2] as f64];
            let moved = if point { mat4::transform_point(m, v) } else {
                // Along an axis, so only the length needs mending after a scale.
                let n = mat4::transform_vector(m, v);
                n.map(|c| c / length(n))
            };
            std::array::from_fn::<f32, 3, _>(|k| (moved[k] - if point { origin[k] } else { 0.0 }) as f32)
        }).collect()
    };
    let mut indices = I.to_vec();
    if mirrors(m) {
        indices.chunks_mut(3).for_each(|t| t.swap(1, 2));
    }
    (turn(&P, true), turn(&N, false), indices)
}

fn check(m: [f64; 16], origin: [f64; 3], edit: impl Fn(&mut Vec<f32>)) -> bool {
    let frame = BakedFrame::new(MeshCoordinateSpace::RawIfc, [0.0; 3], None);
    let placement = frame.placement(&meta(m)).expect("a node can carry it");
    let (mut p, n, i) = bake(&m, origin);
    edit(&mut p);
    let source = Triangles { positions: &P, normals: &N, indices: &I, origin: [0.0; 3] };
    let placed = Triangles { positions: &p, normals: &n, indices: &i, origin };
    is_copy(source, placed, &placement)
}

const TURNED: [f64; 16] =
    [0.0, -1.0, 0.0, 70.3, 1.0, 0.0, 0.0, -12.7, 0.0, 0.0, 1.0, 3.1, 0.0, 0.0, 0.0, 1.0];
const MIRRORED: [f64; 16] =
    [-1.0, 0.0, 0.0, 70.3, 0.0, 1.0, 0.0, -12.7, 0.0, 0.0, 1.0, 3.1, 0.0, 0.0, 0.0, 1.0];

#[test]
fn turned_moved_and_mirrored_copies_are_copies() {
    for m in [TURNED, MIRRORED] {
        assert!(check(m, [0.0; 3], |_| ()));
        assert!(check(m, [70.0, -12.0, 3.0], |_| ()));
    }
}

#[test]
fn a_clipped_or_shifted_copy_is_not() {
    // Same counts, one corner a tenth of a millimetre off.
    assert!(!check(TURNED, [0.0; 3], |p| p[4] += 1e-4));
    assert!(!check(MIRRORED, [70.0, -12.0, 3.0], |p| p[9] -= 1e-4));
}

#[test]
fn a_node_does_not_carry_shear() {
    let frame = BakedFrame::new(MeshCoordinateSpace::RawIfc, [0.0; 3], None);
    let mut sheared = mat4::IDENTITY;
    sheared[1] = 0.5;
    let mut flat = mat4::IDENTITY;
    flat[10] = 0.0;
    assert!(frame.placement(&meta(sheared)).is_none());
    assert!(frame.placement(&meta(flat)).is_none());
    assert!(frame.placement(&meta(mat4::IDENTITY)).is_some());
    let fixed = InstanceMeta { instanceable: false, ..meta(mat4::IDENTITY) };
    assert!(frame.placement(&fixed).is_none());
}

#[test]
fn copies_of_every_size_are_copies() {
    // Scaled along the shape's own axes, then turned.
    for m in [TURNED, MIRRORED] {
        for scale in [[0.3; 3], [2.0, 0.5, 7.25]] {
            let mut sized = m;
            (0..3).for_each(|r| (0..3).for_each(|c| sized[r * 4 + c] *= scale[c]));
            assert!(check(sized, [0.0; 3], |_| ()));
            assert!(!check(sized, [0.0; 3], |p| p[4] += 1e-4));
        }
    }
}

#[test]
fn a_mapping_far_from_the_product_may_round_once_more() {
    let frame = BakedFrame::new(MeshCoordinateSpace::RawIfc, [0.0; 3], None);
    let mapped = |x: f64| {
        let mut m = mat4::IDENTITY;
        m[3] = x;
        frame.placement(&InstanceMeta { local_transform: Some(m), ..meta(TURNED) }).unwrap().via
    };
    assert_eq!((mapped(-80.0), mapped(999.0)), (80.0, 999.0));
    // From 1 km on the move is kept in f64 and allows nothing extra.
    assert_eq!((mapped(1000.0), mapped(5e6)), (0.0, 0.0));
}
