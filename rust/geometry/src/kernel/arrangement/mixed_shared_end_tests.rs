// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.
//! When a chain is cut again, segments that end in the same corner are neither tested
//! nor charged. A first cut charges them.
use super::*;

fn e(p: [f64; 3]) -> ImplicitPoint { ImplicitPoint::Explicit(p) }
fn carrier() -> Tri { [[0., 0., 0.], [40., 0., 0.], [0., 40., 0.]] }
/// A segment on the carrier with the upright plane through it as support.
fn clip(a: [f64; 3], b: [f64; 3]) -> SupportedClip {
    SupportedClip { a: e(a), b: e(b), support: [a, b, [a[0], a[1], 1.]] }
}
fn first(clips: &[SupportedClip]) -> (Built, Vec<ImplicitPoint>, u64) {
    let _element = budget::enter_element();
    budget::begin();
    run(clips)
}
fn again(clips: &[SupportedClip]) -> (Built, Vec<ImplicitPoint>, u64) {
    let _element = budget::enter_element();
    budget::recut_chain(|| Some(run(clips))).expect("a fresh allowance")
}
fn run(clips: &[SupportedClip]) -> (Built, Vec<ImplicitPoint>, u64) {
    let clips = clips.iter().map(|c| clip(at(&c.a), at(&c.b))).collect();
    let mut generated = Vec::new();
    let out = build(&[carrier()], &[vec![]], &[clips], &mut generated, true);
    assert!(!budget::tripped());
    (out, generated, budget::count())
}
fn at(p: &ImplicitPoint) -> [f64; 3] {
    let ImplicitPoint::Explicit(p) = p else { panic!("every end here is given") };
    *p
}

#[test]
fn segments_from_one_corner_cost_no_unit_in_any_direction() {
    let c = [4., 4., 0.];
    // Both directions, and the same segment twice (the inner edge of two flush triangles).
    let clips = vec![clip(c, [20., 4., 0.]), clip([20., 12., 0.], c), clip(c, [12., 20., 0.]),
        clip([4., 20., 0.], c), clip(c, [20., 4., 0.]), clip([20., 4., 0.], c)];
    let (out, generated, units) = again(&clips);
    assert!(generated.is_empty());
    assert_eq!(out.constraints[0].len(), 6, "every segment stays whole");
    assert_eq!(units, 0);

    // The first cut pays for the same pairs, as it always has, and finds the same.
    let (out, generated, units) = first(&clips);
    assert!(generated.is_empty());
    assert_eq!(out.constraints[0].len(), 6);
    assert!(units >= 15, "fifteen pairs, each at least one unit: {units}");
}

#[test]
fn a_crossing_beside_a_shared_corner_is_still_found() {
    let c = [4., 4., 0.];
    let fan = [[20., 4., 0.], [20., 12., 0.], [12., 20., 0.]];
    let mut clips: Vec<_> = fan.iter().map(|&p| clip(c, p)).collect();
    // Crosses all three, ends in none of their corners.
    clips.push(clip([20., 2., 0.], [2., 20., 0.]));
    let (out, generated, units) = again(&clips);
    assert_eq!(generated.len(), 3);
    assert_eq!(out.constraints[0].len(), 3 * 2 + 4, "three segments in two parts, the fourth in four");
    // Three pairs, four segments checked once each; the three pairs of the fan are free.
    assert!(units >= 7, "the real pairs stay charged: {units}");
    for p in &generated { assert!(on_plane(p, &carrier())); }
}

#[test]
fn a_corner_one_storage_step_away_is_another_corner() {
    let (c, next) = ([4., 4., 0.], [4f64.next_up(), 4., 0.]);
    let (_, generated, units) = again(&[clip(c, [20., 4., 0.]), clip(next, [4., 20., 0.])]);
    assert!(generated.is_empty());
    assert!(units > 0, "only equal numbers prove a shared corner");
}

#[test]
fn a_shared_corner_answers_no_in_the_full_test_too() {
    let c = [4., 4., 0.];
    let ends = [c, [20., 4., 0.], [20., 12., 0.], [12., 20., 0.], [4., 20., 0.], [1., 1., 0.]];
    let (axis, _) = projection_axis(&carrier()).unwrap();
    let points = ends.map(e);
    let lams = points.each_ref().map(interval::ilambda_cached);
    let end = |i: usize| (&lams[i], &points[i]);
    let mut pairs = 0;
    for i in 0..ends.len() { for j in 0..ends.len() { for k in 0..ends.len() {
        if i == j || i == k { continue; }
        // Shared end `i`, in all four arrangements.
        for (a, b, c, d) in [(i, j, i, k), (j, i, i, k), (i, j, k, i), (j, i, k, i)] {
            let s = |a: usize, b: usize| Constraint { a: points[a].clone(), b: points[b].clone() };
            assert!(share_an_end(&s(a, b), &s(c, d)));
            assert!(!segments_cross(end(a), end(b), end(c), end(d), axis));
            pairs += 1;
        }
    } } }
    assert_eq!(pairs, 6 * 5 * 5 * 4);
}
