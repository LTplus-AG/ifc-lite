// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The vertex limit on one room ring, and the checks the edits that lengthen
//! a ring make before they change anything (#14200).

use super::walk::FaceWalk;
use super::{EditError, HalfEdgeId, SpacePlate};

/// Most vertices one room ring may have after `add_face`, `split_edge`,
/// `merge_faces` or `remove_edge`.
///
/// The limit is on rooms that an edit makes longer. A room that is already
/// longer can still be dragged, cut in two and shortened.
pub const MAX_FACE_VERTICES: usize = 16_384;

/// Refuse a room ring of `vertices` vertices when it is over the limit.
pub(super) fn check_ring_len(vertices: usize) -> Result<(), EditError> {
    if vertices > MAX_FACE_VERTICES {
        return Err(EditError::TooManyVertices);
    }
    Ok(())
}

impl SpacePlate {
    /// Vertices on the cycle through `h`, counted no further than one past the
    /// limit.
    fn ring_len(&self, h: HalfEdgeId) -> usize {
        FaceWalk::new(self, Some(h))
            .take(MAX_FACE_VERTICES + 1)
            .count()
    }

    /// Check the room rings on both sides of `h` before `split_edge` puts one
    /// more vertex on it. A bridge edge lies on one ring twice, and so does
    /// its new vertex.
    pub(super) fn check_split_edge(&self, h: HalfEdgeId) -> Result<(), EditError> {
        let he = &self.half_edges[h.0 as usize];
        let across = self.half_edges[he.twin.0 as usize].face;
        let added = if he.face == across { 2 } else { 1 };
        for (side, face) in [(h, he.face), (he.twin, across)] {
            if !self.faces[face.0 as usize].is_outer {
                check_ring_len(self.ring_len(side) + added)?;
            }
        }
        Ok(())
    }

    /// Check the ring `merge_faces` leaves when it removes `h` and its twin
    /// from the two rings they lie on.
    pub(super) fn check_merge_faces(&self, h: HalfEdgeId) -> Result<(), EditError> {
        let twin = self.half_edges[h.0 as usize].twin;
        check_ring_len(self.ring_len(h) + self.ring_len(twin) - 2)
    }
}
