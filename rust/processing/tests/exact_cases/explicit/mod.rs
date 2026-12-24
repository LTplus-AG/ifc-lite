// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Shapes given by their faces, and the solids that are one record.

mod advanced;
mod advanced_writer;
mod faces;
mod faces_writer;
mod primitives;

pub use faces_writer::Faces;

use crate::support::Case;

/// Every explicit case, for checks that need many different models.
pub fn catalogue() -> Vec<Case> {
    [advanced::cases(), faces::cases(), primitives::cases()]
        .into_iter()
        .flatten()
        .collect()
}
