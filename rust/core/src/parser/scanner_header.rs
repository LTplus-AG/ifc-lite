// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The STEP HEADER-skip used by [`super::EntityScanner`] to position past the
//! HEADER section before it starts looking for entities. Split out of
//! `scanner.rs` to keep that file under its module-size budget — this piece
//! is self-contained (one function, no scanner state) and has no reason to
//! live inline.

use crate::parser::header::header_bounds;

/// Where the entity scan starts: [`header_bounds`]'s `body_start`. Past the
/// DATA marker, or the first record after a complete HEADER, the HEADER is
/// skipped, since a `#` in one of its strings would be read as a record (#654).
///
/// Otherwise 0, and the scan starts at the top. That is what a DATA section
/// without its HEADER needs, and what keeps an unterminated `/*` in the header
/// reported: [`super::EntityScanner::next_entity`] meets the same comment, and
/// [`super::lexical::skip_step_comment`] refusing it marks
/// `malformed_record_start` through the one channel #3699 added.
pub(super) fn data_section_start(bytes: &[u8]) -> usize {
    header_bounds(bytes).body_start
}
