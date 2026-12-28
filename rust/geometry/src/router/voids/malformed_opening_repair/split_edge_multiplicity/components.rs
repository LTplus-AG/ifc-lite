// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A flap triangulated differently on either side has no repeated triangle,
//! yet encloses nothing. Check shells separately so a real solid elsewhere
//! cannot supply the missing volume. Only reached after the split-edge caps.

use super::{
    build_edge_seg, mesh_point, segments_collinearly_overlap, sort_indices, UNMATCHED_PAIR_TOL,
};
use crate::math::v3::{add, cross, dot, norm, sub, tri_normal, V3};
use crate::{Mesh, UnionFind};

struct Face {
    points: [V3; 3],
    normal: V3, // winding and twice the area, never the shading normal
}

impl Face {
    fn new(mesh: &Mesh, tri: &[u32]) -> Option<Self> {
        // A cyclic permutation must use the same subtraction order.
        let mut indices = [tri[0], tri[1], tri[2]];
        if indices[1] < indices[0] && indices[1] < indices[2] {
            indices.rotate_left(1);
        } else if indices[2] < indices[0] {
            indices.rotate_right(1);
        }
        let [a, b, c] = indices.map(|i| mesh_point(mesh, i64::from(i)));
        let points = [a?, b?, c?];
        Some(Self {
            points,
            normal: tri_normal(points[0], points[1], points[2]),
        })
    }

    // Project per-axis f32 storage uncertainty onto the plane normal.
    // A large translation along the plane need not hide a thin solid.
    fn projected_half_ulp(&self) -> f64 {
        let [a, b, c] = self.points;
        let magnitude = std::array::from_fn(|i| a[i].abs().max(b[i].abs()).max(c[i].abs()));
        dot(self.normal.map(f64::abs), half_ulp(magnitude))
    }

    // The determinant is six times the signed volume of (a,b,c,p).
    // Its derivative at each vertex is the opposite double-area normal,
    // up to sign. This includes the uncertainty in the plane itself, even
    // when a small altitude makes a unit normal unreliable.
    fn contains_point(&self, p: V3, seam: f64) -> bool {
        let [a, b, c] = self.points;
        let det = dot(self.normal, sub(p, a)).abs();
        if det == 0.0 || self.points.contains(&p) {
            return true;
        }
        let [ea, eb, ec, ep] = [a, b, c, p].map(half_ulp);
        let linear = dot(tri_normal(b, c, p).map(f64::abs), ea)
            + dot(tri_normal(a, c, p).map(f64::abs), eb)
            + dot(tri_normal(a, b, p).map(f64::abs), ec)
            + dot(self.normal.map(f64::abs), ep);

        // Expand the three edge vectors about a. Bound terms involving
        // two or three errors by the products of their lengths.
        let [u, v, w] = [b, c, p].map(|q| norm(sub(q, a)));
        let [du, dv, dw] = [eb, ec, ep].map(|e| norm(add(ea, e)));
        let higher = du * dv * w + du * v * dw + u * dv * dw + du * dv * dw;
        let roundoff = 16.0 * f64::EPSILON * u * v * w;
        det <= (linear + higher + roundoff).max(seam * norm(self.normal))
    }

    // The three signed subareas are unchanged by projecting p along the
    // triangle normal. Include the boundary, even on a shared diagonal.
    fn covers_projection(&self, p: V3) -> bool {
        let [a, b, c] = self.points;
        dot(self.normal, tri_normal(a, b, p)) >= 0.0
            && dot(self.normal, tri_normal(b, c, p)) >= 0.0
            && dot(self.normal, tri_normal(c, a, p)) >= 0.0
    }

    fn contains_face(&self, other: &Self, seam: f64) -> bool {
        other.points.iter().all(|&p| self.contains_point(p, seam))
    }
}

// Half the wider adjacent f32 spacing at a stored coordinate. At the
// largest finite value use the finite neighbour. This also covers zero.
fn half_ulp(p: V3) -> V3 {
    p.map(|value| {
        let x = (value as f32).abs();
        let step = if x == f32::MAX {
            x - x.next_down()
        } else {
            x.next_up() - x
        };
        0.5 * f64::from(step)
    })
}

#[derive(Default)]
struct Patch {
    members: Vec<usize>,
    ring: Vec<usize>,
    plane: usize,
}

impl Patch {
    fn include(&mut self, i: usize, faces: &[Face]) {
        let area = |j: usize| dot(faces[j].normal, faces[j].normal);
        if self.members.is_empty() || area(i) > area(self.plane) {
            self.plane = i;
        }
        self.members.push(i);
    }

    fn contains_patch(&self, other: &Self, faces: &[Face], seam: f64) -> bool {
        let plane = &faces[self.plane];
        if !other
            .members
            .iter()
            .all(|&i| plane.contains_face(&faces[i], seam))
        {
            return false;
        }
        // A kink above this patch can reveal a lifted tip. A sloping
        // continuation outside its footprint says nothing about the fold.
        other.ring.iter().all(|&i| {
            faces[i].points.iter().all(|&p| {
                plane.contains_point(p, seam)
                    || !self
                        .members
                        .iter()
                        .chain(&self.ring)
                        .any(|&j| faces[j].covers_projection(p))
            })
        })
    }
}

// A short subdivision next to a ridge may fit the opposite plane within
// rounding even when the full patch does not. Use each patch's largest
// triangle as a reference and require both extents to agree.
fn has_fold(
    faces: &[Face],
    mut patches: UnionFind,
    contacts: &[(usize, usize, f64)],
    neighbors: &[(usize, usize)],
) -> bool {
    if contacts.is_empty() {
        return false;
    }
    let mut groups: Vec<Patch> = (0..faces.len()).map(|_| Patch::default()).collect();
    for i in 0..faces.len() {
        groups[patches.find(i as u32) as usize].include(i, faces);
    }
    // An interior kink can isolate the one triangle that looks flat across
    // the ridge. Check the next ring of nearly parallel faces too, without
    // changing the reference plane or propagating around a curved surface.
    for &(i, j) in neighbors {
        let (x, y) = (patches.find(i as u32), patches.find(j as u32));
        if x != y {
            groups[x as usize].ring.push(j);
            groups[y as usize].ring.push(i);
        }
    }
    // Different split intervals can have different measured offsets.
    let mut seen = std::collections::BTreeSet::new();
    contacts.iter().any(|&(i, j, seam)| {
        let (x, y) = (patches.find(i as u32), patches.find(j as u32));
        if !seen.insert((x.min(y), x.max(y), seam.to_bits())) {
            return false;
        }
        let (a, b) = (&groups[x as usize], &groups[y as usize]);
        a.contains_patch(b, faces, seam) && b.contains_patch(a, faces, seam)
    })
}

// Use only the offset actually present at this split. An exact midpoint
// contributes zero, even when the long edge is oblique. Distance to the
// supporting line is convex along the shorter segment.
fn seam_offset(a: &super::EdgeSeg, b: &super::EdgeSeg) -> f64 {
    let (long, short) = if a.len >= b.len { (a, b) } else { (b, a) };
    let axis = sub(long.b, long.a);
    let offset = |p| norm(cross(sub(p, long.a), axis)) / norm(axis);
    offset(short.a).max(offset(short.b)).min(super::WELD_TOL)
}

/// Join faces across edges, never just a common vertex. A half-edge is the
/// offset of its first index in the triangle buffer.
fn shells(mesh: &Mesh, faces: &[Face]) -> Option<UnionFind> {
    let mut sets = UnionFind::new(faces.len());
    let mut patches = UnionFind::new(faces.len());
    let mut contacts = Vec::new();
    let mut neighbors = Vec::new();
    let mut join = |i: usize, j: usize, seam: f64| {
        sets.union(i as u32, j as u32);
        let (a, b) = (&faces[i], &faces[j]);
        let facing = dot(a.normal, b.normal);
        if facing > 0.0 {
            if a.contains_face(b, 0.0) && b.contains_face(a, 0.0) {
                patches.union(i as u32, j as u32);
            } else if facing >= super::COINCIDENT_MIN_COS * norm(a.normal) * norm(b.normal) {
                neighbors.push((i, j));
            }
        } else if facing < 0.0 && a.contains_face(b, seam) && b.contains_face(a, seam) {
            contacts.push((i, j, seam));
        }
    };
    let endpoints = |i: usize| {
        let next = if i % 3 == 2 { i - 2 } else { i + 1 };
        (mesh.indices[i], mesh.indices[next])
    };
    let key = |i| {
        let (a, b) = endpoints(i);
        (a.min(b), a.max(b))
    };
    let mut order: Vec<_> = (0..mesh.indices.len()).collect();
    sort_indices(&mut order, &|i, j| key(i).cmp(&key(j)));

    // Each direction occurs at most once. At most 64 single
    // uses need geometric comparison against opposite split intervals.
    let mut split: Vec<(super::EdgeSeg, usize)> = Vec::new();
    for group in order.chunk_by(|&i, &j| key(i) == key(j)) {
        match *group {
            [i, j] => join(i / 3, j / 3, 0.0),
            [i] => {
                let (a, b) = endpoints(i);
                let edge = build_edge_seg(mesh, i64::from(a), i64::from(b), false)?;
                let face = i / 3;
                for (other, peer) in &split {
                    if segments_collinearly_overlap(&edge, other, UNMATCHED_PAIR_TOL, false) {
                        join(face, *peer, seam_offset(&edge, other));
                    }
                }
                split.push((edge, face));
            }
            _ => return None,
        }
    }
    (!has_fold(faces, patches, &contacts, &neighbors)).then_some(sets)
}

#[derive(Clone, Default)]
struct Shell {
    origin: V3,
    volume: f64,
    normal: V3,
    volume_scale: f64,
    normal_scale: V3,
    storage_noise: f64,
    terms: usize,
}

impl Shell {
    fn include(&mut self, face: &Face) {
        if self.terms == 0 {
            self.origin = face.points[0];
        }
        let [a, b, c] = face.points.map(|p| sub(p, self.origin));
        let [p, q, r] = face.points;
        let (u, v) = (sub(q, p), sub(r, p));
        self.normal = add(self.normal, face.normal);
        // Each oriented double area contributes its projected half-step in
        // the same units as sixfold volume. Use the actual f32 binade.
        self.storage_noise += face.projected_half_ulp();
        for (x, y, z) in [(0, 1, 2), (1, 2, 0), (2, 0, 1)] {
            let positive = a[x] * b[y] * c[z];
            let negative = a[x] * b[z] * c[y];
            self.volume += positive - negative;
            self.volume_scale += positive.abs() + negative.abs();
            self.normal_scale[x] += (u[y] * v[z]).abs() + (u[z] * v[y]).abs();
            self.terms += 1;
        }
    }

    fn has_volume_at(&self, point: V3) -> bool {
        // Six times signed volume is affine in the anchor. A rounded
        // split seam can leave a nonzero normal sum. Require the same
        // strict sign over all vertices, including the original anchor.
        let offset = sub(point, self.origin);
        let shifted = self.volume - dot(offset, self.normal);
        let scale = self.volume_scale + dot(offset.map(f64::abs), self.normal_scale);
        let margin = self.storage_noise + (self.terms as f64 + 16.0) * f64::EPSILON * scale;
        if self.volume > 0.0 {
            shifted > margin
        } else {
            shifted < -margin
        }
    }
}

pub(super) fn shells_have_volume_without_flat_folds(mesh: &Mesh) -> bool {
    let Some(faces) = mesh
        .indices
        .chunks_exact(3)
        .map(|tri| Face::new(mesh, tri))
        .collect::<Option<Vec<_>>>()
    else {
        return false;
    };
    let Some(mut sets) = shells(mesh, &faces) else {
        return false;
    };
    let mut sums = vec![Shell::default(); faces.len()];
    for (i, face) in faces.iter().enumerate() {
        sums[sets.find(i as u32) as usize].include(face);
    }
    faces.iter().enumerate().all(|(i, face)| {
        let shell = &sums[sets.find(i as u32) as usize];
        face.points.iter().all(|&p| shell.has_volume_at(p))
    })
}
