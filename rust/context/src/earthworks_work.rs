// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A single clipping allowance for all pads, including summary-only requests.
use crate::earthworks::GradingPadInput;
use crate::plan_check::MAX_TESTS;

pub(crate) struct ClipBudget(usize);

impl ClipBudget {
    /// Reserve the triangle pairs before triangulating or indexing a large request.
    /// A closed ring of n entries produces at most n - 3 triangles. Reserve the
    /// full product even when bounding boxes might avoid some of those clips.
    pub(crate) fn reserve(pads: &[GradingPadInput], terrain: usize) -> Result<Self, String> {
        let mut budget = Self(MAX_TESTS);
        let mut previous = 0usize;
        for pad in pads {
            let count = pad.polygon_xy.len().saturating_sub(3);
            budget.charge(count, terrain)?;
            budget.charge(count, previous)?;
            // Its own triangles are compared with each other.
            budget.charge(count, count.div_ceil(2))?;
            previous += count;
        }
        Ok(budget)
    }

    /// How much work is left.
    #[cfg(test)]
    pub(crate) fn left(&self) -> usize {
        self.0
    }

    #[cfg(test)]
    pub(crate) fn of(work: usize) -> Self {
        Self(work)
    }

    pub(crate) fn charge(&mut self, count: usize, per_item: usize) -> Result<(), String> {
        self.0 = self.0.checked_sub(count.saturating_mul(per_item))
            .ok_or("earthworks clipping work budget exceeded; simplify the pads or reduce the terrain")?;
        Ok(())
    }
}
