// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where products are whose coordinates stand in a point list (#14545).
//!
//! Some files give every product the same placement and write its real place
//! only into the `IfcCartesianPointList3D` of its face set. Each list is read
//! once, as it streams by: its first point and its box are kept, never the
//! list. Both the fast path and the incremental parser fold every complete
//! triple into the same extrema, regardless of where a push ends.

use super::core::UnboundedStreamScannerCore;
use super::parse::{parse_opt_ref_at, RefAttr};
pub(super) use super::point_list_fast::step_number;
use super::point_list_fast::fast_triple;
use super::wire::*;
use ifc_lite_core::parser::is_step_space;
use ifc_lite_core::slot::IfcTessellatedFaceSet;

/// First point, minimum and maximum.
const ROW: usize = 9;
/// Lists, and face sets, per generation, as in `eviction`: a full one retires
/// the one before, so the newest always survive.
const MAX_KEPT: usize = 16_384;
/// A longer number makes the list unknown. Only one that spans two pushes or
/// ends in a comment is copied at all.
const MAX_NUMBER: usize = 64;

#[derive(Clone, Copy, Default, PartialEq)]
enum State {
    #[default]
    Before,
    ExpectPoint,
    AfterPoint,
    ExpectCoord,
    AfterCoord,
    AfterList,
    /// Behind the list, with at least one point and a closing `)` or `,`.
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
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn begin(&mut self) {
        self.state = State::Before;
        self.empty = true;
        self.number.clear();
    }

    #[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn record_point(&mut self, pt: [f64; 3]) {
        if self.empty {
            self.empty = false;
            for part in self.row.chunks_exact_mut(3) { part.copy_from_slice(&pt); }
            return;
        }
        for (axis, &value) in pt.iter().enumerate() {
            if value < self.row[3 + axis] { self.row[3 + axis] = value; }
            if value > self.row[6 + axis] { self.row[6 + axis] = value; }
        }
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn add_number(&mut self, value: f64) {
        match self.point.get_mut(self.axis) {
            Some(slot) if self.state == State::ExpectCoord => {
                *slot = value;
                self.axis += 1;
                self.state = State::AfterCoord;
            }
            _ => self.state = State::Unknown,
        }
    }

    /// Finish the number of the last push. Returns where the rest goes on.
    #[cold]
    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn finish_number(&mut self, bytes: &[u8]) -> usize {
        let ends = |&b: &u8| matches!(b, b',' | b')' | b'/' | b';' | b'\'') || is_step_space(b);
        let len = bytes.iter().position(ends).unwrap_or(bytes.len());
        if self.number.len() + len > MAX_NUMBER {
            self.number.clear();
            self.state = State::Unknown;
            return 0;
        }
        self.number.extend_from_slice(&bytes[..len]);
        if len == bytes.len() { return len; }
        match step_number(&self.number) {
            Some((value, read)) if read == self.number.len() => self.add_number(value),
            _ => self.state = State::Unknown,
        }
        self.number.clear();
        len
    }

    /// Consume consecutive simple triples. Leave comments, whitespace,
    /// split triples and other STEP number forms to the incremental parser.
    #[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
    fn step_fast_points(&mut self, bytes: &[u8], mut i: usize) -> usize {
        while let Some((pt, len)) = fast_triple(&bytes[i..]) {
            self.record_point(pt);
            i += len;
            if bytes.get(i) != Some(&b',') {
                self.state = State::AfterPoint;
                break;
            }
            i += 1;
        }
        i
    }

    /// Read on in the list. Returns how much of `bytes` belongs to it: the
    /// scanner goes on from there, also at what may begin a comment.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn read(&mut self, bytes: &[u8]) -> usize {
        let mut i = if self.number.is_empty() { 0 } else { self.finish_number(bytes) };
        while i < bytes.len() {
            if self.state == State::ExpectPoint {
                i = self.step_fast_points(bytes, i);
                if i == bytes.len() { break; }
            }
            let b = bytes[i];
            match (self.state, b) {
                (State::Complete | State::Unknown, _) | (_, b';' | b'/') => break,
                (_, b'\'') => {
                    self.state = State::Unknown;
                    break;
                }
                (State::Before, b'(') => self.state = State::ExpectPoint,
                (State::ExpectPoint, b'(') => { self.state = State::ExpectCoord; self.axis = 0; }
                (State::AfterPoint, b',') => self.state = State::ExpectPoint,
                (State::AfterPoint, b')') => self.state = State::AfterList,
                (State::AfterCoord, b',') if self.axis < 3 => self.state = State::ExpectCoord,
                (State::AfterCoord, b')') if self.axis == 3 => {
                    self.record_point(self.point);
                    self.state = State::AfterPoint;
                }
                (State::AfterList, b')' | b',') => self.state = State::Complete,
                (State::ExpectCoord, b'+' | b'-' | b'.' | b'0'..=b'9') => {
                    match step_number(&bytes[i..]) {
                        Some((value, len)) if i + len < bytes.len() => {
                            self.add_number(value);
                            i += len;
                        }
                        _ => i += self.finish_number(&bytes[i..]),
                    }
                    continue;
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
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn finish_point_list(&mut self, id: u32) {
        self.classify_non_drawable(id, true, UNSUPPORTED_ITEM);
        if self.points.state != State::Complete {
            for map in [M_POINT_LISTS, M_POINT_LISTS_OLD] { self.maps[map].remove(&id); }
            return;
        }
        if !self.maps[M_POINT_LISTS_OLD].is_empty() {
            self.maps[M_POINT_LISTS_OLD].remove(&id);
        }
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
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn capture_face_set(&mut self, id: u32) {
        if self.m(M_FACE_SETS).len() >= MAX_KEPT {
            self.maps.swap(M_FACE_SETS, M_FACE_SETS_OLD);
            self.m_clear(M_FACE_SETS);
        }
        let list = match parse_opt_ref_at(&self.rec_body, IfcTessellatedFaceSet::COORDINATES.index()) {
            RefAttr::Valid(list) => list,
            _ => 0,
        };
        self.m_put(M_FACE_SETS, id, list);
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn face_set_list(&self, id: u32) -> Option<u32> {
        self.m_get(M_FACE_SETS, id).or_else(|| self.m_get(M_FACE_SETS_OLD, id))
    }

    /// Keep the local box until every parent is known. Rotating an intermediate
    /// axis-aligned box again would enlarge it even for cancelling rotations.
    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn local_points(&self, items: &[u32]) -> Option<[f64; ROW]> {
        // The first drawable still owns the first point. A mapped item or
        // solid cannot supply that point in this coordinate frame.
        let (&first, rest) = items.split_first()?;
        let mut bounds = *self.list_row(self.face_set_list(first)?)?;
        // At most 64 items share the shape slab. Fold in place so even a
        // late parent needs only one local box, never a row per face set.
        for &item in rest {
            let Some(list) = self.face_set_list(item) else {
                // An unknown item could be another face set. Do not publish
                // a partial box when its record or coordinates are missing.
                if self.drawable_map_id(item).is_none() && self.non_drawable_kind(item).is_none()
                    && !self.is_placement_item(item)
                {
                    return None;
                }
                continue;
            };
            let row = self.list_row(list)?;
            for axis in 0..3 {
                bounds[3 + axis] = bounds[3 + axis].min(row[3 + axis]);
                bounds[6 + axis] = bounds[6 + axis].max(row[6 + axis]);
            }
        }
        Some(bounds)
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] fn list_row(&self, list: u32) -> Option<&[f64; ROW]> {
        let row = match (self.m_get(M_POINT_LISTS, list), self.m_get(M_POINT_LISTS_OLD, list)) {
            (Some(at), _) => self.points.rows.get(at as usize..),
            (None, Some(at)) => self.points.old_rows.get(at as usize..),
            _ => None,
        }?;
        row.first_chunk()
    }

    #[cfg_attr(wasm_core_opt_size, optimize(size))] pub(super) fn placed_points(row: &[f64; ROW], place: &[f64; 12]) -> [f32; ROW] {
        let unknown = [f32::NAN; ROW];
        let &[x, y, z, ax, ay, az, bx, by, bz] = row;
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
