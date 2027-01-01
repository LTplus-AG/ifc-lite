// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14824: with shared corners, faces that meet after a consolidation store them alike.

use super::*;
use crate::csg::ClippingProcessor;
use crate::kernel::{arrangement::box_mesh, mesh_bridge::tris_to_mesh};
use crate::mesh_check::{signed_volume, strictly_paired_at, Degenerate, EdgeLedger, VertexKey};
use crate::Mesh;
use std::collections::BTreeSet;

/// The issue's bar: 4.5 m long, 100 x 50 mm.
const LENGTH: f64 = 4.5;
const WIDTH: f64 = 0.1;
const HEIGHT: f64 = 0.05;

#[test]
fn the_setting_ends_with_the_work_14824() {
    assert!(!enabled());
    assert!(with_shared_corners(true, || !with_shared_corners(false, enabled) && enabled()));
    assert!(!enabled());
    assert!(std::panic::catch_unwind(|| with_shared_corners(true, || panic!("stop"))).is_err());
    assert!(!enabled());
}

/// Edges open bit for bit.
fn open(mesh: &Mesh) -> usize {
    EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipTriangle).unbalanced().count()
}

fn as_after_a_cut(tris: &[[[f64; 3]; 3]]) -> Mesh {
    let mut mesh = tris_to_mesh(tris);
    mesh.plane_tags = None;
    mesh
}

/// The bar with a step of `rise` metres along the middle of its upper side.
fn stepped_bar(rise: f64, unit: f64) -> Mesh {
    let (half, top) = (0.5 * WIDTH, HEIGHT + rise);
    let ring = [[0.0, 0.0], [WIDTH, 0.0], [WIDTH, HEIGHT], [half, HEIGHT], [half, top], [0.0, top]];
    let at = |i: usize, z: f64| [ring[i][0] * unit, ring[i][1] * unit, z * unit];
    let mut tris = Vec::new();
    // Corner 3 sees all others.
    for (a, b) in [(4, 5), (5, 0), (0, 1), (1, 2)] {
        tris.push([at(3, LENGTH), at(a, LENGTH), at(b, LENGTH)]);
        tris.push([at(3, 0.0), at(b, 0.0), at(a, 0.0)]);
    }
    for i in 0..ring.len() {
        let j = (i + 1) % ring.len();
        tris.push([at(i, 0.0), at(j, 0.0), at(j, LENGTH)]);
        tris.push([at(i, 0.0), at(j, LENGTH), at(i, LENGTH)]);
    }
    as_after_a_cut(&tris)
}

fn consolidated(bar: Mesh, unit: f64, share: bool) -> Mesh {
    with_shared_corners(share, || ClippingProcessor::with_unit_scale(1.0 / unit).consolidate(bar))
}

/// The bar of the issue. None of its lengths is a power of two, so every face rounds its
/// corners on its own.
#[test]
fn the_bar_with_a_step_has_no_open_edge_14824() {
    for unit in [1.0, 1000.0] {
        for rise in [600.0e-6, 449.0e-6] {
            let bar = stepped_bar(rise, unit);
            assert_eq!(open(&bar), 0, "the bar itself is closed");
            assert!(open(&consolidated(bar.clone(), unit, false)) > 0, "{rise} m, 1 m = {unit}: no gap to close");
            let output = consolidated(bar, unit, true);
            assert_eq!(open(&output), 0, "{rise} m, 1 m = {unit} units");
            assert!(strictly_paired_at(&output, 1.0e6 / unit), "{rise} m, 1 m = {unit} units: on 1 um");
            let volume = LENGTH * (WIDTH * HEIGHT + 0.5 * WIDTH * rise);
            let got = signed_volume(&output) / unit.powi(3);
            assert!((got - volume).abs() < 1.0e-8, "{rise} m, 1 m = {unit}: {got} m3, not {volume}");
        }
    }
}

/// The bar without a step, turned about its length by the angle with this cosine and sine.
fn turned_bar([cos, sin]: [f64; 2], unit: f64) -> Mesh {
    let turn = |[x, y, z]: [f64; 3]| [cos * x - sin * y, sin * x + cos * y, z].map(|c| c * unit);
    let tris: Vec<_> = box_mesh([0.0; 3], [WIDTH, HEIGHT, LENGTH]).iter().map(|t| t.map(turn)).collect();
    as_after_a_cut(&tris)
}

/// Wide faces too. Each corner comes out where the kernel stored it.
#[test]
fn wide_faces_that_meet_store_the_same_corners_14824() {
    let stored = |mesh: &Mesh| -> BTreeSet<[u32; 3]> {
        mesh.positions.chunks_exact(3).map(|p| [p[0], p[1], p[2]].map(|x| (x + 0.0).to_bits())).collect()
    };
    for unit in [1.0, 1000.0] {
        for turn in [[1.0, 0.0], [0.8, 0.6], [5.0 / 13.0, 12.0 / 13.0]] {
            let bar = turned_bar(turn, unit);
            let corners = stored(&bar);
            let output = consolidated(bar, unit, true);
            assert_eq!(stored(&output), corners, "{turn:?}, 1 m = {unit} units");
            assert_eq!(open(&output), 0, "{turn:?}, 1 m = {unit} units");
        }
    }
}

/// After a real cut the faces around the cut end share their corners bit for bit, as cut
/// and once scaled to metres.
#[test]
fn faces_that_meet_at_a_cut_store_the_same_corners_14824() {
    for unit in [1.0, 1000.0] {
        let bar = turned_bar([1.0, 0.0], unit);
        let end = tris_to_mesh(&box_mesh([-unit, -unit, 4.1 * unit], [unit, unit, 6.0 * unit]));
        let clipper = ClippingProcessor::with_unit_scale(1.0 / unit);
        let cut = with_shared_corners(true, || clipper.subtract_mesh(&bar, &end));
        let mut cut = cut.into_mesh().expect("the cutter meets the bar");
        assert_eq!(open(&cut), 0, "as cut, 1 m = {unit} units");
        crate::router::processing::scale_positions(&mut cut, 1.0 / unit);
        assert_eq!(open(&cut), 0, "in metres, 1 m = {unit} units");
        // The kernel's 15.3 um grid may move each side by half a step.
        assert!((signed_volume(&cut) - WIDTH * HEIGHT * 4.1).abs() < 2.0e-5, "{} m3", signed_volume(&cut));
    }
}
