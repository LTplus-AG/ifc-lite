// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Out-of-line `BigRational` arithmetic for the exact fallback tier.
//!
//! `&a * &b` on a `Ratio` clones both operands at the call site, so every formula
//! written with operators carries its own allocations, copies and frees. These
//! functions hold that code once (#13918). A `Ratio` is always in lowest terms,
//! so each result is the value the operators gave.

use num_rational::BigRational;

pub(crate) type V3 = [BigRational; 3];

#[cold]
#[inline(never)]
pub(crate) fn mul(a: &BigRational, b: &BigRational) -> BigRational {
    a * b
}

#[cold]
#[inline(never)]
pub(crate) fn sub(a: &BigRational, b: &BigRational) -> BigRational {
    a - b
}

#[cold]
#[inline(never)]
pub(crate) fn add(a: &BigRational, b: &BigRational) -> BigRational {
    a + b
}

/// `a·b − c·d`.
#[cold]
#[inline(never)]
pub(crate) fn det2(
    a: &BigRational,
    b: &BigRational,
    c: &BigRational,
    d: &BigRational,
) -> BigRational {
    sub(&mul(a, b), &mul(c, d))
}

/// `a − d·b`.
#[cold]
#[inline(never)]
pub(crate) fn sub_mul(a: &BigRational, d: &BigRational, b: &BigRational) -> BigRational {
    sub(a, &mul(d, b))
}

/// `u · v`.
#[cold]
#[inline(never)]
pub(crate) fn dot(u: &V3, v: &V3) -> BigRational {
    add(
        &add(&mul(&u[0], &v[0]), &mul(&u[1], &v[1])),
        &mul(&u[2], &v[2]),
    )
}

/// `l / d`. Panics when `d` is zero, like the operator: check it first.
#[cold]
#[inline(never)]
pub(crate) fn over(l: &V3, d: &BigRational) -> V3 {
    [&l[0] / d, &l[1] / d, &l[2] / d]
}

#[cold]
#[inline(never)]
pub(crate) fn sub3(a: &V3, b: &V3) -> V3 {
    [sub(&a[0], &b[0]), sub(&a[1], &b[1]), sub(&a[2], &b[2])]
}

#[cold]
#[inline(never)]
pub(crate) fn cross(u: &V3, v: &V3) -> V3 {
    [
        det2(&u[1], &v[2], &u[2], &v[1]),
        det2(&u[2], &v[0], &u[0], &v[2]),
        det2(&u[0], &v[1], &u[1], &v[0]),
    ]
}

/// det of the 3×3 matrix with rows u, v, w  (= u · (v × w)).
#[cold]
#[inline(never)]
pub(crate) fn det3(u: &V3, v: &V3, w: &V3) -> BigRational {
    dot(u, &cross(v, w))
}
