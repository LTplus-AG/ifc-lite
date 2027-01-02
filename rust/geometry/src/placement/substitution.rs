// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether a read substituted a fallback for a missing or unusable required
//! IFC value (#14799, #15367). A supplied direction that is too short or
//! parallel to another one, an unreadable operator scale, or a missing
//! required profile/curve value is replaced rather than refused, and the
//! resulting mesh alone does not tell. An absent optional value is no
//! replacement: IFC says what it stands for.

use super::{unoverflowed, Axis2Placement, X, Z};
use crate::axis_projection::projected_x_axis;
use crate::math::tol::AXIS_MIN_LEN;
use nalgebra::Vector3;
use std::cell::Cell;

thread_local! {
    /// Only differences count, around one read that stays on its thread, so what
    /// else the worker has read does not matter.
    static SUBSTITUTED: Cell<usize> = const { Cell::new(0) };
}

/// Count a missing or unusable required value that a fallback replaces.
pub(crate) fn note_substitution() {
    // Only compared, never read as a number: wrapping is fine.
    SUBSTITUTED.set(SUBSTITUTED.get().wrapping_add(1));
}

/// How many substituted required values this thread has read.
pub(crate) fn substitutions() -> usize {
    SUBSTITUTED.get()
}

impl Axis2Placement {
    /// Count this frame when it replaces a direction.
    pub(super) fn count_substitution(&self) {
        let unit = |ratios| unoverflowed(Vector3::from(ratios)).try_normalize(AXIS_MIN_LEN);
        let replaced = match (unit(self.axis.unwrap_or(Z)), unit(self.ref_direction.unwrap_or(X))) {
            (Some(z), Some(x)) => self.ref_direction.is_some() && projected_x_axis(z, x).is_none(),
            _ => true,
        };
        if replaced {
            note_substitution();
        }
    }
}
