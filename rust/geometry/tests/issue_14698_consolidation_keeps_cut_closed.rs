// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14698: merging coplanar faces must not tear an opening cut the kernel
//! returned closed. The torn cut is the next opening's host, and there a
//! hairline misleads the inside test: whole faces stay in the wall.

mod voids_common;

use ifc_lite_geometry::{GeometryRouter, Mesh, Vector3};
use std::collections::{BTreeMap, BTreeSet};
use voids_common::production::{build_void_index_like_production, fold_origin};
use voids_common::turned_wall::TurnedWall;

/// Two groups of door, narrow strip and window in a thin wall, each made of a
/// box on either side of `meet`. Came back open with 1.85% too much volume.
#[test]
fn a_wall_with_many_openings_stays_closed() {
    let pair = |x0: f64, x1: f64, meet: f64, sill: f64| {
        [[x0, x1, meet, meet + 640.0, sill, 2295.0], [x0, x1, meet - 500.0, meet, sill, 2295.0]]
    };
    let openings = [
        pair(700.0, 1710.0, 150.0, -15.0),
        pair(1710.0, 1770.0, 67.5, -3.0),
        pair(1770.0, 2780.0, 150.0, 385.0),
        pair(3380.0, 4390.0, 0.0, -15.0),
        pair(4390.0, 4440.0, 0.0, -3.0),
        pair(4440.0, 5450.0, 0.0, 385.0),
    ];
    TurnedWall {
        run: [-0.8346076886788842, 0.5508448111746997],
        at: [348740.170566, 210142.008565],
        size: [6750.0, 150.0, 3000.0],
        openings: openings.concat(),
    }
    .assert_cut_as_authored();
}

/// The edges of `mesh` on the 1 mm grid that are not used exactly twice.
fn open_edges_of(mut mesh: Mesh) -> BTreeSet<[[i64; 3]; 2]> {
    fold_origin(&mut mesh);
    let key = |i: u32| [0, 1, 2].map(|k| (f64::from(mesh.positions[i as usize * 3 + k]) * 1.0e3).round() as i64);
    let mut uses = BTreeMap::new();
    for t in mesh.indices.chunks_exact(3) {
        let t = [t[0], t[1], t[2]].map(key);
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])].into_iter().filter(|(a, b)| a != b) {
            *uses.entry([a.min(b), a.max(b)]).or_insert(0) += 1;
        }
    }
    uses.into_iter().filter(|&(_, n)| n != 2).map(|(edge, _)| edge).collect()
}

/// The distance of `p` from the edge `[a, b]` (mm).
fn distance(p: [i64; 3], [a, b]: [[i64; 3]; 2]) -> f64 {
    let [p, a, b] = [p, a, b].map(|v| Vector3::from(v.map(|c| c as f64)));
    let along = (p - a).dot(&(b - a)) / (b - a).norm_squared();
    (p - a - (b - a) * along.clamp(0.0, 1.0)).norm()
}

/// A wall of a real house whose own shape has an open slit before any opening is
/// cut: 9 open edges. Its openings open nothing elsewhere; merging the cut's faces
/// left 21 open edges on its own origin and 23 in the world frame. `NEAR`: the
/// last cleanup of the uncut wall ends the slit 4 mm short of where it is cut.
#[test]
fn openings_add_no_open_edge_to_a_wall_of_a_real_house() {
    const NEAR: f64 = 5.0;
    let content = ifc_lite_testkit::fixture_text_or_skip!("issues/841_house_stack_overflow.ifc");
    let voids = build_void_index_like_production(&content);
    assert_eq!(voids.get(&2152).map(Vec::len), Some(3), "premise: the wall has three openings");
    for local_frame in [true, false] {
        let index = ifc_lite_core::build_entity_index(&content);
        let mut decoder = ifc_lite_core::EntityDecoder::with_index(&content, index);
        let scale = GeometryRouter::with_units(&content, &mut decoder).unit_scale();
        let wall = decoder.decode_by_id(2152).expect("decode wall #2152");
        let router = GeometryRouter::with_scale_and_local_frame(scale, local_frame);
        let uncut = router.process_element(&wall, &mut decoder).expect("mesh wall #2152");
        let cut = router.process_element_with_voids(&wall, &mut decoder, &voids).expect("cut wall #2152");
        assert_ne!(cut.triangle_count(), uncut.triangle_count(), "premise: the openings are cut");
        let (before, after) = (open_edges_of(uncut), open_edges_of(cut));
        let on_slit = |edge: &[[i64; 3]; 2]| before.iter().any(|&old| edge.iter().all(|&p| distance(p, old) <= NEAR));
        let added: Vec<_> = after.iter().filter(|&edge| !on_slit(edge)).collect();
        assert!(added.is_empty(), "local frame {local_frame}: the openings open {added:?} (mm)");
    }
}
