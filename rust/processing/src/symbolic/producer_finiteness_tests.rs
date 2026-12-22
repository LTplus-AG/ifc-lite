// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::SymbolicAccumulator;

#[path = "../../tests/fixtures/symbolic_finiteness.rs"]
mod finiteness;

// #14201. An empty public result alone cannot distinguish an emitter
// refusing the primitive from the accumulator catching it at append time.
fn invalid_appends(body: &str) -> usize {
    let content = format!("{}{body}", finiteness::BOILERPLATE_HEADER);
    let mut acc = SymbolicAccumulator::new();
    crate::symbolic::extract_symbolic_data_into_frame(&content, Some(crate::MeshFrame::RawIfc), &mut acc);
    let invalid = acc.invalid_appends;
    assert_eq!(acc.refusals(), 0);
    assert!(acc.into_data().unwrap().is_empty());
    invalid
}

#[test]
fn issue_14201_grid_refuses_before_appending_axes_or_bubbles() {
    assert_eq!(invalid_appends(finiteness::GRID_AXIS_WITH_INFINITE_ENDPOINT), 0);
}

#[test]
fn issue_14201_text_refuses_before_appending_the_literal() {
    assert_eq!(invalid_appends(finiteness::TEXT_LITERAL_WITH_INFINITE_AMBIENT_PLACEMENT), 0);
}

#[test]
fn issue_14201_circle_is_caught_at_append_time() {
    assert_eq!(invalid_appends(finiteness::CIRCLE_WITH_INFINITE_AMBIENT_PLACEMENT), 1);
}
