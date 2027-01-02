// SPDX-License-Identifier: MPL-2.0
//! Which part of a sectioned solid lies on its line, decided on the sections alone.
use super::{keep_part_on_line, Authored, LineCut};
use crate::processors::sectioned::sectioned_positions::PositionAlongDirectrix;
use crate::profile::Profile2D;
use nalgebra::Point2;

fn at(station: f64, width: f64) -> Authored {
    let outer = [(0., 0.), (width, 0.), (width, 1.), (0., 1.)].map(|(x, y)| Point2::new(x, y)).to_vec();
    (vec![Profile2D::new(outer)], PositionAlongDirectrix {
        distance_along: station,
        offset_lateral: 0.0,
        offset_vertical: 0.0,
        offset_longitudinal: 0.0,
        along_horizontal: false,
        axis: None,
        ref_direction: None,
        linear: true,
    })
}

fn kept(stations: &[f64], end: f64) -> Option<(Vec<f64>, Option<(f64, f64)>)> {
    let mut authored: Vec<_> = stations.iter().map(|&s| at(s, 1.0)).collect();
    let cut = keep_part_on_line(&mut authored, end, 7).ok()?;
    Some((authored.iter().map(|a| a.1.distance_along).collect(), cut.map(|c| match c {
        LineCut::PastEnd { drawn, missing, .. } => (drawn, missing),
        LineCut::TooFewPieces { .. } => unreachable!("only counts length"),
    })))
}

#[test]
fn only_sections_past_an_end_move_and_the_rest_is_counted() {
    for (stations, want, cut) in [
        (vec![0., 4.], vec![0., 4.], None),
        // Endpoint rounding stays the sampler's business, not a cut.
        (vec![0., 8. * (1. + 1e-12)], vec![0., 8. * (1. + 1e-12)], None),
        (vec![0., 10.], vec![0., 8.], Some((8., 2.))),
        (vec![-2., 4.], vec![0., 4.], Some((4., 2.))),
        (vec![-2., 10.], vec![0., 8.], Some((8., 4.))),
        (vec![0., 8., 10.], vec![0., 8.], Some((8., 2.))),
        (vec![0., 4., 10., 12.], vec![0., 4., 8.], Some((8., 4.))),
        (vec![-4., -2., 4.], vec![0., 4.], Some((4., 4.))),
    ] {
        assert_eq!(kept(&stations, 8.), Some((want, cut)), "{stations:?}");
    }
}

/// A station one rounding step off an end is on it, at both ends and on both sides.
#[test]
fn a_station_within_rounding_of_an_end_is_on_it() {
    let r = 1e-12;
    for (stations, want, cut) in [
        (vec![-r, 4.], vec![0., 4.], None),
        (vec![0., 8. - r], vec![0., 8. - r], None),
        (vec![0., 8. - r, 10.], vec![0., 8.], Some((8., 2.))),
        (vec![-2., r, 4.], vec![0., 4.], Some((4., 2.))),
        (vec![-2., -r, 8. + r, 10.], vec![0., 8.], Some((8., 4.))),
        (vec![0., 8. - r, 8., 10.], vec![0., 8.], Some((8., 2.))),
    ] {
        assert_eq!(kept(&stations, 8.), Some((want, cut)), "{stations:?}");
    }
    for stations in [[8. - r, 10.], [-2., r], [-2., -r]] {
        assert_eq!(kept(&stations, 8.), None, "{stations:?} leaves no length");
    }
    // The section may change past a section that is on the end.
    let mut across = vec![at(0., 1.), at(8. - r, 1.), at(10., 2.)];
    assert!(keep_part_on_line(&mut across, 8., 7).is_ok_and(|cut| cut.is_some()));
}

#[test]
fn a_solid_without_a_certain_part_is_refused() {
    for stations in [[9., 10.], [-2., -1.], [8., 10.], [-2., 0.], [0., f64::INFINITY], [0., f64::NAN]] {
        assert_eq!(kept(&stations, 8.), None, "{stations:?}");
    }
}

#[test]
fn a_section_that_changes_across_the_end_is_refused() {
    let mut across = vec![at(0., 1.), at(10., 2.)];
    assert!(keep_part_on_line(&mut across, 8., 7).is_err());
    let mut at_start = vec![at(-2., 1.), at(4., 2.)];
    assert!(keep_part_on_line(&mut at_start, 8., 7).is_err());
    let mut offset = vec![at(0., 1.), at(10., 1.)];
    offset[1].1.offset_vertical = 0.1;
    assert!(keep_part_on_line(&mut offset, 8., 7).is_err());
    let mut tilted = vec![at(0., 1.), at(10., 1.)];
    tilted[1].1.axis = Some(nalgebra::Vector3::new(0., 0.1, 1.));
    assert!(keep_part_on_line(&mut tilted, 8., 7).is_err());
    // A change on the line does not matter to the part past it.
    let mut before = vec![at(0., 2.), at(4., 1.), at(10., 1.)];
    assert!(keep_part_on_line(&mut before, 8., 7).is_ok());
}

/// It would move the drawn end off the line; the standard forbids it.
#[test]
fn a_longitudinal_offset_is_refused() {
    let mut pushed = vec![at(0., 1.), at(10., 1.)];
    pushed.iter_mut().for_each(|a| a.1.offset_longitudinal = 2.);
    assert!(keep_part_on_line(&mut pushed, 8., 7).is_err());
}
