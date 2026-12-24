// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Swept shapes: every profile type, extrusions, revolutions and pipes.

mod disk;
mod extrusions;
mod profiles;
mod revolved;
mod sections;

use crate::support::Case;

/// Every swept case, for checks that need many different models.
pub fn catalogue() -> Vec<Case> {
    [
        profiles::cases(),
        sections::cases(),
        extrusions::cases(),
        revolved::cases(),
        disk::cases(),
    ]
    .into_iter()
    .flatten()
    .collect()
}
