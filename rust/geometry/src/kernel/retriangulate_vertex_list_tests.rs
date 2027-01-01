// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16073. Keeping the vertex list between constraints changes nothing but the
//! number of times it is collected.

use super::{VertexList, COLLECTED};
use crate::kernel::interner::{Interner, Vid};
use crate::kernel::retriangulate::{insert_point, triangulate, Constraint, Mesh2d, RetriInput};
use crate::kernel::retriangulate_recover::enforce_constraint;
use crate::kernel::{budget, DropAxis, ImplicitPoint, Sign};
use std::collections::BTreeMap;

const SIDE: usize = 7;

/// A square with a grid of points, enough to engage the prefilters.
fn grid() -> (Interner, Mesh2d, Vec<Vid>) {
    let mut it = Interner::new();
    let side = (SIDE - 1) as f64;
    let mut at = |x: f64, y: f64| it.intern(ImplicitPoint::Explicit([x, y, 0.0]));
    let corners = [at(0.0, 0.0), at(side, 0.0), at(side, side), at(0.0, side)];
    let points: Vec<Vid> =
        (0..SIDE * SIDE).map(|i| at((i % SIDE) as f64, (i / SIDE) as f64)).collect();
    let [a, b, c, d] = corners;
    let mut mesh = Mesh2d {
        tris: vec![[a, b, c], [a, c, d]],
        axis: DropAxis::Z,
        w0: Sign::Positive,
        unrecovered: 0,
        audit_needed: false,
        coords: BTreeMap::new(),
    };
    for &p in &points {
        insert_point(&mut mesh, &it, p);
    }
    (it, mesh, points)
}

/// Rows, columns and two long oblique lines: present edges and missing ones.
fn constraints(points: &[Vid]) -> Vec<(Vid, Vid)> {
    let mut out: Vec<(Vid, Vid)> = (0..SIDE)
        .flat_map(|i| {
            let row = (points[i * SIDE], points[i * SIDE + SIDE - 1]);
            [row, (points[i], points[(SIDE - 1) * SIDE + i])]
        })
        .collect();
    out.push((points[1], points[SIDE * SIDE - 1]));
    out.push((points[SIDE * SIDE - 2], points[0]));
    out
}

/// Four passes over the constraints, with the list kept or collected anew.
fn passes(kept: bool) -> (Vec<[Vid; 3]>, bool, Vec<bool>, u64, usize) {
    let (it, mut mesh, points) = grid();
    let collected = COLLECTED.get();
    budget::begin();
    let (mut verts, mut reports) = (VertexList::default(), Vec::new());
    for _ in 0..4 {
        for (s, t) in constraints(&points) {
            if !kept {
                verts = VertexList::default();
            }
            reports.push(enforce_constraint(&mut mesh, &it, s, t, &mut verts));
        }
    }
    (mesh.tris, mesh.audit_needed, reports, budget::count(), COLLECTED.get() - collected)
}

#[test]
fn issue_16073_a_kept_vertex_list_recovers_the_same_triangles() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let (tris, audit, reports, count, collected) = passes(true);
    let (want_tris, want_audit, want_reports, want_count, each_time) = passes(false);
    assert_eq!(tris, want_tris);
    assert_eq!((audit, &reports, count), (want_audit, &want_reports, want_count));
    assert_eq!(each_time, reports.len());
    let recoveries = reports.iter().filter(|&&attempted| attempted).count();
    assert!(recoveries > 0 && recoveries < reports.len(), "{recoveries} of {}", reports.len());
    // One list to start with, and one after each recovery that a constraint follows.
    let last = usize::from(reports.last() == Some(&true));
    assert_eq!(collected, 1 + recoveries - last);
}

#[test]
fn issue_16073_one_face_shares_one_list_when_no_edge_is_missing() {
    let _lock = budget::GLOBAL_CAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    budget::begin();
    let tri = [[0.0, 0.0, 0.0], [8.0, 0.0, 0.0], [0.0, 8.0, 0.0]];
    let side = |k: usize| Constraint {
        a: ImplicitPoint::Explicit(tri[k]),
        b: ImplicitPoint::Explicit(tri[(k + 1) % 3]),
    };
    let input = RetriInput { tri, constraints: (0..3).map(side).collect(), points: Vec::new() };
    let collected = COLLECTED.get();
    let mesh = triangulate(&input, &mut Interner::new()).expect("a face with area");
    assert_eq!(mesh.tris.len(), 1);
    assert_eq!(COLLECTED.get() - collected, 1, "three constraints, one list");
}
