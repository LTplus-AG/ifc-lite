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

/// `cmp_lex` agrees with the exact tier over ties and mixed kinds, and reads an
/// explicit coordinate only when no earlier axis has decided.
#[test]
fn cmp_lex_matches_rational_and_reads_axes_lazily() {
    use super::super::{rational, Sign};
    use super::cmp_lex;
    let lpi = |x: f64, z: f64| {
        ImplicitPoint::Lpi(Lpi {
            p: [x, 0.0, z],
            q: [x, 2.0, z],
            r: [0.0, 1.0, 0.0],
            s: [0.0, 1.0, 1.0],
            t: [1.0, 1.0, 0.0],
        })
    };
    let tpi = ImplicitPoint::Tpi(Tpi {
        planes: [
            [[1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [1.0, 0.0, 1.0]],
            [[0.0, 1.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 1.0]],
            [[0.0, 0.0, 0.5], [0.0, 1.0, 0.5], [1.0, 0.0, 0.5]],
        ],
    });
    let points = [
        lpi(1.0, 0.5),
        lpi(1.0, 0.75),
        tpi,
        ImplicitPoint::Explicit([1.0, 1.0, 0.5]),
        ImplicitPoint::Explicit([1.0, 1.0, 0.25]),
        ImplicitPoint::Explicit([0.5, 3.0, 0.0]),
    ];
    for a in &points {
        for b in &points {
            assert_eq!(
                cmp_lex(a, b),
                Some(rational::cmp_lex(a, b)),
                "{a:?} vs {b:?}"
            );
        }
    }
    assert_eq!(cmp_lex(&points[0], &points[2]), Some(Sign::Zero));
    // 0.1 lies on neither grid.
    let off = |x: f64| ImplicitPoint::Explicit([x, 0.1, 0.0]);
    assert_eq!(cmp_lex(&off(1.0), &off(2.0)), Some(Sign::Negative));
    assert_eq!(cmp_lex(&off(1.0), &off(1.0)), None);
}

/// Negative-denominator LPI (`s` and `t` swapped) and degenerate `d = 0` LPI
/// must preserve `assemble_sign` against every point kind.
#[test]
fn cmp_lex_handles_negative_and_zero_denominators() {
    use super::super::{rational, Sign};
    use super::cmp_lex;
    let lpi_pos = |x: f64, z: f64| {
        ImplicitPoint::Lpi(Lpi {
            p: [x, 0.0, z],
            q: [x, 2.0, z],
            r: [0.0, 1.0, 0.0],
            s: [0.0, 1.0, 1.0],
            t: [1.0, 1.0, 0.0],
        })
    };
    let lpi_neg = |x: f64, z: f64| {
        ImplicitPoint::Lpi(Lpi {
            p: [x, 0.0, z],
            q: [x, 2.0, z],
            r: [0.0, 1.0, 0.0],
            s: [1.0, 1.0, 0.0],
            t: [0.0, 1.0, 1.0],
        })
    };
    let lpi_zero = ImplicitPoint::Lpi(Lpi {
        p: [1.0, 0.0, 0.5],
        q: [1.0, 0.0, 1.5],
        r: [0.0, 1.0, 0.0],
        s: [0.0, 1.0, 1.0],
        t: [1.0, 1.0, 0.0],
    });
    let tpi = ImplicitPoint::Tpi(Tpi {
        planes: [
            [[1.0, 0.0, 0.0], [1.0, 1.0, 0.0], [1.0, 0.0, 1.0]],
            [[0.0, 1.0, 0.0], [1.0, 1.0, 0.0], [0.0, 1.0, 1.0]],
            [[0.0, 0.0, 0.5], [0.0, 1.0, 0.5], [1.0, 0.0, 0.5]],
        ],
    });
    let points = [
        lpi_pos(1.0, 0.5),
        lpi_neg(1.0, 0.5),
        lpi_neg(1.0, 0.75),
        lpi_neg(0.5, 0.5),
        lpi_zero.clone(),
        tpi,
        ImplicitPoint::Explicit([1.0, 1.0, 0.5]),
        ImplicitPoint::Explicit([1.0, 1.0, 0.75]),
    ];
    for a in &points {
        for b in &points {
            assert_eq!(
                cmp_lex(a, b),
                Some(rational::cmp_lex(a, b)),
                "{a:?} vs {b:?}"
            );
        }
    }
    assert_eq!(cmp_lex(&lpi_neg(1.0, 0.5), &lpi_pos(1.0, 0.5)), Some(Sign::Zero));
    assert_eq!(
        cmp_lex(&lpi_neg(1.0, 0.5), &ImplicitPoint::Explicit([1.0, 1.0, 0.75])),
        Some(Sign::Negative)
    );
    assert_eq!(
        cmp_lex(&ImplicitPoint::Explicit([1.0, 1.0, 0.75]), &lpi_neg(1.0, 0.5)),
        Some(Sign::Positive)
    );
    assert_eq!(cmp_lex(&lpi_neg(1.0, 0.5), &lpi_neg(1.0, 0.75)), Some(Sign::Negative));
    assert_eq!(cmp_lex(&lpi_neg(1.0, 0.5), &lpi_pos(1.0, 0.75)), Some(Sign::Negative));
    assert_eq!(
        cmp_lex(&lpi_zero, &ImplicitPoint::Explicit([1.0, 1.0, 0.5])),
        Some(Sign::Zero)
    );
    assert_eq!(
        cmp_lex(&ImplicitPoint::Explicit([1.0, 1.0, 0.5]), &lpi_zero),
        Some(Sign::Zero)
    );
    assert_eq!(cmp_lex(&lpi_zero, &lpi_neg(1.0, 0.5)), Some(Sign::Zero));
}
