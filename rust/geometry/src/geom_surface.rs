// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The two surface channels behind the geometry fingerprint — split out of
//! `geom_hash.rs` to keep it under the house 400-line rule.
//!
//! ## Why the fingerprint is not over triangles
//!
//! A triangulator's DIAGONAL CHOICE is not a shape:
//! `tests/triangulation_invariance.rs` says outright that "nothing downstream
//! is entitled to depend on which one it gets". A fingerprint over triangles
//! does depend on it — a flat quad re-split along its other diagonal is a
//! different triangle set, and hashed differently. A triangle-based fingerprint
//! therefore reports an element as reshaped even when its vertices, surface,
//! area, centroid and bounding box are all identical, because one coplanar quad
//! was cut the other way.
//!
//! So [`super::GeometryHasher`] hashes a SURFACE instead, and the two things it
//! hashes are computed here: the identity of the PLANE a triangle lies in
//! together with that triangle's exact integer area ([`plane_of`]), and the
//! hash of one distinct quantized vertex ([`vertex_hash`]).
//!
//! Everything here is exact integer arithmetic over already-quantized
//! coordinates. That is the point: an area or a normal recomputed in floating
//! point would land on either side of a rounding boundary depending on how the
//! surface happened to be cut, which is the very dependency being removed.

use super::{fold_i64, mix64};
use bnum::cast::CastFrom;
use bnum::types::{I256, U256};
use num_traits::ConstZero;

/// Fold one wide signed integer as its two 64-bit halves. Plane coefficients
/// are exact `i128` products of quantized coordinates and do not fit `i64`.
#[inline]
fn fold_i128(acc: u64, v: i128) -> u64 {
    let bits = v as u128;
    fold_i64(fold_i64(acc, bits as u64 as i64), (bits >> 64) as u64 as i64)
}

/// Fold an exact 256-bit value: as [`fold_i128`] whenever it fits `i128`, so
/// a plane keys the same whichever width computed it, and otherwise as its
/// four 64-bit limbs.
fn fold_i256(acc: u64, v: I256) -> u64 {
    if let Ok(narrow) = i128::try_from(v) {
        return fold_i128(acc, narrow);
    }
    let bytes = v.to_le_bytes();
    bytes.chunks_exact(8).fold(acc, |h, limb| {
        let mut word = [0u8; 8];
        word.copy_from_slice(limb);
        fold_i64(h, i64::from_le_bytes(word))
    })
}

/// The cross product of two edges of a quantized triangle: twice its area
/// vector, exactly. `i128` holds every product of ordinary quantized
/// coordinates; corners far enough apart (a saturated quantized coordinate,
/// or a huge triangle on a georeferenced model) can exceed it, and then the
/// product is carried in 256 bits instead of overflowing (#14048).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum EdgeCross {
    Narrow([i128; 3]),
    Wide([I256; 3]),
}

/// The [`EdgeCross`] of a quantized triangle. `None` when the three corners
/// are colinear (which includes the coincident case), i.e. exactly when the
/// triangle is degenerate after quantization and carries no shape signal.
pub(super) fn edge_cross(tri: &[[i64; 3]; 3]) -> Option<EdgeCross> {
    // Differences of two `i64` always fit `i128`; only the products can not.
    let e1: [i128; 3] = std::array::from_fn(|k| tri[1][k] as i128 - tri[0][k] as i128);
    let e2: [i128; 3] = std::array::from_fn(|k| tri[2][k] as i128 - tri[0][k] as i128);
    let term = |a: usize, b: usize| -> Option<i128> {
        e1[a].checked_mul(e2[b])?.checked_sub(e1[b].checked_mul(e2[a])?)
    };
    let cross = match (term(1, 2), term(2, 0), term(0, 1)) {
        (Some(x), Some(y), Some(z)) => EdgeCross::Narrow([x, y, z]),
        _ => {
            let w1 = e1.map(I256::cast_from);
            let w2 = e2.map(I256::cast_from);
            EdgeCross::Wide([
                w1[1] * w2[2] - w1[2] * w2[1],
                w1[2] * w2[0] - w1[0] * w2[2],
                w1[0] * w2[1] - w1[1] * w2[0],
            ])
        }
    };
    let degenerate = match cross {
        EdgeCross::Narrow(c) => c == [0; 3],
        EdgeCross::Wide(c) => c == [I256::ZERO; 3],
    };
    (!degenerate).then_some(cross)
}

/// Greatest common divisor, Euclid. `gcd(x, 0) == x`, so a normal with zero
/// components (every axis-aligned face) reduces correctly.
#[inline]
fn gcd(mut a: u128, mut b: u128) -> u128 {
    while b != 0 {
        let r = a % b;
        a = b;
        b = r;
    }
    a
}

/// [`gcd`] over 256 bits, for an [`EdgeCross::Wide`] normal.
fn gcd_wide(mut a: U256, mut b: U256) -> U256 {
    while b != U256::ZERO {
        let r = a % b;
        a = b;
        b = r;
    }
    a
}

/// The exact plane a quantized triangle lies in, and its area weight.
///
/// `cross` is the integer cross product of two of the triangle's edges, so it
/// is `g * n` for the primitive (component-gcd-reduced) integer normal `n` and
/// a positive integer `g`. Reducing to `n` makes the key equal for every
/// triangle in the plane whatever its size, and `g` is then twice the
/// triangle's area in units of `|n|` — the same unit for every triangle in that
/// plane, so summing `g` per plane gives that plane's total area exactly, in
/// integers, with no float rounding anywhere.
///
/// The sign is canonicalised (first non-zero component positive) so a plane and
/// its opposite orientation key the same: winding is not shape.
pub(super) struct TrianglePlane {
    pub(super) key: u64,
    /// Twice the triangle's area, in units of `|n|` (its low 128 bits in the
    /// rare case that exceeds them; the accumulator only reads the low 64).
    /// `> 0` for any triangle with a non-zero `cross`.
    pub(super) weight: u128,
}

/// Key the plane of a non-degenerate quantized triangle. `cross` must be
/// non-zero; `point` is any corner of the triangle (all give the same key).
///
/// The key is a function of the exact `(n, d)` alone: the `i128` path is
/// taken whenever every intermediate fits, and the 256-bit path otherwise
/// folds values that fit `i128` exactly as the narrow path does.
pub(super) fn plane_of(cross: EdgeCross, point: &[i64; 3]) -> TrianglePlane {
    match cross {
        EdgeCross::Narrow(c) => plane_narrow(c, point).unwrap_or_else(|| plane_wide(c.map(I256::cast_from), point)),
        EdgeCross::Wide(c) => plane_wide(c, point),
    }
}

/// [`plane_of`] in `i128`; `None` when the plane offset (or a sign flip of
/// `i128::MIN`) would overflow it.
fn plane_narrow(cross: [i128; 3], point: &[i64; 3]) -> Option<TrianglePlane> {
    let weight = gcd(
        gcd(cross[0].unsigned_abs(), cross[1].unsigned_abs()),
        cross[2].unsigned_abs(),
    );
    let g = i128::try_from(weight).ok()?;
    let mut n = [cross[0] / g, cross[1] / g, cross[2] / g];
    // Canonical sign: first non-zero component positive. `cross` is non-zero,
    // so some component is.
    if n.iter().find(|c| **c != 0).is_some_and(|c| *c < 0) {
        n = [n[0].checked_neg()?, n[1].checked_neg()?, n[2].checked_neg()?];
    }
    // Plane offset. Constant across the plane for the canonicalised `n`, and
    // computed after the sign flip so both orientations agree on it.
    let mut d: i128 = 0;
    for k in 0..3 {
        d = d.checked_add(n[k].checked_mul(point[k] as i128)?)?;
    }
    let mut h = PLANE_SEED;
    for c in n {
        h = fold_i128(h, c);
    }
    Some(TrianglePlane { key: mix64(fold_i128(h, d)), weight })
}

/// [`plane_of`] in 256 bits, where every intermediate fits: `|cross|` is
/// below `2^130` and `|d|` below `2^196`.
fn plane_wide(cross: [I256; 3], point: &[i64; 3]) -> TrianglePlane {
    let g = gcd_wide(gcd_wide(cross[0].unsigned_abs(), cross[1].unsigned_abs()), cross[2].unsigned_abs());
    let gi = I256::cast_from(g);
    let mut n = [cross[0] / gi, cross[1] / gi, cross[2] / gi];
    if n.iter().find(|c| **c != I256::ZERO).is_some_and(|c| c.is_negative()) {
        n = [-n[0], -n[1], -n[2]];
    }
    let d = n[0] * I256::cast_from(point[0]) + n[1] * I256::cast_from(point[1]) + n[2] * I256::cast_from(point[2]);
    TrianglePlane { key: plane_key(n, d), weight: u128::cast_from(g) }
}

/// Arbitrary non-zero seed of the plane key.
const PLANE_SEED: u64 = 0x5bd1_e995;

fn plane_key(n: [I256; 3], d: I256) -> u64 {
    let mut h = PLANE_SEED;
    for c in n {
        h = fold_i256(h, c);
    }
    mix64(fold_i256(h, d))
}

/// Hash one distinct quantized vertex, for the commutative vertex-set sum.
#[inline]
pub(super) fn vertex_hash(v: &[i64; 3]) -> u64 {
    let mut h = 0x27d4_eb2f_u64; // arbitrary non-zero seed, distinct from the plane seed
    for c in v {
        h = fold_i64(h, *c);
    }
    mix64(h)
}
