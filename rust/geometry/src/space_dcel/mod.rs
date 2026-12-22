// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! # Persistent, editable space topology (DCEL)
//!
//! Cohesive submodules:
//! - `arrangement` — 2D segment snapping, T-junctions, and intersection splitting
//! - `build` — plate construction (`build`, `build_from_wall_rects`) and `add_face`
//! - `edits` — local pointer-surgery edits (`drag_vertex`, `split_*`, `merge_faces`, `dissolve_vertex`)
//! - `remove` — spur/edge deletion and orphan pruning
//! - `ring_limit` — the vertex limit on one room ring and the checks that enforce it
//! - `queries` — room iteration, outlines, wall-thickness offsets, hit-testing
//! - `walk` / `geom2d` — half-edge iterators and 2D polygon predicates
//!
//! ## Conventions
//!
//! - Interior (room) faces wind **CCW** (signed area > 0). The unbounded
//!   exterior winds **CW** and is flagged [`Face::is_outer`].
//! - A half-edge's [`HalfEdge::face`] is the face on its **left**.
//! - Every id is stable (tombstoned, never reused) across edits.

mod arrangement;
mod build;
mod edits;
mod geom2d;
mod queries;
mod remove;
mod ring_limit;
mod walk;
#[cfg(test)]
mod non_finite_tests;
#[cfg(test)]
mod ring_limit_tests;
#[cfg(test)]
mod tests;

use crate::math::v2::shoelace2_edges;
use geom2d::{is_simple_polygon, polygon_area};
use walk::{FaceWalk, VertexFan};

pub use ring_limit::MAX_FACE_VERTICES;

/// Stable handle to a vertex. Survives edits; never reused after tombstoning.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct VertexId(pub u32);

/// Stable handle to a directed half-edge.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct HalfEdgeId(pub u32);

/// Stable handle to a face (a room, or the unbounded exterior).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct FaceId(pub u32);

/// An input wall-axis segment tagged with the IFC element it came from.
#[derive(Debug, Clone, Copy)]
pub struct InputSegment {
    pub a: [f64; 2],
    pub b: [f64; 2],
    pub source_element: Option<u32>,
    /// Half the source wall's thickness (metres). `0.0` = centreline only.
    pub half_thickness: f64,
}

impl InputSegment {
    pub fn new(a: [f64; 2], b: [f64; 2], source_element: Option<u32>) -> Self {
        Self { a, b, source_element, half_thickness: 0.0 }
    }

    /// Builder: set the half-thickness (metres) carried to derived half-edges.
    pub fn with_half_thickness(mut self, half_thickness: f64) -> Self {
        self.half_thickness = half_thickness;
        self
    }
}

/// Tuning for the arrangement pass (distances in caller's length units, metres).
#[derive(Debug, Clone, Copy)]
pub struct BuildOptions {
    /// Endpoints closer than this merge to one vertex; T-junction snap radius.
    pub snap_tolerance: f64,
    /// Faces below this absolute area are discarded as slivers.
    pub min_area: f64,
}

impl Default for BuildOptions {
    fn default() -> Self {
        Self { snap_tolerance: 0.1, min_area: 0.5 }
    }
}

#[derive(Debug, Clone)]
struct Vertex {
    pos: [f64; 2],
    /// One outgoing half-edge, or `None` once isolated/tombstoned.
    outgoing: Option<HalfEdgeId>,
    alive: bool,
}

#[derive(Debug, Clone)]
struct HalfEdge {
    origin: VertexId,
    twin: HalfEdgeId,
    next: HalfEdgeId,
    prev: HalfEdgeId,
    face: FaceId,
    /// The IFC element this edge bounds, propagated from the input segment.
    source_element: Option<u32>,
    /// Half the source wall's thickness (metres); both twins carry the same value.
    half_thickness: f64,
    alive: bool,
}

#[derive(Debug, Clone)]
struct Face {
    /// One boundary half-edge, or `None` once tombstoned.
    half_edge: Option<HalfEdgeId>,
    is_outer: bool,
    /// Classified ONCE at build and carried through edits (never re-derived).
    is_room: bool,
    floor_z: f64,
    ceiling_z: f64,
    non_planar_ceiling: bool,
    alive: bool,
}

/// A face touched by an edit, with enough geometry for the caller to
/// re-render it without re-querying the whole plate.
#[derive(Debug, Clone, PartialEq)]
pub struct FacePatch {
    pub face: FaceId,
    /// CCW outline; the first vertex is **not** repeated.
    pub outline: Vec<[f64; 2]>,
    pub area: f64,
    /// `false` when the edit left the face self-intersecting or degenerate.
    pub simple: bool,
}

/// Errors an edit op can reject with.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EditError {
    /// A referenced id is tombstoned or out of range.
    StaleHandle,
    /// `split_face`: the two vertices aren't both on the target face.
    VerticesNotOnFace,
    /// `split_face`: the two endpoints are the same or already adjacent.
    DegenerateCut,
    /// `merge_faces`: the edge borders the exterior.
    BordersExterior,
    /// `merge_faces`: both sides are the same face (bridge edge).
    BridgeEdge,
    /// `dissolve_vertex`: the vertex isn't a simple degree-2 node.
    VertexNotDissolvable,
    /// `add_face`: fewer than 3 points, self-intersecting, or near-zero area.
    InvalidPolygon,
    /// `drag_vertex` / `split_edge` / `add_face`: NaN or infinite coordinate (#7674).
    NonFiniteCoordinate,
    /// `add_face` / `split_edge` / `merge_faces` / `remove_edge`: a room ring
    /// would have more than [`MAX_FACE_VERTICES`] vertices (#14200).
    TooManyVertices,
}

/// Admission check for edit ops' coordinates (#7674).
fn check_finite(coords: &[f64]) -> Result<(), EditError> {
    if coords.iter().all(|c| c.is_finite()) {
        Ok(())
    } else {
        Err(EditError::NonFiniteCoordinate)
    }
}

/// The persistent floor-plate topology. See the module docs.
#[derive(Debug, Clone)]
pub struct SpacePlate {
    vertices: Vec<Vertex>,
    half_edges: Vec<HalfEdge>,
    faces: Vec<Face>,
    /// Wall footprint rectangles (set only by `build_from_wall_rects`).
    wall_rects: Vec<[[f64; 2]; 4]>,
}

const EPS: f64 = 1e-9;
/// Perpendicular-distance threshold (metres) for redundant collinear degree-2 nodes.
const EPS_COLL: f64 = 1e-6;

impl SpacePlate {
    fn dest(&self, h: HalfEdgeId) -> VertexId {
        self.half_edges[self.half_edges[h.0 as usize].twin.0 as usize].origin
    }

    /// Walk the face cycle starting at its anchor half-edge.
    fn face_half_edges(&self, face: FaceId) -> FaceWalk<'_> {
        let start = self
            .faces
            .get(face.0 as usize)
            .filter(|f| f.alive)
            .and_then(|f| f.half_edge);
        FaceWalk::new(self, start)
    }

    /// Outgoing half-edges around a vertex (via twin/next), live only.
    fn outgoing_half_edges(&self, v: VertexId) -> impl Iterator<Item = HalfEdgeId> + '_ {
        let start = self.vertices[v.0 as usize].outgoing;
        VertexFan::new(self, start)
    }

    fn signed_area_of_cycle(&self, cycle: &[HalfEdgeId]) -> f64 {
        let edges = cycle.iter().map(|&h| {
            let p = self.vertices[self.half_edges[h.0 as usize].origin.0 as usize].pos;
            let q = self.vertices[self.dest(h).0 as usize].pos;
            (p, q)
        });
        shoelace2_edges(edges) * 0.5
    }

    fn check_face(&self, face: FaceId) -> Result<(), EditError> {
        match self.faces.get(face.0 as usize) {
            Some(f) if f.alive && !f.is_outer => Ok(()),
            Some(_) => Err(EditError::StaleHandle),
            None => Err(EditError::StaleHandle),
        }
    }

    /// Ensure `v.outgoing` doesn't point at tombstoned `dead`; pick any
    /// surviving outgoing edge or isolate the vertex.
    fn repair_vertex_outgoing(&mut self, v: VertexId, dead: HalfEdgeId) {
        if self.vertices[v.0 as usize].outgoing != Some(dead) {
            return;
        }
        let replacement = (0..self.half_edges.len())
            .map(|i| HalfEdgeId(i as u32))
            .find(|h| {
                let he = &self.half_edges[h.0 as usize];
                he.alive && he.origin == v && *h != dead
            });
        self.vertices[v.0 as usize].outgoing = replacement;
        if replacement.is_none() {
            self.vertices[v.0 as usize].alive = false;
        }
    }

    /// Ensure `f`'s anchor half-edge is a live half-edge that still belongs to `f`.
    fn reanchor_face_if_dead(&mut self, f: FaceId) {
        let fi = f.0 as usize;
        if fi >= self.faces.len() || !self.faces[fi].alive {
            return;
        }
        let ok = matches!(
            self.faces[fi].half_edge,
            Some(h) if self.half_edges[h.0 as usize].alive && self.half_edges[h.0 as usize].face == f
        );
        if ok {
            return;
        }
        let replacement = (0..self.half_edges.len())
            .map(|i| HalfEdgeId(i as u32))
            .find(|h| {
                let he = &self.half_edges[h.0 as usize];
                he.alive && he.face == f
            });
        self.faces[fi].half_edge = replacement;
        if replacement.is_none() {
            self.faces[fi].alive = false;
        }
    }

    fn face_patch(&self, face: FaceId) -> FacePatch {
        let outline = self.face_outline(face);
        let area = polygon_area(&outline).abs();
        let simple = is_simple_polygon(&outline);
        FacePatch { face, outline, area, simple }
    }
}
