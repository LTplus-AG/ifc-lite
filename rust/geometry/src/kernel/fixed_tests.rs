// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::super::{interner::Interner, ImplicitPoint, Lpi, Tpi};
use super::cached_lambda;

/// Degenerate LPI: line exactly parallel to its plane ⇒ d = 0. Must return
/// `None` (fall through to the BigRational cascade), never panic — bnum's
/// `%` aborts on a zero divisor under the shipped panic='abort' profile.
#[test]
fn degenerate_parallel_lpi_lambda_is_none_not_panic() {
    // Line through (0,0,1)-(1,0,1) is exactly parallel to plane z=0 → d = 0.
    // All coords on the 1/65536 grid → reaches the on-grid reduction.
    let p = ImplicitPoint::Lpi(Lpi {
        p: [0.0, 0.0, 1.0],
        q: [1.0, 0.0, 1.0],
        r: [0.0, 0.0, 0.0],
        s: [1.0, 0.0, 0.0],
        t: [0.0, 1.0, 0.0],
    });
    assert!(cached_lambda(&p).is_none());
}

/// Degenerate TPI: two parallel planes ⇒ det(n1,n2,n3) = 0 ⇒ d = 0.
#[test]
fn degenerate_parallel_tpi_lambda_is_none_not_panic() {
    let p = ImplicitPoint::Tpi(Tpi {
        planes: [
            [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]], // z=0
            [[0.0, 0.0, 1.0], [1.0, 0.0, 1.0], [0.0, 1.0, 1.0]], // z=1
            [[0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]], // x=0
        ],
    });
    assert!(cached_lambda(&p).is_none());
}

/// Interning a degenerate point must not panic: the cached-lambda fast path
/// gets `None` and the binary search falls back to the exact `cmp_lex`
/// cascade (zero denominator ⇒ `Sign::Zero` per the assemble_sign contract).
#[test]
fn interner_survives_degenerate_point() {
    let mut it = Interner::new();
    it.intern(ImplicitPoint::Explicit([0.0, 0.0, 0.0]));
    let _ = it.intern(ImplicitPoint::Lpi(Lpi {
        p: [0.0, 0.0, 1.0],
        q: [1.0, 0.0, 1.0],
        r: [0.0, 0.0, 0.0],
        s: [1.0, 0.0, 0.0],
        t: [0.0, 1.0, 0.0],
    }));
}
