// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The vertices of one face's triangulation, kept between constraints.
//!
//! [`super::enforce_constraint`] scans every mesh vertex for each constraint in
//! each pass. Most constraints are edges already, so the list stays good.

use super::distinct;
use crate::kernel::interner::Vid;
use crate::kernel::retriangulate::SubTri;

/// Distinct mesh vertices, ascending. Empty means not known.
#[derive(Default)]
pub(crate) struct VertexList(Vec<Vid>);

impl VertexList {
    /// The vertices of `tris`, collected again only after [`Self::forget`].
    pub(super) fn of(&mut self, tris: &[SubTri]) -> &[Vid] {
        if self.0.is_empty() {
            #[cfg(test)]
            COLLECTED.with(|n| n.set(n.get() + 1));
            self.0 = distinct(tris.iter().flatten().copied());
        }
        debug_assert_eq!(self.0, distinct(tris.iter().flatten().copied()), "stale vertex list");
        &self.0
    }

    /// The triangles may have changed.
    pub(super) fn forget(&mut self) {
        self.0.clear();
    }
}

#[cfg(test)]
#[path = "retriangulate_vertex_list_tests.rs"]
mod tests;

#[cfg(test)]
thread_local! {
    /// Times this thread collected a vertex list.
    static COLLECTED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}
