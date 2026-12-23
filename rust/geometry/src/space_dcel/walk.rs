/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/. */

//! Half-edge walking iterators over a [`SpacePlate`]: one face cycle, and
//! the outgoing fan around a vertex. Split out of `mod.rs` for the
//! module-size ratchet; `SpacePlate::face_half_edges` / `vertex_fan`
//! construct them.
//!
//! Both stop after one step per half-edge in the plate (#14048). An intact
//! cycle is never longer, so the bound only matters if an edit has left a
//! `next`/`twin` chain that never returns to its start; then a walk ends
//! instead of looping forever.

use super::{HalfEdgeId, SpacePlate};

/// Iterator over the half-edges of one face cycle.
pub(super) struct FaceWalk<'a> {
    plate: &'a SpacePlate,
    start: Option<HalfEdgeId>,
    cur: Option<HalfEdgeId>,
    steps: usize,
}

impl<'a> FaceWalk<'a> {
    pub(super) fn new(plate: &'a SpacePlate, start: Option<HalfEdgeId>) -> Self {
        Self { plate, start, cur: None, steps: 0 }
    }
}

impl Iterator for FaceWalk<'_> {
    type Item = HalfEdgeId;
    fn next(&mut self) -> Option<HalfEdgeId> {
        let start = self.start?;
        self.steps += 1;
        if self.steps > self.plate.half_edges.len() {
            return None;
        }
        let cur = match self.cur {
            None => start,
            Some(c) => {
                let n = self.plate.half_edges[c.0 as usize].next;
                if n == start {
                    return None;
                }
                n
            }
        };
        self.cur = Some(cur);
        Some(cur)
    }
}

/// Iterator over the outgoing half-edges around a vertex (twin → next).
pub(super) struct VertexFan<'a> {
    plate: &'a SpacePlate,
    start: Option<HalfEdgeId>,
    cur: Option<HalfEdgeId>,
    steps: usize,
}

impl<'a> VertexFan<'a> {
    pub(super) fn new(plate: &'a SpacePlate, start: Option<HalfEdgeId>) -> Self {
        Self { plate, start, cur: None, steps: 0 }
    }
}

impl Iterator for VertexFan<'_> {
    type Item = HalfEdgeId;
    fn next(&mut self) -> Option<HalfEdgeId> {
        let start = self.start?;
        loop {
            self.steps += 1;
            if self.steps > self.plate.half_edges.len() {
                return None;
            }
            let cur = match self.cur {
                None => start,
                Some(c) => {
                    // Around a vertex: twin (incoming) then its next (outgoing).
                    let twin = self.plate.half_edges[c.0 as usize].twin;
                    let n = self.plate.half_edges[twin.0 as usize].next;
                    if n == start {
                        return None;
                    }
                    n
                }
            };
            self.cur = Some(cur);
            if self.plate.half_edges[cur.0 as usize].alive {
                return Some(cur);
            }
            if cur == start {
                return None;
            }
        }
    }
}
