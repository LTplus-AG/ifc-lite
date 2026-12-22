// SPDX-License-Identifier: MPL-2.0
//! Who names each placement, intersection and styled item's member in an
//! IFC2X3 DATA section, read a chunk at a time from the held section, so
//! [`place_found`](super::place_found) builds its record
//! table only for a section it changes.

use std::borrow::Cow;
use std::collections::{HashMap, HashSet};

use super::style_assignments::{member_ids, member_kind, STYLED_ITEM};
use crate::schema_ifc2x3_records::{each_record, ref_id, Rec, text_of, widened, Records, GRID_PLACEMENT, INTERSECTION, LOCAL, OBJECT_PLACEMENT};

/// Who names each placement and intersection.
#[derive(Default)]
pub(crate) struct Users {
    pub(crate) children: HashMap<u32, Vec<u32>>,
    pub(crate) products: HashMap<u32, Vec<u32>>,
    pub(crate) others: HashSet<u32>,
    pub(crate) crossings: HashMap<u32, usize>,
    /// Every grid placement, in file order.
    grids: Vec<u32>,
    /// Only styled items that need a wrapper and the members they name.
    pub(crate) style_records: HashSet<u32>,
}

impl Users {
    /// Whether [`place_found`](super::place_found) may
    /// change anything: a grid placement no product names and nothing names
    /// but local placements relative to it, a placement two products name, or
    /// a styled item that names a style directly, and only styles and
    /// assignments that are written.
    pub(crate) fn has_work(&self) -> bool {
        !self.style_records.is_empty()
            || self.grids.iter().any(|id| !self.others.contains(id) && !self.products.contains_key(id))
            || self.products.values().any(|placed| placed.len() > 1)
    }
}

/// The styled items' members, flat, and where each item's run ends.
#[derive(Default)]
struct Styled {
    members: Vec<u32>,
    ends: Vec<(u32, usize)>,
}

/// Who names each placement and intersection in the section `chunks` make up,
/// in order, each cut right after a record. Read twice, a chunk decoded at a
/// time, so nothing is held per record but the placements' and styled items'.
pub(crate) fn users<T: AsRef<[u8]>>(chunks: &[T]) -> Users {
    // Read as [`text_of`] reads the joined section: one char per byte
    // throughout when any of it is not UTF-8, which moves every offset after.
    let widen = chunks.iter().any(|chunk| std::str::from_utf8(chunk.as_ref()).is_err());
    users_from_records(|visit| each_rec(chunks, widen, visit))
}

/// Same two passes over replayable UTF-8 records in the merged exporter.
pub(crate) fn users_from_records(mut scan: impl FnMut(&mut dyn FnMut(Rec<'_>))) -> Users {
    let mut found = Users::default();
    let mut placements = HashSet::new();
    let mut styled = Styled::default();
    scan(&mut |rec| {
        if rec.ty == LOCAL || rec.ty == GRID_PLACEMENT {
            placements.insert(rec.id);
            if rec.ty == GRID_PLACEMENT {
                found.grids.push(rec.id);
            }
        } else if rec.ty == INTERSECTION {
            found.crossings.insert(rec.id, 0);
        } else if rec.ty == STYLED_ITEM {
            // A member that is not a reference is a record the pass leaves.
            if let Some(ids) = member_ids(rec.text).and_then(|ids| ids.into_iter().collect::<Option<Vec<u32>>>()) {
                styled.members.extend(ids);
                styled.ends.push((rec.id, styled.members.len()));
            }
        }
    });
    let wanted: HashSet<u32> = styled.members.iter().copied().collect();
    if placements.is_empty() && wanted.is_empty() {
        return found;
    }
    // The last record read for each member's id, as `Records::get` finds it.
    let mut kinds: HashMap<u32, Option<bool>> = HashMap::new();
    scan(&mut |rec| {
        if wanted.contains(&rec.id) {
            kinds.insert(rec.id, member_kind(&rec.ty));
        }
        if !placements.is_empty() {
            name_placements(&mut found, &placements, &rec);
        }
    });
    let mut start = 0;
    for (id, end) in styled.ends {
        let item = &styled.members[start..end];
        start = end;
        let mut kind = item.iter().map(|id| kinds.get(id).copied().flatten());
        let all_written = kind.clone().all(|k| k.is_some());
        if all_written && kind.any(|k| k == Some(true)) {
            found.style_records.insert(id);
            found.style_records.extend(item);
        }
    }
    found
}

/// Note who `rec` names among `placements` and the intersections.
fn name_placements(found: &mut Users, placements: &HashSet<u32>, rec: &Rec<'_>) {
    let mut hits = Vec::new();
    for id in crate::step_text::ref_spans(&rec.text.as_bytes()[rec.open..]).filter_map(|span| span.id) {
        if placements.contains(&id) {
            hits.push(id);
        } else if let Some(n) = found.crossings.get_mut(&id) {
            *n += 1;
        }
    }
    if hits.is_empty() {
        return;
    }
    let s = Records::slots(Some(rec));
    let mut seen = HashSet::new();
    for &id in &hits {
        if !seen.insert(id) {
            continue;
        }
        let once = hits.iter().filter(|h| **h == id).count() == 1;
        let slot = |i: usize| ref_id(s.as_ref().and_then(|s| s.get(i).copied()));
        if once && rec.ty == LOCAL && slot(0) == Some(id) {
            found.children.entry(id).or_default().push(rec.id);
        } else if once && rec.ty != LOCAL && rec.ty != GRID_PLACEMENT && slot(OBJECT_PLACEMENT) == Some(id) {
            found.products.entry(id).or_default().push(rec.id);
        } else {
            found.others.insert(id);
        }
    }
}

/// Each record of the section `chunks` make up, every chunk read as
/// [`text_of`] would read it, widened when the whole section is.
fn each_rec<T: AsRef<[u8]>>(chunks: &[T], widen: bool, mut visit: impl FnMut(Rec<'_>)) {
    for chunk in chunks {
        let bytes = chunk.as_ref();
        let text = if widen { Cow::Owned(widened(bytes)) } else { text_of(bytes) };
        each_record(&text).flatten().for_each(&mut visit);
    }
}
