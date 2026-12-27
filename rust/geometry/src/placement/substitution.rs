// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether a frame uses a direction the file does not give (#14799). A supplied
//! direction that is too short, or parallel to another one, is replaced rather
//! than refused, and the frame alone does not tell. An absent one is no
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

/// Count a supplied direction, or an operator's scale, that another one replaces.
pub(crate) fn note_axis_substitution() {
    // Only compared, never read as a number: wrapping is fine.
    SUBSTITUTED.set(SUBSTITUTED.get().wrapping_add(1));
}

/// How many frames with a replaced direction this thread has built.
pub(crate) fn substituted_axes() -> usize {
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
            note_axis_substitution();
        }
    }
}
