// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Interval position of a point along a direction, kept apart from the compare
//! so one point can take part in several compares for the price of one lambda.

use super::{ilambda_cached, ivec, ImplicitPoint, RnInterval, Sign};
use crate::kernel::assemble_sign;

/// `p·u` as the homogeneous interval pair `(λ·u, d)`.
#[derive(Clone, Copy)]
pub(in crate::kernel) struct Along {
    dot: RnInterval,
    d: RnInterval,
}

impl Along {
    pub(in crate::kernel) fn new(p: &ImplicitPoint, u: [f64; 3]) -> Self {
        let (l, d) = ilambda_cached(p);
        let ur = ivec(u);
        Self { dot: l[0].mul(ur[0]).add(l[1].mul(ur[1])).add(l[2].mul(ur[2])), d }
    }

    /// Sign of `(a−b)·u`, both taken along the same `u`; `None` on a zero-straddle.
    pub(in crate::kernel) fn compare(&self, b: &Self) -> Option<Sign> {
        let num = self.dot.mul(b.d).sub(b.dot.mul(self.d));
        Some(assemble_sign(num.sign()?, &[self.d.sign()?, b.d.sign()?]))
    }
}
