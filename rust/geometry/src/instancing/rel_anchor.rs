// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Placing many copies against one template (#14582).
//!
//! `post_rtc(M_k) · post_rtc(M_ref)⁻¹` is defined by its exact rational value,
//! rounded to `f64` and narrowed to `f32`. What depends on `M_ref` alone is
//! solved once per template. Each entry of a copy's matrix is then tried in plain
//! `f64` with an error bound, and solved exactly only where the bound leaves two
//! `f32` values open. A copy whose bounds leave its verdict open takes the exact
//! path, so the 16 `f32` values and the verdict are always those of the exact path.

use super::collate::mat4_to_row_major_f32;
use super::compensated::{
    adjugate_and_det, exact_sum2, is_affine, is_nonsingular, mat3_mul_vec_q, mat3_q,
    rational_to_f64_with_err, same_affine_linear, vec3_norm,
};
use super::dont_bake::{is_exact_signed_permutation, quant_amplification_vec};
use nalgebra::{Matrix3, Matrix4, Vector3};
use num_rational::BigRational;
use num_traits::Zero;
use std::cell::OnceCell;

/// Error of a three-term `f64` dot product with rounded factors, as a share of
/// the sum of its absolute terms: `8 · 2^-53`. The inverse, the product, the
/// sums and the exact path's own rounding step need at most six.
const FILTER_ERR: f64 = 4.0 * f64::EPSILON;
/// Range of the non-zero factors of the `f64` path, in the factor's unit: `2^±300`.
/// No product or sum of them over- or underflows.
const FILTER_MIN_ABS: f64 = f64::from_bits((1023 - 300) << 52);
const FILTER_MAX_ABS: f64 = f64::from_bits((1023 + 300) << 52);
/// `1 + 2^-40`: covers the rounding of the bound itself, a few dozen steps.
const BOUND_MARGIN: f64 = 1.0 + f64::EPSILON * 4096.0;

/// What plain `f64` settles about a copy. Only `Open` needs the exact path.
#[derive(Clone, Copy, Debug, PartialEq)]
enum InF64 {
    Placed([f32; 16]),
    Refused,
    Open,
}

/// A template's placement and extent, ready to place copies against.
pub struct RelAnchor {
    m_ref: [f64; 16],
    rtc: [f64; 3],
    world_reach: [f64; 3],
    local_reach: [f64; 3],
    inherited_error: [f64; 3],
    /// Affine, non-singular and finite: otherwise no copy can be placed.
    usable: bool,
    /// Solved for the first copy that is turned or scaled against the template.
    inverse: OnceCell<Option<Inverse>>,
}

/// `post_rtc(M_ref)⁻¹`, exact: `det`, and the columns of its adjugate, then
/// `adj · b` for its translation `b`.
struct Inverse {
    columns: [[BigRational; 3]; 4],
    det: BigRational,
    rounded: Option<RoundedInverse>,
}

/// [`Inverse::columns`] over `det`, each entry rounded once.
struct RoundedInverse([[f64; 3]; 4]);

fn in_filter_range(v: f64) -> bool {
    v == 0.0 || (FILTER_MIN_ABS..=FILTER_MAX_ABS).contains(&v.abs())
}

/// `a · b` and the sum of its absolute terms. The zero of a sum without
/// non-zero terms is positive, as the exact path writes it.
fn dot3(a: &[f64], b: &[f64; 3]) -> (f64, f64) {
    let (x, y, z) = (a[0] * b[0], a[1] * b[1], a[2] * b[2]);
    (x + y + z + 0.0, x.abs() + y.abs() + z.abs())
}

impl RoundedInverse {
    fn new(columns: &[[BigRational; 3]; 4], det: &BigRational) -> Option<Self> {
        let mut out = [[0.0; 3]; 4];
        for (rounded, exact) in out.iter_mut().zip(columns) {
            for (value, entry) in rounded.iter_mut().zip(exact) {
                if entry.is_zero() {
                    continue;
                }
                let rounded_once = rational_to_f64_with_err(&(entry / det))?.0;
                // Also refuses an entry that underflows to zero: it is not exact.
                if !(FILTER_MIN_ABS..=FILTER_MAX_ABS).contains(&rounded_once.abs()) {
                    return None;
                }
                *value = rounded_once;
            }
        }
        Some(Self(out))
    }
}

impl Inverse {
    /// Entry `c` of the relative row of a copy's row `L_k | T_k`, rounded once,
    /// with the bound of that rounding.
    fn entry(&self, row: &[f64], c: usize, rtc: f64) -> Option<(f64, f64)> {
        let mut dot = BigRational::zero();
        for (&v, column) in row[..3].iter().zip(&self.columns[c]) {
            // A non-finite entry has no value, whatever it is multiplied by.
            dot += BigRational::from_float(v)? * column;
        }
        if c == 3 {
            let t_k = BigRational::from_float(row[3])? - BigRational::from_float(rtc)?;
            dot = t_k * &self.det - dot;
        }
        rational_to_f64_with_err(&(dot / &self.det))
    }
}

impl RelAnchor {
    /// `m_ref` is the template's PRE-RTC placement (row-major), the reaches are
    /// its largest absolute coordinates with and without its origin, and
    /// `inherited_error` is what its own points may already be off (metres).
    pub fn new(
        m_ref: [f64; 16],
        rtc: [f64; 3],
        world_reach: [f64; 3],
        local_reach: [f64; 3],
        inherited_error: [f64; 3],
    ) -> Self {
        let mref_pre = Matrix4::from_row_slice(&m_ref);
        let usable = is_affine(&mref_pre)
            && rtc.iter().all(|v| v.is_finite())
            && is_nonsingular(&mref_pre.fixed_view::<3, 3>(0, 0).into_owned());
        let inverse = OnceCell::new();
        Self { m_ref, rtc, world_reach, local_reach, inherited_error, usable, inverse }
    }

    /// The template's PRE-RTC placement (row-major).
    pub fn world(&self) -> &[f64; 16] {
        &self.m_ref
    }

    /// Template-relative transform of a copy at `m_k` (PRE-RTC, row-major), or
    /// `None` when it is non-affine, singular, non-finite or mirroring, or may
    /// move a point more than `max_moved_m` metres beyond the copy's own f32
    /// rounding (#14582).
    pub fn place(&self, m_k: &[f64; 16], max_moved_m: f64) -> Option<[f32; 16]> {
        let mk_pre = Matrix4::from_row_slice(m_k);
        if !self.usable || !is_affine(&mk_pre) {
            return None;
        }
        let (rel, l_err, t_err) = if same_affine_linear(m_k, &self.m_ref) {
            let mut t = Vector3::zeros();
            let mut err = [0.0; 3];
            for r in 0..3 {
                (t[r], err[r]) = exact_sum2(m_k[r * 4 + 3], -self.m_ref[r * 4 + 3])?;
            }
            (Matrix4::new_translation(&t), Matrix3::zeros(), err)
        } else {
            let inverse = self.inverse()?;
            match self.place_in_f64(m_k, inverse, max_moved_m) {
                InF64::Placed(narrowed) => return Some(narrowed),
                InF64::Refused => return None,
                InF64::Open => self.exact_rel(m_k, inverse)?,
            }
        };
        let narrowed = mat4_to_row_major_f32(&rel);
        if !places_unmirrored(&narrowed) {
            return None;
        }
        let moved = self.moved(&rel, &l_err, t_err, &narrowed, true);
        (moved.is_finite() && moved <= max_moved_m).then_some(narrowed)
    }

    fn inverse(&self) -> Option<&Inverse> {
        let solve = || {
            let mref_pre = Matrix4::from_row_slice(&self.m_ref);
            let (adj, det) = adjugate_and_det(&mat3_q(&mref_pre.fixed_view::<3, 3>(0, 0).into_owned())?)?;
            let t = |r: usize| {
                Some(BigRational::from_float(self.m_ref[r * 4 + 3])? - BigRational::from_float(self.rtc[r])?)
            };
            let adj_b = mat3_mul_vec_q(&adj, &[t(0)?, t(1)?, t(2)?]);
            let column = |c: usize| std::array::from_fn(|r| adj[r][c].clone());
            let columns = [column(0), column(1), column(2), adj_b];
            let rounded = RoundedInverse::new(&columns, &det);
            Some(Inverse { columns, det, rounded })
        };
        self.inverse.get_or_init(solve).as_ref()
    }

    /// The exact relative matrix rounded once per entry, with the bounds of
    /// that rounding (linear entries, translation).
    fn exact_rel(
        &self,
        m_k: &[f64; 16],
        inverse: &Inverse,
    ) -> Option<(Matrix4<f64>, Matrix3<f64>, [f64; 3])> {
        let mut rel = Matrix4::identity();
        let mut l_err = Matrix3::zeros();
        let mut t_err = [0.0; 3];
        for (r, err) in t_err.iter_mut().enumerate() {
            let row = &m_k[r * 4..r * 4 + 4];
            for c in 0..3 {
                (rel[(r, c)], l_err[(r, c)]) = inverse.entry(row, c, self.rtc[r])?;
            }
            (rel[(r, 3)], *err) = inverse.entry(row, 3, self.rtc[r])?;
        }
        Some((rel, l_err, t_err))
    }

    /// [`Self::place`] in plain `f64` where its bounds settle the exact verdict.
    fn place_in_f64(&self, m_k: &[f64; 16], inverse: &Inverse, max_moved_m: f64) -> InF64 {
        let Some((rel, l_err, t_err)) = self.rel_in_f64(m_k, inverse) else {
            return InF64::Open;
        };
        // Every entry narrows as its exact value does, so this is the exact verdict.
        let narrowed = mat4_to_row_major_f32(&rel);
        if !places_unmirrored(&narrowed) {
            return InF64::Refused;
        }
        // The exact narrowing error is part of the exact bound and at least this
        // much: far copies are over the limit by it alone, and the exact path
        // would only repeat that for every template they are tried against.
        let narrowing = self.narrowing(&rel, &narrowed);
        let at_least = vec3_norm(std::array::from_fn(|r| {
            let open = (0..3).map(|c| l_err[(r, c)] * self.world_reach[c]).sum::<f64>() + t_err[r];
            (narrowing[r] / BOUND_MARGIN - open * BOUND_MARGIN).max(0.0)
        }));
        if at_least > max_moved_m * BOUND_MARGIN {
            return InF64::Refused;
        }
        // The exact bound uses the exact entries. They differ by at most `l_err`,
        // on terms that are each at most one share of these reaches.
        let slack = vec3_norm(std::array::from_fn(|r| {
            (0..3)
                .map(|c| l_err[(r, c)] * (self.world_reach[c] + self.local_reach[c] + self.inherited_error[c]))
                .sum::<f64>()
                + t_err[r]
        }));
        let moved = (self.moved(&rel, &l_err, t_err, &narrowed, false) + slack) * BOUND_MARGIN;
        if moved.is_finite() && moved <= max_moved_m { InF64::Placed(narrowed) } else { InF64::Open }
    }

    /// [`Self::exact_rel`] in plain `f64`, with wider bounds. Each entry narrows to
    /// the `f32` of its exact value; one that `f64` leaves open is solved exactly.
    fn rel_in_f64(
        &self,
        m_k: &[f64; 16],
        inverse: &Inverse,
    ) -> Option<(Matrix4<f64>, Matrix3<f64>, [f64; 3])> {
        let RoundedInverse(columns) = inverse.rounded.as_ref()?;
        // Rounding is monotonic, so the exact value narrows into [lo, hi].
        let decided = |(v, e): (f64, f64)| {
            let (lo, hi) = ((v - e) as f32, (v + e) as f32);
            lo == hi && (lo != 0.0 || e == 0.0)
        };
        let mut rel = Matrix4::identity();
        let mut l_err = Matrix3::zeros();
        let mut t_err = [0.0; 3];
        for (r, err) in t_err.iter_mut().enumerate() {
            let row = &m_k[r * 4..r * 4 + 4];
            if row[..3] == self.m_ref[r * 4..r * 4 + 3] {
                // `L_k · L_ref⁻¹` keeps this axis, and the RTC offset cancels.
                let (t, e) = exact_sum2(row[3], -self.m_ref[r * 4 + 3])?;
                (rel[(r, 3)], *err) = (t + 0.0, e);
                continue;
            }
            if !row[..3].iter().all(|&v| in_filter_range(v)) {
                return None;
            }
            let settle = |c: usize, tried: (f64, f64)| {
                if decided(tried) { Some(tried) } else { inverse.entry(row, c, self.rtc[r]) }
            };
            for c in 0..3 {
                let (sum, size) = dot3(row, &columns[c]);
                (rel[(r, c)], l_err[(r, c)]) = settle(c, (sum, FILTER_ERR * size))?;
            }
            let (t, e) = exact_sum2(row[3], -self.rtc[r])?;
            let (sum, size) = dot3(row, &columns[3]);
            (rel[(r, 3)], *err) = settle(3, (t - sum + 0.0, e + FILTER_ERR * (t.abs() + size)))?;
        }
        Some((rel, l_err, t_err))
    }

    /// How far narrowing `rel` to `narrowed` may move a template point, per axis
    /// (metres).
    fn narrowing(&self, rel: &Matrix4<f64>, narrowed: &[f32; 16]) -> [f64; 3] {
        let [x, y, z] = self.world_reach;
        let reach = [x, y, z, 1.0];
        std::array::from_fn(|row| {
            (0..4)
                .map(|c| (rel[(row, c)] - f64::from(narrowed[row * 4 + c])).abs() * reach[c])
                .sum()
        })
    }

    /// Conservative upper bound (metres) on how far `narrowed` moves a point
    /// beyond the copy's native f32 rounding. `exact` says that `rel` is the
    /// exact value rounded once, so its zeros and ones can be taken literally.
    fn moved(
        &self,
        rel: &Matrix4<f64>,
        l_err: &Matrix3<f64>,
        t_err: [f64; 3],
        narrowed: &[f32; 16],
        exact: bool,
    ) -> f64 {
        let world_reach = self.world_reach;
        let moved_matrix = self.narrowing(rel, narrowed);
        let moved_lin = |row: usize| -> f64 { (0..3).map(|c| l_err[(row, c)] * world_reach[c]).sum() };
        let keeps_f32 = exact && is_exact_signed_permutation(rel);
        let moved_quant = quant_amplification_vec(rel, keeps_f32, self.local_reach, self.inherited_error);
        // When `rel` is non-identity, consumers that add `origin + local` in f64
        // before multiplying by `rel` suffer input rounding `0.5*eps*world_reach`
        // amplified by `|L|` plus final translation cancellation `0.5*eps*|t|`.
        let is_identity = exact && *rel == Matrix4::identity();
        let moved_origin = |row: usize| -> f64 {
            if is_identity {
                0.0
            } else {
                let scaled: f64 = (0..3).map(|c| rel[(row, c)].abs() * world_reach[c]).sum();
                0.5 * f64::EPSILON * (scaled + rel[(row, 3)].abs())
            }
        };
        vec3_norm(std::array::from_fn(|r| {
            moved_matrix[r] + moved_lin(r) + moved_quant[r] + moved_origin(r) + t_err[r]
        }))
    }
}

fn places_unmirrored(narrowed: &[f32; 16]) -> bool {
    narrowed.iter().all(|v| v.is_finite())
        && crate::math::winding::is_mirroring_f32(narrowed) == Some(false)
}

#[cfg(test)]
#[path = "rel_anchor_tests.rs"]
mod tests;
