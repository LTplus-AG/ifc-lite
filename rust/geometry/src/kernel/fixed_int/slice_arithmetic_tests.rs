// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Parity tests for the non-generic wasm32 `FixedInt` slice arithmetic helpers
//! against the const-generic `FixedInt<K>` / `bnum` oracle across all four
//! widths (`K ∈ {4, 8, 16, 32}`).

use super::{checked_add_slices, checked_mul_u32_slices, checked_sub_slices};
use super::super::FixedInt;
use num_traits::{CheckedAdd, CheckedMul, CheckedSub};

fn with_bits<const K: usize>(bits: usize, dense: bool) -> [u64; K] {
    let mut a = [0u64; K];
    if bits == 0 {
        return a;
    }
    if dense {
        for (i, v) in a.iter_mut().enumerate() {
            let remaining = bits.saturating_sub(i * 64);
            *v = if remaining >= 64 {
                u64::MAX
            } else if remaining == 0 {
                0
            } else {
                (1u64 << remaining) - 1
            };
        }
    } else {
        a[(bits - 1) / 64] = 1u64 << ((bits - 1) % 64);
    }
    a
}

macro_rules! slice_arithmetic_parity {
    ($name:ident, $K:literal) => {
        #[test]
        fn $name() {
            const W: usize = $K * 64;
            let check = |a: FixedInt<$K>, b: FixedInt<$K>| {
                let mut out_add = [0u64; $K];
                let got_add = checked_add_slices(&a.0, &b.0, &mut out_add).then_some(FixedInt::from_limbs(out_add));
                assert_eq!(got_add, CheckedAdd::checked_add(&a, &b), "add mismatch a={a:?} b={b:?}");

                let mut out_sub = [0u64; $K];
                let got_sub = checked_sub_slices(&a.0, &b.0, &mut out_sub).then_some(FixedInt::from_limbs(out_sub));
                assert_eq!(got_sub, CheckedSub::checked_sub(&a, &b), "sub mismatch a={a:?} b={b:?}");

                let mut out_mul = [0u64; $K];
                let got_mul = checked_mul_u32_slices(&a.0, &b.0, &mut out_mul).then_some(FixedInt::from_limbs(out_mul));
                assert_eq!(got_mul, CheckedMul::checked_mul(&a, &b), "mul mismatch a={a:?} b={b:?}");
            };

            let zero = FixedInt::from_limbs([0u64; $K]);
            let one = FixedInt::from_limbs(with_bits::<$K>(1, false));
            let min = FixedInt::from_limbs(with_bits::<$K>(W, false));
            let max = FixedInt::from_limbs(with_bits::<$K>(W - 1, true));
            let edge_vals = [zero, one, -one, min, max, -max];
            for &a in &edge_vals {
                for &b in &edge_vals {
                    check(a, b);
                }
            }

            // Exercise fast-accept, ambiguous 2K-limb narrowing (including exact MIN),
            // and fast-reject bands across all four sign combinations.
            for la in [1, 31, 32, 33, 63, 64, 65, W / 2, W - 2, W - 1] {
                for sum in [W - 1, W, W + 1, W + 2] {
                    let Some(lb) = sum.checked_sub(la) else { continue; };
                    if lb == 0 || lb >= W {
                        continue;
                    }
                    for dense in [false, true] {
                        let a = FixedInt::from_limbs(with_bits::<$K>(la, dense));
                        let b = FixedInt::from_limbs(with_bits::<$K>(lb, dense));
                        for aa in [a, -a] {
                            for bb in [b, -b] {
                                check(aa, bb);
                            }
                        }
                    }
                }
            }

            // Deterministic LCG sweep over sparse and dense multi-limb operands.
            let mut rng = 0x51a7_c0de_u64 ^ ($K as u64);
            let mut samples = Vec::with_capacity(48);
            for _ in 0..48 {
                rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                let bits = (rng as usize) % (W + 1);
                let mut limbs = with_bits::<$K>(bits, true);
                for limb in &mut limbs {
                    rng = rng.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
                    *limb &= if rng & 3 == 0 { 0 } else { rng };
                }
                samples.push(FixedInt::from_limbs(limbs));
            }
            for &a in &samples {
                for &b in samples.iter().take(16) {
                    check(a, b);
                }
            }
        }
    };
}

slice_arithmetic_parity!(slice_arithmetic_matches_fixed_i256, 4);
slice_arithmetic_parity!(slice_arithmetic_matches_fixed_i512, 8);
slice_arithmetic_parity!(slice_arithmetic_matches_fixed_i1024, 16);
slice_arithmetic_parity!(slice_arithmetic_matches_fixed_i2048, 32);
