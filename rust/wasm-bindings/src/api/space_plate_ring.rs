// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The `JsValue`-free core of `SpacePlateHandle::addFace`: decode and bound
//! the flat room ring before any geometry runs. A child of
//! `space_plate_input` (the constructor and `fromWallRects` cores) so it
//! shares that module's segment ceiling and runs on the native test target;
//! tested in `space_plate_tests.rs`.

use super::MAX_INPUT_SEGMENTS;

/// The segment list's edge budget, applied to one authored room ring:
/// `SpacePlate::add_face` tests every edge pair for self-intersection
/// (O(n^2)), so an unbounded ring is as much a DoS as an unbounded segment
/// list (#14048).
const MAX_FACE_VERTICES: usize = MAX_INPUT_SEGMENTS;

/// Validate the flat ring `[x0, y0, x1, y1, …]` (stride 2, no repeated
/// closing vertex) and build its points. The vertex count is derived from the
/// wire length and refused BEFORE collecting, like `build_segments`.
pub(crate) fn build_face_ring(coords: &[f64]) -> Result<Vec<[f64; 2]>, String> {
    if !coords.len().is_multiple_of(2) {
        return Err("coords length must be even (x, y per vertex)".to_string());
    }
    if coords.len() / 2 > MAX_FACE_VERTICES {
        return Err("too many vertices for a space-plate room".to_string());
    }
    Ok(coords.chunks_exact(2).map(|c| [c[0], c[1]]).collect())
}
