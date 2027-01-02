// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Fast inline STEP decimal and `(x,y,z)` triple readers for `point_lists`.

use ifc_lite_core::parser::{read_step_number, StepNumber};

/// Exact powers of ten for `<= 15`-digit inline STEP decimal valuation.
const POW10: [f64; 16] = [
    1e0, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7,
    1e8, 1e9, 1e10, 1e11, 1e12, 1e13, 1e14, 1e15,
];

/// The value of the STEP number at the start of `bytes`, and its length.
#[inline(never)] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn step_number(bytes: &[u8]) -> Option<(f64, usize)> {
    let (number, len) = read_step_number(bytes)?;
    match number {
        StepNumber::Integer(value) => Some((value as f64, len)),
        StepNumber::Real(value) => Some((value, len)),
        StepNumber::Unrepresentable(_) => None,
    }
}

/// Fast inline decimal reader for simple STEP numbers (`[+-]?[0-9]+(\.[0-9]*)?`)
/// up to 15 digits, terminated immediately by `delim` (`b','` or `b')'`).
/// Falls back to `None` on exponents, spaces, leading dots, or edge cases.
#[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
fn fast_step_f64(bytes: &[u8], mut i: usize, delim: u8) -> Option<(f64, usize)> {
    let b = *bytes.get(i)?;
    let neg = b == b'-';
    if neg || b == b'+' {
        i += 1;
    }
    let mut mantissa = 0u64;
    let mut digits = 0u32;
    while let Some(&d) = bytes.get(i) {
        let v = d.wrapping_sub(b'0');
        if v > 9 { break; }
        digits += 1;
        if digits > 15 { return None; }
        mantissa = mantissa * 10 + u64::from(v);
        i += 1;
    }
    if digits == 0 { return None; }
    let mut frac = 0usize;
    if bytes.get(i) == Some(&b'.') {
        i += 1;
        while let Some(&d) = bytes.get(i) {
            let v = d.wrapping_sub(b'0');
            if v > 9 { break; }
            digits += 1;
            if digits > 15 { return None; }
            mantissa = mantissa * 10 + u64::from(v);
            frac += 1;
            i += 1;
        }
    }
    if bytes.get(i) != Some(&delim) { return None; }
    let mag = if frac == 0 { mantissa as f64 } else { (mantissa as f64) / POW10[frac] };
    Some((if neg { -mag } else { mag }, i + 1))
}

/// Fast inline `(x,y,z)` triple reader starting at `bytes[0] == b'('`.
#[inline] #[cfg_attr(wasm_core_opt_size, optimize(size))]
pub(super) fn fast_triple(bytes: &[u8]) -> Option<([f64; 3], usize)> {
    if bytes.first() != Some(&b'(') { return None; }
    let (x, i) = fast_step_f64(bytes, 1, b',')?;
    let (y, i) = fast_step_f64(bytes, i, b',')?;
    let (z, i) = fast_step_f64(bytes, i, b')')?;
    Some(([x, y, z], i))
}
