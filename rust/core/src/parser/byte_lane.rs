// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Sixteen source bytes compared at once.
//!
//! The five operations the scanner needs, on the vector unit every build of a
//! target has: SSE2 on x86-64, NEON on arm64, simd128 in our WASM builds. No
//! CPU detection. [`plain`] is the same thing in ordinary Rust; it serves every
//! other target and is what the tests hold the vector versions against.

/// Bytes per [`Lane`].
pub(super) const LANE: usize = 16;

/// Sixteen bytes, or sixteen yes/no answers (`0xFF` / `0`).
#[derive(Clone, Copy)]
pub(super) struct Lane(arch::Repr);

impl Lane {
    #[inline(always)]
    pub(super) fn load(bytes: &[u8; LANE]) -> Self {
        Self(arch::load(bytes))
    }

    /// Which bytes equal `b`.
    #[inline(always)]
    pub(super) fn is(self, b: u8) -> Self {
        Self(arch::is(self.0, b))
    }

    /// Which bytes are not printable ASCII: below `0x21`, or `0x80` and up.
    #[inline(always)]
    pub(super) fn is_blank_or_non_ascii(self) -> Self {
        Self(arch::signed_below(self.0, 0x21))
    }

    /// Every byte with the bits of `b` set too.
    #[inline(always)]
    pub(super) fn with_bits(self, b: u8) -> Self {
        Self(arch::or(self.0, arch::splat(b)))
    }

    /// Either answer.
    #[inline(always)]
    pub(super) fn or(self, other: Self) -> Self {
        Self(arch::or(self.0, other.0))
    }

    /// One bit per answer, the first byte in bit 0.
    #[inline(always)]
    pub(super) fn bits(self) -> u32 {
        arch::bits(self.0)
    }
}

#[cfg(all(target_arch = "x86_64", target_feature = "sse2"))]
mod arch {
    use core::arch::x86_64::*;
    pub(super) type Repr = __m128i;

    // SAFETY (this module): SSE2 is enabled for the whole build (the `cfg`
    // above), and `loadu` reads exactly the 16 borrowed bytes, unaligned.
    #[inline(always)]
    pub(super) fn load(bytes: &[u8; 16]) -> Repr {
        unsafe { _mm_loadu_si128(bytes.as_ptr().cast()) }
    }
    #[inline(always)]
    pub(super) fn splat(b: u8) -> Repr {
        unsafe { _mm_set1_epi8(b as i8) }
    }
    #[inline(always)]
    pub(super) fn is(a: Repr, b: u8) -> Repr {
        unsafe { _mm_cmpeq_epi8(a, splat(b)) }
    }
    #[inline(always)]
    pub(super) fn signed_below(a: Repr, b: u8) -> Repr {
        unsafe { _mm_cmplt_epi8(a, splat(b)) }
    }
    #[inline(always)]
    pub(super) fn or(a: Repr, b: Repr) -> Repr {
        unsafe { _mm_or_si128(a, b) }
    }
    #[inline(always)]
    pub(super) fn bits(a: Repr) -> u32 {
        unsafe { _mm_movemask_epi8(a) as u32 }
    }
}

#[cfg(all(target_arch = "aarch64", target_feature = "neon", target_endian = "little"))]
mod arch {
    use core::arch::aarch64::*;
    pub(super) type Repr = uint8x16_t;

    // SAFETY (this module): NEON is enabled for the whole build (the `cfg`
    // above), and `vld1q_u8` reads exactly the 16 borrowed bytes, unaligned.
    #[inline(always)]
    pub(super) fn load(bytes: &[u8; 16]) -> Repr {
        unsafe { vld1q_u8(bytes.as_ptr()) }
    }
    #[inline(always)]
    pub(super) fn splat(b: u8) -> Repr {
        unsafe { vdupq_n_u8(b) }
    }
    #[inline(always)]
    pub(super) fn is(a: Repr, b: u8) -> Repr {
        unsafe { vceqq_u8(a, splat(b)) }
    }
    #[inline(always)]
    pub(super) fn signed_below(a: Repr, b: u8) -> Repr {
        unsafe { vcltq_s8(vreinterpretq_s8_u8(a), vdupq_n_s8(b as i8)) }
    }
    #[inline(always)]
    pub(super) fn or(a: Repr, b: Repr) -> Repr {
        unsafe { vorrq_u8(a, b) }
    }
    /// NEON has no "one bit per byte": keep each byte's own bit, then add up
    /// each half.
    #[inline(always)]
    pub(super) fn bits(a: Repr) -> u32 {
        const OWN: [u8; 16] = [1, 2, 4, 8, 16, 32, 64, 128, 1, 2, 4, 8, 16, 32, 64, 128];
        unsafe {
            let own = vandq_u8(a, load(&OWN));
            u32::from(vaddv_u8(vget_low_u8(own))) | u32::from(vaddv_u8(vget_high_u8(own))) << 8
        }
    }
}

#[cfg(all(target_arch = "wasm32", target_feature = "simd128"))]
mod arch {
    use core::arch::wasm32::*;
    pub(super) type Repr = v128;

    #[inline(always)]
    pub(super) fn load(bytes: &[u8; 16]) -> Repr {
        // SAFETY: reads exactly the 16 borrowed bytes; v128_load is unaligned.
        unsafe { v128_load(bytes.as_ptr().cast()) }
    }
    #[inline(always)]
    pub(super) fn splat(b: u8) -> Repr {
        u8x16_splat(b)
    }
    #[inline(always)]
    pub(super) fn is(a: Repr, b: u8) -> Repr {
        u8x16_eq(a, splat(b))
    }
    #[inline(always)]
    pub(super) fn signed_below(a: Repr, b: u8) -> Repr {
        i8x16_lt(a, splat(b))
    }
    #[inline(always)]
    pub(super) fn or(a: Repr, b: Repr) -> Repr {
        v128_or(a, b)
    }
    #[inline(always)]
    pub(super) fn bits(a: Repr) -> u32 {
        u32::from(i8x16_bitmask(a))
    }
}

#[cfg(not(any(
    all(target_arch = "x86_64", target_feature = "sse2"),
    all(target_arch = "aarch64", target_feature = "neon", target_endian = "little"),
    all(target_arch = "wasm32", target_feature = "simd128"),
)))]
use plain as arch;

#[cfg(any(
    test,
    not(any(
        all(target_arch = "x86_64", target_feature = "sse2"),
        all(target_arch = "aarch64", target_feature = "neon", target_endian = "little"),
        all(target_arch = "wasm32", target_feature = "simd128"),
    ))
))]
mod plain {
    pub(super) type Repr = [u8; 16];

    fn yes(answer: bool) -> u8 {
        if answer { 0xFF } else { 0 }
    }
    pub(super) fn load(bytes: &[u8; 16]) -> Repr {
        *bytes
    }
    pub(super) fn splat(b: u8) -> Repr {
        [b; 16]
    }
    pub(super) fn is(a: Repr, b: u8) -> Repr {
        a.map(|x| yes(x == b))
    }
    pub(super) fn signed_below(a: Repr, b: u8) -> Repr {
        a.map(|x| yes((x as i8) < b as i8))
    }
    pub(super) fn or(a: Repr, b: Repr) -> Repr {
        std::array::from_fn(|i| a[i] | b[i])
    }
    pub(super) fn bits(a: Repr) -> u32 {
        a.iter().enumerate().fold(0, |bits, (i, &x)| bits | u32::from(x >> 7) << i)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Every byte value in every place: the vector unit answers as plain Rust.
    #[test]
    fn the_vector_unit_answers_like_plain_rust() {
        for value in 0..=255u8 {
            for place in 0..LANE {
                let mut bytes: [u8; LANE] = std::array::from_fn(|i| (i as u8).wrapping_mul(37) ^ value);
                bytes[place] = value;
                let lane = Lane::load(&bytes);
                let slow = plain::load(&bytes);
                for b in [b'\'', b';', b'=', b'(', b'/', 0, 0xFF, value] {
                    assert_eq!(lane.is(b).bits(), plain::bits(plain::is(slow, b)));
                    let with = plain::is(plain::or(slow, plain::splat(8)), b);
                    assert_eq!(lane.with_bits(8).is(b).bits(), plain::bits(with));
                }
                assert_eq!(lane.is_blank_or_non_ascii().bits(), plain::bits(plain::signed_below(slow, 0x21)));
                let either = plain::or(plain::is(slow, value), plain::is(slow, b'('));
                assert_eq!(lane.is(value).or(lane.is(b'(')).bits(), plain::bits(either));
            }
        }
    }
}
