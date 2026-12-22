// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::{cross, dot, length, spend, sub, Triangle, Vec3, WELD};

#[derive(Clone, Copy)]
struct Bounds {
    min: Vec3,
    max: Vec3,
}

impl Bounds {
    fn intersects(self, other: Self) -> bool {
        (0..3).all(|i| self.min[i] <= other.max[i] + WELD && other.min[i] <= self.max[i] + WELD)
    }

    fn union(self, other: Self) -> Self {
        Self {
            min: std::array::from_fn(|i| self.min[i].min(other.min[i])),
            max: std::array::from_fn(|i| self.max[i].max(other.max[i])),
        }
    }
}

struct Patch {
    points: [Vec3; 3],
    triangle: usize,
    bounds: Bounds,
}

impl Patch {
    fn new(points: [Vec3; 3], triangle: usize) -> Self {
        let [a, b, c] = points;
        Self {
            points,
            triangle,
            bounds: Bounds {
                min: std::array::from_fn(|i| a[i].min(b[i]).min(c[i])),
                max: std::array::from_fn(|i| a[i].max(b[i]).max(c[i])),
            },
        }
    }

    // The caller verifies the seed plane. All upward triangles have a
    // nondegenerate XZ projection. Test both sets of separating axes.
    fn connects(&self, other: &Self) -> bool {
        let mut interior = true;
        for patch in [self, other] {
            for i in 0..3 {
                let a = patch.points[i];
                let d = sub(patch.points[(i + 1) % 3], a);
                let project = |p: Vec3| (p[0] - a[0]) * d[2] - (p[2] - a[2]) * d[0];
                let range = |p: &Patch| {
                    let [x, y, z] = p.points.map(project);
                    (x.min(y).min(z), x.max(y).max(z))
                };
                let (lo, hi) = range(self);
                let (min, max) = range(other);
                if hi <= min || max <= lo {
                    interior = false;
                }
            }
        }
        if interior {
            return true;
        }
        // Preserve welded patch and T-junction connectivity, excluding point contact.
        for i in 0..3 {
            let a = self.points[i];
            let b = self.points[(i + 1) % 3];
            let d = sub(b, a);
            let len = length(d);
            // Test exact collinear overlap on an original coordinate axis.
            // Projecting onto a normalized edge can round a shared endpoint
            // into a tiny positive overlap, incorrectly joining point contacts.
            let axis = if d[0].abs() >= d[2].abs() { 0 } else { 2 };
            for j in 0..3 {
                let start = other.points[j];
                let end = other.points[(j + 1) % 3];
                let c = sub(start, a);
                let e = sub(end, a);
                let (x, y) = (a[axis], b[axis]);
                let (u, v) = (start[axis], end[axis]);
                if x.min(y).max(u.min(v)) < x.max(y).min(u.max(v))
                    && cross(c, d) == [0.; 3] && cross(e, d) == [0.; 3]
                {
                    return true;
                }
                // Measure the shorter segment against the longer line in either order.
                // At a shared vertex allow only f32 angular noise, not a divergent wedge.
                let other_edge = sub(end, start);
                let other_len = length(other_edge);
                if len.min(other_len) <= WELD {
                    continue;
                }
                if (a == start || a == end || b == start || b == end)
                    && length(cross(d, other_edge)) > 2. * f64::from(f32::EPSILON) * len * other_len
                {
                    continue;
                }
                let (axis, span, from, to) = if len >= other_len {
                    (d.map(|v| v / len), len, c, e)
                } else {
                    (other_edge.map(|v| v / other_len), other_len, sub(a, start), sub(b, start))
                };
                if length(cross(from, axis)) > WELD || length(cross(to, axis)) > WELD {
                    continue;
                }
                let x = dot(from, axis);
                let y = dot(to, axis);
                if x.max(y).min(span) - x.min(y).max(0.) > WELD {
                    return true;
                }
            }
        }
        false
    }
}

struct Node {
    bounds: Bounds,
    children: Option<Box<[Node; 2]>>,
}

impl Node {
    fn build(patches: &mut [Patch]) -> Self {
        let bounds = patches
            .iter()
            .skip(1)
            .fold(patches[0].bounds, |bounds, patch| {
                bounds.union(patch.bounds)
            });
        let children = if patches.len() <= 8 {
            None
        } else {
            let axis = (0..3)
                .max_by(|&a, &b| {
                    (bounds.max[a] - bounds.min[a]).total_cmp(&(bounds.max[b] - bounds.min[b]))
                })
                .expect("three axes");
            let mid = patches.len() / 2;
            patches.select_nth_unstable_by(mid, |a, b| {
                (a.bounds.min[axis] + a.bounds.max[axis])
                    .total_cmp(&(b.bounds.min[axis] + b.bounds.max[axis]))
            });
            let (left, right) = patches.split_at_mut(mid);
            Some(Box::new([Self::build(left), Self::build(right)]))
        };
        Self { bounds, children }
    }

    fn query(
        &self,
        patches: &[Patch],
        patch: &Patch,
        used: &[bool],
        work: &mut usize,
        matches: &mut Vec<usize>,
    ) -> Result<(), String> {
        spend(work, 1)?;
        if !self.bounds.intersects(patch.bounds) {
            return Ok(());
        }
        if let Some(children) = &self.children {
            let (left, right) = patches.split_at(patches.len() / 2);
            children[0].query(left, patch, used, work, matches)?;
            children[1].query(right, patch, used, work, matches)?;
        } else {
            spend(work, patches.len())?;
            for candidate in patches {
                if !used[candidate.triangle]
                    && patch.bounds.intersects(candidate.bounds)
                    && patch.connects(candidate)
                {
                    matches.push(candidate.triangle);
                }
            }
        }
        Ok(())
    }
}

pub(super) struct PatchIndex {
    patches: Vec<Patch>,
    root: Option<Node>,
}

impl PatchIndex {
    pub(super) fn new(triangles: &[Triangle]) -> Self {
        let mut patches: Vec<_> = triangles
            .iter()
            .enumerate()
            .map(|(index, triangle)| Patch::new(triangle.points, index))
            .collect();
        let root = (!patches.is_empty()).then(|| Node::build(&mut patches));
        Self { patches, root }
    }

    pub(super) fn query(
        &self,
        points: [Vec3; 3],
        used: &[bool],
        work: &mut usize,
        matches: &mut Vec<usize>,
    ) -> Result<(), String> {
        if let Some(root) = &self.root {
            root.query(
                &self.patches,
                &Patch::new(points, usize::MAX),
                used,
                work,
                matches,
            )?;
        }
        Ok(())
    }
}
