// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The `f64` path of [`RelAnchor::place`] must agree with the exact one (#14582).

use super::*;

const LIMIT: f64 = 5e-4;

fn placement(turn: f64, tilt: f64, scale: f64, t: [f64; 3]) -> [f64; 16] {
    let ((s, c), (ts, tc)) = (turn.sin_cos(), tilt.sin_cos());
    [
        c * scale, -s * tc * scale, s * ts * scale, t[0],
        s * scale, c * tc * scale, -c * ts * scale, t[1],
        0.0, ts * scale, tc * scale, t[2],
        0.0, 0.0, 0.0, 1.0,
    ]
}

fn anchor(m_ref: [f64; 16], rtc: [f64; 3]) -> RelAnchor {
    RelAnchor::new(m_ref, rtc, [3.0, 2.0, 4.0], [1.0, 2.0, 0.5], [0.0, 1e-7, 0.0])
}

/// What `place` answers when the `f64` path is left out.
fn placed_exactly(anchor: &RelAnchor, m_k: &[f64; 16]) -> Option<[f32; 16]> {
    let (rel, l_err, t_err) = anchor.exact_rel(m_k, anchor.inverse()?)?;
    let narrowed = mat4_to_row_major_f32(&rel);
    let fits = anchor.moved(&rel, &l_err, t_err, &narrowed, true) <= LIMIT;
    (places_unmirrored(&narrowed) && fits).then_some(narrowed)
}

#[test]
fn turned_copies_are_decided_in_f64_as_the_exact_path_decides_them_14582() {
    for (tilt, scale, rtc) in [
        (0.0, 1.0, [0.0; 3]),
        (0.4, 1.0, [0.0; 3]),
        (0.0, 0.001, [0.0; 3]),
        (0.0, 1.0, [2.6e6, 1.2e6, 400.0]),
    ] {
        let at = |x: f64, y: f64| [rtc[0] + x, rtc[1] + y, rtc[2] + 3.3];
        let anchor = anchor(placement(0.3, tilt, scale, at(1.7, -2.9)), rtc);
        let mut in_f64 = 0;
        for i in 0..500 {
            let step = f64::from(i);
            let m_k = placement(0.5 + step * 0.37, tilt, scale, at(step * 0.173, 40.0 - step * 0.31));
            let exact = placed_exactly(&anchor, &m_k).map(|m| m.map(f32::to_bits));
            assert_eq!(anchor.place(&m_k, LIMIT).map(|m| m.map(f32::to_bits)), exact, "copy {i}");
            if let InF64::Placed(fast) = anchor.place_in_f64(&m_k, anchor.inverse().unwrap(), LIMIT) {
                assert_eq!(Some(fast.map(f32::to_bits)), exact, "copy {i} in f64");
                in_f64 += 1;
            }
        }
        assert_eq!(in_f64, 500, "tilt {tilt}, scale {scale}");
    }
}

/// 20 km from its template many a turned copy is over the limit. That has to be
/// settled in `f64`, since such a copy is tried against every template of its side.
#[test]
fn turned_copies_far_from_the_template_are_refused_in_f64_14582() {
    let anchor = anchor(placement(0.3, 0.4, 1.0, [1.7, -2.9, 3.3]), [0.0; 3]);
    let inverse = anchor.inverse().unwrap();
    let (mut placed, mut refused) = (0, 0);
    for i in 0..500 {
        let step = f64::from(i);
        let m_k = placement(0.5 + step * 0.37, 0.4, 1.0, [20_000.0 + step * 1.173, 40.0 - step * 0.31, 3.3]);
        let exact = placed_exactly(&anchor, &m_k);
        match anchor.place_in_f64(&m_k, inverse, LIMIT) {
            InF64::Placed(fast) => {
                assert_eq!(Some(fast.map(f32::to_bits)), exact.map(|m| m.map(f32::to_bits)), "copy {i}");
                placed += 1;
            }
            InF64::Refused => {
                assert_eq!(exact, None, "copy {i}");
                refused += 1;
            }
            InF64::Open => {}
        }
    }
    assert!(placed > 100 && refused > 100, "{placed} placed, {refused} refused");
    assert!(placed + refused >= 495, "{placed} placed, {refused} refused");
}

/// `1 + 2^-24` lies midway between two `f32`s, so its error bound leaves both open
/// and the exact value has to settle it.
#[test]
fn an_entry_midway_between_two_f32s_is_solved_exactly_14582() {
    let anchor = anchor(placement(0.0, 0.0, 1.0, [0.0; 3]), [0.0; 3]);
    let midway = 1.0 + 0.5 * f64::from(f32::EPSILON);
    let mut m_k = placement(0.0, 0.0, 1.0, [5.0, 6.0, 7.0]);
    (m_k[0], m_k[1]) = (midway, 0.25);
    let placed = anchor.place(&m_k, LIMIT).unwrap();
    assert_eq!((placed[0], placed[1], placed[3]), (1.0, 0.25, 5.0));
    // One step above the middle rounds up.
    m_k[0] = midway + f64::EPSILON;
    assert_eq!(anchor.place(&m_k, LIMIT).unwrap()[0], 1.0 + f32::EPSILON);
}

/// An entry of the template's inverse that underflows to zero is not zero: the
/// exact path keeps its sign, `-0.0`, in the linear part and the translation.
#[test]
fn an_inverse_entry_that_underflows_is_left_to_the_exact_path_14582() {
    let scaled = |x: f64, y: f64| {
        let mut m = placement(0.0, 0.0, 1.0, [0.0; 3]);
        (m[0], m[1], m[5]) = (x, 0.0, y);
        m
    };
    let mut sheared = scaled(1.0, 2f64.powi(200));
    sheared[1] = 2f64.powi(-1000);
    let mut moved = scaled(2f64.powi(300), 1.0);
    moved[3] = 2f64.powi(-800);
    for (m_ref, m_k, slot) in [
        (sheared, scaled(1.0, 2f64.powi(200)), 1),
        (moved, scaled(2f64.powi(299), 1.0), 3),
    ] {
        let anchor = anchor(m_ref, [0.0; 3]);
        assert_eq!(anchor.place_in_f64(&m_k, anchor.inverse().unwrap(), LIMIT), InF64::Open, "slot {slot}");
        let placed = anchor.place(&m_k, LIMIT).unwrap().map(f32::to_bits);
        assert_eq!(placed, placed_exactly(&anchor, &m_k).unwrap().map(f32::to_bits), "slot {slot}");
        assert_eq!(placed[slot], (-0.0f32).to_bits(), "slot {slot}");
    }
}

#[test]
fn singular_projective_and_mirrored_placements_are_refused_14582() {
    let plain = placement(0.2, 0.0, 1.0, [1.0, 2.0, 3.0]);
    let copy = placement(0.9, 0.0, 1.0, [4.0, 5.0, 6.0]);
    let mut flat = plain;
    flat[8..11].fill(0.0);
    let mut projective = plain;
    projective[12] = 0.5;
    let mut mirrored = copy;
    for row in 0..3 {
        mirrored[row * 4] = -mirrored[row * 4];
    }
    assert!(anchor(plain, [0.0; 3]).place(&copy, LIMIT).is_some());
    for (m_ref, m_k) in [(flat, copy), (flat, flat), (projective, copy), (plain, projective), (plain, mirrored)] {
        assert_eq!(anchor(m_ref, [0.0; 3]).place(&m_k, LIMIT), None);
    }
    assert_eq!(anchor(plain, [f64::NAN, 0.0, 0.0]).place(&plain, LIMIT), None);
}

/// The error of a two-term sum comes from `two_sum`, not from a rational. Both
/// must agree, also where the sum rounds up to a power of two.
#[test]
fn an_inexact_sum_has_the_rational_rounding_step_14582() {
    let below_one = 1.0 - f64::EPSILON;
    for (a, b) in [
        (0.1, 0.2),
        (3.3, -1.7),
        (below_one, 0.4 * f64::EPSILON),
        (below_one, 0.8 * f64::EPSILON),
        (-below_one, -0.8 * f64::EPSILON),
        (1.0, 0.2 * f64::EPSILON),
        (1.0, -0.1 * f64::EPSILON),
        (2.6e6, 1e-9),
        (0.25, 0.5),
    ] {
        let exact = BigRational::from_float(a).unwrap() + BigRational::from_float(b).unwrap();
        assert_eq!(exact_sum2(a, b), rational_to_f64_with_err(&exact), "{a} + {b}");
    }
}
