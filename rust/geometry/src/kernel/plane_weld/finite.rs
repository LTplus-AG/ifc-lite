// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Finite edge incidence for extended opening cutters (#7635).
//!
//! An infinite plane alone does not identify the surface a cutter belongs to.
//! Here a cutter arris must contain a complete host arris exactly. Both edges
//! need two opposite uses on noncoplanar faces: a triangulation diagonal or a
//! nonmanifold edge supplies no certificate. An incident cutter face must
//! also be exactly coplanar with the protected host face: a crossing angular
//! sector sharing only the arris is not evidence of an existing wall. No
//! distance tolerance is used.

use super::separate_incidence::{key, Key};
use super::Tri;
use crate::kernel::budget::incidence_work as work;
use rustc_hash::FxHashMap;

type Point = [f64; 3];
type EdgeKey = (Key, Key);

#[derive(Clone, Copy)]
struct Side {
    third: Point,
    forward: bool,
}
struct Edge {
    ends: [Point; 2],
    sides: [Option<Side>; 2],
    nonmanifold: bool,
}

pub(super) struct Edges {
    edges: FxHashMap<EdgeKey, Edge>,
    order: Vec<EdgeKey>,
    closed: bool,
}

// This is only a closed-edge-incidence prerequisite, not a solid-validity or
// vertex-manifoldness test. Read the ORIGINAL triangles before edge filtering.
fn noncollapsed(t: &Tri) -> bool {
    t.iter().flatten().all(|v| v.is_finite())
        && [(0, 1), (0, 2), (1, 2)].into_iter().any(|(i, j)| {
            let determinant = geometry_predicates::orient2d(
                [t[0][i], t[0][j]],
                [t[1][i], t[1][j]],
                [t[2][i], t[2][j]],
            );
            determinant.is_finite() && determinant != 0.0
        })
}

impl Edges {
    pub(super) fn new<'a>(tris: impl Iterator<Item = &'a Tri>) -> Result<Self, work::Exhausted> {
        Self::new_bounded(tris, |units| work::spend(units).is_ok()).ok_or(work::Exhausted)
    }

    pub(super) fn new_bounded<'a>(
        tris: impl Iterator<Item = &'a Tri>,
        mut spend: impl FnMut(usize) -> bool,
    ) -> Option<Self> {
        let mut edges: FxHashMap<EdgeKey, Edge> = FxHashMap::default();
        let mut order = Vec::new();
        let (mut valid, mut valid_faces, mut unpaired) = (true, true, 0usize);
        for t in tris {
            if !spend(7) { return None; } // source face, three edges and at most three first-seen appends
            valid_faces = valid_faces && noncollapsed(t);
            for i in 0..3 {
                let (a, b) = (t[i], t[(i + 1) % 3]);
                let (ka, kb) = (key(&a), key(&b));
                if ka == kb {
                    continue;
                }
                let forward = ka < kb;
                let edge_key = (ka.min(kb), ka.max(kb));
                let edge = edges.entry(edge_key).or_insert_with(|| {
                    order.push(edge_key);
                    Edge { ends: [a, b], sides: [None, None], nonmanifold: false }
                });
                if edge.sides[1].is_some() {
                    edge.nonmanifold = true;
                    valid = false;
                } else {
                    if let Some(first) = edge.sides[0] {
                        unpaired -= 1;
                        valid = valid && first.forward != forward;
                    } else {
                        unpaired += 1;
                    }
                    let slot = usize::from(edge.sides[0].is_some());
                    edge.sides[slot] = Some(Side {
                        third: t[(i + 2) % 3],
                        forward,
                    });
                }
            }
        }
        let closed = valid && valid_faces && !edges.is_empty() && unpaired == 0;
        Some(Self { edges, order, closed })
    }

    pub(super) fn closed_edge_incidence(&self) -> bool {
        self.closed
    }

    /// Follow only paired, exactly coplanar triangles across their shared
    /// edge. The opposite triangle has the reverse directed edge.
    pub(super) fn across_diagonal(&self, a: Point, b: Point, third: Point) -> Option<Tri> {
        if !self.closed { return None; }
        let (ka, kb) = (key(&a), key(&b));
        let edge = self.edges.get(&(ka.min(kb), ka.max(kb)))?;
        let [Some(x), Some(y)] = edge.sides else { return None; };
        let other = if key(&x.third) == key(&third) { y.third } else { x.third };
        (geometry_predicates::orient3d(a, b, third, other) == 0.0).then_some([b, a, other])
    }

    pub(super) fn is_arris(&self, a: &Point, b: &Point) -> bool {
        let (a, b) = (key(a), key(b));
        self.edges.get(&(a.min(b), a.max(b))).is_some_and(is_arris)
    }
}

fn is_arris(edge: &Edge) -> bool {
    let [Some(a), Some(b)] = edge.sides else {
        return false;
    };
    !edge.nonmanifold
        && a.forward != b.forward
        && edge
            .ends
            .iter()
            .chain([a.third, b.third].iter())
            .flatten()
            .all(|v| v.is_finite())
        && {
            let determinant =
                geometry_predicates::orient3d(edge.ends[0], edge.ends[1], a.third, b.third);
            determinant.is_finite() && determinant != 0.0
        }
}

/// Original cutter adjacency, captured before any vertex is welded. Every
/// copy of one coordinate therefore sees the same finite-edge certificate.
struct IncidentEdge {
    end: Point,
    thirds: [Point; 2],
}

pub(super) struct CutterEdges(FxHashMap<Key, Vec<IncidentEdge>>, bool);

impl CutterEdges {
    pub(super) fn new(cutter: &[Tri]) -> Result<Self, work::Exhausted> {
        let edges = Edges::new(cutter.iter())?;
        let mut at: FxHashMap<Key, Vec<IncidentEdge>> = FxHashMap::default();
        // Original triangle/edge encounter order is stable across pointer
        // widths; hash iteration must not choose budgeted early-exit order.
        for edge_key in &edges.order {
            work::spend(3)?;
            let edge = edges.edges.get(edge_key).expect("recorded original edge"); // edge certificate and at most two adjacency appends
            if !is_arris(edge) { continue; }
            let [a, b] = edge.ends;
            let [Some(first), Some(second)] = edge.sides else {
                // `is_arris` accepts only edges with both sides.
                unreachable!()
            };
            let thirds = [first.third, second.third];
            at.entry(key(&a))
                .or_default()
                .push(IncidentEdge { end: b, thirds });
            at.entry(key(&b))
                .or_default()
                .push(IncidentEdge { end: a, thirds });
        }
        Ok(Self(at, edges.closed_edge_incidence()))
    }

    pub(super) fn closed_edge_incidence(&self) -> bool {
        self.1
    }

    pub(super) fn contains(&self, v: &Point, a: &Point, b: &Point, face: &Tri) -> Result<bool, work::Exhausted> {
        let on_plane =
            |p: Point| geometry_predicates::orient3d(face[0], face[1], face[2], p) == 0.0;
        if let Some(ends) = self.0.get(&key(v)) {
            for edge in ends {
                work::spend(1)?;
                if on_segment(v, &edge.end, a)
                    && on_segment(v, &edge.end, b)
                    && on_plane(*v)
                    && on_plane(edge.end)
                    && edge.thirds.iter().any(|&p| on_plane(p)) { return Ok(true); }
            }
        }
        Ok(false)
    }
}

fn on_segment(a: &Point, b: &Point, p: &Point) -> bool {
    (0..3).all(|i| a[i].min(b[i]) <= p[i] && p[i] <= a[i].max(b[i]))
        && [(0, 1), (0, 2), (1, 2)].into_iter().all(|(i, j)| {
            geometry_predicates::orient2d([a[i], a[j]], [b[i], b[j]], [p[i], p[j]]) == 0.0
        })
}

#[cfg(test)]
#[path = "finite_tests.rs"]
mod tests;
