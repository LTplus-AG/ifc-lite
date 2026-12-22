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
    /// Only between two straight legs whose directrix segments come within
    /// the tube diameter, where the authored directrix folds inside the
    /// disk. Never within a leg, on an arc chord, or between the two strips
    /// that meet at a joint.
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
/// directed edge paired, and (c) wound outward on the wall strips: every
/// generator advances along its strip, every slice of a strip winds
/// positively about the strip's axis, and every wall triangle's normal
/// faces away from that axis on the outer wall and into it on the bore.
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
        let arc = arc_strips(run, &sweep);
        let report = check_run(run, &positions, &indices, sweep.bore.is_some(), overlap, (&arc, sweep.radius));
        assert!(
            report.is_empty(),
            "run {k} of {:?} (bore {:?}): {}",
            sweep.points.iter().map(|p| [p.x, p.y, p.z]).collect::<Vec<_>>(),
            sweep.bore,
            report.join("; ")
        );
    }
}

/// Which strips of `run` lie on an authored arc chord of `sweep`.
fn arc_strips(run: &MiterSections, sweep: &Sweep) -> Vec<bool> {
    let n = run.points.len();
    let chords: Vec<_> = (1..sweep.arcs.len().min(sweep.points.len()))
        .filter(|&i| sweep.arcs[i - 1].outgoing.is_some() && sweep.arcs[i].incoming.is_some())
        .map(|i| (sweep.points[i - 1], sweep.points[i]))
        .collect();
    let on = |p: Point3<f64>, chord| segment_distance((p, p), chord) < crate::math::tol::POINT_COINCIDENT_EPS;
    (0..n - usize::from(!run.closed))
        .map(|k| {
            let (p, q) = (run.points[k], run.points[(k + 1) % n]);
            chords.iter().any(|&chord| on(p, chord) && on(q, chord))
        })
        .collect()
}

/// Shortest distance between segments `(p0, p1)` and `(q0, q1)`.
fn segment_distance((p0, p1): (Point3<f64>, Point3<f64>), (q0, q1): (Point3<f64>, Point3<f64>)) -> f64 {
    let (d1, d2, r) = (p1 - p0, q1 - q0, p0 - q0);
    let (a, e, f) = (d1.norm_squared(), d2.norm_squared(), d2.dot(&r));
    let clamp = |x: f64| x.clamp(0.0, 1.0);
    let (s, t) = if a <= f64::EPSILON && e <= f64::EPSILON {
        (0.0, 0.0)
    } else if a <= f64::EPSILON {
        (0.0, clamp(f / e))
    } else {
        let c = d1.dot(&r);
        if e <= f64::EPSILON {
            (clamp(-c / a), 0.0)
        } else {
            let b = d1.dot(&d2);
            let denom = a * e - b * b;
            let s = if denom > 0.0 { clamp((b * f - c * e) / denom) } else { 0.0 };
            let t = (b * s + f) / e;
            if t < 0.0 {
                (clamp(-c / a), 0.0)
            } else if t > 1.0 {
                (clamp((b - c) / a), 1.0)
            } else {
                (s, t)
            }
        }
    };
    ((p0 + d1 * s) - (q0 + d2 * t)).norm()
}

fn check_run(
    run: &MiterSections,
    positions: &[f32],
    indices: &[u32],
    bore: bool,
    overlap: Overlap,
    (arc, radius): (&[bool], f64),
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
    // Consecutive strips along one direction form one straight leg; every
    // arc chord is its own.
    let mut legs = Vec::with_capacity(strips);
    let mut spans: Vec<(Point3<f64>, Point3<f64>)> = Vec::with_capacity(strips);
    for k in 0..strips {
        let direction = |k: usize| (run.points[(k + 1) % n] - run.points[k]).normalize();
        let turned = k > 0 && (arc[k] || (direction(k) - direction(k - 1)).norm() > crate::math::tol::PARALLEL_EPS);
        legs.push(legs.last().map_or(0, |&leg| leg + usize::from(turned)));
        if turned || k == 0 {
            spans.push((run.points[k], run.points[(k + 1) % n]));
        } else {
            spans.last_mut().unwrap().1 = run.points[(k + 1) % n];
        }
    }
    // Strips `a` and `b` meet at a station.
    let meet = |a: usize, b: usize| a.abs_diff(b) == 1 || (run.closed && a.abs_diff(b) == strips - 1);
    let exempt = |a: usize, b: usize| match overlap {
        Overlap::Never => false,
        Overlap::BetweenLegs => {
            legs[a] != legs[b]
                && !arc[a]
                && !arc[b]
                && !meet(a, b)
                && segment_distance(spans[legs[a]], spans[legs[b]]) < 2.0 * radius
        }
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
    // Every wall triangle faces away from its strip's axis on the outer
    // wall and towards it on the bore, judged at its centroid.
    let inverted = triangles[..walls]
        .iter()
        .enumerate()
        .filter(|(t, (_, [p, q, r]))| {
            let k = strip_of(*t);
            let (centre, axis) = (run.points[k], axis(k));
            let normal = (q - p).cross(&(r - p));
            let offset = Point3::from((p.coords + q.coords + r.coords) / 3.0) - centre;
            let facing = normal.dot(&(offset - axis * offset.dot(&axis)));
            if *t < wall { facing < 0.0 } else { facing > 0.0 }
        })
        .count();
    if inverted > 0 {
        report.push(format!("{inverted} wall triangles face the wrong side of their strip axis"));
    }

    let mut crossings = Vec::new();
    for (i, (a, pa)) in triangles.iter().enumerate() {
        for (j, (b, pb)) in triangles.iter().enumerate().take(i) {
            if a.iter().any(|v| b.contains(v)) || exempt(strip_of(i), strip_of(j)) {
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
    report.extend(pairing_fault(positions, indices));
    report
}

/// Why the mesh is not closed with every directed edge paired, if it is not.
/// The walk stops at a triangle that repeats a vertex, so it has no edge count
/// then: the triangle is named instead.
fn pairing_fault(positions: &[f32], indices: &[u32]) -> Option<String> {
    let ledger = EdgeLedger::build_raw(positions, indices, VertexKey::Index, Degenerate::Reject);
    if ledger.rejected() {
        let repeats = |t: &[u32]| t[0] == t[1] || t[1] == t[2] || t[2] == t[0];
        let at = indices.chunks_exact(3).position(repeats)?;
        return Some(format!("triangle {at} repeats a vertex: {:?}", &indices[at * 3..at * 3 + 3]));
    }
    (!ledger.strictly_paired()).then(|| format!("{} unpaired edges", ledger.undirected_defects()))
}

#[test]
fn a_degenerate_triangle_is_named_not_counted_14122() {
    let positions = [0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0];
    let fault = |indices: &[u32]| pairing_fault(&positions, indices);
    assert_eq!(fault(&[0, 1, 2, 0, 2, 1]), None);
    assert_eq!(fault(&[0, 1, 2]).as_deref(), Some("3 unpaired edges"));
    assert_eq!(fault(&[0, 1, 2, 1, 1, 2]).as_deref(), Some("triangle 1 repeats a vertex: [1, 1, 2]"));
}
