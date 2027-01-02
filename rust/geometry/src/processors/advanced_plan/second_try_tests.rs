// SPDX-License-Identifier: MPL-2.0
//! Which solids the second try changes (#14983). One that is left alone has to be the
//! first one bit for bit, and each has a twin that is repaired.
use super::super::{lower_brep, AdvancedBrepPlan};
use super::*;
use crate::processors::advanced_face::sloping_cuts::{fits, is_small};
use ifc_lite_core::slot;

#[path = "../../../tests/fixtures/cut_bars.rs"]
mod cut_bars;
use cut_bars::{Bar, Foot};

const LEVELS: [TessellationQuality; 5] = [
    TessellationQuality::Lowest,
    TessellationQuality::Low,
    TessellationQuality::Medium,
    TessellationQuality::High,
    TessellationQuality::Highest,
];

type Rtc = Option<(f64, f64, f64)>;

/// The bar without a second try, and as it is lowered.
fn plans(bar: &Bar, quality: TessellationQuality, rtc: Rtc) -> [AdvancedBrepPlan; 2] {
    let source = bar.source();
    let mut decoder = EntityDecoder::new(&source);
    decoder.seed_unit_scales(1.0 / bar.unit, 1.0);
    let (brep, shell) = (decoder.decode_by_id(22).unwrap(), decoder.decode_by_id(21).unwrap());
    let faces = shell.get_list(slot::IfcConnectedFaceSet::CFS_FACES.index()).unwrap();
    let kept = lower_brep(&brep, &mut decoder, quality, rtc).unwrap();
    let first = AdvancedBrepPlan { faces: faces_with_openings(faces, true, &mut decoder, quality, rtc), ..kept.clone() };
    [first, kept]
}

fn meshes(bar: &Bar, quality: TessellationQuality, rtc: Rtc) -> [Mesh; 2] {
    plans(bar, quality, rtc).map(|plan| plan.evaluate().unwrap())
}

fn same(a: &Mesh, b: &Mesh) -> bool {
    let bits = |mesh: &Mesh| mesh.positions.iter().map(|c| c.to_bits()).collect::<Vec<_>>();
    bits(a) == bits(b) && a.indices == b.indices
}

fn stays(bar: &Bar, quality: TessellationQuality, rtc: Rtc) -> bool {
    let [first, kept] = meshes(bar, quality, rtc);
    assert!(!first.indices.is_empty(), "{bar:?} at {quality:?}: nothing is drawn");
    same(&first, &kept)
}

fn is_repaired(bar: &Bar, quality: TessellationQuality, rtc: Rtc) -> bool {
    let [first, kept] = meshes(bar, quality, rtc);
    !is_sealed(&mut first.clone()) && is_sealed(&mut kept.clone())
}

#[test]
fn a_cut_bar_is_repaired_at_every_level_14983() {
    for quality in LEVELS {
        assert!(is_repaired(&Bar::default(), quality, None), "{quality:?}");
    }
}

/// Only an opening that is cut in both tries may leave its face empty. This other face
/// bounds nothing, and nobody knows what it was to be.
#[test]
fn a_bar_with_an_empty_face_that_is_no_opening_stays_14983() {
    let (opening, blank) = (Bar { plate: true, ..Bar::default() }, Bar { blank: true, ..Bar::default() });
    for quality in LEVELS {
        let empty = |bar: &Bar| {
            let [first, _] = plans(bar, quality, None);
            first.faces.iter().filter_map(|entry| entry.plan.as_ref()).filter(|plan| plan.points() == 0).map(FacePlan::is_opening).collect::<Vec<_>>()
        };
        assert_eq!((empty(&opening), empty(&blank)), (vec![true], vec![false]), "{quality:?}");
        assert!(is_repaired(&opening, quality, None), "{quality:?}");
        assert!(stays(&blank, quality, None), "{quality:?}");
    }
}

/// One thing in the file that the repair is not made for, at every level.
#[test]
fn a_bar_of_another_kind_stays_14983() {
    let bar = Bar::default();
    let feet = [Foot::Sphere, Foot::Cone, Foot::Torus, Foot::Patch].map(|foot| Bar { foot, ..bar });
    let others = [
        Bar { slopes: [0.0, 0.0], ..bar },
        Bar { bore: true, ..bar },
        Bar { split: true, ..bar },
        Bar { ghost: true, ..bar },
        Bar { idle: 250, ..bar },
        Bar { discs: 1, ..bar },
    ];
    for other in feet.into_iter().chain(others) {
        for quality in LEVELS {
            assert!(stays(&other, quality, None), "{other:?} at {quality:?}");
        }
    }
}

/// A plane end that slopes has the spline itself. At the tip of a steep one the first
/// try has more steps than the second: it would be 0.48 mm off there, and is 0.35 mm off.
#[test]
fn a_bar_that_ends_in_sloping_planes_stays_14983() {
    let steep = Bar { slopes: [7.0; 2], radius: 0.035, length: 1.0, flat: true, ..Bar::default() };
    for quality in LEVELS {
        assert!(stays(&Bar { flat: true, ..Bar::default() }, quality, None), "{quality:?}");
        assert!(stays(&steep, quality, None), "{quality:?}, steep");
    }
}

/// The lower cut of a bar of 8 m rises by 6 um. That is level for its round faces, but
/// not for those of the leg. Both take the points of the edge.
#[test]
fn a_bar_with_a_nearly_level_cut_is_repaired_14983() {
    let bar = Bar { slopes: [0.000_06, 0.1], length: 8.0, ..Bar::default() };
    for quality in LEVELS {
        assert!(is_repaired(&bar, quality, None), "{quality:?}");
    }
}

/// A pocket 0.03 mm under the round face lies under a line of the first grid. The new
/// one has a flat there that reaches it. With 0.3 mm the flat comes to 0.2 mm from it, and
/// less than 0.25 mm is too near.
#[test]
fn a_bar_whose_new_face_would_come_near_a_pocket_stays_14983() {
    let under = |deep: f64| Bar { pocket: Some(deep), ..Bar::default() };
    for deep in [0.000_03, 0.000_3] {
        assert!(stays(&under(deep), TessellationQuality::Medium, None), "{deep} m");
    }
    assert!(is_repaired(&under(0.0005), TessellationQuality::Medium, None));
}

/// It may stand 10 m from zero, whatever the unit. What is taken off before counts.
#[test]
fn a_bar_far_from_zero_stays_14983() {
    for unit in [1.0, 1000.0, 1.0 / 0.3048] {
        let bar = |x: f64| Bar { at: [x, 1.0, 1.0], unit, ..Bar::default() };
        assert!(is_repaired(&bar(9.9), TessellationQuality::Medium, None), "{unit} units a metre, just within 10 m");
        assert!(stays(&bar(10.0), TessellationQuality::Medium, None), "{unit} units a metre, just outside");
        let less = Some((1.0e5 * unit, 0.0, 0.0));
        assert!(is_repaired(&bar(1.0e5 + 1.0), TessellationQuality::Medium, less), "{unit} units a metre, 100 km off");
    }
}

/// Four kilometres from zero the stored corners are 0.49 mm apart. The steps of the
/// second try are finer, but where its corners come to lie it is further off.
#[test]
fn a_round_face_is_measured_where_it_is_stored_14983() {
    let bar = Bar { at: [4_097.000_096, 4_097.000_114, 1.0], slopes: [0.1; 2], flat: true, ..Bar::default() };
    let source = bar.source();
    let mut decoder = EntityDecoder::new(&source);
    decoder.seed_unit_scales(1.0, 1.0);
    let shell = decoder.decode_by_id(21).unwrap();
    let faces = shell.get_list(slot::IfcConnectedFaceSet::CFS_FACES.index()).unwrap();
    let mut off = |again: bool| {
        let mut lower = || faces_with_openings(faces, true, &mut decoder, TessellationQuality::Medium, None);
        let faces = if again { sloping_cuts::with_edge_points(lower) } else { lower() };
        let off = faces.iter().take(2).map(|entry| {
            let plan = entry.plan.as_ref().unwrap();
            let (positions, indices) = plan.clone().evaluate().unwrap();
            plan.off_cylinder(&positions, &indices).unwrap()
        });
        off.fold(0.0, f64::max)
    };
    let (first, second) = (off(false), off(true));
    assert!((first - 0.000_309_3).abs() < 1e-7 && (second - 0.000_396_0).abs() < 1e-7, "{first} and {second}");
    for flat in [true, false] {
        assert!(stays(&Bar { flat, ..bar }, TessellationQuality::Medium, None));
    }
}

/// Where a bar stands along its axis says nothing about its edges.
#[test]
fn a_bar_far_along_its_axis_is_repaired_14983() {
    for unit in [1.0, 1000.0, 1.0 / 0.3048] {
        let bar = Bar { at: [1.0, 1.0, 2.6e6], unit, ..Bar::default() };
        assert!(is_repaired(&bar, TessellationQuality::Medium, Some((0.0, 0.0, 2.6e6 * unit))), "{unit} units a metre");
    }
}

/// A half ellipse in two pieces has 15 steps in the second try. The face would be 0.304 mm
/// off its cylinder there, and is 0.171 mm off now.
#[test]
fn a_bar_that_would_come_out_coarser_stays_14983() {
    let bar = |pieces: usize| Bar { slopes: [0.001; 2], pieces, ..Bar::default() };
    assert!(stays(&bar(1), TessellationQuality::Medium, None));
    assert!(is_repaired(&bar(4), TessellationQuality::Medium, None));
}

/// The round faces are this much wider than the edges that they end at, and a level end
/// has as many steps as before. So they come out that much further off.
#[test]
fn a_bar_that_would_come_out_further_off_by_its_edges_stays_14983() {
    for unit in [1.0, 1000.0, 1.0 / 0.3048] {
        let bar = |beside: f64| Bar { beside, unit, at: [0.0; 3], ..Bar::default() };
        assert!(is_repaired(&bar(2.38e-5), TessellationQuality::Medium, None), "{unit} units a metre, just below 0.024 mm");
        assert!(stays(&bar(2.42e-5), TessellationQuality::Medium, None), "{unit} units a metre, just above");
    }
}

/// The limit holds for the solid as it is stored. One that stands 540 m from the zero of
/// its site is stored again there, in steps of 0.061 mm, and every face is off by some of
/// that, with or without a second try. In millimetres.
#[test]
fn a_bar_that_is_placed_far_away_is_rounded_again_14983() {
    let bar = Bar { beside: 2.38e-5, at: [0.0; 3], ..Bar::default() };
    let plans = plans(&bar, TessellationQuality::Medium, None);
    for (away, was, now, step) in [(0.0, 0.170_857_71, 0.194_576_32, 0.0), (540.0, 0.179_097_48, 0.219_112_5, 0.061_035)] {
        let [first, second] = plans.each_ref().map(|plan| {
            let face = plan.faces[0].plan.as_ref().unwrap();
            let (mut positions, indices) = face.clone().evaluate().unwrap();
            for y in positions.iter_mut().skip(1).step_by(3) {
                *y = (f64::from(*y) + away) as f32 - away as f32;
            }
            1000.0 * face.off_cylinder(&positions, &indices).unwrap()
        });
        assert!((first - was).abs() < 1e-6 && (second - now).abs() < 1e-6, "{away} m away: {first} and {second}");
        assert!(second - first <= 0.024 + step, "{away} m away");
    }
}

/// The distance holds in the solid's own size. A mapped item can shrink it afterwards, and
/// turn it and put it far away. The pocket is 0.41 mm under the new wall. At 0.08 times the
/// size that is 0.03 mm, and 540 m from zero the numbers have steps of 0.061 mm: a corner
/// of the pocket touches the wall there, where the first one keeps 0.057 mm. In millimetres.
#[test]
fn a_bar_that_is_mapped_smaller_has_less_room_14983() {
    let plans = plans(&Bar { pocket: Some(0.0005), ..Bar::default() }, TessellationQuality::Medium, None);
    let (size, rise, (sin, cos)) = (0.08, 0.002_f64, (9.0 * std::f64::consts::PI / 19.0).sin_cos());
    let length = rise.hypot(1.0);
    let mapped = |[x, y, z]: [f64; 3]| {
        let out = cos * x + sin * y;
        let y_far = 540.0 + 2.0_f64.powi(-15) + size * ((out + rise * (z - 0.25)) / length - 0.049_97);
        [size * (sin * x - cos * y), y_far, size * (z - rise * out) / length].map(|c| f64::from(c as f32))
    };
    let corner = [0.0495 * cos, 0.0495 * sin, 0.2375];
    for (is_mapped, was, now) in [(false, 0.498_294_83, 0.406_600_38), (true, 0.056_846_38, 0.0)] {
        let [first, second] = plans.each_ref().map(|plan| {
            let placed = |positions: &[f32]| -> Vec<[f64; 3]> {
                let own = positions.as_chunks::<3>().0.iter().map(|p| p.map(|c| f64::from(c) - 1.0));
                own.map(|p| if is_mapped { mapped(p) } else { p }).collect()
            };
            let all = plan.clone().evaluate().unwrap();
            let at = all.positions.as_chunks::<3>().0.iter().position(|p| (0..3).all(|k| (f64::from(p[k]) - 1.0 - corner[k]).abs() < 1e-6));
            let [x, y, z] = placed(&all.positions)[at.unwrap()];
            // The half of the bar at positive y, and its triangle that is over the corner.
            let (wall, indices) = plan.faces[0].plan.as_ref().unwrap().draw().unwrap();
            let wall = placed(&wall);
            let over = indices.as_chunks::<3>().0.iter().find_map(|t| {
                let t = t.map(|i| wall[i as usize]);
                let turn = |a: [f64; 3], b: [f64; 3]| (a[0] - x) * (b[2] - z) - (a[2] - z) * (b[0] - x);
                let parts = [turn(t[1], t[2]), turn(t[2], t[0]), turn(t[0], t[1])];
                let whole: f64 = parts.iter().sum();
                parts.iter().all(|part| part / whole >= 0.0).then(|| (0..3).map(|k| parts[k] / whole * (t[k][1] - y)).sum::<f64>())
            });
            1000.0 * over.unwrap()
        });
        assert!((first - was).abs() < 1e-6 && (second - now).abs() < 1e-6, "mapped {is_mapped}: {first} and {second}");
    }
}

/// The faces at first, and whether they fit.
fn admitted(bar: &Bar) -> (usize, usize, [bool; 2]) {
    let source = bar.source();
    let [first, _] = plans(bar, TessellationQuality::Medium, None);
    let shell = planned(&first.faces).unwrap();
    let points = shell.iter().map(|(_, plan)| plan.points()).max().unwrap();
    (shell.len(), points, [is_small(&shell), fits(&shell, &mut EntityDecoder::new(&source))])
}

/// Asked with the first plans alone, before any of them is copied or drawn.
#[test]
fn faces_and_points_are_counted_up_to_their_limits_14983() {
    let bar = Bar::default();
    let (faces, _, answers) = admitted(&bar);
    assert_eq!((faces, answers), (6, [true; 2]));
    for (discs, small) in [(58, true), (59, false)] {
        let (faces, _, [is_small, _]) = admitted(&Bar { discs, ..bar });
        assert_eq!((faces, is_small), (6 + discs, small));
    }
    // One edge, so many times round 257 corners. The largest solid in the files of
    // #14983, a door pull at the finest level, has 1,568 points in all.
    for (laps, small) in [(7, true), (60, true), (64, false)] {
        let (_, points, [is_small, _]) = admitted(&Bar { laps, ..bar });
        assert_eq!((points, is_small), (257 * laps, small));
    }
    let (_, points, answers) = admitted(&Bar { laps: 512, ..bar });
    assert_eq!((points, answers), (131_584, [false; 2]));
    // Small enough, but not with a line, a circle or a spline.
    let (_, points, answers) = admitted(&Bar { laps: 1, ..bar });
    assert_eq!((points, answers), (257, [true, false]));
}

/// The circle of a disc is no edge of a round face, where its sides would be measured.
#[test]
fn a_circle_of_plane_faces_alone_does_not_fit_14983() {
    let (_, _, answers) = admitted(&Bar { discs: 1, ..Bar::default() });
    assert_eq!(answers, [true, false]);
}

/// 6 faces, 6 loops and 20 edges, and as many idle edges as are left up to the limit.
#[test]
fn the_edges_are_counted_up_to_the_limit_14983() {
    for (idle, fit) in [(224, true), (225, false)] {
        let (_, _, [_, fits]) = admitted(&Bar { idle, ..Bar::default() });
        assert_eq!(fits, fit, "{idle} idle edges");
    }
}

/// Nothing of a second try is left behind, whether its result is kept or not.
#[test]
fn a_second_try_leaves_no_counts_14983() {
    let trial = Trial::start();
    for bar in [Bar::default(), Bar { pocket: Some(0.00003), ..Bar::default() }] {
        let [first, kept] = plans(&bar, TessellationQuality::Medium, None);
        assert_eq!(crate::trial_counts::held(), Some([0; 3]), "{bar:?}");
        assert!(first.faces.iter().all(|entry| entry.plan.as_ref().unwrap().beside_cylinder().is_none()), "{bar:?}");
        assert_eq!(kept.faces.iter().any(|entry| entry.plan.as_ref().unwrap().beside_cylinder().is_some()), bar.pocket.is_none());
    }
    trial.discard();
}
