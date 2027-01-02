// SPDX-License-Identifier: MPL-2.0
//! Whether footprint rings have coordinates their union and clean-up accept.

use i_overlay::i_float::float::rect::FloatRect;

/// `false` if a coordinate of `rings` is invalid.
pub(crate) fn coordinates_valid(rings: &[Vec<[f64; 2]>]) -> bool {
    FloatRect::with_iter(rings.iter().flatten()).is_ok()
}

#[cfg(test)]
#[path = "ring_check_tests.rs"]
mod tests;
