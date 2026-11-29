// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Soundness checks for mitred swept-disk meshes, run per capped run.

use super::mesh::mesh_sections;
use super::miter::MiterSections;
use crate::kernel::tritri::{tri_tri_intersection, TriTri};
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use crate::profiles::indexed_3d::ArcTangents;
use crate::{Point3, Vector3};

pub(super) const SEGMENTS: usize = 24;

/// Which wall crossings a sweep may keep.
#[derive(Clone, Copy)]
pub(super) enum Overlap {
    /// None at all.
    Never,
    /// Only between different straight legs, where the authored directrix
    /// folds within the tube diameter. Each leg's own walls stay disjoint.
    BetweenLegs,
}

pub(super) struct Sweep<'a> {
    pub(super) points: &'a [Point3<f64>],
    pub(super) arcs: &'a [ArcTangents],
    pub(super) radius: f64,
    pub(super) bore: Option<f64>,
}

/// Mesh every run of `sweep` and assert that it is (a) free of strict
/// crossings between triangles that share no vertex, (b) closed with every
/// directed edge paired, and (c) wound outward on the wall strips: the outer
/// wall faces away from the leg axis and the bore wall faces into it.
pub(super) fn assert_sound(sweep: Sweep, overlap: Overlap) {
    let runs = MiterSections::build(sweep.points, sweep.radius, sweep.arcs, SEGMENTS);
    assert!(!runs.is_empty());
    for (k, run) in runs.iter().enumerate() {
        let (positions, indices) = mesh_sections(
            &run.points,
            run.axes.iter().copied(),
            run.closed,
            sweep.radius,
            sweep.bore,
            SEGMENTS,
        );
        let report = check_run(run, &positions, &indices, sweep.bore.is_some(), overlap);
        assert!(
            report.is_empty(),
            "run {k} of {:?} (bore {:?}): {}",
            sweep.points.iter().map(|p| [p.x, p.y, p.z]).collect::<Vec<_>>(),
            sweep.bore,
            report.join("; ")
        );
    }
}

fn check_run(
    run: &MiterSections,
    positions: &[f32],
    indices: &[u32],
    bore: bool,
    overlap: Overlap,
) -> Vec<String> {
    let n = run.points.len();
    let strips = n - usize::from(!run.closed);
    let wall = strips * SEGMENTS * 2;
    let vertex = |i: u32| {
        let k = i as usize * 3;
        Point3::new(positions[k].into(), positions[k + 1].into(), positions[k + 2].into())
    };
    let walls = wall * (1 + usize::from(bore));
    // Wall triangle `t` belongs to the strip from ring `t / 2 / SEGMENTS`.
    // A cap belongs to the strip next to it: annular caps come start then
    // end, disc caps alternate.
    let strip_of = |t: usize| {
        if t < walls {
            return t % wall / (2 * SEGMENTS);
        }
        let cap = t - walls;
        if (bore && cap < 2 * SEGMENTS) || (!bore && cap.is_multiple_of(2)) { 0 } else { strips - 1 }
    };
    // Consecutive strips along one direction form one straight leg.
    let mut legs = Vec::with_capacity(strips);
    for k in 0..strips {
        let direction = |k: usize| (run.points[(k + 1) % n] - run.points[k]).normalize();
        let turned = k > 0 && (direction(k) - direction(k - 1)).norm() > crate::math::tol::PARALLEL_EPS;
        legs.push(legs.last().map_or(0, |&leg| leg + usize::from(turned)));
    }
    let leg_of = |strip: usize| match overlap {
        Overlap::Never => 0,
        Overlap::BetweenLegs => legs[strip],
    };
    let triangles: Vec<_> = indices
        .chunks_exact(3)
        .map(|t| ([t[0], t[1], t[2]], [t[0], t[1], t[2]].map(vertex)))
        .collect();
    let mut report = Vec::new();

    let axis = |strip: usize| (run.points[(strip + 1) % n] - run.points[strip]).normalize();
    // Every generator advances along its strip, on both walls.
    let rings = n * (1 + usize::from(bore));
    let backward = (0..rings)
        .filter(|ring| ring % n < strips)
        .flat_map(|ring| (0..SEGMENTS).map(move |j| (ring, j)))
        .filter(|&(ring, j)| {
            let next = ring - ring % n + (ring % n + 1) % n;
            let start = vertex((ring * SEGMENTS + j) as u32);
            (vertex((next * SEGMENTS + j) as u32) - start).dot(&axis(ring % n)) <= 0.0
        })
        .count();
    if backward > 0 {
        report.push(format!("{backward} generators do not advance along their strip"));
    }
    // Every slice of a wall strip winds positively about the leg axis, so
    // the section stays star-shaped about it and the bore, scaled from the
    // same rings, stays inside the outer wall. The mesh joins a_j to b_(j+1):
    // a slice through both triangles of a quad visits (1-t)a_j + t b_j and
    // (1-t)a_j + t b_(j+1), whose windings are linear in t once the factor
    // vanishing at the shared vertex is removed. Check both ends of each.
    let folded = (0..rings)
        .filter(|ring| ring % n < strips)
        .flat_map(|ring| (0..SEGMENTS).map(move |j| (ring, j)))
        .filter(|&(ring, j)| {
            let k = ring % n;
            let next = ring - k + (k + 1) % n;
            let axis = axis(k);
            let at = |ring: usize, j: usize, centre: Point3<f64>| {
                let offset = vertex((ring * SEGMENTS + j % SEGMENTS) as u32) - centre;
                offset - axis * offset.dot(&axis)
            };
            let (a, b) = (run.points[k], run.points[(k + 1) % n]);
            let (a0, a1, b0, b1) = (at(ring, j, a), at(ring, j + 1, a), at(next, j, b), at(next, j + 1, b));
            let wind = |u: Vector3<f64>, v: Vector3<f64>| u.cross(&v).dot(&axis);
            !(wind(a0, a1) > 0.0 && wind(b0, b1) > 0.0 && wind(a0, b1 - b0) > 0.0 && wind(a0 - a1, b1) > 0.0)
        })
        .count();
    if folded > 0 {
        report.push(format!("{folded} wall quads fold about the leg axis"));
    }

    let mut crossings = Vec::new();
    for (i, (a, pa)) in triangles.iter().enumerate() {
        for (j, (b, pb)) in triangles.iter().enumerate().take(i) {
            if a.iter().any(|v| b.contains(v)) || leg_of(strip_of(i)) != leg_of(strip_of(j)) {
                continue;
            }
            let apart = (0..3).any(|k| {
                pa.iter().all(|u| pb.iter().all(|w| u[k] < w[k]))
                    || pb.iter().all(|w| pa.iter().all(|u| w[k] < u[k]))
            });
            if !apart && matches!(tri_tri_intersection(&pa.map(Into::into), &pb.map(Into::into)), TriTri::Segment(_)) {
                crossings.push((i, j));
            }
        }
    }
    if !crossings.is_empty() {
        report.push(format!("{} strict crossings, first {:?}", crossings.len(), &crossings[..crossings.len().min(3)]));
    }
    let ledger = EdgeLedger::build_raw(positions, indices, VertexKey::Index, Degenerate::Reject);
    if !ledger.strictly_paired() {
        report.push(format!("{} unpaired edges", ledger.undirected_defects()));
    }
    report
}
