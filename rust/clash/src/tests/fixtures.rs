// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::ClashSession;

/// Axis-aligned box mesh (12 triangles) as `(positions, local indices, aabb)` in `f32`,
/// with independent half-extents and local indices in the reference winding order.
pub(crate) fn box_mesh(c: [f32; 3], h: [f32; 3]) -> (Vec<f32>, Vec<u32>, Vec<f32>) {
    let corners = [
        [c[0] - h[0], c[1] - h[1], c[2] - h[2]],
        [c[0] + h[0], c[1] - h[1], c[2] - h[2]],
        [c[0] + h[0], c[1] + h[1], c[2] - h[2]],
        [c[0] - h[0], c[1] + h[1], c[2] - h[2]],
        [c[0] - h[0], c[1] - h[1], c[2] + h[2]],
        [c[0] + h[0], c[1] - h[1], c[2] + h[2]],
        [c[0] + h[0], c[1] + h[1], c[2] + h[2]],
        [c[0] - h[0], c[1] + h[1], c[2] + h[2]],
    ];
    let mut positions = Vec::with_capacity(24);
    for p in &corners {
        positions.extend_from_slice(p);
    }
    let indices: Vec<u32> = vec![
        0, 1, 2, 0, 2, 3, 4, 6, 5, 4, 7, 6, 0, 5, 1, 0, 4, 5, 3, 2, 6, 3, 6, 7, 0, 3, 7, 0, 7, 4,
        1, 5, 6, 1, 6, 2,
    ];
    let aabb = vec![
        c[0] - h[0],
        c[1] - h[1],
        c[2] - h[2],
        c[0] + h[0],
        c[1] + h[1],
        c[2] + h[2],
    ];
    (positions, indices, aabb)
}

pub(crate) fn session_of(parts: &[(Vec<f32>, Vec<u32>, Vec<f32>)]) -> ClashSession {
    let mut positions = Vec::new();
    let mut pos_ranges = Vec::new();
    let mut indices = Vec::new();
    let mut idx_ranges = Vec::new();
    let mut aabbs = Vec::new();
    for (p, i, a) in parts {
        pos_ranges.push(positions.len() as u32);
        pos_ranges.push(p.len() as u32);
        positions.extend_from_slice(p);
        idx_ranges.push(indices.len() as u32);
        idx_ranges.push(i.len() as u32);
        indices.extend_from_slice(i);
        aabbs.extend_from_slice(a);
    }
    let mut session = ClashSession::new();
    session.ingest(&positions, &pos_ranges, &indices, &idx_ranges, &aabbs);
    session
}
