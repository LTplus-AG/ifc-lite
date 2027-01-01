// SPDX-License-Identifier: MPL-2.0

//! Stored points looked up by their grid cell. Every table here is an
//! [`EdgeLedger`] keyed by the loop `(cell, cell)`: a hash table of another
//! type would add its own rehash and insert code to the WASM engine.

use super::{bits_zero_folded, coarse::Grid, Degenerate, EdgeLedger, Key3, VertexKey};

/// An empty ledger, used as a table of `(u32, u32)` slots.
pub(super) fn slots() -> EdgeLedger {
    EdgeLedger::build_raw(&[], &[], VertexKey::Index, Degenerate::Reject)
}

/// One stored point per cell.
pub(super) struct CellPoints {
    /// One past the point's place in `points`. Zero for an empty cell.
    places: EdgeLedger,
    points: Vec<[f32; 3]>,
}

impl CellPoints {
    pub(super) fn new() -> Self {
        Self { places: slots(), points: Vec::new() }
    }

    /// Fill an empty cell with `point` and return `None`, or return the point
    /// already there. `replace` keeps the last point's signed zeros instead of
    /// the first point's.
    #[cold]
    #[inline(never)]
    pub(super) fn entry(&mut self, cell: Key3, point: [f32; 3], replace: bool) -> Option<[f32; 3]> {
        let (place, _) = self.places.edge_slot(cell, cell);
        if place.0 == 0 {
            self.points.push(point);
            place.0 = self.points.len() as u32;
            return None;
        }
        let stored = &mut self.points[place.0 as usize - 1];
        Some(if replace { std::mem::replace(stored, point) } else { *stored })
    }

    #[cold]
    #[inline(never)]
    pub(super) fn get(&mut self, cell: Key3) -> Option<[f32; 3]> {
        let (place, _) = self.places.edge_slot(cell, cell);
        self.points.get((place.0 as usize).wrapping_sub(1)).copied()
    }
}

/// The point each of `stored` came from, keyed by its exact coordinates.
/// `None` once two distinct `points` are stored as one.
#[cold]
#[inline(never)]
pub(super) fn sources(stored: &[[f32; 3]], points: &[[f32; 3]]) -> Option<CellPoints> {
    let mut sources = CellPoints::new();
    for (&at, &point) in stored.iter().zip(points) {
        if sources.entry(bits_zero_folded(at), point, true).is_some_and(|prior| prior != point) {
            return None;
        }
    }
    Some(sources)
}

/// Whether two distinct points share a cell of `grid`, or with `near` two that
/// are also within 0.1 mm on every axis. Each point is compared with every
/// distinct point already in its cell, so the storage order does not matter.
#[inline(never)]
pub(super) fn shares_cell(points: &[[f32; 3]], grid: Grid, near: bool) -> bool {
    let mut heads = slots();
    // One past the previous distinct point in the same cell, zero at the end.
    let mut next = Vec::with_capacity(points.len());
    for (i, &p) in points.iter().enumerate() {
        let cell = grid.point(p);
        let (head, _) = heads.edge_slot(cell, cell);
        next.push(head.0);
        let mut other = head.0 as usize;
        while other != 0 && points[other - 1] != p {
            let q = points[other - 1];
            if !near || (0..3).all(|k| (f64::from(p[k]) - f64::from(q[k])).abs() * 1e4 <= 1.0) {
                return true;
            }
            other = next[other - 1] as usize;
        }
        if other == 0 {
            head.0 = i as u32 + 1;
        }
    }
    false
}
