// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::overlay_grid;
use i_overlay::core::fill_rule::FillRule;
use i_overlay::core::overlay_rule::OverlayRule;

type Ring = Vec<[f64; 2]>;
type Shape = Vec<Ring>;

/// Use one grid for the precursor and its intersection with the original
/// cutters. Recomputing the origin from the snapped precursor can move shared
/// boundaries by one step and create false correction slivers (#10834).
/// `None` if a coordinate is invalid.
pub(super) fn shared_overlay(
    subject: &[Ring],
    clip: &[Ring],
) -> Option<impl Fn(&[Ring], &[Ring], OverlayRule, FillRule) -> Vec<Shape>> {
    let grid = overlay_grid::grid(subject, clip)?;
    // Both the original cutters and the precursor's snapped vertices
    // lie on the original grid.
    Some(move |subject: &[Ring], clip: &[Ring], rule, fill| {
        overlay_grid::overlay_on(grid.clone(), subject, clip, rule, fill)
    })
}
