// SPDX-License-Identifier: MPL-2.0
//! Cutters that are proven convex, and the two things that follow from it: what such a
//! cutter does not take away, and what it leaves of a part whose section it covers.
use super::{Bounds, V};
use crate::exact_topology::strict_closed_mesh;
use crate::mesh_check::winding;
use crate::processors::boolean::half_space_plan::HalfSpacePlan;
use crate::{Mesh, Point3, Vector3};

/// A cutter with more triangles is not examined. A round hole with 96 sides has 380.
const MAX_TRIANGLES: usize = 512;

pub(super) fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

pub(super) fn corner(mesh: &Mesh, index: usize) -> V {
    [0, 1, 2].map(|k| f64::from(mesh.positions[index * 3 + k]))
}

pub(super) fn triangle(mesh: &Mesh, t: usize) -> [V; 3] {
    [0, 1, 2].map(|k| corner(mesh, mesh.indices[t * 3 + k] as usize))
}

/// Not of unit length. Its length is twice the area.
pub(super) fn normal([a, b, c]: [V; 3]) -> V {
    let (u, v) = ([0, 1, 2].map(|k| b[k] - a[k]), [0, 1, 2].map(|k| c[k] - a[k]));
    [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
}

/// A closed convex solid.
#[derive(Debug)]
pub(crate) struct Convex {
    /// Outward normal and offset.
    faces: Vec<(V, f64)>,
    /// How far a corner lies outside a face at most. 0 for a box along the axes.
    loose: f64,
    /// A point inside it.
    middle: V,
}

impl Convex {
    /// `cutter`, if it is closed and has every corner behind every face, to within `slack`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn of(cutter: &Mesh, slack: f64) -> Option<Self> {
        if !(4..=MAX_TRIANGLES).contains(&cutter.triangle_count()) || !strict_closed_mesh(cutter) {
            return None;
        }
        let count = cutter.positions.len() / 3;
        let corners = || (0..count).map(|i| corner(cutter, i));
        let middle = corners().fold([0.0; 3], |sum, p| [0, 1, 2].map(|k| sum[k] + p[k] / count as f64));
        let mut solid = Self { faces: Vec::new(), loose: 0.0, middle };
        for t in 0..cutter.triangle_count() {
            let triangle = triangle(cutter, t);
            let n = normal(triangle);
            let length = dot(n, n).sqrt();
            // A sliver says nothing about its face, and the solid may end there.
            if length <= slack * slack {
                return None;
            }
            let mut n = n.map(|x| x / length);
            let mut offset = dot(n, triangle[0]);
            // The winding of the file does not matter: the middle is inside.
            if dot(n, middle) > offset {
                (n, offset) = (n.map(|x| -x), -offset);
            }
            if !solid.faces.iter().any(|(m, d)| dot(*m, n) > 1.0 - 1e-11 && (d - offset).abs() <= slack) {
                if offset - dot(n, middle) <= slack {
                    return None;
                }
                solid.loose = corners().fold(solid.loose, |most, p| most.max(dot(n, p) - offset));
                if solid.loose > slack {
                    return None;
                }
                solid.faces.push((n, offset));
            }
        }
        (solid.faces.len() >= 4).then_some(solid)
    }

    /// The part of this solid that `other` has as well. It has no middle of its own, so only
    /// [`Self::reaches`] and [`Self::holds`] can be asked of it.
    pub(super) fn with(mut self, other: &Self) -> Self {
        self.faces.extend_from_slice(&other.faces);
        self
    }

    pub(super) fn copy(&self) -> Self {
        Self { faces: self.faces.clone(), ..*self }
    }

    /// Whether `p` is inside once every face is moved out by `grow`.
    pub(super) fn holds(&self, p: V, grow: f64) -> bool {
        self.faces.iter().all(|(n, d)| d - dot(*n, p) + grow > 0.0)
    }

    /// Whether any of the triangle is inside once every face is moved out by `grow`.
    pub(super) fn reaches(&self, triangle: [V; 3], grow: f64) -> bool {
        reaches(&self.faces, triangle, grow)
    }

    /// Whether it is proven that this cutter takes nothing from `host`: no triangle of the
    /// host is in it, its middle lies outside, and the host is closed, so that outside means
    /// something. A skipped cut is on no record, so any doubt is a `false`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn misses(&self, host: &Mesh) -> bool {
        let count = host.triangle_count();
        if (0..count).any(|t| self.reaches(triangle(host, t), self.loose)) {
            return false;
        }
        let all: Vec<usize> = (0..count).collect();
        winding(&all, &|t| triangle(host, t), self.middle).abs() < 0.01 && strict_closed_mesh(host)
    }

    /// The faces beyond which `host` goes on, if the cutter covers it everywhere else: one
    /// at an end of a member, or two in the middle of it. What is left beyond them has to be
    /// in separate pieces: a notch has some of the host beyond two of its faces at once.
    /// The corners are compared as they are stored: a strip beside the cutter stays, however
    /// narrow. The faces have to be those of the cutter to within `slack`.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub(super) fn through(&self, host: &Mesh, slack: f64) -> Option<Vec<HalfSpacePlan>> {
        if self.loose > slack {
            return None;
        }
        let corners = host.positions.len() / 3;
        let some = |test: &dyn Fn(f64) -> bool, n: V| (0..corners).any(|i| test(dot(n, corner(host, i))));
        let beyond: Vec<_> = self.faces.iter().filter(|(n, d)| some(&|at| at > d - self.loose, *n)).collect();
        let covers = match beyond[..] {
            // A cutter that only stands against the end of the part covers nothing of it.
            [(n, d)] => some(&|at| at < d - self.loose, *n),
            [(a, from), (b, to)] => {
                let both = [(a.map(|x| -x), -from), (b.map(|x| -x), -to)];
                !(0..host.triangle_count()).any(|t| reaches(&both, triangle(host, t), self.loose))
            }
            _ => false,
        };
        covers.then(|| beyond.iter().map(|&&(n, d)| {
            // The clip keeps the side the normal points to.
            HalfSpacePlan::new(Point3::from(n.map(|x| x * d)), Vector3::from(n), true)
        }).collect())
    }
}

fn reaches(faces: &[(V, f64)], triangle: [V; 3], grow: f64) -> bool {
    let depth = |p: V, (n, d): &(V, f64)| d - dot(*n, p) + grow;
    if faces.iter().any(|face| triangle.iter().all(|&p| depth(p, face) <= 0.0)) {
        return false;
    }
    let mut left = triangle.to_vec();
    for face in faces {
        let ring = std::mem::take(&mut left);
        for (i, &p) in ring.iter().enumerate() {
            let q = ring[(i + 1) % ring.len()];
            let (a, b) = (depth(p, face), depth(q, face));
            if a > 0.0 {
                left.push(p);
            }
            if (a > 0.0) != (b > 0.0) {
                let near = [0, 1, 2].map(|k| p[k] + (q[k] - p[k]) * (a / (a - b)));
                // Exactly on a face along the axes, for a cutter that shares that face.
                let off = depth(near, face);
                left.push([0, 1, 2].map(|k| near[k] + face.0[k] * off));
            }
        }
        if left.len() < 3 {
            return false;
        }
    }
    true
}

/// Whether the boxes share no volume. They are compared as they are stored, so this is exact.
pub(super) fn apart((a_min, a_max): &Bounds, (b_min, b_max): &Bounds) -> bool {
    (0..3).any(|k| b_min[k] >= a_max[k] || b_max[k] <= a_min[k])
}

/// What is left of `host` beyond `planes`. `None` where that is not a closed solid.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn cut_through(host: &Mesh, planes: &[HalfSpacePlan]) -> Option<Mesh> {
    let mut left = Mesh::new();
    for plane in planes {
        let part = plane.clip(host).ok()?;
        if part.is_empty() || !strict_closed_mesh(&part) {
            return None;
        }
        left.merge(&part);
    }
    Some(left)
}
