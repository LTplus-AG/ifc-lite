// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! 16-bit (`UNSIGNED_SHORT`, 5123) index packing and deterministic
//! multi-primitive splitting for meshes exceeding 65,535 vertices.
//!
//! glTF 2.0 §3.7.2.1 forbids `u16::MAX` (65,535) as an index value (it is the
//! primitive-restart sentinel), so each emitted part holds at most 65,535
//! vertices with indices strictly in `0..=65_534`. Triangle order and winding
//! are preserved; callers handle 4-byte buffer padding and vertex copying.

#![cfg_attr(not(test), expect(dead_code))]

/// Maximum vertices in one `UNSIGNED_SHORT` glTF primitive (`0..=65_534`).
pub(super) const MAX_U16_VERTS: usize = u16::MAX as usize;

pub(super) struct Part<'a> {
    /// Which vertices of the mesh this part uses, in order; `None` = all, unchanged.
    pub vertices: Option<&'a [u32]>,
    pub indices: &'a [u16],
}

/// Emit one or more 16-bit-indexed triangle parts covering `indices`.
///
/// - When `vertex_count <= 65_535`, emits a single [`Part`] with
///   `vertices: None` (zero vertex remapping).
/// - When `vertex_count > 65_535`, partitions triangles in input order into
///   parts of at most 65,535 unique vertices, reusing scratch buffers between
///   emissions.
pub(super) fn for_each_part(vertex_count: usize, indices: &[u32], mut emit: impl FnMut(Part<'_>)) {
    let tri_count = indices.len() / 3;
    if tri_count == 0 {
        return;
    }
    let tris = &indices[..tri_count * 3];

    if vertex_count <= MAX_U16_VERTS {
        let mut packed = Vec::with_capacity(tris.len());
        for &idx in tris {
            assert!(
                (idx as usize) < vertex_count,
                "index {idx} out of bounds for vertex_count={vertex_count}"
            );
            packed.push(idx as u16);
        }
        emit(Part { vertices: None, indices: &packed });
        return;
    }

    let mut epoch = vec![0u32; vertex_count];
    let mut local = vec![0u16; vertex_count];
    let mut generation: u32 = 1;
    let mut part_vertices: Vec<u32> = Vec::with_capacity(tris.len().min(MAX_U16_VERTS));
    let mut part_indices: Vec<u16> = Vec::with_capacity(tris.len().min(MAX_U16_VERTS * 6));

    for tri in tris.chunks_exact(3) {
        let (a, b, c) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        assert!(
            a < vertex_count && b < vertex_count && c < vertex_count,
            "triangle ({a}, {b}, {c}) out of bounds for vertex_count={vertex_count}"
        );
        let added = usize::from(epoch[a] != generation)
            + usize::from(b != a && epoch[b] != generation)
            + usize::from(c != a && c != b && epoch[c] != generation);
        if part_vertices.len() + added > MAX_U16_VERTS {
            emit(Part { vertices: Some(&part_vertices), indices: &part_indices });
            part_vertices.clear();
            part_indices.clear();
            generation = generation.wrapping_add(1);
            if generation == 0 {
                epoch.fill(0);
                generation = 1;
            }
        }
        for v in [a, b, c] {
            if epoch[v] != generation {
                let li = part_vertices.len() as u16;
                epoch[v] = generation;
                local[v] = li;
                part_vertices.push(v as u32);
            }
            part_indices.push(local[v]);
        }
    }

    if !part_indices.is_empty() {
        emit(Part { vertices: Some(&part_vertices), indices: &part_indices });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn collect_and_expand(vertex_count: usize, indices: &[u32]) -> (usize, Vec<bool>, Vec<u32>) {
        let mut parts = 0usize;
        let mut had_remap = Vec::new();
        let mut expanded = Vec::new();
        for_each_part(vertex_count, indices, |part| {
            parts += 1;
            had_remap.push(part.vertices.is_some());
            assert_eq!(part.indices.len() % 3, 0, "whole triangles per part");
            if let Some(verts) = part.vertices {
                assert!(verts.len() <= MAX_U16_VERTS, "exceeded 65,535 vertices");
                for &idx in part.indices {
                    assert!(idx < u16::MAX, "primitive-restart sentinel 0xFFFF emitted");
                    assert!((idx as usize) < verts.len(), "local index out of range");
                    expanded.push(verts[idx as usize]);
                }
            } else {
                for &idx in part.indices {
                    assert!(idx < u16::MAX, "primitive-restart sentinel 0xFFFF emitted");
                    assert!((idx as usize) < vertex_count, "index out of range");
                    expanded.push(u32::from(idx));
                }
            }
        });
        (parts, had_remap, expanded)
    }

    #[test]
    fn fits_exactly_65535_vertices_without_splitting() {
        let n = 65_535usize;
        let mut indices = Vec::with_capacity(n * 3);
        for i in 0..(n as u32 - 2) {
            indices.extend_from_slice(&[i, i + 1, i + 2]);
        }
        let (parts, remap, expanded) = collect_and_expand(n, &indices);
        assert_eq!(parts, 1);
        assert_eq!(remap, [false]);
        assert_eq!(expanded, indices);
    }

    #[test]
    fn splits_at_65536_vertices_and_roundtrips_exact_triangles() {
        let n = 65_536usize;
        let mut indices = Vec::with_capacity(n * 3);
        for i in (0..(n as u32 - 2)).step_by(3) {
            indices.extend_from_slice(&[i, i + 1, i + 2]);
        }
        // Explicitly reference the highest vertex 65_535 alongside 0 and 1.
        indices.extend_from_slice(&[0, 1, 65_535]);
        let (parts, remap, expanded) = collect_and_expand(n, &indices);
        assert_eq!(parts, 2, "65,536 used vertices must split into 2 parts");
        assert_eq!(remap, [true, true]);
        assert_eq!(expanded, indices, "expanding parts must match original triangle list");
    }

    #[test]
    fn triangle_with_far_apart_corners_and_three_parts_roundtrip() {
        let n = 150_000usize;
        let mut indices = Vec::new();
        // Triangle spanning across all 3 buckets right at the start.
        indices.extend_from_slice(&[0, 65_535, 149_999]);
        // Sequential fan/disjoint triangles covering all 150,000 vertices.
        for i in (0..149_997u32).step_by(3) {
            indices.extend_from_slice(&[i, i + 1, i + 2]);
        }
        // Repeated-corner triangle right near boundary + another far-apart triangle.
        indices.extend_from_slice(&[149_999, 70_000, 3]);
        indices.extend_from_slice(&[42, 42, 100_000]);

        let (parts, remap, expanded) = collect_and_expand(n, &indices);
        assert!(parts >= 3, "150,000 used vertices need at least 3 parts, got {parts}");
        assert!(remap.iter().all(|&r| r));
        assert_eq!(expanded, indices, "exact triangle order and winding preserved");
    }

    #[test]
    fn boundary_flush_handles_three_vs_two_new_corners() {
        // Fill exactly 65,533 unique vertices, then add a 2-new-corner degenerate
        // triangle (fits at 65,535) followed by a 1-new-corner triangle (must flush).
        let n = 65_540usize;
        let mut indices = Vec::new();
        for i in (0..65_532u32).step_by(3) {
            indices.extend_from_slice(&[i, i + 1, i + 2]);
        }
        // Now 65,532 verts mapped. Add 1 new + 2 existing -> 65,533.
        indices.extend_from_slice(&[0, 1, 65_532]);
        // Add 2 new (with one repeated) -> 65,535 (must fit in part 1!).
        indices.extend_from_slice(&[65_533, 65_533, 65_534]);
        // Add 1 new -> 65,536 (must flush into part 2!).
        indices.extend_from_slice(&[0, 65_534, 65_535]);

        let mut part_vert_counts = Vec::new();
        let mut expanded = Vec::new();
        for_each_part(n, &indices, |part| {
            let verts = part.vertices.expect("split path");
            part_vert_counts.push(verts.len());
            for &idx in part.indices {
                expanded.push(verts[idx as usize]);
            }
        });
        assert_eq!(part_vert_counts, [65_535, 3]);
        assert_eq!(expanded, indices);
    }

    #[test]
    fn empty_indices_emits_nothing() {
        let mut called = 0;
        for_each_part(100_000, &[], |_| called += 1);
        assert_eq!(called, 0);
    }
}
