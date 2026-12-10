// SPDX-License-Identifier: MPL-2.0
//! IFC4 / IFC4X3 -> IFC2X3: an indexed poly curve made of straight segments
//! becomes an `IfcPolyline` (#12611). Twin of `schema-converter-indexed-curves.ts`.
//!
//! IFC2X3 has no `IfcIndexedPolyCurve`, `IfcCartesianPointList2D` or
//! `IfcLineIndex`, and each is a non-rooted resource that cannot be proxied, so
//! the export refused the file. A curve whose `Segments` is `$` or holds only
//! `IfcLineIndex` values is exactly a polyline through the listed points, so
//! this pre-pass reads the source once and rewrites:
//!
//! - the curve stays at its own id (every `IfcShapeRepresentation.Items`,
//!   `IfcStyledItem.Item` or profile naming it stays valid) as
//!   `IfcPolyline((#points))`, with one `IfcCartesianPoint` per point used (2D
//!   or 3D as its list is), shared by every curve over the same list; a closed
//!   curve names its first point again, as it did through the same index;
//! - with no `Segments` the polyline runs through the whole list in order;
//!   with `IfcLineIndex` runs it follows them, a run starting at the point the
//!   previous one ended at, and a run that starts anywhere else leaves the
//!   curve as it was;
//! - the point list is omitted, but only when no other record names it.
//!
//! An `IfcArcIndex` segment has no exact IFC2X3 polyline equivalent: the curve
//! is refused, naming the segment (and so is its point list, which the export
//! would otherwise refuse first without saying why). A curve whose lists
//! cannot be read, or whose indices fall outside its list, is left alone, so
//! the export refuses it as before. Only an unedited full export arms it, with every record converted
//! here at scan time and its ids taken from the writer's allocator in file
//! order.

use ifc_lite_core::slot::{IfcCartesianPointList2D, IfcCartesianPointList3D, IfcIndexedPolyCurve};
use std::collections::{HashMap, HashSet};
use std::fmt::Write as _;

use crate::schema_structural_axes::list_items;
use crate::schema_structural_links::{slot_ref, slot_unset};
use crate::step_slot::without_comments;

const CURVE: &str = "IFCINDEXEDPOLYCURVE";
const LIST_2D: &str = "IFCCARTESIANPOINTLIST2D";
const LIST_3D: &str = "IFCCARTESIANPOINTLIST3D";

// Both point-list types use the same STEP layout. Check that at compile time
// so the shared reader follows the generated slots for both dimensions.
const COORD_LIST: usize = IfcCartesianPointList2D::COORD_LIST.index();
const TAG_LIST: usize = IfcCartesianPointList2D::TAG_LIST.index();
const _: () = assert!(COORD_LIST == IfcCartesianPointList3D::COORD_LIST.index());
const _: () = assert!(TAG_LIST == IfcCartesianPointList3D::TAG_LIST.index());

/// Why the TypeScript twin and this one refuse a curve with an arc segment.
pub(crate) const ARC_REASON: &str =
    "it has an IfcArcIndex segment, and IFC2X3 has no polyline that is exactly an arc.";

/// What [`IndexedCurves::apply`] decided for one record.
pub(crate) enum Applied {
    /// The record's final text, or empty for a record the conversion omits.
    Done(String),
    /// The export is refused because of this curve's arc segment.
    Refused(u32),
}

#[derive(Default)]
pub(crate) struct IndexedCurves {
    written: HashMap<u32, String>,
    omitted: HashSet<u32>,
    /// Per point list, how many converted curves reference it (for shared-list omission with tessellation).
    list_claims: HashMap<u32, usize>,
    /// A curve with an arc segment, and its point list, by the curve's id.
    refused: HashMap<u32, u32>,
    added: Vec<String>,
    /// Converted curves that set `SelfIntersect`, and omitted point lists that
    /// carried a `TagList`: values IfcPolyline and IfcCartesianPoint have no slot for.
    dropped_flags: usize,
    dropped_tags: usize,
}

/// Whether a slot token holds a value, a missing slot being none.
fn populated(slot: Option<&String>) -> bool {
    slot.is_some_and(|t| !slot_unset(t))
}

enum Segments {
    /// `$`: the whole list in order.
    Whole,
    Through(Vec<usize>),
    Arc,
}

fn contains_ci(haystack: &[u8], needle: &[u8]) -> bool {
    haystack
        .windows(needle.len())
        .any(|w| w.eq_ignore_ascii_case(needle))
}

fn index_list(token: &str) -> Option<Vec<usize>> {
    list_items(token)?
        .iter()
        .map(|t| {
            // STEP allows the sign on a positive integer.
            let t = t.trim().strip_prefix('+').unwrap_or(t.trim());
            (!t.is_empty() && t.bytes().all(|b| b.is_ascii_digit()))
                .then(|| t.parse().ok())
                .flatten()
        })
        .collect()
}

/// A coordinate's number, skipping a comment in it as the TypeScript twin does.
fn coordinate(token: &str) -> Option<f64> {
    if token.contains("/*") {
        crate::schema_ifc2x3_records::num(&without_comments(token))
    } else {
        crate::schema_ifc2x3_records::num(token)
    }
}

/// `IFCLINEINDEX((1,2))` or `IFCARCINDEX((1,2,3))`: the keyword and the index list's text.
fn typed_segment(token: &str) -> Option<(&str, &str)> {
    let t = token.trim();
    let open = t.find('(')?;
    let inner = t[open + 1..].strip_suffix(')')?.trim();
    (inner.starts_with('(') && inner.ends_with(')')).then_some((t[..open].trim(), inner))
}

fn read_segments(token: &str) -> Option<Segments> {
    if slot_unset(token) {
        return Some(Segments::Whole);
    }
    let segments = list_items(token).filter(|s| !s.is_empty())?;
    let mut through: Vec<usize> = Vec::new();
    for segment in &segments {
        let segment = without_comments(segment); // STEP comments may part its tokens
        let (keyword, inner) = typed_segment(&segment)?;
        if keyword.eq_ignore_ascii_case("IFCARCINDEX") {
            return Some(Segments::Arc);
        }
        if !keyword.eq_ignore_ascii_case("IFCLINEINDEX") {
            return None;
        }
        let run = index_list(inner).filter(|r| r.len() >= 2)?;
        match through.last() {
            Some(&last) if last != run[0] => return None,
            Some(_) => through.extend(&run[1..]),
            None => through.extend(run),
        }
    }
    Some(Segments::Through(through))
}

impl IndexedCurves {
    /// Reads an IFC4 or IFC4X3 source going to IFC2X3; anything else arms nothing.
    #[inline(never)]
    pub(crate) fn scan(
        content: &[u8],
        from: &str,
        to: &str,
        kept: &dyn Fn(u32, usize) -> bool,
        allocate: &mut dyn FnMut() -> Option<u32>,
    ) -> Self {
        if to != "IFC2X3" || !matches!(from, "IFC4" | "IFC4X3") {
            return Self::default();
        }
        if !contains_ci(content, CURVE.as_bytes()) {
            return Self::default();
        }
        // id -> (kind, record span), for the curves and point lists only.
        let mut spans: HashMap<u32, (&str, usize, usize)> = HashMap::new();
        let mut order: Vec<u32> = Vec::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        while let Some((id, ty, start, end)) = scanner.next_entity() {
            if !kept(id, start) {
                continue;
            }
            let Some(kind) = [CURVE, LIST_2D, LIST_3D].into_iter().find(|k| ty.eq_ignore_ascii_case(k)) else {
                continue;
            };
            if kind == CURVE {
                order.push(id);
            }
            spans.insert(id, (kind, start, end));
        }
        let read = |id: u32| -> Option<Vec<String>> {
            let &(_, start, end) = spans.get(&id)?;
            crate::step_log::read_slots(&String::from_utf8_lossy(&content[start..end]))
                .map(|(_, slots)| slots)
        };
        let mut lists = HashMap::new();
        let mut out = Self::default();
        let mut naming: HashMap<u32, usize> = HashMap::new();
        for id in order {
            let Some(slots) = read(id).filter(|s| s.len() == 3) else {
                continue;
            };
            let Some(list) = slot_ref(&slots[IfcIndexedPolyCurve::POINTS.index()]) else {
                continue;
            };
            let dim = match spans.get(&list).map(|&(kind, _, _)| kind) {
                Some(LIST_2D) => 2,
                Some(LIST_3D) => 3,
                _ => continue,
            };
            let points = lists.entry(list).or_insert_with(|| {
                let members = read(list)?.get(COORD_LIST).and_then(|t| list_items(t))?;
                (!members.is_empty()
                    && members.iter().all(|m| {
                        list_items(m).is_some_and(|c| {
                            c.len() == dim && c.iter().all(|x| coordinate(x).is_some())
                        })
                    }))
                .then(|| members.into_iter().map(|text| (text, None)).collect::<Vec<_>>())
            });
            let Some(points) = points.as_deref_mut() else {
                continue;
            };
            let through = match read_segments(&slots[IfcIndexedPolyCurve::SEGMENTS.index()]) {
                None => continue,
                Some(Segments::Arc) => {
                    out.refused.insert(id, id);
                    out.refused.entry(list).or_insert(id); // named by its first arc curve
                    continue;
                }
                Some(Segments::Whole) => (1..=points.len()).collect(),
                Some(Segments::Through(t)) => t,
            };
            if through.len() < 2 || through.iter().any(|i| !(1..=points.len()).contains(i)) {
                continue;
            }
            let mut line = format!("#{id}=IFCPOLYLINE((");
            for (position, index) in through.into_iter().enumerate() {
                let (coordinates, point_id) = &mut points[index - 1];
                let point = match *point_id {
                    Some(point) => point,
                    None => {
                        let Some(point) = allocate() else { return Self::default(); };
                        out.added.push(format!("#{point}=IFCCARTESIANPOINT({});", coordinates.trim()));
                        *point_id = Some(point);
                        point
                    }
                };
                if position > 0 { line.push(','); }
                write!(line, "#{point}").expect("writing to String cannot fail");
            }
            line.push_str("));");
            out.written.insert(id, line);
            out.dropped_flags += usize::from(populated(slots.get(IfcIndexedPolyCurve::SELF_INTERSECT.index())));
            *naming.entry(list).or_insert(0) += 1;
        }
        if naming.is_empty() {
            return out;
        }
        // Reference counts over every kept record, to omit only the lists no one else names.
        let mut uses: HashMap<u32, usize> = HashMap::new();
        let mut scanner = ifc_lite_core::EntityScanner::new(content);
        let mut refs = Vec::new();
        while let Some((id, _, start, end)) = scanner.next_entity() {
            if !kept(id, start) {
                continue;
            }
            refs.clear();
            crate::merged::arg_refs(&content[start..end], &mut refs);
            refs.sort_unstable();
            refs.dedup();
            for r in &refs {
                if naming.contains_key(r) {
                    *uses.entry(*r).or_insert(0) += 1;
                }
            }
        }
        for (&list, &n) in &naming {
            if uses.get(&list) == Some(&n) {
                out.omitted.insert(list);
                out.dropped_tags += usize::from(read(list).is_some_and(|s| populated(s.get(TAG_LIST))));
            }
        }
        out.list_claims = naming;
        out
    }

    /// Per point list, how many converted curves reference it.
    pub(crate) fn list_claims(&self) -> &HashMap<u32, usize> {
        &self.list_claims
    }

    /// The conversion of source record `id`, `None` for a record it leaves to the generic path.
    pub(crate) fn apply(&self, id: u32) -> Option<Applied> {
        if let Some(curve) = self.refused.get(&id) {
            return Some(Applied::Refused(*curve));
        }
        if self.omitted.contains(&id) {
            return Some(Applied::Done(String::new()));
        }
        self.written.get(&id).map(|t| Applied::Done(t.clone()))
    }

    /// Records written, to append after the source records.
    pub(crate) fn added(&mut self) -> Vec<String> {
        std::mem::take(&mut self.added)
    }

    /// The SelfIntersect flags and TagLists the conversion has no slot for, one per value.
    pub(crate) fn dropped_values(&self) -> usize {
        self.dropped_flags + self.dropped_tags
    }

    pub(crate) fn warnings(&self) -> Vec<String> {
        if self.written.is_empty() {
            return Vec::new();
        }
        let mut out = vec![format!("{} IfcIndexedPolyCurve(s) were written as IfcPolyline through the same points, which IFC2X3 lacks the indexed form of (#12611).", self.written.len())];
        if self.dropped_flags + self.dropped_tags > 0 {
            out.push(format!("{} SelfIntersect flag(s) and {} point-list TagList(s) were dropped: IfcPolyline and IfcCartesianPoint have no slot for them (#12611).", self.dropped_flags, self.dropped_tags));
        }
        out
    }
}

#[cfg(test)]
#[path = "schema_indexed_curves_tests.rs"]
mod tests;
