// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where products are whose coordinates stand in a point list (#14545).
//!
//! Some files give every product the same placement and write its real place
//! only into the `IfcCartesianPointList3D` of its face set. Each list is read
//! once, as it streams by: its first point and its box are kept, never the
//! list. A face set and its list are looked up when the products of a push are
//! resolved, so their order within a push does not matter. What is unknown by
//! then leaves the product at its placement.

use super::core::UnboundedStreamScannerCore;
use super::parse::parse_ref_at;
use super::wire::*;
use ifc_lite_core::parser::{is_step_space, read_step_number, StepNumber};
use ifc_lite_core::slot::IfcTessellatedFaceSet;

/// First point, minimum and maximum.
const ROW: usize = 9;
/// Lists, and face sets, per generation, as in `eviction`: a full one retires
/// the one before, so the newest always survive.
const MAX_KEPT: usize = 16_384;
/// A longer number makes the list unknown. Only one that spans two pushes or
/// ends in a comment is copied at all.
const MAX_NUMBER: usize = 64;

/// The value of the STEP number at the start of `bytes`, and its length.
#[inline(never)]
pub(super) fn step_number(bytes: &[u8]) -> Option<(f64, usize)> {
    let (number, len) = read_step_number(bytes)?;
    match number {
        StepNumber::Integer(value) => Some((value as f64, len)),
        StepNumber::Real(value) => Some((value, len)),
        StepNumber::Unrepresentable(_) => None,
    }
}

#[derive(Clone, Copy, Default, PartialEq)]
enum State {
    /// Before the list, between its points, and in one of them.
    #[default]
    Before,
    Between,
    Point,
    /// Behind the list, with at least one point.
    Complete,
    Unknown,
}

/// The list that streams by, and what is kept of those before it.
#[derive(Default)]
pub(super) struct PointLists {
    state: State,
    row: [f64; ROW],
    empty: bool,
    point: [f64; 3],
    axis: usize,
    /// The start of a number that the last push ended in.
    number: Vec<u8>,
    rows: Vec<f64>,
    old_rows: Vec<f64>,
}

impl PointLists {
    pub(super) fn begin(&mut self) {
        self.state = State::Before;
        self.empty = true;
        self.number.clear();
    }

    fn add_number(&mut self, value: f64) {
        match self.point.get_mut(self.axis) {
            Some(slot) if self.state == State::Point => *slot = value,
            _ => self.state = State::Unknown,
        }
        self.axis += 1;
    }

    fn end_point(&mut self) {
        if self.axis != 3 { self.state = State::Unknown; return; }
        self.state = State::Between;
        if self.empty {
            self.empty = false;
            for part in self.row.chunks_exact_mut(3) { part.copy_from_slice(&self.point); }
            return;
        }
        for axis in 0..3 {
            let value = self.point[axis];
            if value < self.row[3 + axis] { self.row[3 + axis] = value; }
            if value > self.row[6 + axis] { self.row[6 + axis] = value; }
        }
    }

    /// Finish the number of the last push. Returns where the rest goes on.
    #[cold]
    fn finish_number(&mut self, bytes: &[u8]) -> usize {
        let ends = |&b: &u8| matches!(b, b',' | b')' | b'/' | b';' | b'\'') || is_step_space(b);
        let len = bytes.iter().position(ends).unwrap_or(bytes.len());
        if self.number.len() + len > MAX_NUMBER { self.state = State::Unknown; return 0; }
        self.number.extend_from_slice(&bytes[..len]);
        if len == bytes.len() { return len; }
        match step_number(&self.number) {
            Some((value, read)) if read == self.number.len() => self.add_number(value),
            _ => self.state = State::Unknown,
        }
        self.number.clear();
        len
    }

    /// Read on in the list. Returns how much of `bytes` belongs to it: the
    /// scanner goes on from there, also at what may begin a comment.
    pub(super) fn read(&mut self, bytes: &[u8]) -> usize {
        let mut i = 0;
        if !self.number.is_empty() { i = self.finish_number(bytes); }
        while let Some(&b) = bytes.get(i) {
            match (self.state, b) {
                (State::Complete | State::Unknown, _) | (_, b';' | b'\'' | b'/') => break,
                (State::Before, b'(') => self.state = State::Between,
                (State::Between, b'(') => { self.state = State::Point; self.axis = 0; }
                (State::Between, b')') => {
                    self.state = if self.empty { State::Unknown } else { State::Complete };
                }
                (State::Point, b')') => self.end_point(),
                (State::Between | State::Point, b',') => {}
                (State::Point, b'+' | b'-' | b'.' | b'0'..=b'9') => {
                    match step_number(&bytes[i..]) {
                        // The number may go on in the next push.
                        Some((value, len)) if i + len < bytes.len() => {
                            self.add_number(value);
                            i += len;
                            continue;
                        }
                        // So may one that is cut behind its `E`, or that a
                        // `/` follows which begins no comment here.
                        _ => return i + self.finish_number(&bytes[i..]),
                    }
                }
                (_, b) if is_step_space(b) => {}
                _ => self.state = State::Unknown,
            }
            i += 1;
        }
        i
    }
}

impl UnboundedStreamScannerCore {
    /// The list record `id` ended. It is a representation item no body draws.
    pub(super) fn finish_point_list(&mut self, id: u32) {
        self.maps[M_DRAWABLE_ITEMS].remove(&id);
        self.classify_non_drawable(id, true, UNSUPPORTED_ITEM);
        for map in [M_POINT_LISTS, M_POINT_LISTS_OLD] { self.maps[map].remove(&id); }
        if self.points.state != State::Complete { return; }
        if self.points.rows.len() >= MAX_KEPT * ROW {
            std::mem::swap(&mut self.points.rows, &mut self.points.old_rows);
            self.points.rows.clear();
            self.maps.swap(M_POINT_LISTS, M_POINT_LISTS_OLD);
            self.m_clear(M_POINT_LISTS);
        }
        let at = self.points.rows.len() as u32;
        let row = self.points.row;
        extend_f64(&mut self.points.rows, &row);
        self.m_put(M_POINT_LISTS, id, at);
    }

    /// Every product draws a face set. Its list may still come: 0 is none.
    pub(super) fn capture_face_set(&mut self, id: u32) {
        self.maps[M_DRAWABLE_ITEMS].remove(&id);
        self.forget_non_drawable(id);
        if self.m(M_FACE_SETS).len() >= MAX_KEPT {
            self.maps.swap(M_FACE_SETS, M_FACE_SETS_OLD);
            self.m_clear(M_FACE_SETS);
        }
        let list = parse_ref_at(&self.rec_body, IfcTessellatedFaceSet::COORDINATES.index());
        self.m_put(M_FACE_SETS, id, list.unwrap_or(0));
    }

    pub(super) fn face_set_list(&self, id: u32) -> Option<u32> {
        self.m_get(M_FACE_SETS, id).or_else(|| self.m_get(M_FACE_SETS_OLD, id))
    }

    /// First point and box of the face set `item` under the placement `place`,
    /// or NaN where any of it is unknown.
    pub(super) fn placed_points(&self, item: u32, place: &[f64; 12]) -> [f32; ROW] {
        let unknown = [f32::NAN; ROW];
        let Some(list) = self.face_set_list(item) else { return unknown; };
        let row = match (self.m_get(M_POINT_LISTS, list), self.m_get(M_POINT_LISTS_OLD, list)) {
            (Some(at), _) => self.points.rows.get(at as usize..),
            (None, Some(at)) => self.points.old_rows.get(at as usize..),
            _ => None,
        };
        let Some(&[x, y, z, ax, ay, az, bx, by, bz]) = row.and_then(|r| r.get(..ROW)) else { return unknown; };
        let mut out = [0.0f32; ROW];
        for axis in 0..3 {
            let &[p, q, r, t] = &place[4 * axis..4 * axis + 4] else { return unknown; };
            // A turned box: the least and the most each side can add.
            let (mut min, mut max) = (t, t);
            for (k, a, b) in [(p, ax, bx), (q, ay, by), (r, az, bz)] {
                min += (k * a).min(k * b);
                max += (k * a).max(k * b);
            }
            out[axis] = (p * x + q * y + r * z + t) as f32;
            out[3 + axis] = min as f32;
            out[6 + axis] = max as f32;
        }
        if out.iter().all(|v| v.is_finite()) { out } else { unknown }
    }
}

#[cfg(test)]
#[path = "point_lists_tests.rs"]
mod tests;
