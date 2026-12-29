// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Raw-byte lookups and direct geometry record fast-paths for [`EntityDecoder`].

use super::EntityDecoder;
use crate::parser::{parse_step_numeric, skip_step_trivia, StepRecord};

impl<'a> EntityDecoder<'a> {
    /// The miss path of an index lookup: two tests, unless this decoder reads a
    /// sparse arena or notes what it cannot read.
    #[inline]
    pub(crate) fn note_missing(&self, id: u32) {
        if let Some(sink) = &self.sparse_misses {
            sink.record_miss(id);
        }
        if let Some(failures) = &self.read_failures {
            failures.note_missing(id);
        }
    }

    /// Get raw bytes for an entity (for direct/fast parsing).
    /// Returns the full entity line including type and attributes
    #[inline]
    pub fn get_raw_bytes(&mut self, entity_id: u32) -> Option<&'a [u8]> {
        let index = match self.entity_index.as_ref() {
            Some(index) => index,
            None => {
                self.build_index();
                self.entity_index.as_ref()?
            }
        };
        let Some((start, end)) = index.lookup(entity_id) else {
            self.note_missing(entity_id);
            return None;
        };
        // An installed index's spans are caller data never checked against
        // these bytes (#4697); a span outside them is absent, not a panic.
        self.content.get(start..end)
    }

    /// Fast extraction of PolyLoop point IDs directly from raw bytes
    /// Bypasses full entity decoding for BREP optimization
    /// Returns list of entity IDs for CartesianPoints
    ///
    /// `None` when ANY `#<digits>` in the list is unrepresentable, not just when
    /// none of them is. A reference above `u32::MAX` is refused rather than
    /// wrapped (#3421), and dropping only that vertex would hand the caller a
    /// polygon one corner SHORTER than the file's: a different face, meshed
    /// and rendered as if it were the authored one.
    ///
    /// This accessor sees ids, not entities, so a reference that fits `u32`
    /// but names no record in the file is returned as written. Whether that
    /// id RESOLVES is the caller's half of the same rule, and every caller
    /// must refuse the whole loop on a miss rather than skip the point
    /// (`processors::helpers::extract_loop_points_by_id` and
    /// `processors::surface` both do). The coordinate sibling
    /// [`Self::get_polyloop_coords_cached_into`] enforces both halves itself
    /// because it resolves the points too.
    #[inline]
    pub fn get_polyloop_point_ids_fast(&mut self, entity_id: u32) -> Option<Vec<u32>> {
        // IFCPOLYLOOP((#id1,#id2,#id3,...)); every item one reference, or the
        // whole loop is refused (D3).
        if self.cache_provenance.is_some() {
            if let Some(res) = self.try_polyloop_point_ids_override(entity_id) {
                return res;
            }
        }
        let mut point_ids = Vec::with_capacity(8); // Most faces have 3-8 vertices
        StepRecord::parse(self.get_raw_bytes(entity_id)?)?.ref_list_at(0, &mut point_ids)?;
        (!point_ids.is_empty()).then_some(point_ids)
    }

    /// Fast extraction of CartesianPoint coordinates directly from raw bytes
    /// Bypasses full entity decoding for ~3x speedup on BREP-heavy files
    /// Returns (x, y, z) as f64 tuple
    #[inline]
    pub fn get_cartesian_point_fast(&mut self, entity_id: u32) -> Option<(f64, f64, f64)> {
        if self.cache_provenance.is_some() {
            if let Some(res) = self.try_cartesian_point_override(entity_id) {
                return res;
            }
        }
        parse_cartesian_point_inline(self.get_raw_bytes(entity_id)?)
    }

    /// Fast extraction of FaceBound info directly from raw bytes
    /// Returns (loop_id, orientation, is_outer_bound)
    /// Bypasses full entity decoding for BREP optimization
    #[inline]
    pub fn get_face_bound_fast(&mut self, entity_id: u32) -> Option<(u32, bool, bool)> {
        if self.cache_provenance.is_some() {
            if let Some(res) = self.try_face_bound_override(entity_id) {
                return res;
            }
        }
        let record = StepRecord::parse(self.get_raw_bytes(entity_id)?)?;
        // IFCFACEOUTERBOUND vs IFCFACEBOUND, under STEP's case-insensitive
        // keyword rule (#4497): a CamelCase `IfcFaceOuterBound` is an outer
        // bound too (#7689, CORE-11).
        let is_outer = record.keyword_is(b"IFCFACEOUTERBOUND");
        // An oversized or malformed loop ref fails this lookup outright, like
        // any other unresolvable reference (#3421). Orientation defaults to
        // true (.T.) when it is absent, `$` or not an enumeration; only `.F.`
        // flips it.
        let (loop_id, orientation) = record.ref_and_enum()?;
        let orientation = orientation.is_none_or(|e| !e.eq_ignore_ascii_case(b"F"));
        Some((loop_id, orientation, is_outer))
    }

    #[cold]
    #[inline(never)]
    fn try_polyloop_point_ids_override(&self, entity_id: u32) -> Option<Option<Vec<u32>>> {
        if !self.is_injected_override_slow(entity_id) {
            return None;
        }
        Some(self.cache.get(&entity_id).and_then(|entity| {
            let mut ids = Vec::new();
            extract_ref_list_entity(entity, &mut ids)?;
            Some(ids)
        }))
    }

    #[cold]
    #[inline(never)]
    fn try_cartesian_point_override(&self, entity_id: u32) -> Option<Option<(f64, f64, f64)>> {
        if !self.is_injected_override_slow(entity_id) {
            return None;
        }
        Some(
            self.cache
                .get(&entity_id)
                .and_then(|entity| extract_point_tuple_entity(entity)),
        )
    }

    #[cold]
    #[inline(never)]
    fn try_face_bound_override(&self, entity_id: u32) -> Option<Option<(u32, bool, bool)>> {
        if !self.is_injected_override_slow(entity_id) {
            return None;
        }
        Some(self.cache.get(&entity_id).and_then(|entity| {
            let is_outer = entity.ifc_type == crate::IfcType::IfcFaceOuterBound;
            let loop_id = entity.get_ref(crate::slot::IfcFaceBound::BOUND.index())?;
            let orientation = match entity.get(crate::slot::IfcFaceBound::ORIENTATION.index()) {
                Some(crate::AttributeValue::Enum(e)) => !e.eq_ignore_ascii_case("F"),
                _ => true,
            };
            Some((loop_id, orientation, is_outer))
        }))
    }
}

/// Parse cartesian point coordinates inline from raw bytes
/// Used by the cached polyloop coordinate readers for maximum performance
#[inline]
pub(super) fn parse_cartesian_point_inline(bytes: &[u8]) -> Option<(f64, f64, f64)> {
    StepRecord::parse(bytes)?.point_at(0)
}

/// `x,y)` or `x,y,z)`, starting just inside the coordinate list's `(`. Every
/// value goes through the shared STEP literal grammar and every separator is
/// checked, so a corrupted literal (`1.52.3`), a non-STEP spelling (`nan`) or a
/// corrupt last value (`3.x`) refuses the whole point instead of splitting it,
/// reading it as its prefix, or defaulting it to 0, which is what the full
/// tokenizer does with the same record (#5266). Comments are trivia here as
/// everywhere else (`3./* c */)` is a legal z). z defaults to 0 only for a
/// genuine 2D point, whose list closes right after y.
/// The same, also returning the index just past the
/// closing `)`, for a reader that checks what follows the list, and refuses
/// the point when `accept` refuses a literal's bytes.
#[inline]
pub(crate) fn parse_point_coordinates_end(
    bytes: &[u8], accept: impl Fn(&[u8]) -> bool,
) -> Option<((f64, f64, f64), usize)> {
    let value_at = |i: usize| -> Option<(f64, usize)> {
        let start = skip_step_trivia(bytes, i)?;
        let (value, len) = parse_step_numeric::<f64>(&bytes[start..])?;
        accept(&bytes[start..start + len]).then_some(())?;
        Some((value, skip_step_trivia(bytes, start + len)?))
    };
    let (x, i) = value_at(0)?;
    if bytes.get(i) != Some(&b',') {
        return None;
    }
    let (y, i) = value_at(i + 1)?;
    match bytes.get(i)? {
        b')' => return Some(((x, y, 0.0), i + 1)),
        b',' => {}
        _ => return None,
    }
    let (z, i) = value_at(i + 1)?;
    (bytes.get(i) == Some(&b')')).then_some(((x, y, z), i + 1))
}

fn untyped_finite_coord(value: &crate::AttributeValue) -> Option<f64> {
    // Match `parse_point_coordinates_end` / `parse_step_numeric`: accept only
    // untyped finite numeric literals (`REAL`/`INTEGER`), refusing typed
    // wrappers such as `IFCLENGTHMEASURE(1.)`.
    match value {
        crate::AttributeValue::Float(v) if v.is_finite() => Some(*v),
        crate::AttributeValue::Integer(i) => Some(*i as f64),
        _ => None,
    }
}

pub(super) fn extract_point_tuple_entity(
    entity: &crate::DecodedEntity,
) -> Option<(f64, f64, f64)> {
    // Type-agnostic fast probe (matches `StepRecord::point_at(0)` on both
    // `IfcCartesianPoint.Coordinates` and `IfcDirection.DirectionRatios`).
    let coords = entity.attributes.first()?.as_list()?;
    match coords {
        [x, y] => Some((untyped_finite_coord(x)?, untyped_finite_coord(y)?, 0.0)),
        [x, y, z] => Some((
            untyped_finite_coord(x)?,
            untyped_finite_coord(y)?,
            untyped_finite_coord(z)?,
        )),
        _ => None,
    }
}

pub(super) fn extract_cartesian_point_entity(
    entity: &crate::DecodedEntity,
) -> Option<(f64, f64, f64)> {
    if entity.ifc_type != crate::IfcType::IfcCartesianPoint {
        return None;
    }
    extract_point_tuple_entity(entity)
}

pub(super) fn extract_ref_list_entity(
    entity: &crate::DecodedEntity,
    ids: &mut Vec<u32>,
) -> Option<()> {
    ids.clear();
    // Type-agnostic fast probe (matches `StepRecord::ref_list_at(0)` across
    // `IfcPolyLoop`, `IfcFace`, `IfcConnectedFaceSet`, etc.).
    let list = entity.attributes.first()?.as_list()?;
    if list.is_empty() {
        return None;
    }
    ids.reserve(list.len());
    for item in list {
        let Some(id) = item.as_entity_ref() else {
            ids.clear();
            return None;
        };
        ids.push(id);
    }
    Some(())
}
