// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Native signed arithmetic over the little-endian limbs.

use super::mul::mul_low;
#[cfg(not(target_arch = "wasm32"))]
use super::mul::{mul_full, mul_low_magnitude};
use super::FixedInt;
use core::ops::{Add, Mul, Neg, Sub};
use num_traits::{CheckedAdd, CheckedMul, CheckedSub};

// ── Native limb helpers (the hot path) ──────────────────────────────────────

#[inline]
pub(super) fn is_neg<const K: usize>(a: &[u64; K]) -> bool {
    a[K - 1] >> 63 == 1
}

/// Two's-complement negation of the limb array (`!a + 1`). Wraps on `MIN`
/// exactly like `bnum`'s `wrapping_neg`.
#[inline]
pub(super) fn negate<const K: usize>(a: &[u64; K]) -> [u64; K] {
    let mut out = [0u64; K];
    let mut carry = 1u64;
    for i in 0..K {
        let (v, c) = (!a[i]).overflowing_add(carry);
        out[i] = v;
        carry = c as u64;
    }
    out
}

/// Bit length of an UNSIGNED magnitude limb array (0 for all-zero).
#[cfg(not(target_arch = "wasm32"))]
#[inline]
fn bit_length<const K: usize>(a: &[u64; K]) -> usize {
    for i in (0..K).rev() {
        if a[i] != 0 {
            return i * 64 + (64 - a[i].leading_zeros() as usize);
        }
    }
    0
}

/// `(|a|, a<0)`. For `a == MIN`, `negate` returns the `MIN` bit pattern which
/// reads as the correct unsigned magnitude `2^(K*64-1)`.
#[cfg(not(target_arch = "wasm32"))]
#[inline]
fn magnitude<const K: usize>(a: &FixedInt<K>) -> ([u64; K], bool) {
    if is_neg(&a.0) {
        (negate(&a.0), true)
    } else {
        (a.0, false)
    }
}

/// Wrapping two's-complement limb addition (drops the final carry). Kept a free
/// function so the carry-combine `|` stays out of the `Add` trait impl, where
/// clippy's `suspicious_arithmetic_impl` would (wrongly) flag it.
#[inline]
fn wrapping_add<const K: usize>(a: &[u64; K], b: &[u64; K]) -> [u64; K] {
    let mut out = [0u64; K];
    let mut carry = 0u64;
    for i in 0..K {
        let (s1, c1) = a[i].overflowing_add(b[i]);
        let (s2, c2) = s1.overflowing_add(carry);
        out[i] = s2;
        // At most one of c1, c2 can be set, so `|` == the true 0/1 carry.
        carry = (c1 as u64) | (c2 as u64);
    }
    out
}

/// Wrapping two's-complement limb subtraction (drops the final borrow).
#[inline]
fn wrapping_sub<const K: usize>(a: &[u64; K], b: &[u64; K]) -> [u64; K] {
    let mut out = [0u64; K];
    let mut borrow = 0u64;
    for i in 0..K {
        let (d1, b1) = a[i].overflowing_sub(b[i]);
        let (d2, b2) = d1.overflowing_sub(borrow);
        out[i] = d2;
        borrow = (b1 as u64) | (b2 as u64);
    }
    out
}

// ── Non-generic slice helpers (shared across all widths K on wasm32) ────────

#[cfg(any(target_arch = "wasm32", test))]
fn negate_slices(a: &[u64], out: &mut [u64]) {
    let mut carry = 1u64;
    for (slot, &limb) in out.iter_mut().zip(a.iter()) {
        let (v, c) = (!limb).overflowing_add(carry);
        *slot = v;
        carry = c as u64;
    }
}

#[cfg(any(target_arch = "wasm32", test))]
fn bit_length_slices(a: &[u64]) -> usize {
    for (i, &limb) in a.iter().enumerate().rev() {
        if limb != 0 {
            return i * 64 + (64 - limb.leading_zeros() as usize);
        }
    }
    0
}

#[cfg(any(target_arch = "wasm32", test))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn checked_add_slices(a: &[u64], b: &[u64], out: &mut [u64]) -> bool {
    let k = a.len();
    debug_assert!(k > 0 && b.len() == k && out.len() == k);
    let mut carry = 0u64;
    for i in 0..k {
        let (s1, c1) = a[i].overflowing_add(b[i]);
        let (s2, c2) = s1.overflowing_add(carry);
        out[i] = s2;
        carry = (c1 as u64) | (c2 as u64);
    }
    let sa = a[k - 1] >> 63;
    let sb = b[k - 1] >> 63;
    let sr = out[k - 1] >> 63;
    !(sa == sb && sr != sa)
}

#[cfg(any(target_arch = "wasm32", test))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn checked_sub_slices(a: &[u64], b: &[u64], out: &mut [u64]) -> bool {
    let k = a.len();
    debug_assert!(k > 0 && b.len() == k && out.len() == k);
    let mut borrow = 0u64;
    for i in 0..k {
        let (d1, b1) = a[i].overflowing_sub(b[i]);
        let (d2, b2) = d1.overflowing_sub(borrow);
        out[i] = d2;
        borrow = (b1 as u64) | (b2 as u64);
    }
    let sa = a[k - 1] >> 63;
    let sb = b[k - 1] >> 63;
    let sr = out[k - 1] >> 63;
    !(sa != sb && sr != sa)
}

#[cfg(any(target_arch = "wasm32", test))]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn checked_mul_u32_slices(a: &[u64], b: &[u64], out: &mut [u64]) -> bool {
    let k = a.len();
    debug_assert!(k > 0 && k <= 32 && b.len() == k && out.len() == k);
    let mut ma_buf = [0u64; 32];
    let mut mb_buf = [0u64; 32];
    let sa = a[k - 1] >> 63 == 1;
    let sb = b[k - 1] >> 63 == 1;
    let ma = &mut ma_buf[..k];
    let mb = &mut mb_buf[..k];
    if sa {
        negate_slices(a, ma);
    } else {
        ma.copy_from_slice(a);
    }
    if sb {
        negate_slices(b, mb);
    } else {
        mb.copy_from_slice(b);
    }
    let la = bit_length_slices(ma);
    let lb = bit_length_slices(mb);
    if la == 0 || lb == 0 {
        out.fill(0);
        return true;
    }
    let neg = sa ^ sb;
    let w = k * 64;
    if la + lb <= w - 1 {
        let mut lo_buf = [0u64; 32];
        let lo = &mut lo_buf[..k];
        super::mul::mul_low_u32_slices(ma, mb, lo, la.div_ceil(32), lb.div_ceil(32));
        if neg {
            negate_slices(lo, out);
        } else {
            out.copy_from_slice(lo);
        }
        return true;
    }
    if la + lb >= w + 2 {
        return false;
    }
    checked_mul_u32_ambiguous(ma, mb, neg, out)
}

#[cfg(any(target_arch = "wasm32", test))]
#[cold]
#[inline(never)]
fn checked_mul_u32_ambiguous(ma: &[u64], mb: &[u64], neg: bool, out: &mut [u64]) -> bool {
    let k = ma.len();
    let n2 = 2 * k;
    let mut full = [0u64; 64];
    super::mul::mul_full_u32_slices(ma, mb, &mut full);
    if neg {
        let mut c = 1u64;
        for slot in full.iter_mut().take(n2) {
            let (v, cc) = (!*slot).overflowing_add(c);
            *slot = v;
            c = cc as u64;
        }
    }
    let ext = if full[k - 1] >> 63 == 1 { u64::MAX } else { 0 };
    if full[k..n2].iter().any(|&limb| limb != ext) {
        return false;
    }
    out.copy_from_slice(&full[..k]);
    true
}

/// Native two's-complement addition with signed-overflow detection.
#[inline]
fn checked_add_limbs<const K: usize>(a: &FixedInt<K>, b: &FixedInt<K>) -> Option<FixedInt<K>> {
    #[cfg(target_arch = "wasm32")]
    {
        let mut out = [0u64; K];
        checked_add_slices(&a.0, &b.0, &mut out).then_some(FixedInt(out))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let out = wrapping_add(&a.0, &b.0);
        let sa = a.0[K - 1] >> 63;
        let sb = b.0[K - 1] >> 63;
        let sr = out[K - 1] >> 63;
        // Overflow iff the operands share a sign and the result flips it.
        if sa == sb && sr != sa {
            None
        } else {
            Some(FixedInt(out))
        }
    }
}

/// Native two's-complement subtraction with signed-overflow detection.
#[inline]
fn checked_sub_limbs<const K: usize>(a: &FixedInt<K>, b: &FixedInt<K>) -> Option<FixedInt<K>> {
    #[cfg(target_arch = "wasm32")]
    {
        let mut out = [0u64; K];
        checked_sub_slices(&a.0, &b.0, &mut out).then_some(FixedInt(out))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let out = wrapping_sub(&a.0, &b.0);
        let sa = a.0[K - 1] >> 63;
        let sb = b.0[K - 1] >> 63;
        let sr = out[K - 1] >> 63;
        // Overflow iff the operands differ in sign and the result flips the minuend.
        if sa != sb && sr != sa {
            None
        } else {
            Some(FixedInt(out))
        }
    }
}

/// Native checked multiply with a CONSERVATIVE bit-length precheck.
///
/// The signed range of a K-limb value is `[-2^(w-1), 2^(w-1)-1]` with
/// `w = K*64`. Let `la = bitlen(|a|)`, `lb = bitlen(|b|)`.
/// - `la + lb <= w-1` ⇒ `|a*b| < 2^(w-1)` ⇒ fits both signs ⇒ fast low-K product.
/// - `la + lb >= w+2` ⇒ `|a*b| >= 2^w > 2^(w-1)` ⇒ overflows both signs ⇒ `None`.
/// - `la + lb ∈ {w, w+1}` (ambiguous, straddles `MIN`): compute the full 2K-limb
///   two's-complement product and narrow it exactly (fits iff the high K limbs
///   are the sign extension of limb `K-1`, which correctly admits exactly `MIN`).
///
/// Both prechecks are one-sided/conservative, so a wrong `Some` is impossible;
/// the differential fuzz pins agreement with `bnum` on value and verdict.
#[inline]
fn checked_mul_limbs<const K: usize>(a: &FixedInt<K>, b: &FixedInt<K>) -> Option<FixedInt<K>> {
    #[cfg(target_arch = "wasm32")]
    {
        let mut out = [0u64; K];
        checked_mul_u32_slices(&a.0, &b.0, &mut out).then_some(FixedInt(out))
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        let (ma, sa) = magnitude(a);
        let (mb, sb) = magnitude(b);
        let la = bit_length(&ma);
        let lb = bit_length(&mb);
        if la == 0 || lb == 0 {
            return Some(FixedInt([0u64; K]));
        }
        let neg = sa ^ sb;
        let w = K * 64;

        if la + lb <= w - 1 {
            // Fast-accept: provably fits.
            let lo = mul_low_magnitude(&ma, &mb, la, lb);
            let out = if neg { negate(&lo) } else { lo };
            return Some(FixedInt(out));
        }
        if la + lb >= w + 2 {
            // Fast-reject: provably overflows.
            return None;
        }

        // Ambiguous band: full 2K-limb magnitude product, then exact narrowing.
        debug_assert!(K <= 32, "FixedInt checked_mul scratch supports only K <= 32");
        let n2 = 2 * K;
        let mut full = [0u64; 64];
        mul_full(&ma, &mb, &mut full);
        if neg {
            // Two's-complement negate over the low n2 limbs in place.
            let mut c = 1u64;
            for slot in full.iter_mut().take(n2) {
                let (v, cc) = (!*slot).overflowing_add(c);
                *slot = v;
                c = cc as u64;
            }
        }
        // Fits in K limbs iff the upper half is the sign extension of the low half.
        let ext = if full[K - 1] >> 63 == 1 { u64::MAX } else { 0 };
        for &limb in &full[K..n2] {
            if limb != ext {
                return None;
            }
        }
        let mut out = [0u64; K];
        out.copy_from_slice(&full[..K]);
        Some(FixedInt(out))
    }
}

// ── std::ops ────────────────────────────────────────────────────────────────
// Bare `Add`/`Sub`/`Mul` exist to satisfy the `CheckedAdd`/`CheckedSub`/
// `CheckedMul`/`Num`/`One` supertrait bounds; the macro never calls them hot.
// They wrap on overflow (two's complement), matching `bnum`'s `wrapping_*`.

impl<const K: usize> Add for FixedInt<K> {
    type Output = Self;
    #[inline]
    fn add(self, rhs: Self) -> Self {
        FixedInt(wrapping_add(&self.0, &rhs.0))
    }
}

impl<const K: usize> Sub for FixedInt<K> {
    type Output = Self;
    #[inline]
    fn sub(self, rhs: Self) -> Self {
        FixedInt(wrapping_sub(&self.0, &rhs.0))
    }
}

impl<const K: usize> Mul for FixedInt<K> {
    type Output = Self;
    #[inline]
    fn mul(self, rhs: Self) -> Self {
        // Low-K limbs of the product agree for the signed and unsigned
        // interpretations, so this is the wrapping signed product.
        FixedInt(mul_low(&self.0, &rhs.0))
    }
}

impl<const K: usize> Neg for FixedInt<K> {
    type Output = Self;
    #[inline]
    fn neg(self) -> Self {
        FixedInt(negate(&self.0))
    }
}

impl<const K: usize> CheckedAdd for FixedInt<K> {
    #[inline]
    fn checked_add(&self, v: &Self) -> Option<Self> {
        checked_add_limbs(self, v)
    }
}

impl<const K: usize> CheckedSub for FixedInt<K> {
    #[inline]
    fn checked_sub(&self, v: &Self) -> Option<Self> {
        checked_sub_limbs(self, v)
    }
}

impl<const K: usize> CheckedMul for FixedInt<K> {
    #[inline]
    fn checked_mul(&self, v: &Self) -> Option<Self> {
        checked_mul_limbs(self, v)
    }
}

#[cfg(test)]
#[path = "slice_arithmetic_tests.rs"]
mod slice_arithmetic_tests;
