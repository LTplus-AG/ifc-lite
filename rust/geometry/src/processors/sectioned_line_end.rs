// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sections authored past an end of an `IfcPolyline` directrix. IFC 4.3.2.0
//! gives such a station no point (`IfcPolyline` §8.9.3.51 ends at its last
//! point), so nothing is drawn there. What lies between the sections and on the
//! line is still certain when the section does not change across the end: that
//! part is kept and the rest is reported. A changing section stays refused,
//! because its shape at the end of the line is not in the file.

use super::sectioned_mesh::Section;
use super::sectioned_positions::PositionAlongDirectrix;
use crate::{alignment::station::ENDPOINT_REL_TOL, Error, Result};

type Authored = (Section, PositionAlongDirectrix);

/// A sectioned solid that was not drawn as written.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum LineCut {
    /// Its sections run past its line. Lengths in file units.
    PastEnd { source_id: u32, drawn: f64, missing: f64 },
    /// A span needs `needed` pieces to stay within the chord tolerance, and a
    /// limit (`sectioned_pieces`) allowed `drawn`. Of several, the worst span.
    TooFewPieces { source_id: u32, drawn: usize, needed: usize },
}

thread_local! {
    /// Set while a source is lowered, recorded when `ItemControl` accepts that
    /// step. `ConstructionReports` can't carry it: a new field there breaks
    /// callers that build one.
    static LINE_CUTS: std::cell::RefCell<Vec<LineCut>> = const { std::cell::RefCell::new(Vec::new()) };
}

pub(crate) fn note_line_cuts(cuts: &[LineCut]) {
    LINE_CUTS.with(|pending| pending.borrow_mut().extend_from_slice(cuts));
}

pub(crate) fn take_line_cuts() -> Vec<LineCut> {
    LINE_CUTS.with(|pending| std::mem::take(&mut *pending.borrow_mut()))
}

/// Move the outer sections of `authored` (sorted by station) onto the line
/// `[0, end]`. `None` when every station is on the line already, within the
/// endpoint rounding [`admit_station`](crate::alignment::station::admit_station)
/// allows; here it holds at both ends.
pub(super) fn keep_part_on_line(authored: &mut Vec<Authored>, end: f64, solid: u32) -> Result<Option<LineCut>> {
    let station = |(_, pos): &Authored| pos.distance_along;
    let slack = ENDPOINT_REL_TOL * end;
    let before = authored.partition_point(|a| station(a) < -slack);
    let inside = authored.partition_point(|a| station(a) <= end + slack);
    if before == 0 && inside == authored.len() {
        authored.iter_mut().for_each(|a| a.1.distance_along = station(a).max(0.0));
        return Ok(None);
    }
    let (first, last) = (station(&authored[0]), station(&authored[authored.len() - 1]));
    let refuse = |why: &str| {
        Err(Error::geometry(format!(
            "#{solid}: sections from {first} to {last} along a line that runs from 0 to {end}: {why}"
        )))
    };
    if !(first.is_finite() && last.is_finite()) {
        return refuse("a position is not a number");
    }
    if before == authored.len() || inside == 0 {
        return refuse("no part of it is on the line");
    }
    // IFC 4.3.2.0 `NoLongitudinalOffsets`: one would move a section off its station.
    if authored.iter().any(|(_, pos)| pos.offset_longitudinal != 0.0) {
        return refuse("a section has a longitudinal offset");
    }
    for (_, pos) in &mut authored[before..inside] {
        if pos.distance_along <= slack {
            pos.distance_along = 0.0;
        } else if pos.distance_along >= end - slack {
            pos.distance_along = end;
        }
    }
    if inside < authored.len() {
        if station(&authored[inside - 1]) < end {
            if !same_section(&authored[inside - 1], &authored[inside]) {
                return refuse("the section changes across the end of the line");
            }
            authored.truncate(inside + 1);
            authored[inside].1.distance_along = end;
        } else {
            authored.truncate(inside);
        }
    }
    if before > 0 {
        if station(&authored[before]) > 0.0 {
            if !same_section(&authored[before - 1], &authored[before]) {
                return refuse("the section changes across the start of the line");
            }
            authored[before - 1].1.distance_along = 0.0;
            authored.drain(..before - 1);
        } else {
            authored.drain(..before);
        }
    }
    // Rounding can leave the same section twice on an end: one ring, not two.
    authored.dedup_by(|b, a| station(a) == station(b) && same_section(a, b));
    let (from, to) = (station(&authored[0]), station(&authored[authored.len() - 1]));
    if from >= to {
        return refuse("no part of it is on the line");
    }
    Ok(Some(LineCut::PastEnd { source_id: solid, drawn: to - from, missing: (last - first) - (to - from) }))
}

/// Same outline, offsets and orientation: only the station differs.
fn same_section((a, at): &Authored, (b, to): &Authored) -> bool {
    let same_place = PositionAlongDirectrix { distance_along: to.distance_along, ..*at } == *to;
    same_place && a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.outer == y.outer && x.holes == y.holes)
}

#[cfg(test)]
#[path = "sectioned_line_end_tests.rs"]
mod tests;
