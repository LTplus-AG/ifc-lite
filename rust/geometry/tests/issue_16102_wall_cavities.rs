// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16102: an opening that ends inside a wall stays as drawn if it leaves more
//! than 1 mm on a face. It was cut through both faces when another opening
//! overlapped it or the top of the wall sloped.

#[path = "support/wall_cavities.rs"]
mod wall_cavities;

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, TessellationQuality};
use ifc_lite_testkit::mesh::{open_edges, Key};
use rustc_hash::FxHashMap;
use wall_cavities::{Case, HOST, ROUNDING, TURNS};

/// An element as it was cut, in the world.
struct Cut {
    triangles: Vec<[[f64; 3]; 3]>,
    /// Edges that don't have exactly two faces.
    open: usize,
}

/// The browser stores positions `local`ly, around an origin of the element.
fn cut(case: &Case, turn: f64, away: [f64; 2], local: bool) -> Cut {
    cut_at(TessellationQuality::default(), case, turn, away, local)
}

fn cut_at(level: TessellationQuality, case: &Case, turn: f64, away: [f64; 2], local: bool) -> Cut {
    let ifc = case.ifc(turn, away);
    let mut decoder = EntityDecoder::with_index(&ifc, build_entity_index(&ifc));
    let mut router = GeometryRouter::with_scale_and_local_frame(1.0, local);
    router.set_tessellation_quality(level);
    let host = decoder.decode_by_id(HOST).expect("decode the host");
    let voids = FxHashMap::from_iter([(HOST, case.openings())]);
    let mesh = router.process_element_with_voids(&host, &mut decoder, &voids).expect("cut the host");
    let failures = router.take_csg_failures();
    assert!(failures.is_empty(), "turned {turn} degrees, local {local}: failed cuts: {failures:?}");
    let corner = |i: u32| [0, 1, 2].map(|k| f64::from(mesh.positions[3 * i as usize + k]) + mesh.origin[k]);
    let triangles = mesh.indices.chunks_exact(3).map(|t| [t[0], t[1], t[2]].map(corner)).collect();
    Cut { triangles, open: open_edges(&mesh.positions, &mesh.indices, Key::Bits) }
}

/// What is wrong with the element at this place.
fn fault_at(case: &Case, turn: f64, away: [f64; 2], local: bool) -> Option<String> {
    let Cut { triangles, open } = cut(case, turn, away, local);
    let fault = case.fault(turn, away, &triangles);
    (fault.is_some() || open != 0).then(|| {
        let fault = fault.unwrap_or_default();
        format!("placed {away:?} m away, turned {turn} degrees, local {local}: {open} open edges, {fault}")
    })
}

#[track_caller]
fn check_at(case: &Case, away: [f64; 2]) {
    let places = case.turns.iter().flat_map(|turn| [(*turn, false), (*turn, true)]);
    let wrong: Vec<_> = places.filter_map(|(turn, local)| fault_at(case, turn, away, local)).collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[track_caller]
fn check(case: &Case) {
    check_at(case, [0.0; 2]);
}

wall_cavities::test_each_cavity!(super::check);

/// Keeping a cavity can send the whole wall another way, and that way has a
/// volume floor at three of the five levels. No hole may be lost to it.
#[test]
fn small_holes_beside_a_kept_cavity_are_cut_at_every_level() {
    use TessellationQuality::{High, Highest, Low, Lowest, Medium};
    let case = wall_cavities::small_holes_in_a_wall_whose_cavities_change_its_route();
    for level in [Lowest, Low, Medium, High, Highest] {
        for turn in TURNS {
            check_level(level, &case, turn);
        }
    }
}

#[track_caller]
fn check_level(level: TessellationQuality, case: &Case, turn: f64) {
    for local in [false, true] {
        let Cut { triangles, open } = cut_at(level, case, turn, [0.0; 2], local);
        let fault = case.fault(turn, [0.0; 2], &triangles);
        assert_eq!((fault, open), (None, 0), "{level:?}, turned {turn} degrees, local {local}");
    }
}

/// The same for openings that depend on how `main` merges the others.
#[test]
fn what_merging_opens_is_cut_at_every_level() {
    use TessellationQuality::{High, Highest, Low, Lowest, Medium};
    for level in [Lowest, Low, Medium, High, Highest] {
        let vents = wall_cavities::a_vent_beside_a_seam_that_a_cavity_keeps();
        for case in vents.iter().chain(&wall_cavities::a_window_in_parts_whose_merging_a_cavity_could_change()) {
            check_level(level, case, 0.0);
        }
    }
}

/// How far the wall stands along its own length, along X or along Y, says
/// nothing about its depth. Both distances are checked before either is reported.
#[test]
fn a_wall_750_m_away_keeps_the_same_cover() {
    let mut case = wall_cavities::window_a_little_more_than_a_millimetre_short();
    // The two skins are 2.4 l. Out there a stored face lies up to 31 um off.
    case.within = 3.0 * ROUNDING;
    let places = [([0.0; 2], 0.0), ([0.0; 2], 90.0), ([750.0, 0.0], 0.0), ([0.0, 750.0], 90.0)];
    let wrong: Vec<_> = places
        .into_iter()
        .flat_map(|(away, turn)| [false, true].map(|local| fault_at(&case, turn, away, local)))
        .flatten()
        .collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

/// A gap of 1 mm opens, also where rounding makes it read as a little more, and
/// the program and the browser agree. Both store positions in steps, which grow
/// with the distance from the origin.
#[test]
fn exactly_a_millimetre_opens_everywhere() {
    for (short, goes_through) in [(0.000999, true), (0.001, true), (0.001001, true), (0.0012, false)] {
        let mut case = wall_cavities::window(short, goes_through);
        // The two skins are 2.3 l.
        case.within = 3.0 * ROUNDING;
        for away in [[0.0; 2], [150.0; 2]] {
            for turn in TURNS {
                for local in [false, true] {
                    let fault = case.fault(turn, away, &cut(&case, turn, away, local).triangles);
                    assert_eq!(fault, None, "{short} m short, {away:?} m away, turned {turn}, local {local}");
                }
            }
        }
    }
}
