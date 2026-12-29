// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::super::{MeshCollection, MeshDataJs};
use super::*;
use super::weld::orient::oct_encode;
use ifc_lite_geometry::Mesh;

/// A flat-shaded axis box (24 corners, 12 triangles) of size `s` at `origin`
/// (IFC Z-up input; `MeshDataJs::new` swaps to Y-up).
fn flat_box(id: u32, origin: [f64; 3], s: f32) -> MeshDataJs {
    let faces: [([f32; 3], [[f32; 3]; 4]); 6] = [
        ([0.0, 0.0, -1.0], [[0.0, 0.0, 0.0], [s, 0.0, 0.0], [s, s, 0.0], [0.0, s, 0.0]]),
        ([0.0, 0.0, 1.0], [[0.0, 0.0, s], [s, 0.0, s], [s, s, s], [0.0, s, s]]),
        ([0.0, -1.0, 0.0], [[0.0, 0.0, 0.0], [s, 0.0, 0.0], [s, 0.0, s], [0.0, 0.0, s]]),
        ([0.0, 1.0, 0.0], [[0.0, s, 0.0], [s, s, 0.0], [s, s, s], [0.0, s, s]]),
        ([-1.0, 0.0, 0.0], [[0.0, 0.0, 0.0], [0.0, s, 0.0], [0.0, s, s], [0.0, 0.0, s]]),
        ([1.0, 0.0, 0.0], [[s, 0.0, 0.0], [s, s, 0.0], [s, s, s], [s, 0.0, s]]),
    ];
    let mut mesh = Mesh::default();
    for (n, quad) in faces {
        let base = (mesh.positions.len() / 3) as u32;
        for p in quad {
            mesh.positions.extend_from_slice(&p);
            mesh.normals.extend_from_slice(&n);
        }
        mesh.indices.extend_from_slice(&[base, base + 1, base + 2, base, base + 2, base + 3]);
    }
    mesh.origin = origin;
    MeshDataJs::new(id, "IfcWall".to_string(), mesh, [0.5, 0.25, 0.75, 1.0])
}

#[test]
fn salt_and_oct_match_the_renderer() {
    assert_eq!(color_salt(&[1.0, 0.0, 0.0, 1.0]), 163);
    assert_eq!(color_salt(&[0.5, 0.25, 0.75, 1.0]), 201);
    assert_eq!(color_salt(&[0.8, 0.8, 0.8, 1.0]), 124);
    // octEncode(0,0,-1) -> (255,255); (0,1,0) -> (128,255).
    assert_eq!(oct_encode(0.0, 0.0, -1.0), 0xFFFF);
    assert_eq!(oct_encode(0.0, 1.0, 0.0), (128 << 8) | 255);
}

/// A flat box welds its 24 corners to its 8 positions, plus two lead vertices: `flat_box` starts three
/// faces at the origin corner, whose shared vertex can lead only one of them.
#[test]
fn a_flat_box_welds_to_its_corners_and_two_lead_vertices() {
    let mut c = MeshCollection::new();
    c.add(flat_box(7, [1.0, 2.0, 3.0], 1.0));
    let b = c.encode_records(32.0);
    assert_eq!(b.mesh_count(), 1);
    assert_eq!(b.records.len(), 10 * 12);
    assert_eq!(b.indices.len(), 36);
    assert_eq!(b.totals, [24.0, 12.0, 10.0, 12.0]);
    // Y-up world bounds: origin (1,2,3) Z-up -> (1,3,-2); box spans y in [3,4], z in [-3,-2].
    assert_eq!(b.bounds, vec![1.0, 3.0, -3.0, 2.0, 4.0, -2.0]);
    // Every lane carries the id and the salt.
    for r in b.records.chunks_exact(12) {
        assert_eq!(u32::from_le_bytes([r[8], r[9], r[10], r[11]]), 7 | (201 << 24));
    }
    // Dequantized positions are the corners, exactly (they lie on the lattice).
    let cell_q = 32 * 1024;
    for r in b.records.chunks_exact(12) {
        for axis in 0..3 {
            let q = u16::from_le_bytes([r[axis * 2], r[axis * 2 + 1]]) as f64;
            let world = (b.windows[axis] + q) * step_of(b.table[5]);
            assert!(world == b.bounds[axis] || world == b.bounds[axis + 3]);
        }
    }
    assert_eq!(b.windows[0] as i64, -cell_q / 2);
    assert_eq!(b.table[5], BASE_LEVEL);
    // The encoded mesh's arrays were taken.
    assert!(c.meshes[0].positions.is_empty() && c.meshes[0].indices.is_empty());
}

/// Every box face, across all twelve hard edges, reads its own authored normal from the vertex that
/// leads it, although each of the eight welded vertices is shared by three faces.
#[test]
fn every_box_face_reads_its_authored_normal() {
    let (source, b) = encode_one(flat_box(1, [0.0, 0.0, 0.0], 2.0));
    assert_eq!(b.table[2], 10, "eight positions, two lead vertices at the corner three faces start at");
    assert_orientation_parity(&source, &b, 0);
    for t in b.indices.chunks_exact(3) {
        let lead = record(&b, t[0] as usize);
        assert!(lead.flat, "a flat face is led by a vertex with the flat bit");
    }
}

#[test]
fn oversized_and_textured_meshes_stay_on_the_f32_path() {
    let mut c = MeshCollection::new();
    c.add(flat_box(1, [0.0, 0.0, 0.0], 200.0));
    let mut textured = flat_box(2, [0.0, 0.0, 0.0], 1.0);
    textured.uvs = vec![0.0; 48];
    c.add(textured);
    c.add(flat_box(3, [0.0, 0.0, 0.0], 1.0));
    let b = c.encode_records(32.0);
    assert_eq!(b.mesh_count(), 1);
    assert_eq!(b.table[0], 2);
    assert_eq!(b.refusals[Refusal::Extent as usize], 1);
    assert_eq!(b.refusals[Refusal::Textured as usize], 1);
    assert_eq!(c.meshes[0].positions.len(), 72);
}

#[test]
fn a_batch_is_sorted_by_cell_then_colour() {
    let mut c = MeshCollection::new();
    c.add(flat_box(1, [100.0, 0.0, 0.0], 1.0));
    c.add(flat_box(2, [0.0, 0.0, 0.0], 1.0));
    c.add(flat_box(3, [101.0, 0.0, 0.0], 1.0));
    let b = c.encode_records(32.0);
    let order: Vec<u32> = b.table.chunks_exact(TABLE_STRIDE).map(|r| r[0]).collect();
    assert_eq!(order, vec![1, 0, 2]);
}

/// #11907: a mesh the 1 mm lattice collapses stays on the f32 path with its source positions. The renderer's
/// bucket batches hold it exactly (#9068); a finer-level row would put it where neither path draws it.
#[test]
fn a_thin_rod_stays_on_the_f32_path() {
    // A 0.4 mm square bar, 0.9 m long: on the 1 mm lattice its cross-section collapses.
    let mut c = MeshCollection::new();
    let mut rod = flat_box(5, [0.3, 0.2, 0.1], 0.0004);
    for (k, p) in rod.positions.iter_mut().enumerate() {
        if k % 3 == 1 && *p > 0.0 { *p = 0.9; } // stretch one axis
    }
    let source = rod.positions.clone();
    c.add(rod);
    let b = c.encode_records(32.0);
    assert_eq!(b.mesh_count(), 0);
    assert_eq!(b.refusals[Refusal::Collapse as usize], 1, "{:?}", b.refusals);
    assert_eq!(c.meshes[0].positions, source, "a refused mesh keeps its source positions");
}

#[test]
fn a_plate_thinner_than_a_step_stays_on_the_f32_path() {
    let mut plate = flat_box(1, [0.0; 3], 0.6);
    for p in plate.positions.chunks_exact_mut(3) {
        p[2] *= 0.0001 / 0.6;
    }
    let mut collection = MeshCollection::new();
    let mut wall = flat_box(1, [0.0; 3], 3.0);
    for p in wall.positions.chunks_exact_mut(3) {
        p[0] += 1.0; // Disjoint from the plate.
        p[1] *= 0.2 / 3.0;
    }
    let base = (plate.positions.len() / 3) as u32;
    plate.positions.extend(wall.positions);
    plate.normals.extend(wall.normals);
    plate.indices.extend(wall.indices.into_iter().map(|i| base + i));
    collection.add(plate);
    let batch = collection.encode_records(32.0);
    // The plate's thickness is under a step: the bucket path keeps it exact, so the whole mesh stays f32 (#11907).
    assert_eq!(batch.mesh_count(), 0);
    assert_eq!(batch.refusals[Refusal::Collapse as usize], 1, "{:?}", batch.refusals);
    assert_eq!(collection.meshes[0].indices.len(), 72, "both closed solids keep every side on the f32 path");
}

/// #11907: a mesh too wide for its level 10 window stays on the f32 path. A level 9 row put it on a 2 mm
/// lattice, where the bucket path (1 mm or exact) never draws it: Office_A's long walls.
#[test]
fn a_wide_slab_stays_on_the_f32_path() {
    let mut c = MeshCollection::new();
    c.add(flat_box(9, [0.0, 0.0, 0.0], 80.0));
    c.add(flat_box(10, [0.0, 0.0, 0.0], 1.0));
    let b = c.encode_records(32.0);
    assert_eq!(b.mesh_count(), 1);
    assert_eq!(b.refusals[Refusal::Extent as usize], 1, "{:?}", b.refusals);
    assert_eq!(b.table[0], 1, "the narrow box is encoded");
    assert!(b.table.chunks_exact(TABLE_STRIDE).all(|row| row[5] == BASE_LEVEL));
}

/// A sheet modelled with both of its sides (same positions, opposite normals), as IFC roofs and glazing
/// often are. Its four positions weld once; each side's triangles are led by a vertex that stores
/// that side's normal, so neither side shades as the other (a summed normal would cancel).
#[test]
fn the_two_sides_of_a_sheet_share_vertices_and_keep_their_normals() {
    let quad = [[0.0f32, 0.0, 0.0], [4.0, 0.0, 0.0], [4.0, 3.0, 1.0], [0.0, 3.0, 1.0]];
    let len = (1.0f32 + 9.0).sqrt();
    let up = [0.0f32, -1.0 / len, 3.0 / len];
    let mut mesh = Mesh::default();
    for (n, order) in [(up, [0u32, 1, 2, 0, 2, 3]), ([-up[0], -up[1], -up[2]], [0, 2, 1, 0, 3, 2])] {
        let base = (mesh.positions.len() / 3) as u32;
        for p in quad {
            mesh.positions.extend_from_slice(&p);
            mesh.normals.extend_from_slice(&n);
        }
        mesh.indices.extend(order.iter().map(|i| base + i));
    }
    let (source, b) = encode_one(MeshDataJs::new(7, "IfcRoof".to_string(), mesh, [0.7, 0.3, 0.2, 1.0]));
    assert_eq!(b.table[2], 5, "one vertex per position, and a lead vertex for the side whose first corner it is not");
    assert_eq!(b.table[4], 12, "both sides keep their triangles");
    assert_orientation_parity(&source, &b, 0);
}

/// Lead vertices are paid only where a first corner cannot lead: a box whose faces start at distinct
/// corners welds to its eight.
#[test]
fn a_box_whose_faces_start_at_distinct_corners_welds_to_eight() {
    let mut mesh = flat_box(1, [0.0, 0.0, 0.0], 2.0);
    // Start faces 2 and 4 (each a quad `base, base+1, base+2 | base, base+2, base+3`) at their third corner.
    for face in [2usize, 4] {
        let base = (face * 4) as u32;
        mesh.indices[face * 6..face * 6 + 6].copy_from_slice(&[base + 2, base + 3, base, base + 2, base, base + 1]);
    }
    let mut c = MeshCollection::new();
    c.add(mesh);
    let b = c.encode_records(32.0);
    assert_eq!(b.table[2], 8);
    assert_eq!(b.table[6], 24, "the row keeps the source vertex count, four per face");
}

/// Every source vertex decodes to within half a lattice step of itself on each axis: the precision the
/// module documents (0.49 mm at level 10), on coordinates that do not lie on the lattice.
#[test]
fn a_decoded_vertex_is_within_half_a_step_of_its_source() {
    let mut mesh = flat_box(3, [12.3456789, -4.987654321, 7.0001234], 1.2345678);
    for (k, p) in mesh.positions.iter_mut().enumerate() {
        *p += 0.000_137 * (k % 7) as f32;
    }
    let source: Vec<[f64; 3]> = mesh
        .positions
        .chunks_exact(3)
        .map(|p| [mesh.origin[0] + p[0] as f64, mesh.origin[1] + p[1] as f64, mesh.origin[2] + p[2] as f64])
        .collect();
    let mut c = MeshCollection::new();
    c.add(mesh);
    let b = c.encode_records(32.0);
    assert_eq!(b.mesh_count(), 1, "refusals {:?}", b.refusals);
    let step = step_of(b.table[5]);
    let decoded: Vec<[f64; 3]> = b
        .records
        .chunks_exact(12)
        .map(|r| std::array::from_fn(|axis| (b.windows[axis] + u16::from_le_bytes([r[axis * 2], r[axis * 2 + 1]]) as f64) * step))
        .collect();
    for p in &source {
        let nearest = decoded
            .iter()
            .map(|d| (0..3).map(|axis| (d[axis] - p[axis]).abs()).fold(0.0, f64::max))
            .fold(f64::INFINITY, f64::min);
        assert!(nearest <= step / 2.0, "{p:?} decodes {nearest} m away, step {step}");
    }
    // The box rides along in f64 and contains every decoded vertex to the same bound.
    for d in &decoded {
        for (axis, v) in d.iter().enumerate() {
            assert!(*v >= b.bounds[axis] - step / 2.0 && *v <= b.bounds[axis + 3] + step / 2.0);
        }
    }
}

/// The 12-byte record IS the contract with the renderer's quantized vertex layout (`quantize.ts`):
/// u16 x, y, z, then `(octX << 8) | octY`, then the u32 lane, little-endian.
#[test]
fn the_record_layout_is_the_renderers_quantized_vertex() {
    let mut c = MeshCollection::new();
    c.add(flat_box(7, [0.0, 0.0, 0.0], 1.0));
    let b = c.encode_records(32.0);
    // The window starts half a cell (16 m = 16384 steps) below cell 0; the first source vertex is the origin.
    let first = &b.records[..12];
    let q: Vec<u16> = (0..3).map(|a| u16::from_le_bytes([first[a * 2], first[a * 2 + 1]])).collect();
    assert_eq!(b.windows[..3], [-16384.0, -16384.0, -16384.0]);
    assert_eq!(q, [16384, 16384, 16384]);
    assert_eq!(u32::from_le_bytes([first[8], first[9], first[10], first[11]]), 7 | (201 << 24));
    assert_eq!(b.indices.iter().copied().max(), Some(9), "eight positions and two lead vertices");
}

#[test]
fn meshes_the_encoder_cannot_take_are_refused_untouched() {
    let mut c = MeshCollection::new();
    let mut no_normals = flat_box(1, [0.0, 0.0, 0.0], 1.0);
    no_normals.normals.clear();
    c.add(no_normals);
    let mut bad_index = flat_box(2, [0.0, 0.0, 0.0], 1.0);
    bad_index.indices[4] = 999;
    c.add(bad_index);
    c.add(flat_box(0x0100_0000, [0.0, 0.0, 0.0], 1.0));
    let mut not_finite = flat_box(4, [0.0, 0.0, 0.0], 1.0);
    not_finite.positions[5] = f32::NAN;
    c.add(not_finite);
    // Every triangle repeats a vertex after welding: nothing left to draw.
    let mut point = flat_box(5, [0.0, 0.0, 0.0], 1.0);
    point.positions.iter_mut().for_each(|p| *p = 0.25);
    c.add(point);
    let b = c.encode_records(32.0);
    assert_eq!(b.mesh_count(), 0);
    for kind in [Refusal::Normals, Refusal::IndexRange, Refusal::IdRange, Refusal::NonFinite, Refusal::Empty] {
        assert_eq!(b.refusals[kind as usize], 1, "{kind:?} in {:?}", b.refusals);
    }
    for mesh in &c.meshes {
        assert_eq!(mesh.positions.len(), 72, "a refused mesh keeps its arrays");
        assert_eq!(mesh.indices.len(), 36);
    }
}

/// Twelve triangles fan around one apex, one facing (+x,+y,+z) and eleven (+x,-y,-z): no single
/// stored normal, nor their sum, orients them all (the encoder used to refuse such a mesh). Each one
/// is led by a vertex of its own normal.
#[test]
fn a_fan_of_opposed_faces_around_one_apex_encodes_with_their_normals() {
    let mut mesh = Mesh::default();
    let fan: Vec<[f32; 3]> = std::iter::once([0.58f32, 0.57, 0.57]).chain(std::iter::repeat_n([0.58, -0.57, -0.57], 11)).collect();
    for (k, n) in fan.iter().enumerate() {
        let base = (mesh.positions.len() / 3) as u32;
        let k = k as f32;
        for p in [[0.0f32, 0.0, 0.0], [1.0 + k, 2.0, 0.5], [1.0 + k, 2.5, 1.5]] {
            mesh.positions.extend_from_slice(&p);
            mesh.normals.extend_from_slice(n);
        }
        mesh.indices.extend_from_slice(&[base, base + 1, base + 2]);
    }
    let (source, b) = encode_one(MeshDataJs::new(11, "IfcBuildingElementProxy".to_string(), mesh, [0.5, 0.5, 0.5, 1.0]));
    assert_eq!(b.mesh_count(), 1, "{:?}", b.refusals);
    assert_eq!(b.table[2], 26, "two outer corners per triangle, the apex for the eleven, a lead vertex for the one");
    assert_orientation_parity(&source, &b, 0);
}

/// THE hard-edge case: an extruded profile whose side walls are smooth (per-corner normals that differ)
/// and meet flat caps at a hard edge, plus a flat wall meeting a flat wall. On the f32 path each triangle
/// interpolates its own corners' normals; the compact records must hand the shader the same normal for
/// every probe direction a derivative normal can take, including the noisy near-perpendicular ones where
/// the vertex normal alone decides the sign. A welded normal SUM fails this at every hard edge.
#[test]
fn hard_edges_orient_every_triangle_as_the_f32_path_does() {
    let (source, b) = encode_one(smooth_column_with_flat_caps(9, 12));
    assert_eq!(b.mesh_count(), 1, "{:?}", b.refusals);
    assert_orientation_parity(&source, &b, 0);
    // The welded sum the encoder used to store disagrees with a cap's own normal: the case is real.
    let summed = source.summed_orientation_mismatches();
    assert!(summed > 0, "a summed vertex normal must misorient some probe on this mesh");
    // A smooth corner never shares a vertex with a corner of another code: at the rim it keeps its own.
    assert_eq!(b.table[2], b.table[6], "{} welded of {} source vertices", b.table[2], b.table[6]);
}

/// A twelve-sided column, `segments` around: smooth side normals (radial, per corner) and two flat caps
/// that share the rim positions, a hard edge all round.
fn smooth_column_with_flat_caps(id: u32, segments: u32) -> MeshDataJs {
    let mut mesh = Mesh::default();
    let ring = |k: u32| {
        let a = std::f32::consts::TAU * k as f32 / segments as f32;
        (a.cos(), a.sin())
    };
    let (r, h) = (0.5f32, 3.0f32);
    for k in 0..segments {
        let (x, y) = ring(k);
        for z in [0.0, h] {
            mesh.positions.extend_from_slice(&[r * x, r * y, z]);
            mesh.normals.extend_from_slice(&[x, y, 0.0]);
        }
    }
    for k in 0..segments {
        let (a, b) = (2 * k, 2 * ((k + 1) % segments));
        mesh.indices.extend_from_slice(&[a, b, a + 1, a + 1, b, b + 1]);
    }
    for (z, n) in [(0.0f32, -1.0f32), (h, 1.0)] {
        let base = (mesh.positions.len() / 3) as u32;
        for k in 0..segments {
            let (x, y) = ring(k);
            mesh.positions.extend_from_slice(&[r * x, r * y, z]);
            mesh.normals.extend_from_slice(&[0.0, 0.0, n]);
        }
        for k in 1..segments - 1 {
            if n > 0.0 {
                mesh.indices.extend_from_slice(&[base, base + k, base + k + 1]);
            } else {
                mesh.indices.extend_from_slice(&[base, base + k + 1, base + k]);
            }
        }
    }
    MeshDataJs::new(id, "IfcColumn".to_string(), mesh, [0.6, 0.6, 0.6, 1.0])
}

/// `mesh` as the bucket path draws it, and its compact batch.
fn encode_one(mesh: MeshDataJs) -> (SourceMesh, CompactBatch) {
    let source = SourceMesh::of(&mesh);
    let mut c = MeshCollection::new();
    c.add(mesh);
    (source, c.encode_records(32.0))
}

/// A source mesh as the bucket path draws it: per-corner oct-coded normals, positions in the frame.
struct SourceMesh {
    positions: Vec<[f64; 3]>,
    codes: Vec<u16>,
    triangles: Vec<[usize; 3]>,
}

impl SourceMesh {
    fn of(mesh: &MeshDataJs) -> Self {
        let o = mesh.origin;
        SourceMesh {
            positions: mesh.positions.chunks_exact(3).map(|p| std::array::from_fn(|a| o[a] + p[a] as f64)).collect(),
            codes: mesh.normals.chunks_exact(3).map(|n| oct_encode(n[0] as f64, n[1] as f64, n[2] as f64)).collect(),
            triangles: mesh.indices.chunks_exact(3).map(|t| [t[0] as usize, t[1] as usize, t[2] as usize]).collect(),
        }
    }

    /// Probes on which the per-node SUM of welded corner normals (the previous encoding) orients a
    /// triangle differently from its corners: evidence that a test mesh exercises the hard-edge case.
    fn summed_orientation_mismatches(&self) -> usize {
        let key = |p: [f64; 3]| p.map(|v| (v * 1024.0).round() as i64);
        let mut sums: std::collections::HashMap<[i64; 3], [f64; 3]> = std::collections::HashMap::new();
        for (v, &p) in self.positions.iter().enumerate() {
            let n = oct_decode(self.codes[v]);
            let sum = sums.entry(key(p)).or_insert([0.0; 3]);
            (0..3).for_each(|a| sum[a] += n[a]);
        }
        let mut mismatches = 0;
        for t in &self.triangles {
            for bary in BARYCENTRIC_SAMPLES {
                let f32_normal = mix(t.map(|v| oct_decode(self.codes[v])), bary);
                let summed = mix(t.map(|v| unit(sums[&key(self.positions[v])])), bary);
                mismatches += probe_directions().filter(|d| decisive(*d, f32_normal) && orientation(*d, f32_normal) != orientation(*d, summed)).count();
            }
        }
        mismatches
    }
}

const BARYCENTRIC_SAMPLES: [[f64; 3]; 4] = [[1.0 / 3.0; 3], [0.8, 0.1, 0.1], [0.1, 0.8, 0.1], [0.1, 0.1, 0.8]];

/// `octDecodeN` (`main.wgsl.ts`): a code to a unit normal.
fn oct_decode(code: u16) -> [f64; 3] {
    let ox = ((code >> 8) as f64 / 255.0) * 2.0 - 1.0;
    let oy = ((code & 0xFF) as f64 / 255.0) * 2.0 - 1.0;
    let mut n = [ox, oy, 1.0 - ox.abs() - oy.abs()];
    if n[2] < 0.0 {
        n[0] = (1.0 - oy.abs()) * if ox >= 0.0 { 1.0 } else { -1.0 };
        n[1] = (1.0 - ox.abs()) * if oy >= 0.0 { 1.0 } else { -1.0 };
    }
    unit(n)
}

fn unit(n: [f64; 3]) -> [f64; 3] {
    let l = dot(n, n).sqrt();
    if l > 0.0 { n.map(|v| v / l) } else { n }
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn mix(n: [[f64; 3]; 3], bary: [f64; 3]) -> [f64; 3] {
    std::array::from_fn(|a| n[0][a] * bary[0] + n[1][a] * bary[1] + n[2][a] * bary[2])
}

/// The fragment shader's decision for a derivative normal `d` and vertex normal `vn` (`main.wgsl.ts`):
/// flip by the sign of their dot product, or leave `d` when `vn` is nearly perpendicular (cos^2 <= 0.03).
fn orientation(d: [f64; 3], vn: [f64; 3]) -> i8 {
    let align = dot(d, vn);
    if align * align > 0.03 * dot(vn, vn) {
        if align > 0.0 { 1 } else { -1 }
    } else {
        0
    }
}

/// `d` is not within the oct code's error (one code on the low byte: under 0.8 degrees, margin 0.02)
/// of either decision boundary for `vn`, so equal normals up to that error must decide alike.
fn decisive(d: [f64; 3], vn: [f64; 3]) -> bool {
    let cos = dot(d, vn) / dot(vn, vn).sqrt().max(1e-12);
    cos.abs() > 0.02 && (cos.abs() - 0.03f64.sqrt()).abs() > 0.02
}

/// 400 directions spread over the sphere (Fibonacci lattice): every derivative normal a fragment can see.
fn probe_directions() -> impl Iterator<Item = [f64; 3]> {
    let n = 400;
    (0..n).map(move |i| {
        let z = 1.0 - 2.0 * (i as f64 + 0.5) / n as f64;
        let r = (1.0 - z * z).sqrt();
        let a = i as f64 * std::f64::consts::PI * (3.0 - 5f64.sqrt());
        [r * a.cos(), r * a.sin(), z]
    })
}

struct Record {
    position: [f64; 3],
    code: u16,
    flat: bool,
}

fn record(b: &CompactBatch, at: usize) -> Record {
    let r = &b.records[at * RECORD_BYTES..at * RECORD_BYTES + RECORD_BYTES];
    let step = step_of(b.table[5]);
    let code = u16::from_le_bytes([r[6], r[7]]);
    Record {
        position: std::array::from_fn(|a| (b.windows[a] + u16::from_le_bytes([r[a * 2], r[a * 2 + 1]]) as f64) * step),
        code,
        flat: code & weld::FLAT_MODE != 0,
    }
}

/// Replay the shader on every triangle of `row`, whose corners must be in source order:
/// the compact triangle's vertex normal (its first vertex's alone under the flat bit, else the three
/// interpolated) orients every decisive probe direction as the source triangle's interpolated corner
/// normals do, at several points of the triangle.
fn assert_orientation_parity(source: &SourceMesh, b: &CompactBatch, row: usize) {
    let t = &b.table[row * TABLE_STRIDE..];
    let (vertex_start, index_start, index_count) = (t[1] as usize, t[3] as usize, t[4] as usize);
    let tris: Vec<[Record; 3]> = b.indices[index_start..index_start + index_count]
        .chunks_exact(3)
        .map(|c| std::array::from_fn(|k| record(b, vertex_start + c[k] as usize)))
        .collect();
    assert_eq!(tris.len(), source.triangles.len(), "no triangle dropped");
    for (i, (src, rec)) in source.triangles.iter().zip(&tris).enumerate() {
        // Corners stay in source order (records hold a source vertex to within half a step): a rotation would
        // change depth interpolation, and how ties between coincident faces fall, against the f32 path.
        let half = step_of(t[5]) / 2.0 + 1e-12;
        let same = |a: [f64; 3], b: [f64; 3]| (0..3).all(|k| (a[k] - b[k]).abs() <= half);
        for k in 0..3 {
            assert!(same(source.positions[src[k]], rec[k].position), "triangle {i}: corner {k} in source order");
        }
        for bary in BARYCENTRIC_SAMPLES {
            let f32_normal = mix(src.map(|v| oct_decode(source.codes[v])), bary);
            let compact = if rec[0].flat { oct_decode(rec[0].code) } else { mix([0, 1, 2].map(|k| oct_decode(rec[k].code)), bary) };
            for d in probe_directions().filter(|d| decisive(*d, f32_normal)) {
                assert_eq!(orientation(d, compact), orientation(d, f32_normal), "triangle {i} at {bary:?}, probe {d:?}");
            }
        }
    }
}

#[test]
fn a_cell_size_outside_the_window_encodes_nothing() {
    // 0.0015 and 32.0001 would snap into range; the argument itself is what is judged.
    for cell in [0.0, -1.0, f64::NAN, f64::INFINITY, 0.0001, 0.0015, 32.0001, 32.5, 64.0] {
        let mut c = MeshCollection::new();
        c.add(flat_box(1, [0.0, 0.0, 0.0], 1.0));
        let b = c.encode_records(cell);
        assert_eq!(b.mesh_count(), 0, "cell {cell}");
        assert_eq!(b.refusals, [0; REFUSAL_KINDS]);
        assert_eq!(c.meshes[0].positions.len(), 72, "cell {cell}");
    }
    // The cell size snaps to the base lattice, so an off-lattice size still encodes.
    let mut c = MeshCollection::new();
    c.add(flat_box(1, [40.0, 0.0, 0.0], 1.0));
    assert_eq!(c.encode_records(10.0003).mesh_count(), 1);
}

/// Encoding is a pure function of the collection: the same input gives the same bytes, whatever the
/// scratch held before (the scratch is reused across the meshes of a batch).
#[test]
fn encoding_is_deterministic_across_batch_composition() {
    let alone = {
        let mut c = MeshCollection::new();
        c.add(flat_box(4, [3.3, 1.1, 2.2], 0.7));
        c.encode_records(32.0)
    };
    let mut c = MeshCollection::new();
    c.add(flat_box(9, [40.0, 7.0, -3.0], 5.0)); // welded first: another window and scratch state
    c.add(flat_box(4, [3.3, 1.1, 2.2], 0.7));
    let b = c.encode_records(32.0);
    let row = b.table.chunks_exact(TABLE_STRIDE).position(|r| r[0] == 1).expect("the small box encodes");
    let t = &b.table[row * TABLE_STRIDE..][..TABLE_STRIDE];
    assert_eq!(&b.records[t[1] as usize * 12..][..t[2] as usize * 12], &alone.records[..]);
    assert_eq!(&b.indices[t[3] as usize..][..t[4] as usize], &alone.indices[..]);
    assert_eq!(&b.windows[row * 3..][..3], &alone.windows[..]);
    assert_eq!(&b.bounds[row * 6..][..6], &alone.bounds[..]);
}

/// A mesh far past the u16 index range is refused without the weld table growing with it.
#[test]
fn a_huge_mesh_is_refused_with_a_bounded_weld_table() {
    let mut mesh = Mesh::default();
    let side = 400u32; // 160,000 distinct lattice nodes
    for i in 0..side {
        for j in 0..side {
            mesh.positions.extend_from_slice(&[i as f32 * 0.01, j as f32 * 0.01, 0.0]);
            mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
        }
    }
    for i in 0..side - 1 {
        for j in 0..side - 1 {
            let a = i * side + j;
            mesh.indices.extend_from_slice(&[a, a + side, a + 1, a + 1, a + side, a + side + 1]);
        }
    }
    let mesh = MeshDataJs::new(1, "IfcGeographicElement".to_string(), mesh, [0.4, 0.6, 0.3, 1.0]);
    let bounds = frame_bounds(&mesh).unwrap();
    let mut scratch = Scratch::default();
    assert_eq!(fit_mesh(&mesh, &bounds, 32 * 1024, &mut scratch).err(), Some(Refusal::WeldedVertices));
    assert!(scratch.weld_slots() <= 1 << 17, "{} slots", scratch.weld_slots());
}

/// A finite bound past `i64::MAX` steps saturates its `as i64` node, and subtracting a negative window
/// from that overflowed: a debug panic, and in release a wrapped node that slipped under `Q_MAX` and
/// admitted the mesh. It is too wide, so it stays on the f32 path, untouched.
#[test]
fn a_bound_past_the_i64_lattice_is_refused_as_too_wide() {
    let mut mesh = Mesh::default();
    mesh.positions.extend_from_slice(&[0.0, 0.0, 0.0, 1e16, 0.0, 0.0, 0.0, 1.0, 0.0]);
    mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0, 0.0, 0.0, 1.0, 0.0, 0.0, 1.0]);
    mesh.indices.extend_from_slice(&[0, 1, 2]);
    let mut c = MeshCollection::new();
    c.add(MeshDataJs::new(1, "IfcWall".to_string(), mesh, [0.5, 0.25, 0.75, 1.0]));
    let b = c.encode_records(32.0);
    assert_eq!(b.mesh_count(), 0);
    assert_eq!(b.refusals[Refusal::Extent as usize], 1, "{:?}", b.refusals);
    assert_eq!(c.meshes[0].positions.len(), 9);
}

/// `weld_mesh` repeats the window subtraction per vertex; reached with a saturated node and a negative
/// window it refuses rather than overflowing.
#[test]
fn a_saturated_vertex_node_is_refused_by_the_weld() {
    let mut mesh = flat_box(1, [0.0, 0.0, 0.0], 1.0);
    mesh.positions[3] = 1e16;
    let mut scratch = Scratch::default();
    let window = [-16384i64; 3];
    assert_eq!(weld_mesh(&mesh, window, step_of(BASE_LEVEL), &mut scratch).err(), Some(Refusal::Extent));
}

/// A mesh that collapses on the base lattice is counted as a collapse, not as too wide.
#[test]
fn a_collapse_is_reported_as_a_collapse() {
    // A 0.4 mm square bar, 40 m long, on the lattice: its cross-section collapses at level 10 (0.41
    // steps), and its length fits the base window.
    let mut c = MeshCollection::new();
    let mut rod = flat_box(5, [0.0, 0.0, 0.0], 0.0004);
    for (k, p) in rod.positions.iter_mut().enumerate() {
        if k % 3 == 0 && *p > 0.0 { *p = 40.0; }
    }
    c.add(rod);
    let b = c.encode_records(32.0);
    assert_eq!(b.mesh_count(), 0);
    assert_eq!(b.refusals[Refusal::Collapse as usize], 1, "{:?}", b.refusals);
    assert_eq!(b.refusals[Refusal::Extent as usize], 0);
}

/// The in-place sort orders any permutation exactly as the standard sort does.
#[test]
fn sort_indices_matches_the_standard_sort() {
    for n in [0usize, 1, 2, 3, 17, 257] {
        // Keys with many ties, visited in a scrambled order; the index breaks ties.
        let keys: Vec<u32> = (0..n as u32).map(|i| i.wrapping_mul(2_654_435_761) % 7).collect();
        let mut order: Vec<u32> = (0..n as u32).map(|i| (i * 101 + 13) % n.max(1) as u32).collect();
        if n == 257 {
            let distinct: std::collections::BTreeSet<u32> = order.iter().copied().collect();
            assert_eq!(distinct.len(), n, "the scramble is a permutation");
        }
        let mut expected = order.clone();
        expected.sort_by_key(|&i| (keys[i as usize], i));
        weld::sort_indices(&mut order, |a, b| (keys[a as usize], a) < (keys[b as usize], b));
        assert_eq!(order, expected, "n = {n}");
    }
}

/// A node is the rounded f64 `origin + position`, the value the bounds are formed from, so a point
/// shared by meshes with different origins lands on one node. Folding the origin into a per-mesh
/// base first rounds differently next to a tie: here it would put the far corner one step off.
#[test]
fn a_node_is_the_rounded_sum_of_origin_and_position() {
    let tie = 0.499_999_999_9 / 1024.0;
    let mut mesh = flat_box(1, [tie; 3], 1.0);
    mesh.positions.iter_mut().for_each(|p| *p -= 1024.0);
    let mut expected: Vec<[i64; 3]> = mesh
        .positions
        .chunks_exact(3)
        .map(|p| std::array::from_fn(|a| ((mesh.origin[a] + p[a] as f64) * 1024.0 + 0.5).floor() as i64))
        .collect();
    expected.sort();
    expected.dedup();
    let mut c = MeshCollection::new();
    c.add(mesh);
    let b = c.encode_records(32.0);
    assert_eq!(b.mesh_count(), 1, "refusals {:?}", b.refusals);
    let mut nodes: Vec<[i64; 3]> = b
        .records
        .chunks_exact(12)
        .map(|r| std::array::from_fn(|a| b.windows[a] as i64 + u16::from_le_bytes([r[a * 2], r[a * 2 + 1]]) as i64))
        .collect();
    nodes.sort();
    nodes.dedup();
    assert_eq!(nodes, expected);
}

/// A NaN or infinite normal would poison its node's sum and oct-encode to garbage: such a mesh
/// stays on the f32 path, untouched.
#[test]
fn a_non_finite_normal_refuses_the_mesh() {
    for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
        let mut c = MeshCollection::new();
        let mut mesh = flat_box(1, [0.0, 0.0, 0.0], 1.0);
        mesh.normals[40] = bad;
        c.add(mesh);
        let b = c.encode_records(32.0);
        assert_eq!(b.mesh_count(), 0, "{bad}");
        assert_eq!(b.refusals[Refusal::NonFinite as usize], 1, "{bad}: {:?}", b.refusals);
        assert_eq!(c.meshes[0].positions.len(), 72);
    }
}

/// A corner shared by two meshes in different windows is one lattice node. Rounding after subtracting
/// the window would lose the low bits of a coordinate next to a tie differently per window.
#[test]
fn a_shared_corner_is_one_node_whatever_the_window() {
    let x = (0.5 - 2f64.powi(-38)) / 1024.0;
    let global_x = |mesh: MeshDataJs| -> (Vec<i64>, f64) {
        let mut c = MeshCollection::new();
        c.add(mesh);
        let b = c.encode_records(32.0);
        assert_eq!(b.mesh_count(), 1, "refusals {:?}", b.refusals);
        let mut nodes: Vec<i64> = b.records.chunks_exact(12).map(|r| b.windows[0] as i64 + u16::from_le_bytes([r[0], r[1]]) as i64).collect();
        nodes.sort();
        nodes.dedup();
        (nodes, b.windows[0])
    };
    // One box starts at `x`; the other ends there, 31 m back, so it sits in the previous cell.
    let (ahead, ahead_window) = global_x(flat_box(1, [x, 0.0, 0.0], 1.0));
    let mut back = flat_box(2, [x, 0.0, 0.0], 31.0);
    for p in back.positions.iter_mut().step_by(3) {
        *p -= 31.0;
    }
    let (behind, behind_window) = global_x(back);
    assert_ne!(ahead_window, behind_window, "the two meshes use different windows");
    assert_eq!(ahead.first(), behind.last());
}

/// #11444: the reported Ø12 mm U-bar (an `IfcSweptDiskSolid` along a faceted `IfcIndexedPolyCurve`),
/// meshed by the kernel. Nothing of it collapses on the 1 mm lattice, but 10% or more of its area
/// turns its face by more than 20°: crumpled bends and a non-round section. It must stay on the f32
/// path wherever it sits on the lattice (#11907: a finer-level row is not where the bucket path draws it).
#[test]
fn a_thin_swept_rebar_stays_on_the_f32_path_11444() {
    let content = include_str!("../../../geometry/tests/fixtures/issue_11444_swept_disk_faceted_bends.ifc");
    let mut decoder = ifc_lite_core::EntityDecoder::with_index(content, ifc_lite_core::build_entity_index(content));
    let router = ifc_lite_geometry::GeometryRouter::with_units(content, &mut decoder);
    let bar = decoder.decode_by_id(70).expect("decode the mapped bar");
    let mesh = router.process_element(&bar, &mut decoder).expect("mesh the mapped bar");
    for origin in [[0.0, 0.0, 0.0], [12.3456789, -4.987654321, 7.0001234], [0.1234567, 0.3, -0.0517], [-3.21, 0.77, 41.0]] {
        let mut placed = mesh.clone();
        placed.origin = origin;
        let mut c = MeshCollection::new();
        c.add(MeshDataJs::new(70, "IfcReinforcingBar".to_string(), placed, [0.5, 0.5, 0.5, 1.0]));
        let b = c.encode_records(32.0);
        assert_eq!(b.mesh_count(), 0, "origin {origin:?}: encoded at level {:?}", b.table.get(5));
        assert_eq!(b.refusals[Refusal::Collapse as usize], 1, "origin {origin:?}: refusals {:?}", b.refusals);
    }
}

/// #12879: a steel plate (200 x 80 x 10 mm, turned 45°) with Ø18 mm and Ø22 mm bolt holes, meshed by
/// the kernel. The lattice barely turns a face of it and its holes are a sliver of its area, but it
/// moves the ends of their 1.6 to 1.9 mm rim edges by more than a quarter of their length: jagged
/// holes. It must stay on the f32 path wherever it sits on the lattice, as the bucket path keeps it.
#[test]
fn a_plate_with_bolt_holes_stays_on_the_f32_path_12879() {
    let content = include_str!("../../../geometry/tests/fixtures/issue_12879_plate_bolt_holes.ifc");
    let mut decoder = ifc_lite_core::EntityDecoder::with_index(content, ifc_lite_core::build_entity_index(content));
    let router = ifc_lite_geometry::GeometryRouter::with_units(content, &mut decoder);
    let plate = decoder.decode_by_id(56).expect("decode the plate");
    let voids: rustc_hash::FxHashMap<u32, Vec<u32>> = [(56, vec![68, 88])].into_iter().collect();
    let mesh = router.process_element_with_voids(&plate, &mut decoder, &voids).expect("mesh the plate");
    // 16 fixed, unrelated origins of up to 10 m: the share of distorted edges depends on where the vertices fall.
    let mut seed = 12879u64;
    let mut next = || {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        (seed as f64 / 2_147_483_648.0 - 0.5) * 20.0
    };
    let origins: Vec<[f64; 3]> = std::iter::once([0.0; 3]).chain((0..15).map(|_| [next(), next(), next()])).collect();
    for origin in origins {
        let mut placed = mesh.clone();
        placed.origin = origin;
        let mut c = MeshCollection::new();
        c.add(MeshDataJs::new(56, "IfcPlate".to_string(), placed, [0.5, 0.5, 0.5, 1.0]));
        let b = c.encode_records(32.0);
        assert_eq!(b.mesh_count(), 0, "origin {origin:?}: encoded");
        assert_eq!(b.refusals[Refusal::Collapse as usize], 1, "origin {origin:?}: refusals {:?}", b.refusals);
    }
}

/// #12879: vertical XZ plate (normal along Y, rotated 45° in-plane — the screenshot's orientation)
/// with 2×Ø22 mm M20 bolt holes, and with two rectangular openings separated by a 1 mm pier, must
/// stay on the f32 path at all 16 origins; a control plate with 2×Ø40 mm holes stays compact.
#[test]
fn vertical_plate_holes_and_1mm_clearance_match_renderer_rule_12879() {
    let build = |openings: &str| {
        format!(
            concat!(
                "ISO-10303-21;\n",
                "HEADER;FILE_DESCRIPTION((''),'2;1');FILE_NAME('v.ifc','',(''),(''),'','','');FILE_SCHEMA(('IFC4'));ENDSEC;\n",
                "DATA;\n",
                "#1=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'P',$,$,$,$,(#20),#7);\n",
                "#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);\n",
                "#3=IFCSIUNIT(*,.PLANEANGLEUNIT.,$,.RADIAN.);\n",
                "#7=IFCUNITASSIGNMENT((#2,#3));\n",
                "#10=IFCCARTESIANPOINT((0.,0.,0.));\n",
                "#11=IFCDIRECTION((0.,0.,1.));\n",
                "#13=IFCAXIS2PLACEMENT3D(#10,$,$);\n",
                "#20=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#13,$);\n",
                "#21=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#20,$,.MODEL_VIEW.,$);\n",
                "#30=IFCSITE('1YvctVUKr0kugbFTf53O9L',$,'S',$,$,#31,$,$,.ELEMENT.,$,$,$,$,$);\n",
                "#31=IFCLOCALPLACEMENT($,#13);\n",
                "#32=IFCRELAGGREGATES('2YvctVUKr0kugbFTf53O9L',$,$,$,#1,(#30));\n",
                "#40=IFCCARTESIANPOINT((1234.,567.,890.));\n",
                "#41=IFCDIRECTION((0.,1.,0.));\n",
                "#42=IFCDIRECTION((0.7071067811865476,0.,0.7071067811865476));\n",
                "#43=IFCAXIS2PLACEMENT3D(#40,#41,#42);\n",
                "#44=IFCLOCALPLACEMENT(#31,#43);\n",
                "#50=IFCRECTANGLEPROFILEDEF(.AREA.,$,#51,400.,200.);\n",
                "#51=IFCAXIS2PLACEMENT2D(#52,$);\n",
                "#52=IFCCARTESIANPOINT((0.,0.));\n",
                "#53=IFCEXTRUDEDAREASOLID(#50,#13,#11,10.);\n",
                "#54=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#53));\n",
                "#55=IFCPRODUCTDEFINITIONSHAPE($,$,(#54));\n",
                "#56=IFCPLATE('3YvctVUKr0kugbFTf53O9L',$,'Plate',$,$,#44,#55,$,.NOTDEFINED.);\n",
                "#57=IFCRELCONTAINEDINSPATIALSTRUCTURE('4YvctVUKr0kugbFTf53O9L',$,$,$,(#56),#30);\n",
                "#64=IFCAXIS2PLACEMENT3D(#65,$,$);\n",
                "#65=IFCCARTESIANPOINT((0.,0.,-5.));\n",
                "#69=IFCLOCALPLACEMENT(#44,#13);\n",
                "{}\n",
                "ENDSEC;\n",
                "END-ISO-10303-21;\n"
            ),
            openings
        )
    };
    let circles = |r: f64| {
        format!(
            concat!(
                "#60=IFCCIRCLEPROFILEDEF(.AREA.,$,#61,{r});#61=IFCAXIS2PLACEMENT2D(#62,$);#62=IFCCARTESIANPOINT((-50.,0.));\n",
                "#63=IFCEXTRUDEDAREASOLID(#60,#64,#11,20.);#66=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#63));#67=IFCPRODUCTDEFINITIONSHAPE($,$,(#66));\n",
                "#68=IFCOPENINGELEMENT('5YvctVUKr0kugbFTf53O9L',$,'H1',$,$,#69,#67,$,.OPENING.);#70=IFCRELVOIDSELEMENT('6YvctVUKr0kugbFTf53O9L',$,$,$,#56,#68);\n",
                "#80=IFCCIRCLEPROFILEDEF(.AREA.,$,#81,{r});#81=IFCAXIS2PLACEMENT2D(#82,$);#82=IFCCARTESIANPOINT((50.,0.));\n",
                "#83=IFCEXTRUDEDAREASOLID(#80,#64,#11,20.);#86=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#83));#87=IFCPRODUCTDEFINITIONSHAPE($,$,(#86));\n",
                "#88=IFCOPENINGELEMENT('7YvctVUKr0kugbFTf53O9L',$,'H2',$,$,#69,#87,$,.OPENING.);#90=IFCRELVOIDSELEMENT('8YvctVUKr0kugbFTf53O9L',$,$,$,#56,#88);"
            ),
            r = r
        )
    };
    let rect_gap = concat!(
        "#60=IFCRECTANGLEPROFILEDEF(.AREA.,$,#61,60.,60.);#61=IFCAXIS2PLACEMENT2D(#62,$);#62=IFCCARTESIANPOINT((-30.5,0.));\n",
        "#63=IFCEXTRUDEDAREASOLID(#60,#64,#11,20.);#66=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#63));#67=IFCPRODUCTDEFINITIONSHAPE($,$,(#66));\n",
        "#68=IFCOPENINGELEMENT('5YvctVUKr0kugbFTf53O9L',$,'O1',$,$,#69,#67,$,.OPENING.);#70=IFCRELVOIDSELEMENT('6YvctVUKr0kugbFTf53O9L',$,$,$,#56,#68);\n",
        "#80=IFCRECTANGLEPROFILEDEF(.AREA.,$,#81,60.,60.);#81=IFCAXIS2PLACEMENT2D(#82,$);#82=IFCCARTESIANPOINT((30.5,0.));\n",
        "#83=IFCEXTRUDEDAREASOLID(#80,#64,#11,20.);#86=IFCSHAPEREPRESENTATION(#21,'Body','SweptSolid',(#83));#87=IFCPRODUCTDEFINITIONSHAPE($,$,(#86));\n",
        "#88=IFCOPENINGELEMENT('7YvctVUKr0kugbFTf53O9L',$,'O2',$,$,#69,#87,$,.OPENING.);#90=IFCRELVOIDSELEMENT('8YvctVUKr0kugbFTf53O9L',$,$,$,#56,#88);"
    );
    let mesh_for = |ifc: &str| {
        let mut decoder = ifc_lite_core::EntityDecoder::with_index(ifc, ifc_lite_core::build_entity_index(ifc));
        let router = ifc_lite_geometry::GeometryRouter::with_units(ifc, &mut decoder);
        let plate = decoder.decode_by_id(56).expect("decode plate");
        let voids: rustc_hash::FxHashMap<u32, Vec<u32>> = [(56, vec![68, 88])].into_iter().collect();
        router.process_element_with_voids(&plate, &mut decoder, &voids).expect("mesh plate")
    };
    let mut seed = 12881u64;
    let mut next = || {
        seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
        (seed as f64 / 2_147_483_648.0 - 0.5) * 20.0
    };
    let origins: Vec<[f64; 3]> = std::iter::once([0.0; 3]).chain((0..15).map(|_| [next(), next(), next()])).collect();
    for (name, ifc, expect_refused) in [
        ("vertical 2xØ22 mm holes", build(&circles(11.0)), true),
        ("vertical 1 mm rect clearance", build(rect_gap), true),
        ("vertical 2xØ40 mm control", build(&circles(20.0)), false),
    ] {
        let mesh = mesh_for(&ifc);
        for &origin in &origins {
            let mut placed = mesh.clone();
            placed.origin = origin;
            let mut c = MeshCollection::new();
            c.add(MeshDataJs::new(56, "IfcPlate".to_string(), placed, [0.5, 0.5, 0.5, 1.0]));
            let b = c.encode_records(32.0);
            if expect_refused {
                assert_eq!(b.mesh_count(), 0, "{name} at {origin:?}: encoded");
                assert_eq!(b.refusals[Refusal::Collapse as usize], 1, "{name} at {origin:?}: refusals {:?}", b.refusals);
            } else {
                assert_eq!(b.mesh_count(), 1, "{name} at {origin:?}: refused {:?}", b.refusals);
            }
        }
    }
}

#[test]
fn each_row_carries_its_first_source_vertex_exactly() {
    // A box at origin x = 31 whose first corner is at x = 0.9998 (f32): 0.2 mm below the 32 m chunk plane. Its level
    // 10 record rounds onto the plane; the anchor is `origin + position` with the f32 position widened, exactly.
    let mut c = MeshCollection::new();
    let mut near = flat_box(3, [31.0, 0.5, 0.25], 0.5);
    for v in near.positions.chunks_exact_mut(3) {
        v[0] += 0.9998f32;
    }
    c.add(near);
    c.add(flat_box(4, [-1.0, 2.0, 3.0], 1.0));
    let b = c.encode_records(32.0);
    assert_eq!(b.mesh_count(), 2);
    assert_eq!(b.anchors.len(), 6);
    let row = (0..2).find(|&r| b.table[r * TABLE_STRIDE] == 0).unwrap();
    assert_eq!(b.anchors[row * 3], 31.0 + 0.9998f32 as f64, "x: origin + the widened f32 position");
    assert_ne!(b.anchors[row * 3], 31.9998, "not the f64 literal: the f32 position is widened");
    let r = &b.records[b.table[row * TABLE_STRIDE + 1] as usize * RECORD_BYTES..];
    let record_x = (b.windows[row * 3] + u16::from_le_bytes([r[0], r[1]]) as f64) * step_of(b.table[row * TABLE_STRIDE + 5]);
    assert!(record_x >= 32.0 && b.anchors[row * 3] < 32.0, "record {record_x} on the plane, anchor below it");
    // The other box: its first corner is its origin (Z-up (-1, 2, 3) -> Y-up (-1, 3, -2)).
    let other = 1 - row;
    assert_eq!(&b.anchors[other * 3..other * 3 + 3], &[-1.0, 3.0, -2.0]);
}

/// The caller names the record format it reads: an older `@ifc-lite/geometry` (no argument) would
/// read the orientation-mode codes as welded sums, so it gets nothing and keeps its meshes on f32.
#[test]
fn only_a_caller_that_reads_this_record_format_gets_records() {
    for format in [None, Some(1), Some(RECORD_FORMAT + 1)] {
        let mut c = MeshCollection::new();
        c.add(flat_box(1, [0.0; 3], 1.0));
        let b = c.encode_compact(32.0, format);
        assert_eq!(b.mesh_count(), 0, "{format:?}");
        assert_eq!(c.meshes[0].positions.len(), 72, "{format:?}: the mesh keeps its arrays");
    }
    let mut c = MeshCollection::new();
    c.add(flat_box(1, [0.0; 3], 1.0));
    let b = c.encode_compact(32.0, Some(RECORD_FORMAT));
    assert_eq!(b.mesh_count(), 1);
    assert!(b.normal_modes());
}

/// The duplex #37586 triangle 108 pattern: corner normals whose oct codes differ only in the low bit
/// (`0x8405, 0x8404, 0x8404`), the bit a record spends on the orientation mode. The encoder treats them as
/// one code: the triangle is flat, led by a vertex that stores the code with the flat bit, and it reads the
/// same normal as its interpolated f32 corners, to within that bit.
#[test]
fn corners_whose_codes_differ_only_in_the_mode_bit_are_one_flat_face() {
    // Two normals that encode to 0x8404 and 0x8405: decode each code and check it encodes back.
    let normal = |code: u16| -> [f32; 3] {
        let n = oct_decode(code).map(|v| v as f32);
        assert_eq!(oct_encode(n[0] as f64, n[1] as f64, n[2] as f64), code, "the decoded normal re-encodes to {code:#06x}");
        n
    };
    let (odd, even) = (normal(0x8405), normal(0x8404));
    // A quad: triangle 0 starts at the odd corner; triangle 1 starts at an even corner on the edge a
    // neighbour face shares, a mixed position whose shared vertex the two faces' codes compete for (the
    // vote, and a lead vertex for the face that loses it).
    let mut mesh = Mesh::default();
    let quad = [[0.0f32, 0.0, 0.0], [2.0, 0.0, 0.0], [2.0, 0.0, 1.5], [0.0, 0.0, 1.5]];
    for p in quad {
        mesh.positions.extend_from_slice(&p);
        mesh.normals.extend_from_slice(&[0.0, 0.0, 1.0]);
    }
    mesh.indices.extend_from_slice(&[0, 1, 2, 2, 3, 0]);
    for p in [[2.0f32, 0.0, 0.0], [2.0, 1.0, 0.0], [2.0, 1.0, 1.5], [2.0, 0.0, 1.5]] {
        mesh.positions.extend_from_slice(&p);
        mesh.normals.extend_from_slice(&[1.0, 0.0, 0.0]);
    }
    mesh.indices.extend_from_slice(&[7, 4, 5, 7, 5, 6]); // a fan from the corner it shares with triangle 1
    let mut mesh = MeshDataJs::new(37586, "IfcSlab".to_string(), mesh, [0.7, 0.7, 0.7, 1.0]);
    // `new` turns Z-up into Y-up; set the corner normals in the encoder's frame so their codes are exact.
    mesh.normals = (0..8).flat_map(|v| if v == 0 { odd } else if v < 4 { even } else { [1.0, 0.0, 0.0] }).collect();
    let (source, b) = encode_one(mesh);
    assert_eq!(b.mesh_count(), 1, "{:?}", b.refusals);
    assert_orientation_parity(&source, &b, 0);
    // Triangle 1's first corner and the neighbour's first corner start their faces at one position: one of
    // the two faces draws its first corner from a lead vertex there.
    assert!(b.table[2] > 6, "a lead vertex beside the six positions: {}", b.table[2]);
    // The quad's triangles are flat: each leading record has the flat bit and the quad's code (mode bit aside).
    for t in b.indices[..6].chunks_exact(3) {
        let lead = record(&b, t[0] as usize);
        assert!(lead.flat, "flat triangle led by a flat-bit vertex");
        assert_eq!(lead.code | weld::FLAT_MODE, 0x8405, "stores the quad's code: {:#06x}", lead.code);
    }
}
