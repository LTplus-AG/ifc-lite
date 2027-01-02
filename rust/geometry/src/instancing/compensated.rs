// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Exact-rational affine relative transforms and origin rebasing (#14582).
//!
//! Pure translations take a zero-allocation Knuth `TwoSum` fast path when exact
//! in normal `f64` range; all other affine solves (`L_k · L_ref⁻¹`, translation
//! and origin rebasing) evaluate over exact `BigRational` (every finite `f64` is
//! an exact dyadic rational) and round once to IEEE-754 nearest-even `f64` with
//! a guaranteed rounding error bound (`0.0` when exact, `<= 0.5 ULP` in normal
//! range, or `1 ULP = 2^-1074` for subnormals where half the minimum step is not
//! representable in `f64`). This eliminates all intermediate overflow, underflow,
//! multi-tier cancellation, and false singularity across `2^-1074 .. f64::MAX`.

use nalgebra::{Matrix3, Matrix4};
use num_rational::BigRational;
use num_traits::{Signed, ToPrimitive, Zero};

// Bounds of the plain `f64` paths, as powers of two. Outside them the exact path gives the same answer.
/// Smallest non-zero operand of an `f64` sum, in the operand's unit: `2^-963`, about 1.3e-290.
const EXACT_SUM_MIN_ABS: f64 = f64::from_bits((1023 - 963) << 52);
/// Smallest largest entry of a 3×3 block judged in `f64`, dimensionless: `2^-166`, about 1.1e-50.
const DET_FILTER_MIN_SCALE: f64 = f64::from_bits((1023 - 166) << 52);
/// A scaled determinant above this is certainly not zero (error `< 1e-13`): `2^-33`, about 1.2e-10.
const DET_CERTAIN_NONZERO: f64 = f64::from_bits((1023 - 33) << 52);

pub(super) fn is_affine(m: &Matrix4<f64>) -> bool {
    m[(3, 0)] == 0.0 && m[(3, 1)] == 0.0 && m[(3, 2)] == 0.0 && m[(3, 3)] == 1.0
}

/// True when `a` and `b` are affine matrices with the exact same finite 3×3
/// linear block, so `post_rtc(a) · post_rtc(b)⁻¹` is a pure translation.
pub(super) fn same_affine_linear(a: &[f64; 16], b: &[f64; 16]) -> bool {
    let bottom = [0.0, 0.0, 0.0, 1.0];
    a[12..16] == bottom
        && b[12..16] == bottom
        && [0, 1, 2, 4, 5, 6, 8, 9, 10]
            .into_iter()
            .all(|i| a[i].is_finite() && a[i] == b[i])
}

/// Error-free transformation: `a + b == s + e` exactly in IEEE 754 f64.
pub(super) fn two_sum(a: f64, b: f64) -> (f64, f64) {
    let s = a + b;
    let v = s - a;
    (s, (a - (s - v)) + (b - v))
}

/// Overflow-free Euclidean norm of a 3-vector.
pub(super) fn vec3_norm(v: [f64; 3]) -> f64 {
    let m = v[0].abs().max(v[1].abs()).max(v[2].abs());
    if m == 0.0 || !m.is_finite() {
        return m;
    }
    let (a, b, c) = (v[0] / m, v[1] / m, v[2] / m);
    m * (a * a + b * b + c * c).sqrt()
}

fn in_safe_two_sum_range(x: f64) -> bool {
    x == 0.0 || (x.abs() >= EXACT_SUM_MIN_ABS && x.abs() < 1e300)
}

/// Exact IEEE-754 round-to-nearest-even conversion of a `BigRational` to `f64`
/// plus a guaranteed upper bound on `|r - f64_val|` (`0.0` when exact, `<= 0.5 ULP`
/// in normal range, or `1 ULP = 2^-1074` below `2^-1022` where half the minimum
/// subnormal step is not representable). Returns `None` iff `|r|` rounds to `±∞`.
pub(super) fn rational_to_f64_with_err(r: &BigRational) -> Option<(f64, f64)> {
    if r.is_zero() {
        return Some((0.0, 0.0));
    }
    let neg = r.is_negative();
    let num = r.numer().magnitude();
    let den = r.denom().magnitude();
    let e = num.bits() as i64 - den.bits() as i64;
    if e >= 1025 {
        return None;
    }
    if e < -1076 {
        return Some((if neg { -0.0 } else { 0.0 }, f64::from_bits(1)));
    }
    let ge_pow2 = if e >= 0 {
        *num >= (den << (e as usize))
    } else {
        (num << ((-e) as usize)) >= *den
    };
    let k = if ge_pow2 { e } else { e - 1 };
    if k >= 1024 {
        return None;
    }
    let shift = if k >= -1022 { 52 - k } else { 1074 };
    let (s_num, s_den) = if shift >= 0 {
        (num << (shift as usize), den.clone())
    } else {
        (num.clone(), den << ((-shift) as usize))
    };
    let q = &s_num / &s_den;
    let rem = &s_num - &q * &s_den;
    let mut q_u64 = q.to_u64()?;
    let twice_rem = &rem << 1usize;
    let round_up = match twice_rem.cmp(&s_den) {
        std::cmp::Ordering::Greater => true,
        std::cmp::Ordering::Equal => (q_u64 & 1) == 1,
        std::cmp::Ordering::Less => false,
    };
    if round_up {
        q_u64 += 1;
    }
    let mag_bits = if k < -1022 {
        q_u64
    } else if q_u64 == (1u64 << 53) {
        if k == 1023 {
            return None;
        }
        ((k + 1024) as u64) << 52
    } else {
        (((k + 1023) as u64) << 52) | (q_u64 & ((1u64 << 52) - 1))
    };
    let val = f64::from_bits(mag_bits | if neg { 1u64 << 63 } else { 0 });
    let err = if rem.is_zero() {
        0.0
    } else {
        let err_exp = -shift - 1;
        if err_exp < -1074 {
            f64::from_bits(1)
        } else if err_exp < -1022 {
            f64::from_bits(1u64 << ((err_exp + 1074) as u32))
        } else {
            f64::from_bits(((err_exp + 1023) as u64) << 52)
        }
    };
    Some((val, err))
}

/// Half the `f64` step at the exact value `s + e` of a [`two_sum`] of operands in
/// the safe range (`0.0` when `e` is zero), as [`rational_to_f64_with_err`] gives
/// it. The sum of such operands is far above the subnormals when it is inexact.
fn half_step(s: f64, e: f64) -> f64 {
    if e == 0.0 {
        return 0.0;
    }
    let bits = s.abs().to_bits();
    // Rounded up to a power of two: the exact value lies in the binade below.
    let rounded_up = bits & ((1u64 << 52) - 1) == 0 && (e < 0.0) != (s < 0.0);
    f64::from_bits(((bits >> 52) - 53 - u64::from(rounded_up)) << 52)
}

pub(super) fn exact_sum2(a: f64, b: f64) -> Option<(f64, f64)> {
    if !a.is_finite() || !b.is_finite() {
        return None;
    }
    if in_safe_two_sum_range(a) && in_safe_two_sum_range(b) {
        let (s, e) = two_sum(a, b);
        return Some((s, half_step(s, e)));
    }
    let sum = BigRational::from_float(a)? + BigRational::from_float(b)?;
    rational_to_f64_with_err(&sum)
}

fn exact_sum3(a: f64, b: f64, c: f64) -> Option<(f64, f64)> {
    if !a.is_finite() || !b.is_finite() || !c.is_finite() {
        return None;
    }
    if in_safe_two_sum_range(a) && in_safe_two_sum_range(b) && in_safe_two_sum_range(c) {
        let (s1, e1) = two_sum(a, b);
        if e1 == 0.0 && in_safe_two_sum_range(s1) {
            let (s2, e2) = two_sum(s1, c);
            if e2 == 0.0 {
                return Some((s2, 0.0));
            }
        }
    }
    let sum =
        BigRational::from_float(a)? + BigRational::from_float(b)? + BigRational::from_float(c)?;
    rational_to_f64_with_err(&sum)
}

pub(super) fn mat3_q(m: &Matrix3<f64>) -> Option<[[BigRational; 3]; 3]> {
    let mut out: [[Option<BigRational>; 3]; 3] = Default::default();
    for r in 0..3 {
        for c in 0..3 {
            out[r][c] = Some(BigRational::from_float(m[(r, c)])?);
        }
    }
    Some(out.map(|row| row.map(|v| v.unwrap_or_else(BigRational::zero))))
}

/// Exact adjugate and determinant of a 3×3 rational matrix (`None` iff singular).
pub(super) fn adjugate_and_det(
    a: &[[BigRational; 3]; 3],
) -> Option<([[BigRational; 3]; 3], BigRational)> {
    let cof = |r: usize, c: usize| -> BigRational {
        let (r0, r1) = match r {
            0 => (1, 2),
            1 => (0, 2),
            _ => (0, 1),
        };
        let (c0, c1) = match c {
            0 => (1, 2),
            1 => (0, 2),
            _ => (0, 1),
        };
        let minor = &a[r0][c0] * &a[r1][c1] - &a[r0][c1] * &a[r1][c0];
        if (r + c) % 2 == 1 { -minor } else { minor }
    };
    let adj: [[BigRational; 3]; 3] = std::array::from_fn(|r| std::array::from_fn(|c| cof(c, r)));
    let det = &a[0][0] * &adj[0][0] + &a[0][1] * &adj[1][0] + &a[0][2] * &adj[2][0];
    (!det.is_zero()).then_some((adj, det))
}

pub(super) fn mat3_mul_vec_q(m: &[[BigRational; 3]; 3], v: &[BigRational; 3]) -> [BigRational; 3] {
    std::array::from_fn(|r| &m[r][0] * &v[0] + &m[r][1] * &v[1] + &m[r][2] * &v[2])
}

fn linear_from_adj(
    lk: &[[BigRational; 3]; 3],
    adj: &[[BigRational; 3]; 3],
    det: &BigRational,
) -> Option<(Matrix3<f64>, Matrix3<f64>)> {
    let mut l_rel = Matrix3::zeros();
    let mut l_rel_err = Matrix3::zeros();
    for r in 0..3 {
        for c in 0..3 {
            let num = &lk[r][0] * &adj[0][c] + &lk[r][1] * &adj[1][c] + &lk[r][2] * &adj[2][c];
            let (val, err) = rational_to_f64_with_err(&(num / det))?;
            l_rel[(r, c)] = val;
            l_rel_err[(r, c)] = err;
        }
    }
    Some((l_rel, l_rel_err))
}

/// True iff `l_ref` is mathematically non-singular. Uses a zero-allocation
/// certified `f64` determinant filter (scaled to `[-1, 1]`, error `< 1e-13`),
/// escalating to exact `BigRational` whenever near-singular or out of range.
pub(super) fn is_nonsingular(l_ref: &Matrix3<f64>) -> bool {
    let m = l_ref.iter().fold(0.0_f64, |acc, &v| acc.max(v.abs()));
    if m == 0.0 || !m.is_finite() {
        return false;
    }
    if (DET_FILTER_MIN_SCALE..=1e50).contains(&m) {
        let s = l_ref / m;
        if s.determinant().abs() > DET_CERTAIN_NONZERO {
            return true;
        }
    }
    mat3_q(l_ref).and_then(|q| adjugate_and_det(&q)).is_some()
}

/// Exact-rational `L_rel = L_k · L_ref⁻¹`, returning `(l_rel, l_rel_err)` where
/// `l_rel_err` bounds the single IEEE-754 rounding step (#14582).
pub(super) fn affine_linear_with_err(
    m_k: &[f64; 16],
    m_ref: &[f64; 16],
    mk_pre: &Matrix4<f64>,
    mref_pre: &Matrix4<f64>,
) -> Option<(Matrix3<f64>, Matrix3<f64>)> {
    let l_ref: Matrix3<f64> = mref_pre.fixed_view::<3, 3>(0, 0).into_owned();
    if same_affine_linear(m_k, m_ref) {
        return is_nonsingular(&l_ref).then_some((Matrix3::identity(), Matrix3::zeros()));
    }
    let l_ref_q = mat3_q(&l_ref)?;
    let (adj, det) = adjugate_and_det(&l_ref_q)?;
    let l_k_q = mat3_q(&mk_pre.fixed_view::<3, 3>(0, 0).into_owned())?;
    linear_from_adj(&l_k_q, &adj, &det)
}

/// Exact-rational post-RTC affine transform of `source_origin`: `L · origin + T - rtc`,
/// returning `(origin, origin_err)` with exact `<= 0.5 ULP` rounding uncertainty (#14582).
pub(super) fn affine_source_origin(
    source_origin: [f64; 3],
    world_row_major: &[f64; 16],
    m_pre: &Matrix4<f64>,
    rtc: [f64; 3],
) -> Option<([f64; 3], [f64; 3])> {
    if source_origin == [0.0, 0.0, 0.0] {
        let mut out = [0.0; 3];
        let mut err = [0.0; 3];
        for r in 0..3 {
            let (v, e) = exact_sum2(world_row_major[r * 4 + 3], -rtc[r])?;
            out[r] = v;
            err[r] = e;
        }
        return Some((out, err));
    }
    let l_q = mat3_q(&m_pre.fixed_view::<3, 3>(0, 0).into_owned())?;
    let mut u_opt: [Option<BigRational>; 3] = Default::default();
    for r in 0..3 {
        u_opt[r] = Some(BigRational::from_float(source_origin[r])?);
    }
    let u = u_opt.map(|v| v.unwrap_or_else(BigRational::zero));
    let lu = mat3_mul_vec_q(&l_q, &u);
    let mut out = [0.0; 3];
    let mut err = [0.0; 3];
    for r in 0..3 {
        let exact = &lu[r]
            + BigRational::from_float(world_row_major[r * 4 + 3])?
            - BigRational::from_float(rtc[r])?;
        let (v, e) = rational_to_f64_with_err(&exact)?;
        out[r] = v;
        err[r] = e;
    }
    Some((out, err))
}

/// Rebase affine `template_origin` to target post-RTC origin via exact rational
/// source-coordinate solve, returning `(origin, origin_err)` (#14582).
pub(super) fn affine_origin_with_err(
    template_origin: [f64; 3],
    world_row_major: &[f64; 16],
    template_world: &[f64; 16],
    mk_pre: &Matrix4<f64>,
    mref_pre: &Matrix4<f64>,
    rtc: [f64; 3],
) -> Option<([f64; 3], [f64; 3])> {
    if !rtc.iter().all(|v| v.is_finite()) {
        return None;
    }
    if same_affine_linear(world_row_major, template_world) {
        let mut origin = [0.0; 3];
        let mut err = [0.0; 3];
        for r in 0..3 {
            let (v, e) = exact_sum3(
                template_origin[r],
                -template_world[r * 4 + 3],
                world_row_major[r * 4 + 3],
            )?;
            origin[r] = v;
            err[r] = e;
        }
        return Some((origin, err));
    }
    let l_ref_q = mat3_q(&mref_pre.fixed_view::<3, 3>(0, 0).into_owned())?;
    let (adj, det) = adjugate_and_det(&l_ref_q)?;
    let l_k_q = mat3_q(&mk_pre.fixed_view::<3, 3>(0, 0).into_owned())?;
    let mut b_opt: [Option<BigRational>; 3] = Default::default();
    let mut tk_opt: [Option<BigRational>; 3] = Default::default();
    for r in 0..3 {
        let rtc_q = BigRational::from_float(rtc[r])?;
        b_opt[r] = Some(
            BigRational::from_float(template_origin[r])?
                - BigRational::from_float(template_world[r * 4 + 3])?
                + &rtc_q,
        );
        tk_opt[r] = Some(BigRational::from_float(world_row_major[r * 4 + 3])? - &rtc_q);
    }
    let b = b_opt.map(|v| v.unwrap_or_else(BigRational::zero));
    let tk = tk_opt.map(|v| v.unwrap_or_else(BigRational::zero));
    let lk_adj_b = mat3_mul_vec_q(&l_k_q, &mat3_mul_vec_q(&adj, &b));
    let mut origin = [0.0; 3];
    let mut err = [0.0; 3];
    for r in 0..3 {
        let exact = (&lk_adj_b[r] + &tk[r] * &det) / &det;
        let (v, e) = rational_to_f64_with_err(&exact)?;
        origin[r] = v;
        err[r] = e;
    }
    Some((origin, err))
}
