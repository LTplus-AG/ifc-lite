// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The output bound for a reader that produces coordinates before it appends
//! them: how many still fit, and the charge for those it does not append.

use super::{
    SymbolicAccumulator, SymbolicTruncationReason, BYTES_PER_COORD, PRIMITIVE_OVERHEAD_BYTES,
};

impl SymbolicAccumulator {
    /// The most coordinates one more primitive can have. A primitive with more
    /// is refused at the push, so a reader can stop there.
    pub(in crate::symbolic) fn coordinate_room(&self) -> usize {
        let used = self.bytes.saturating_add(PRIMITIVE_OVERHEAD_BYTES);
        self.byte_limit.saturating_sub(used) / BYTES_PER_COORD
    }

    /// Charge `coordinates` that were read and are not appended. They count
    /// against the byte bound like those of an appended primitive, and
    /// exceeding it ends the extraction in the same way.
    pub(in crate::symbolic) fn charge_undrawn(&mut self, coordinates: usize) {
        self.charge(coordinates);
        if self.bytes > self.byte_limit {
            self.record(SymbolicTruncationReason::OutputBytes);
            self.exhausted = true;
        }
    }
}

#[cfg(test)]
#[path = "output_cap_room_tests.rs"]
mod tests;
