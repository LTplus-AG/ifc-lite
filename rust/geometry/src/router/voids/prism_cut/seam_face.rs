// SPDX-License-Identifier: MPL-2.0
//! Keep the diagonal of a subdivided face off existing material-interface edges.
use super::Mesh;
use crate::kernel::{predicates::orient3d_explicit, Sign};
use crate::math::v3::{cross, dot, normalize, sub};
use crate::mesh_check::{Degenerate, EdgeLedger, Key3, VertexKey};
use rustc_hash::FxHashSet;
use std::ops::Range;

type Edges = FxHashSet<(Key3, Key3)>;

pub(super) struct Conflicts<'a> {
    increased: [(VertexKey, Edges); 2],
    existing: [(VertexKey, &'a EdgeLedger); 2],
}

impl Conflicts<'_> {
    /// An open boundary cannot be fixed by changing an interior diagonal.
    pub(super) fn between<'a>(
        mesh: &Mesh,
        prior: [(VertexKey, &'a EdgeLedger); 2],
    ) -> Option<Conflicts<'a>> {
        let excess = |(key, before)| {
            let after = EdgeLedger::build(mesh, key, Degenerate::SkipTriangle);
            (!after.is_empty() && after.directed_closed())
                .then(|| (key, after.increased_overuse_edges(before).collect()))
        };
        Some(Conflicts {
            increased: [excess(prior[0])?, excess(prior[1])?],
            existing: prior,
        })
    }

    pub(super) fn is_empty(&self) -> bool {
        self.increased.iter().all(|(_, edges)| edges.is_empty())
    }

    fn contains(&self, a: [f32; 3], b: [f32; 3]) -> bool {
        self.increased.iter().any(|(key, edges)| {
            let (Some(a), Some(b)) = (key.point(a), key.point(b)) else {
                return false;
            };
            edges.contains(&(a.min(b), a.max(b)))
        })
    }

    fn splits_existing_edge(&self, point: [f32; 3]) -> bool {
        self.existing.iter().any(|(key, ledger)| {
            let Some(point) = key.point(point) else {
                return false;
            };
            ledger
                .edges()
                .any(|(a, b)| strictly_between(*key, point, a, b))
        })
    }

    pub(super) fn retriangulate(&self, mut mesh: Mesh, fans: &[Range<usize>]) -> Option<Mesh> {
        let restored_set = mesh.restored_index_set();
        let mut new_restored = Vec::new();
        let previous = std::mem::take(&mut mesh.indices);
        let mut next = Vec::with_capacity(previous.len());
        let mut cursor = 0;
        for range in fans {
            let fan = &previous[range.clone()];
            let apex = triple(&mesh.positions, fan[0]);
            // The first and last spokes are boundary edges. Each other spoke
            // occurs as the second index of a child after the first child.
            if !fan
                .chunks_exact(3)
                .skip(1)
                .any(|t| self.contains(apex, triple(&mesh.positions, t[1])))
            {
                continue;
            }
            if let Some(ref set) = restored_set {
                let dst = next.len() / 3;
                let src = cursor / 3;
                for t in src..range.start / 3 {
                    if set.contains(&(t as u32)) {
                        new_restored.push((dst + (t - src)) as u32);
                    }
                }
            }
            next.extend_from_slice(&previous[cursor..range.start]);
            let fan_out_start = (next.len() / 3) as u32;
            interior_fan(self, &mut mesh, fan, &mut next)?;
            if let Some(ref set) = restored_set {
                if (range.start / 3..range.end / 3).any(|t| set.contains(&(t as u32))) {
                    new_restored.extend(fan_out_start..(next.len() / 3) as u32);
                }
            }
            cursor = range.end;
        }
        if cursor == 0 {
            return None;
        }
        if let Some(ref set) = restored_set {
            let dst = next.len() / 3;
            let src = cursor / 3;
            for t in src..previous.len() / 3 {
                if set.contains(&(t as u32)) {
                    new_restored.push((dst + (t - src)) as u32);
                }
            }
        }
        next.extend_from_slice(&previous[cursor..]);
        mesh.indices = next;
        if restored_set.is_some() {
            mesh.restored_needles = new_restored;
        }
        Some(mesh)
    }
}

fn triple(values: &[f32], i: u32) -> [f32; 3] {
    let start = i as usize * 3;
    [values[start], values[start + 1], values[start + 2]]
}

/// Preserve inclined rim centers and keep planar centers off paired edges.
fn interior_fan(
    conflicts: &Conflicts<'_>,
    mesh: &mut Mesh,
    fan: &[u32],
    indices: &mut Vec<u32>,
) -> Option<()> {
    let corners = [fan[0], fan[1], *fan.last()?];
    let pos = |i| triple(&mesh.positions, i).map(f64::from);
    let [a, b, c] = corners.map(pos);
    let planar = |q| orient3d_explicit(a, b, c, q) == Sign::Zero;
    let centroid = [0, 1, 2].map(|k| ((a[k] + b[k] + c[k]) / 3.0) as f32);
    let (center, normal_corners) = if fan.chunks_exact(3).all(|t| planar(pos(t[2]))) {
        let center = [
            [1.0 / 3.0, 1.0 / 3.0],
            [1.0 / 6.0, 1.0 / 3.0],
            [0.5, 1.0 / 3.0],
            [1.0 / 6.0, 0.5],
            [3.0 / 12.0, 2.0 / 12.0],
            [7.0 / 12.0, 3.0 / 12.0],
            [2.0 / 12.0, 7.0 / 12.0],
        ]
        .into_iter()
        .enumerate()
        .map(|(i, [weight_b, weight_c])| {
            if i == 0 {
                centroid
            } else {
                [0, 1, 2]
                    .map(|k| (a[k] + (b[k] - a[k]) * weight_b + (c[k] - a[k]) * weight_c) as f32)
            }
        })
        .find(|center| center_is_safe(conflicts, mesh, fan, corners, *center, planar))?;
        (center, corners)
    } else {
        // One interior rim point makes a two-facet crease with a shared apex.
        if fan.len() != 6 {
            return None;
        }
        let rim = [corners[0], corners[1], fan[2], corners[2]];
        let (center, sample) = super::inclined_seam::center(rim.map(pos))?;
        if conflicts.splits_existing_edge(center) {
            return None;
        }
        (center, sample.map(|j| rim[j]))
    };
    let p = center.map(f64::from);
    let face = cross(sub(b, a), sub(c, a));
    let index = u32::try_from(mesh.vertex_count()).ok()?;
    let mut left = corners[0];
    for right in [corners[1]]
        .into_iter()
        .chain(fan.chunks_exact(3).map(|t| t[2]))
        .chain([corners[0]])
    {
        let (u, v) = (pos(left), pos(right));
        if dot(cross(sub(u, p), sub(v, p)), face) <= 0.0 {
            return None;
        }
        indices.extend([index, left, right]);
        left = right;
    }
    if mesh.normals.len() == mesh.positions.len() {
        let [a, b, c] = normal_corners.map(|i| triple(&mesh.normals, i).map(f64::from));
        let n = normalize(
            [0, 1, 2].map(|k| a[k] + b[k] + c[k]),
            crate::math::tol::DIRECTION_MIN_LEN,
        );
        mesh.normals.extend(n.unwrap_or(a).map(|v| v as f32));
    }
    mesh.positions.extend(center);
    Some(())
}

fn center_is_safe(
    conflicts: &Conflicts<'_>,
    mesh: &Mesh,
    fan: &[u32],
    corners: [u32; 3],
    center: [f32; 3],
    planar: impl Fn([f64; 3]) -> bool,
) -> bool {
    let pos = |i| triple(&mesh.positions, i).map(f64::from);
    let p = center.map(f64::from);
    if !planar(p) || conflicts.splits_existing_edge(center) {
        return false;
    }
    let [a, b, c] = corners.map(pos);
    let face = cross(sub(b, a), sub(c, a));
    let mut left = corners[0];
    for right in [corners[1]]
        .into_iter()
        .chain(fan.chunks_exact(3).map(|t| t[2]))
        .chain([corners[0]])
    {
        if dot(cross(sub(pos(left), p), sub(pos(right), p)), face) <= 0.0 {
            return false;
        }
        left = right;
    }
    true
}

fn strictly_between(key: VertexKey, p: Key3, a: Key3, b: Key3) -> bool {
    match key {
        VertexKey::GridDiv(_) | VertexKey::GridMul(_) => {
            let d = std::array::from_fn::<_, 3, _>(|i| i128::from(b[i]) - i128::from(a[i]));
            let q = std::array::from_fn::<_, 3, _>(|i| i128::from(p[i]) - i128::from(a[i]));
            let difference = |i: usize, j: usize, k: usize, l: usize| {
                d[i].checked_mul(q[j])?.checked_sub(d[k].checked_mul(q[l])?)
            };
            let (Some(x), Some(y), Some(z)) = (
                difference(1, 2, 2, 1),
                difference(2, 0, 0, 2),
                difference(0, 1, 1, 0),
            ) else {
                return false;
            };
            let along = (0..3).try_fold(0i128, |sum, i| sum.checked_add(d[i].checked_mul(q[i])?));
            let length2 = (0..3).try_fold(0i128, |sum, i| sum.checked_add(d[i].checked_mul(d[i])?));
            let (Some(along), Some(length2)) = (along, length2) else {
                return false;
            };
            [x, y, z] == [0; 3] && 0 < along && along < length2
        }
        VertexKey::Bits | VertexKey::BitsZeroFolded => {
            let decode = |point: Key3| point.map(|bits| f64::from(f32::from_bits(bits as u32)));
            let (p, a, b) = (decode(p), decode(a), decode(b));
            let d = sub(b, a);
            let q = sub(p, a);
            let along = dot(d, q);
            let length2 = dot(d, d);
            cross(d, q) == [0.0; 3] && 0.0 < along && along < length2
        }
        VertexKey::Index => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use nalgebra::{Point3, Vector3};

    #[test]
    fn issue_11911_fan_centre_stays_off_a_paired_material_edge() {
        let mut mesh = Mesh::new();
        for [x, y, z] in [
            [0.0, 0.0, 0.0],
            [3.0, 0.0, 0.0],
            [1.5, 1.5, 0.0],
            [0.0, 3.0, 0.0],
        ] {
            mesh.add_vertex(Point3::new(x, y, z), Vector3::zeros());
        }
        mesh.add_triangle(0, 1, 2);
        mesh.add_triangle(0, 2, 3);

        let keys = [VertexKey::BitsZeroFolded, VertexKey::GridMul(1.0e3)];
        let prior = keys.map(|key| EdgeLedger::build(&mesh, key, Degenerate::SkipTriangle));
        let increased = keys.map(|key| {
            let a = key.point([0.0, 0.0, 0.0]).unwrap();
            let m = key.point([1.5, 1.5, 0.0]).unwrap();
            (key, [(a.min(m), a.max(m))].into_iter().collect())
        });
        let existing = [(keys[0], &prior[0]), (keys[1], &prior[1])];
        let conflicts = Conflicts {
            increased,
            existing,
        };

        assert!(conflicts.contains([0.0, 0.0, 0.0], [1.5, 1.5, 0.0]));
        assert!(conflicts.splits_existing_edge([1.0, 1.0, 0.0]));
        let fan_range = 0..6;
        let repaired = conflicts
            .retriangulate(mesh, &[fan_range])
            .expect("an alternate centre is safe");
        let center = triple(&repaired.positions, 4);
        assert_ne!(
            center,
            [1.0, 1.0, 0.0],
            "the unsafe centroid is not selected"
        );
        assert!(!conflicts.splits_existing_edge(center));
    }

    #[test]
    fn interior_fan_retriangulate_remaps_restored_needles() {
        let mut mesh = Mesh::new();
        for p in [
            [0.0, 0.0, 0.0],
            [3.0, 0.0, 0.0],
            [1.5, 1.5, 0.0],
            [0.0, 3.0, 0.0],
            [0.0, 0.0, 1.0],
        ] {
            mesh.add_vertex(nalgebra::Point3::from(p), nalgebra::Vector3::z());
        }
        // Fan occupies tris 0..2 (indices 0..6); trailing face occupies tri 2 (indices 6..9).
        mesh.add_triangle(0, 1, 2);
        mesh.add_triangle(0, 2, 3);
        mesh.add_triangle(0, 1, 4);
        let keys = [VertexKey::BitsZeroFolded, VertexKey::GridMul(1.0e3)];
        let prior = keys.map(|key| EdgeLedger::build(&mesh, key, Degenerate::SkipTriangle));
        let increased = keys.map(|key| {
            let a = key.point([0.0, 0.0, 0.0]).unwrap();
            let m = key.point([1.5, 1.5, 0.0]).unwrap();
            (key, [(a.min(m), a.max(m))].into_iter().collect())
        });
        let conflicts = Conflicts {
            increased,
            existing: [(keys[0], &prior[0]), (keys[1], &prior[1])],
        };

        let fan = 0..6;
        let mut trailing = mesh.clone();
        trailing.restored_needles = vec![2];
        let out_trailing = conflicts
            .retriangulate(trailing, std::slice::from_ref(&fan))
            .expect("retriangulated");
        assert_eq!(out_trailing.triangle_count(), 5, "2-tri fan grows to 4 tris (+2)");
        assert_eq!(out_trailing.restored_needles, vec![4], "trailing face 2 shifts to 4 (+2)");

        let mut fan_marked = mesh;
        fan_marked.restored_needles = vec![0, 2];
        let out_fan = conflicts
            .retriangulate(fan_marked, std::slice::from_ref(&fan))
            .expect("retriangulated");
        assert_eq!(out_fan.restored_needles, vec![0, 1, 2, 3, 4], "fan spreads across 0..4 and trailing shifts to 4");
    }
}
