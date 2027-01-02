// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! The orientation, crossing and plane tests give the answer of the whole cascade and charge
//! the same units, whatever they may skip on the way there.
use super::*;
use crate::kernel::arrangement::{orient2d_end, segments_cross, EndLam};
use crate::kernel::{interval, predicates, DropAxis, Lpi, Tpi};

struct Dice(u64);
impl Dice {
    fn roll(&mut self, n: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 20) % n
    }
}

/// Where the points lie, and how far apart. Few numbers, so that points often coincide,
/// share a line or share a plane. In the last three places products of them round, underflow
/// to zero, or leave the range of an f64.
const PLACES: [(f64, f64); 7] = [
    (0.0, 0.375),
    (1_000_000.125, 0.375),
    (-4_096.0, 0.375),
    (3.0, 1.0 / 68_719_476_736.0), // 2^-36
    (0.3, 0.1),
    (0.0, f64::MIN_POSITIVE),
    (0.0, 1_267_650_600_228_229_401_496_703_205_376.0), // 2^100
];
type Place = (f64, f64);

fn point(d: &mut Dice, (at, step): Place) -> [f64; 3] {
    std::array::from_fn(|_| at + d.roll(5) as f64 * step)
}

fn triangle(d: &mut Dice, place: Place) -> Tri {
    std::array::from_fn(|_| point(d, place))
}

/// Of every kind, and often on `t` by the way it is made. It may be undefined, as where a line
/// is parallel to its plane.
fn any_point(d: &mut Dice, place: Place, t: &Tri) -> ImplicitPoint {
    let plane = |d: &mut Dice| if d.roll(3) == 0 { *t } else { triangle(d, place) };
    match d.roll(4) {
        0 => ImplicitPoint::Explicit(t[d.roll(3) as usize]),
        1 => ImplicitPoint::Explicit(point(d, place)),
        2 => {
            let [r, s, u] = plane(d);
            ImplicitPoint::Lpi(Lpi { p: point(d, place), q: point(d, place), r, s, t: u })
        }
        _ => ImplicitPoint::Tpi(Tpi { planes: [plane(d), plane(d), plane(d)] }),
    }
}

/// The answer and the units it charged.
fn charged<R>(f: impl FnOnce() -> R) -> (R, u64) {
    budget::begin_element();
    budget::begin();
    let answer = f();
    (answer, budget::count())
}

fn orient2d_by_cascade(a: EndLam, b: EndLam, c: EndLam, axis: DropAxis) -> Sign {
    interval::orient2d_from_lam_iv(a.0, b.0, c.0, axis)
        .unwrap_or_else(|| predicates::orient2d_any(a.1, b.1, c.1, axis))
}

fn cross_by_cascade(a1: EndLam, b1: EndLam, a2: EndLam, b2: EndLam, axis: DropAxis) -> bool {
    let s1 = orient2d_by_cascade(a1, b1, a2, axis);
    if s1 == Sign::Zero { return false; }
    let s2 = orient2d_by_cascade(a1, b1, b2, axis);
    if s2 == Sign::Zero || s1 == s2 { return false; }
    let s3 = orient2d_by_cascade(a2, b2, a1, axis);
    if s3 == Sign::Zero { return false; }
    let s4 = orient2d_by_cascade(a2, b2, b1, axis);
    s4 != Sign::Zero && s3 != s4
}

fn on_plane_by_cascade(p: &ImplicitPoint, t: &Tri) -> bool {
    let [a, b, c] = t.map(ImplicitPoint::Explicit);
    orient3d(p, &a, &b, &c) == Sign::Zero
}

#[test]
fn orientation_and_crossing_are_those_of_the_cascade() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    let (mut d, mut zero, mut given, mut paid, mut crossed) = (Dice(0x9E37_79B9_7F4A_7C15), 0, 0, 0, 0);
    for round in 0..14_000 {
        let place = PLACES[round % PLACES.len()];
        let t = triangle(&mut d, place);
        let mut p: [ImplicitPoint; 4] = std::array::from_fn(|_| any_point(&mut d, place, &t));
        if d.roll(4) == 0 { p[1] = p[0].clone(); }
        if d.roll(4) == 0 { p[3] = p[1].clone(); }
        let lam: [interval::IvLam; 4] = std::array::from_fn(|k| interval::ilambda_cached(&p[k]));
        let end = |k: usize| (&lam[k], &p[k]);
        for axis in [DropAxis::X, DropAxis::Y, DropAxis::Z] {
            let found = charged(|| orient2d_end(end(0), end(1), end(2), axis));
            let cascade = charged(|| orient2d_by_cascade(end(0), end(1), end(2), axis));
            assert_eq!(found, cascade, "round {round} {axis:?} {p:?}");
            if found.0 == Sign::Zero {
                zero += 1;
                given += u32::from(p[..3].iter().all(|p| matches!(p, ImplicitPoint::Explicit(_))));
            }
            paid += found.1;
            let found = charged(|| segments_cross(end(0), end(1), end(2), end(3), axis));
            let cascade = charged(|| cross_by_cascade(end(0), end(1), end(2), end(3), axis));
            assert_eq!(found, cascade, "round {round} {axis:?} {p:?}");
            crossed += u32::from(found.0);
        }
    }
    assert!(zero > 1_000 && given > 100 && paid > 1_000 && crossed > 100, "{zero} {given} {paid} {crossed}");
}

#[test]
fn a_point_is_on_a_plane_where_the_cascade_says_so() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let _element = budget::enter_element();
    let (mut d, mut on, mut off, mut paid) = (Dice(0xD1B5_4A32_D192_ED03), 0, 0, 0);
    for round in 0..42_000 {
        let place = PLACES[round % PLACES.len()];
        let t = triangle(&mut d, place);
        let p = any_point(&mut d, place, &t);
        let found = charged(|| on_plane(&p, &t));
        assert_eq!(found, charged(|| on_plane_by_cascade(&p, &t)), "round {round} {p:?} {t:?}");
        if found.0 { on += 1; } else { off += 1; }
        paid += found.1;
    }
    assert!(on > 1_000 && off > 1_000 && paid > 1_000, "{on} {off} {paid}");
}
