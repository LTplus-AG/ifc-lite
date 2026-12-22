// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The `JsValue`-free core of `SpacePlateHandle::addFace`: decode and bound
//! the flat room ring before any geometry runs. A child of
//! `space_plate_input` (the constructor and `fromWallRects` cores), it runs on
//! the native test target; tested in `space_plate_tests.rs`.

use ifc_lite_geometry::space_dcel::{EditError, MAX_FACE_VERTICES};

/// Why `build_face_ring` refused its input.
#[derive(Debug, PartialEq)]
pub(crate) enum FaceRingError {
    /// The array is not a list of points.
    Malformed(&'static str),
    /// `SpacePlate::add_face` would refuse the ring with this error.
    Refused(EditError),
}

/// Validate the flat ring `[x0, y0, x1, y1, …]` (stride 2, no repeated
/// closing vertex) and build its points. The vertex count is derived from the
/// wire length and refused BEFORE collecting, like `build_segments`.
/// `SpacePlate::add_face` applies the same limit; this check saves the copy.
pub(crate) fn build_face_ring(coords: &[f64]) -> Result<Vec<[f64; 2]>, FaceRingError> {
    if !coords.len().is_multiple_of(2) {
        return Err(FaceRingError::Malformed(
            "coords length must be even (x, y per vertex)",
        ));
    }
    if coords.len() / 2 > MAX_FACE_VERTICES {
        return Err(FaceRingError::Refused(EditError::TooManyVertices));
    }
    Ok(coords.chunks_exact(2).map(|c| [c[0], c[1]]).collect())
}
