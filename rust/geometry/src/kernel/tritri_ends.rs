// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The endpoints of a triangle's stretch of the crossing line, ready to order.

use super::{ImplicitPoint, PlaneInterval, Sign};
use crate::kernel::{fixed, interval::Along, rational};

/// An endpoint on line L with its interval position along `u`, worked out once.
#[derive(Clone, Copy)]
pub(super) struct End<'a> {
    pub(super) p: &'a ImplicitPoint,
    at: Along,
}

impl<'a> End<'a> {
    fn new(p: &'a ImplicitPoint, u: [f64; 3]) -> Self {
        #[cfg(test)]
        PLACED.with(|n| n.set(n.get() + 1));
        Self { p, at: Along::new(p, u) }
    }

    /// [`super::cmp_along`] of the two points, with the same tiers in the same order.
    pub(super) fn compare(&self, b: &Self, u: [f64; 3]) -> Sign {
        let sign = self
            .at
            .compare(&b.at)
            .or_else(|| fixed::cmp_along(self.p, b.p, u))
            .unwrap_or_else(|| rational::cmp_along(self.p, b.p, u));
        debug_assert_eq!(sign, super::cmp_along(self.p, b.p, u));
        sign
    }
}

/// The two ends of `pi` in order along `u`. `None` without contact, or coplanar.
pub(super) fn ordered<'a>(pi: &'a PlaneInterval, u: [f64; 3]) -> Option<(End<'a>, End<'a>)> {
    match pi {
        PlaneInterval::Point(p) => {
            let end = End::new(p, u);
            Some((end, end))
        }
        PlaneInterval::Chord([a, b]) => {
            let (a, b) = (End::new(a, u), End::new(b, u));
            Some(if a.compare(&b, u) == Sign::Positive { (b, a) } else { (a, b) })
        }
        _ => None,
    }
}

#[cfg(test)]
#[path = "tritri_ends_tests.rs"]
mod tests;

#[cfg(test)]
thread_local! {
    /// Endpoints placed on a line by this thread.
    static PLACED: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}
