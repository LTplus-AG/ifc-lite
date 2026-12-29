// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether an opening that has every corner of the host inside still leaves some of it.
//!
//! The corners prove that a convex opening covers the host. Another shape can have a notch
//! between them (#15296). A notch that reaches into the host brings a face of the opening
//! there, with host on the side of the face that is outside the opening. So this looks for
//! such a place. It runs only once every corner is inside, so ordinary openings never pay
//! for it.

use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::kernel::predicates::orient3d_explicit;
use crate::kernel::Sign;
use crate::math::aabb::Aabb3f32;
use crate::math::tol::{F32_ULP_SCALE, PARALLEL_EPS};
use crate::math::v3::{self, V3};
use crate::router::voids::geom::parity::{corner_inset, ParityRay, PARITY_RAY_DIR};
use crate::router::voids::geom::{mesh_point, point_inside_mesh_agreed};
use crate::Mesh;

/// Steps before the search gives up and the corners decide alone, as they did before
/// #15296. One step looks at one triangle. A count, so every target gives up on the same
/// meshes.
const MOST_STEPS: usize = 1 << 21;

/// Two directions that share no plane with each other or with an axis.
const DIRECTIONS: [V3; 2] = [PARITY_RAY_DIR, [-PARITY_RAY_DIR[1], PARITY_RAY_DIR[2], -PARITY_RAY_DIR[0]]];

/// Whether some of `host` lies outside `opening`, which has every corner of `host` inside.
///
/// A face of the opening on a face of the host is no notch, and the two can be a rounding
/// apart. So only a place deeper in the host than that counts, and deeper than the corners
/// are moved before they are tested: a thinner rest is no part of the host there either.
pub(super) fn opening_leaves_part(host: &Mesh, opening: &Mesh) -> bool {
    let bounds = Aabb3f32::from_positions(&host.positions);
    let (low, high) = (bounds.min.map(f64::from), bounds.max.map(f64::from));
    let reach = low.iter().chain(&high).fold(0.0_f64, |reach, c| reach.max(c.abs()));
    let depth = corner_inset(host) + SNAP_GRID + reach * F32_ULP_SCALE;

    let mut faces: Option<Vec<Face>> = None;
    let mut steps = 0usize;
    for triangle in triangles(opening) {
        let Some(normal) = unit_normal(&triangle) else { continue };
        let inner = (0..3).fold(triangle.to_vec(), |ring, k| {
            let above = part_beyond(&ring, |p| p[k] - low[k] - depth);
            part_beyond(&above, |p| high[k] - p[k] - depth)
        });
        if inner.is_empty() {
            continue;
        }
        // Cut along the host's faces, so that each piece is wholly inside or outside it,
        // and `depth` away from every face.
        let faces = faces.get_or_insert_with(|| triangles(host).filter_map(Face::new).collect());
        let mut pieces = vec![inner.clone()];
        for face in faces.iter() {
            steps += 1;
            if face.is_beside(&inner, depth) {
                continue;
            }
            steps += pieces.len();
            if steps > MOST_STEPS {
                return false;
            }
            pieces = pieces
                .iter()
                .flat_map(|piece| [1.0, -1.0].map(|side| part_beyond(piece, |p| side * face.distance(p) - depth)))
                .filter(|piece| !piece.is_empty())
                .collect();
        }
        for piece in &pieces {
            steps += 2 * (host.triangle_count() + opening.triangle_count());
            if steps > MOST_STEPS {
                return false;
            }
            let centre = v3::scale(piece.iter().fold([0.0; 3], |sum, &p| v3::add(sum, p)), 1.0 / piece.len() as f64);
            let a_side_is_free = [0.5, -0.5]
                .into_iter()
                .any(|side| is_outside(opening, v3::add(centre, v3::scale(normal, side * depth))));
            if a_side_is_free && point_inside_mesh_agreed(host, centre.into()) == Some(true) {
                return true;
            }
        }
    }
    false
}

/// A triangle of the host: its plane, and its bounds.
struct Face {
    normal: V3,
    offset: f64,
    low: V3,
    high: V3,
}

impl Face {
    fn new(corners: [V3; 3]) -> Option<Self> {
        let normal = unit_normal(&corners)?;
        let [a, b, c] = corners;
        Some(Self {
            normal,
            offset: v3::dot(normal, a),
            low: std::array::from_fn(|k| a[k].min(b[k]).min(c[k])),
            high: std::array::from_fn(|k| a[k].max(b[k]).max(c[k])),
        })
    }

    fn distance(&self, p: V3) -> f64 {
        v3::dot(self.normal, p) - self.offset
    }

    /// Whether the bounds of the triangle stay more than `depth` clear of `ring`.
    fn is_beside(&self, ring: &[V3], depth: f64) -> bool {
        (0..3).any(|k| {
            ring.iter().all(|p| p[k] > self.high[k] + depth) || ring.iter().all(|p| p[k] < self.low[k] - depth)
        })
    }
}

fn triangles(mesh: &Mesh) -> impl Iterator<Item = [V3; 3]> + '_ {
    mesh.indices.chunks_exact(3).filter_map(move |t| {
        let corner = |i: usize| mesh_point(mesh, t[i]).map(V3::from);
        Some([corner(0)?, corner(1)?, corner(2)?])
    })
}

/// `None` for a triangle without area.
fn unit_normal([a, b, c]: &[V3; 3]) -> Option<V3> {
    v3::normalize(v3::tri_normal(*a, *b, *c), 0.0)
}

/// The part of a convex `ring` where `beyond` is not negative. Empty when none is left.
fn part_beyond(ring: &[V3], beyond: impl Fn(V3) -> f64) -> Vec<V3> {
    let mut kept = Vec::with_capacity(ring.len() + 1);
    for (i, &a) in ring.iter().enumerate() {
        let b = ring[(i + 1) % ring.len()];
        let (from, to) = (beyond(a), beyond(b));
        if from >= 0.0 {
            kept.push(a);
        }
        if (from >= 0.0) != (to >= 0.0) {
            kept.push(v3::add(a, v3::scale(v3::sub(b, a), from / (from - to))));
        }
    }
    if kept.len() < 3 {
        kept.clear();
    }
    kept
}

/// Whether both rays from `point` leave `mesh` as often as they enter it. Counting the
/// crossings alone would also call it outside where two parts of an opening overlap.
fn is_outside(mesh: &Mesh, point: V3) -> bool {
    DIRECTIONS.iter().all(|&dir| {
        let ray = ParityRay::new(point, dir, PARALLEL_EPS);
        let turns = triangles(mesh).filter(|t| ray.crosses(t)).map(|[a, b, c]| {
            if orient3d_explicit(a, b, c, point) == Sign::Positive { 1 } else { -1 }
        });
        turns.sum::<i32>() == 0
    })
}
