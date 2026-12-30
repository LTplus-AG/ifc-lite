// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Generic fixed-width exact predicate ops over `FixedInt<K>`, parameterized
//! by coordinate grid `scale` (`COARSE` = 2^16 or `FINE` = 2^36).
//!
//! Sharing one parameterized body across both scales and keeping each width's
//! entry points `#[inline(never)]` avoids stamping 7× inlined cascades (~180 KB
//! of wasm) while keeping identical checked integer arithmetic.

use super::super::{assemble_sign, DropAxis, ImplicitPoint, Lpi, Sign, Tpi};
use crate::kernel::fixed_int::FixedInt;
use num_traits::{CheckedAdd, CheckedMul, CheckedSub, FromPrimitive, One, Signed};

type V3<const K: usize> = [FixedInt<K>; 3];

#[cfg_attr(target_arch = "wasm32", inline(never))]
#[cfg_attr(not(target_arch = "wasm32"), inline)]
fn gi_i64(x: f64, scale: f64) -> Option<i64> {
    let scaled = x * scale;
    if !scaled.is_finite() || scaled.fract() != 0.0 || scaled.abs() >= 9.0e18 {
        return None;
    }
    Some(scaled as i64)
}

#[inline]
fn gi<const K: usize>(x: f64, scale: f64) -> Option<FixedInt<K>> {
    FixedInt::<K>::from_i64(gi_i64(x, scale)?)
}

#[inline]
fn vec<const K: usize>(p: [f64; 3], scale: f64) -> Option<V3<K>> {
    Some([gi(p[0], scale)?, gi(p[1], scale)?, gi(p[2], scale)?])
}

#[inline]
fn mul<const K: usize>(a: FixedInt<K>, b: FixedInt<K>) -> Option<FixedInt<K>> {
    CheckedMul::checked_mul(&a, &b)
}

#[inline]
fn sub<const K: usize>(a: FixedInt<K>, b: FixedInt<K>) -> Option<FixedInt<K>> {
    CheckedSub::checked_sub(&a, &b)
}

#[inline]
fn add<const K: usize>(a: FixedInt<K>, b: FixedInt<K>) -> Option<FixedInt<K>> {
    CheckedAdd::checked_add(&a, &b)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn sub3<const K: usize>(a: &V3<K>, b: &V3<K>) -> Option<V3<K>> {
    Some([sub(a[0], b[0])?, sub(a[1], b[1])?, sub(a[2], b[2])?])
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn cross<const K: usize>(u: &V3<K>, v: &V3<K>) -> Option<V3<K>> {
    Some([
        sub(mul(u[1], v[2])?, mul(u[2], v[1])?)?,
        sub(mul(u[2], v[0])?, mul(u[0], v[2])?)?,
        sub(mul(u[0], v[1])?, mul(u[1], v[0])?)?,
    ])
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn det3<const K: usize>(u: &V3<K>, v: &V3<K>, w: &V3<K>) -> Option<FixedInt<K>> {
    dot(u, &cross(v, w)?)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn dot<const K: usize>(u: &V3<K>, v: &V3<K>) -> Option<FixedInt<K>> {
    add(add(mul(u[0], v[0])?, mul(u[1], v[1])?)?, mul(u[2], v[2])?)
}

#[inline]
fn sign_of<const K: usize>(x: &FixedInt<K>) -> Sign {
    // Avoid `I::cmp` (vectorised to a v16i8 setcc wasm-SIMD128 can't select).
    if Signed::is_negative(x) {
        Sign::Negative
    } else if x.is_zero() {
        Sign::Zero
    } else {
        Sign::Positive
    }
}

#[inline]
fn axis_idx(axis: DropAxis) -> (usize, usize) {
    match axis {
        DropAxis::X => (1, 2),
        DropAxis::Y => (0, 2),
        DropAxis::Z => (0, 1),
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn lpi_lambda<const K: usize>(l: &Lpi, scale: f64) -> Option<(V3<K>, FixedInt<K>)> {
    let p = vec(l.p, scale)?;
    let q = vec(l.q, scale)?;
    let rr = vec(l.r, scale)?;
    let s = vec(l.s, scale)?;
    let t = vec(l.t, scale)?;
    let qp = sub3(&q, &p)?;
    let sr = sub3(&s, &rr)?;
    let tr = sub3(&t, &rr)?;
    let pr = sub3(&p, &rr)?;
    // Both determinants use the same three exact minors. Reuse them
    // while preserving the checked products and their summation order.
    let normal = cross(&sr, &tr)?;
    let d = dot(&qp, &normal)?;
    let n = dot(&pr, &normal)?;
    let lx = sub(mul(d, p[0])?, mul(n, qp[0])?)?;
    let ly = sub(mul(d, p[1])?, mul(n, qp[1])?)?;
    let lz = sub(mul(d, p[2])?, mul(n, qp[2])?)?;
    Some(([lx, ly, lz], d))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn tpi_lambda<const K: usize>(t: &Tpi, scale: f64) -> Option<(V3<K>, FixedInt<K>)> {
    let plane = |pl: &[[f64; 3]; 3]| -> Option<(V3<K>, FixedInt<K>)> {
        let a = vec(pl[0], scale)?;
        let ba = sub3(&vec(pl[1], scale)?, &a)?;
        let ca = sub3(&vec(pl[2], scale)?, &a)?;
        let n = cross(&ba, &ca)?;
        let off = dot(&n, &a)?;
        Some((n, off))
    };
    let (n1, c1) = plane(&t.planes[0])?;
    let (n2, c2) = plane(&t.planes[1])?;
    let (n3, c3) = plane(&t.planes[2])?;
    let d = det3(&n1, &n2, &n3)?;
    let ns = [n1, n2, n3];
    let cs = [c1, c2, c3];
    let cramer = |k: usize| -> Option<FixedInt<K>> {
        let mut rows = [ns[0], ns[1], ns[2]];
        for (row, &ci) in rows.iter_mut().zip(cs.iter()) {
            row[k] = ci;
        }
        det3(&rows[0], &rows[1], &rows[2])
    };
    Some(([cramer(0)?, cramer(1)?, cramer(2)?], d))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn lambda_of<const K: usize>(
    p: &ImplicitPoint,
    scale: f64,
) -> Option<(V3<K>, FixedInt<K>)> {
    match p {
        ImplicitPoint::Lpi(l) => lpi_lambda(l, scale),
        ImplicitPoint::Tpi(t) => tpi_lambda(t, scale),
        ImplicitPoint::Explicit(e) => Some((vec(*e, scale)?, FixedInt::<K>::one())),
    }
}

#[inline(never)]
pub(super) fn orient2d_2i<const K: usize>(
    a: &ImplicitPoint,
    b: &ImplicitPoint,
    c: [f64; 3],
    axis: DropAxis,
    scale: f64,
) -> Option<Sign> {
    let (i, j) = axis_idx(axis);
    let (lam1, d1) = lambda_of::<K>(a, scale)?;
    let (lam2, d2) = lambda_of::<K>(b, scale)?;
    let cr = vec::<K>(c, scale)?;
    let a_i = sub(lam1[i], mul(d1, cr[i])?)?;
    let a_j = sub(lam1[j], mul(d1, cr[j])?)?;
    let b_i = sub(lam2[i], mul(d2, cr[i])?)?;
    let b_j = sub(lam2[j], mul(d2, cr[j])?)?;
    let det = sub(mul(a_i, b_j)?, mul(a_j, b_i)?)?;
    Some(assemble_sign(sign_of(&det), &[sign_of(&d1), sign_of(&d2)]))
}

#[inline(never)]
pub(super) fn orient2d_3i<const K: usize>(
    a: &ImplicitPoint,
    b: &ImplicitPoint,
    c: &ImplicitPoint,
    axis: DropAxis,
    scale: f64,
) -> Option<Sign> {
    let (i, j) = axis_idx(axis);
    let (lam1, d1) = lambda_of::<K>(a, scale)?;
    let (lam2, d2) = lambda_of::<K>(b, scale)?;
    let (lam3, d3) = lambda_of::<K>(c, scale)?;
    let u_i = sub(mul(d1, lam2[i])?, mul(d2, lam1[i])?)?;
    let u_j = sub(mul(d1, lam2[j])?, mul(d2, lam1[j])?)?;
    let v_i = sub(mul(d1, lam3[i])?, mul(d3, lam1[i])?)?;
    let v_j = sub(mul(d1, lam3[j])?, mul(d3, lam1[j])?)?;
    let det = sub(mul(u_i, v_j)?, mul(u_j, v_i)?)?;
    Some(assemble_sign(sign_of(&det), &[sign_of(&d2), sign_of(&d3)]))
}

#[inline(never)]
pub(super) fn indirect_orient2d<const K: usize>(
    p: &ImplicitPoint,
    b: [f64; 3],
    c: [f64; 3],
    axis: DropAxis,
    scale: f64,
) -> Option<Sign> {
    let (i, j) = axis_idx(axis);
    let (lambda, d) = lambda_of::<K>(p, scale)?;
    let br = vec::<K>(b, scale)?;
    let cr = vec::<K>(c, scale)?;
    let li = sub(lambda[i], mul(d, cr[i])?)?;
    let lj = sub(lambda[j], mul(d, cr[j])?)?;
    let det = sub(mul(li, sub(br[j], cr[j])?)?, mul(lj, sub(br[i], cr[i])?)?)?;
    Some(assemble_sign(sign_of(&det), &[sign_of(&d)]))
}

fn cmp_axis<const K: usize>(
    a: &ImplicitPoint,
    b: &ImplicitPoint,
    k: usize,
    scale: f64,
) -> Option<Sign> {
    use ImplicitPoint::Explicit;
    match (a, b) {
        (Explicit(ae), Explicit(be)) => {
            Some(sign_of(&sub(gi::<K>(ae[k], scale)?, gi::<K>(be[k], scale)?)?))
        }
        (_, Explicit(be)) => {
            let (lam, d) = lambda_of::<K>(a, scale)?;
            let bk = gi::<K>(be[k], scale)?;
            Some(assemble_sign(sign_of(&sub(lam[k], mul(d, bk)?)?), &[sign_of(&d)]))
        }
        (Explicit(ae), _) => {
            let (lam, d) = lambda_of::<K>(b, scale)?;
            let ak = gi::<K>(ae[k], scale)?;
            Some(assemble_sign(sign_of(&sub(mul(ak, d)?, lam[k])?), &[sign_of(&d)]))
        }
        (_, _) => {
            let (la, da) = lambda_of::<K>(a, scale)?;
            let (lb, db) = lambda_of::<K>(b, scale)?;
            Some(assemble_sign(
                sign_of(&sub(mul(la[k], db)?, mul(lb[k], da)?)?),
                &[sign_of(&da), sign_of(&db)],
            ))
        }
    }
}

#[inline(never)]
pub(super) fn cmp_lex<const K: usize>(
    a: &ImplicitPoint,
    b: &ImplicitPoint,
    scale: f64,
) -> Option<Sign> {
    for k in 0..3 {
        let s = cmp_axis::<K>(a, b, k, scale)?;
        if s != Sign::Zero {
            return Some(s);
        }
    }
    Some(Sign::Zero)
}

#[inline(never)]
pub(super) fn cmp_along<const K: usize>(
    a: &ImplicitPoint,
    b: &ImplicitPoint,
    u: [f64; 3],
    scale: f64,
) -> Option<Sign> {
    let (la, da) = lambda_of::<K>(a, scale)?;
    let (lb, db) = lambda_of::<K>(b, scale)?;
    let ur = vec::<K>(u, scale)?;
    let dot_a = add(add(mul(la[0], ur[0])?, mul(la[1], ur[1])?)?, mul(la[2], ur[2])?)?;
    let dot_b = add(add(mul(lb[0], ur[0])?, mul(lb[1], ur[1])?)?, mul(lb[2], ur[2])?)?;
    let num = sub(mul(dot_a, db)?, mul(dot_b, da)?)?;
    Some(assemble_sign(sign_of(&num), &[sign_of(&da), sign_of(&db)]))
}

#[inline(never)]
pub(super) fn indirect_orient3d<const K: usize>(
    p: &ImplicitPoint,
    p2: [f64; 3],
    p3: [f64; 3],
    p4: [f64; 3],
    scale: f64,
) -> Option<Sign> {
    let (lambda, d) = lambda_of::<K>(p, scale)?;
    indirect_orient3d_with_lam(&lambda, d, p2, p3, p4, scale)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn indirect_orient3d_with_lam<const K: usize>(
    lambda: &V3<K>,
    d: FixedInt<K>,
    p2: [f64; 3],
    p3: [f64; 3],
    p4: [f64; 3],
    scale: f64,
) -> Option<Sign> {
    let p4r = vec::<K>(p4, scale)?;
    let row1 = [
        sub(lambda[0], mul(d, p4r[0])?)?,
        sub(lambda[1], mul(d, p4r[1])?)?,
        sub(lambda[2], mul(d, p4r[2])?)?,
    ];
    let row2 = sub3(&vec::<K>(p2, scale)?, &p4r)?;
    let row3 = sub3(&vec::<K>(p3, scale)?, &p4r)?;
    Some(assemble_sign(sign_of(&det3(&row1, &row2, &row3)?), &[sign_of(&d)]))
}
