// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What the orientation tests know from the way their points are given.
use crate::kernel::ImplicitPoint::{self, Explicit, Lpi, Tpi};

/// Whether the float expansion alone is the exact sign for points such as this one: given,
/// and with no coordinate so small that a product of differences could underflow.
#[inline]
pub(super) fn plain(p: &ImplicitPoint) -> bool {
    matches!(p, Explicit(p) if p.iter().all(|v| *v == 0.0 || v.abs() >= f64::EPSILON))
}

/// Whether one of the points is implicit, and two of them are the same numbers in the same
/// order. Their orientation is zero then, and no interval certifies a zero.
pub(super) fn repeated(a: &ImplicitPoint, b: &ImplicitPoint, c: &ImplicitPoint) -> bool {
    let same = |p: &ImplicitPoint, q: &ImplicitPoint| match (p, q) {
        (Explicit(p), Explicit(q)) => p == q,
        (Lpi(p), Lpi(q)) => [p.p, p.q, p.r, p.s, p.t] == [q.p, q.q, q.r, q.s, q.t],
        (Tpi(p), Tpi(q)) => p.planes == q.planes,
        _ => false,
    };
    !matches!((a, b, c), (Explicit(_), Explicit(_), Explicit(_))) && (same(a, b) || same(a, c) || same(b, c))
}

/// Whether four given points have one of the first two in common with the last two.
pub(super) fn common_end(a1: &ImplicitPoint, b1: &ImplicitPoint, a2: &ImplicitPoint, b2: &ImplicitPoint) -> bool {
    match (a1, b1, a2, b2) {
        (Explicit(a), Explicit(b), Explicit(c), Explicit(d)) => a == c || a == d || b == c || b == d,
        _ => false,
    }
}
