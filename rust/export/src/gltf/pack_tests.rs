// SPDX-License-Identifier: MPL-2.0
use super::*;

const TRI: [f32; 9] = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 2.0, 0.5];
const UP: [f32; 9] = [0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0];

fn source<'a>(positions: &'a [f32], normals: &'a [f32], indices: &'a [u32], origin: [f64; 3]) -> Source<'a> {
    Source { positions, normals, indices, uvs: None, origin, zup: true }
}

fn floats(bytes: &[u8]) -> Vec<f32> {
    bytes.chunks_exact(4).map(|b| f32::from_le_bytes(b.try_into().unwrap())).collect()
}

/// Corner positions in triangle order, Y-up and absolute.
fn corners(p: &Packed) -> Vec<[f64; 3]> {
    let (values, mut out) = (floats(&p.vertex), Vec::new());
    let (mut first, mut index) = (0usize, 0usize);
    for part in &p.parts {
        for i in 0..part.indices as usize {
            let at = (index + i) * 2;
            let v = u16::from_le_bytes([p.index[at], p.index[at + 1]]) as usize;
            assert!(v < part.vertices as usize && v < 65_535);
            out.push(std::array::from_fn(|k| p.origin[k] + values[first + v * 3 + k] as f64));
        }
        first += part.vertices as usize * 6;
        index += part.indices as usize;
    }
    out
}

#[test]
fn a_shape_near_its_origin_keeps_its_positions_bit_for_bit() {
    let p = Packed::new(source(&TRI, &UP, &[0, 1, 2], [500.1, 2.0, 3.0]), false).unwrap();
    assert_eq!(p.origin, [500.1, 3.0, -2.0]);
    assert_eq!(floats(&p.vertex)[..9], [0.0, 0.0, -0.0, 1.0, 0.0, -0.0, 0.0, 0.5, -2.0]);
    assert_eq!(floats(&p.vertex)[9..12], [0.0, 1.0, -0.0]);
    assert_eq!((p.parts[0].min, p.parts[0].max), ([0.0, 0.0, -2.0], [1.0, 0.5, 0.0]));
}

#[test]
fn a_shape_far_from_its_origin_gets_its_own_and_loses_nothing() {
    let far: Vec<f32> = TRI.chunks(3).flat_map(|c| [c[0] + 4096.0, c[1] - 900.0, c[2]]).collect();
    let p = Packed::new(source(&far, &UP, &[0, 1, 2], [0.0; 3]), false).unwrap();
    assert!(p.origin.iter().all(|c| (c * 8.0).fract() == 0.0));
    assert!(floats(&p.vertex)[..9].iter().all(|c| c.abs() <= 2.0));
    let want: Vec<[f64; 3]> = far.chunks(3).map(|c| [c[0] as f64, c[2] as f64, -c[1] as f64]).collect();
    assert_eq!(corners(&p), want);
}

#[test]
fn equal_shapes_at_different_places_have_the_same_content() {
    let at = |d: f32| -> Vec<f32> { TRI.chunks(3).flat_map(|c| [c[0] + d, c[1], c[2]]).collect() };
    let (a, b) = (at(64.0), at(128.0));
    let a = Packed::new(source(&a, &UP, &[0, 1, 2], [0.0; 3]), false).unwrap();
    let b = Packed::new(source(&b, &UP, &[0, 1, 2], [0.0; 3]), false).unwrap();
    assert_eq!(a.content_key(), b.content_key());
    assert_eq!(b.origin[0] - a.origin[0], 64.0);
    let c = Packed::new(source(&TRI, &UP, &[0, 2, 1], [0.0; 3]), false).unwrap();
    assert_ne!(a.content_key(), c.content_key());
}

#[test]
fn equal_meshes_stay_equal_wherever_their_origins_lie() {
    // Five metres from its own origin, and that off any grid.
    let off: Vec<f32> = TRI.chunks(3).flat_map(|c| [c[0] + 5.3, c[1], c[2]]).collect();
    let pack = |x: f64| Packed::new(source(&off, &UP, &[0, 1, 2], [x, 0.0, 0.0]), false).unwrap();
    let (a, b) = (pack(0.0), pack(2_600_000.1));
    assert_eq!(a.content_key(), b.content_key());
    assert!((b.origin[0] - a.origin[0] - 2_600_000.1).abs() < 1e-9);
}

#[test]
fn any_changed_bit_changes_the_content() {
    let key = |p: &[f32; 9], n: &[f32; 9]| Packed::new(source(p, n, &[0, 1, 2], [0.0; 3]), false).unwrap().content_key();
    let (mut moved, mut turned) = (TRI, UP);
    moved[7] = f32::from_bits(moved[7].to_bits() ^ 1);
    turned[5] = -1.0;
    let base = key(&TRI, &UP);
    assert_eq!(base, key(&TRI.clone(), &UP.clone()));
    assert!(base != key(&moved, &UP) && base != key(&TRI, &turned));
}

#[test]
fn more_than_65535_vertices_become_several_primitives() {
    // A strip of separate triangles, each with its own three vertices.
    let count = 30_000usize;
    let positions: Vec<f32> = (0..count * 3).flat_map(|v| [v as f32, (v % 7) as f32, (v % 3) as f32]).collect();
    let normals: Vec<f32> = (0..count * 3).flat_map(|_| [0.0, 0.0, 1.0]).collect();
    let indices: Vec<u32> = (0..count as u32 * 3).collect();
    let p = Packed::new(source(&positions, &normals, &indices, [0.0; 3]), false).unwrap();
    assert!(p.parts.len() > 1);
    assert_eq!(p.triangles(), count);
    let want: Vec<[f64; 3]> =
        positions.chunks(3).map(|c| [c[0] as f64, c[2] as f64, -c[1] as f64]).collect();
    assert_eq!(corners(&p), want);
}

#[test]
fn quantized_positions_stay_within_half_a_step() {
    let p = Packed::new(source(&TRI, &UP, &[0, 1, 2], [0.0; 3]), true).unwrap();
    let (center, half) = p.dequant.unwrap();
    let shorts: Vec<i16> = p.vertex.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]])).collect();
    for (v, c) in TRI.chunks(3).enumerate() {
        let want = [c[0] as f64, c[2] as f64, -c[1] as f64];
        for k in 0..3 {
            let got = center[k] + half[k] * shorts[v * 4 + k] as f64 / 32767.0;
            assert!((got - want[k]).abs() <= half[k] / 32767.0, "vertex {v} axis {k}");
        }
    }
    assert_eq!(p.vertex.len(), 3 * 8 * 2);
}

#[test]
fn broken_meshes_are_not_packed() {
    assert!(Packed::new(source(&TRI, &UP, &[0, 1, 3], [0.0; 3]), false).is_none());
    assert!(Packed::new(source(&TRI, &UP[..6], &[0, 1, 2], [0.0; 3]), false).is_none());
    assert!(Packed::new(source(&TRI, &UP, &[], [0.0; 3]), false).is_none());
}
