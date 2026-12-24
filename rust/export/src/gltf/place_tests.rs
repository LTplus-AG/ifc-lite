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

/// Under mappings that move by `steps` one after the other, rounded to f32
/// after each as meshing does, then placed by `TURNED` with one corner off.
fn check_mapped(steps: &[f64], off: f32) -> bool {
    let mut points = P;
    let mut mapping = mat4::IDENTITY;
    for x in steps {
        points.iter_mut().step_by(3).for_each(|p| *p = (*p as f64 + x) as f32);
        mapping[3] += x;
    }
    let frame = BakedFrame::new(MeshCoordinateSpace::RawIfc, [0.0; 3], None);
    let at = frame.placement(&InstanceMeta { local_transform: Some(mapping), ..meta(TURNED) }).unwrap();
    let mut p: Vec<f32> = points.chunks(3).flat_map(|c| {
        mat4::transform_point(&TURNED, [c[0] as f64, c[1] as f64, c[2] as f64]).map(|v| v as f32)
    }).collect();
    p[4] += off;
    let (_, n, i) = bake(&TURNED, [0.0; 3]);
    let source = Triangles { positions: &P, normals: &N, indices: &I, origin: [0.0; 3] };
    is_copy(source, Triangles { positions: &p, normals: &n, indices: &i, origin: [0.0; 3] }, &at)
}

#[test]
fn a_copy_under_mappings_gets_no_wider_limit() {
    assert!(check_mapped(&[], 0.0) && check_mapped(&[20.0], 0.0) && check_mapped(&[50.0, -50.0], 0.0));
    // Out and back adds up to no move. The vertices were rounded on the way,
    // but a cut of a tenth of a millimetre must not pass as that rounding.
    for steps in [&[][..], &[20.0], &[50.0, -50.0], &[999.0, -999.0]] {
        assert!(!check_mapped(steps, 1e-4), "{steps:?}");
    }
}

#[test]
fn a_use_puts_scale_and_origin_into_the_node() {
    // Turned a quarter about z, or mirrored in x; 2,600 km out, off any grid.
    let origin = [2_600_000.1, -40.3, 7.7];
    let scale = [3.0, 0.2, 1.0];
    for m in [TURNED, MIRRORED] {
        let at = Placement::of_use(&m, scale, origin);
        let v = [0.5, 2.0, -3.0];
        let want = mat4::transform_point(&m, std::array::from_fn(|k| scale[k] * (origin[k] + v[k])));
        let got = mat4::transform_point(&at.matrix, frame::zup_to_yup(v));
        let off = length(std::array::from_fn(|k| got[k] - frame::zup_to_yup(want)[k]));
        assert!(off < 1e-8, "{off}");
        assert_eq!(mirrors(&at.matrix), mirrors(&m));
        assert_eq!(at.matrix[12..], [0.0, 0.0, 0.0, 1.0]);
    }
}
