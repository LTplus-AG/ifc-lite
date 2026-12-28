// SPDX-License-Identifier: MPL-2.0

//! On #92642 the opposing faces are only 26–54 µm apart. A diagonal
//! distinct at object-space 0.1 mm can coincide with the other skin's
//! diagonal after centring. Only inspect the small recovered operand.
//! Use projected points for incidence alone. All edits are in file units.

use super::{
    clears_grid, repair_diagonals, Degenerate, EdgeLedger, Mesh, VertexKey, MAX_FACES, SNAP_GRID,
};
use crate::mesh_check::Key3;

#[derive(Clone, Copy)]
pub(super) struct Grid {
    key: VertexKey,
    origin: [f64; 3],
}

pub(super) const FINE: Grid = Grid {
    key: VertexKey::GridMul(1e4),
    origin: [0.0; 3],
};
pub(super) const MILLIMETRE: Grid = Grid {
    key: VertexKey::GridMul(1e3),
    ..FINE
};

impl Grid {
    fn project(self, p: [f32; 3]) -> [f32; 3] {
        std::array::from_fn(|k| (f64::from(p[k]) - self.origin[k]) as f32)
    }

    pub(super) fn point(self, physical: [f32; 3]) -> Key3 {
        self.key
            .point(self.project(physical))
            .expect("position grid")
    }

    pub(super) fn ledger(self, mesh: &Mesh, scale: f32) -> EdgeLedger {
        let positions: Vec<_> = mesh
            .positions
            .as_chunks::<3>()
            .0
            .iter()
            .flat_map(|p| self.project(p.map(|x| x * scale)))
            .collect();
        EdgeLedger::build_raw(
            &positions,
            &mesh.indices,
            self.key,
            Degenerate::SkipTriangle,
        )
    }
}

/// Probe the millimetre census weld and axis-aligned local placements.
/// The router snaps the centre of the placed bounds to SNAP_GRID. In
/// object space that shifts each axis by at most half a step. Probe both
/// ends and the actual snapped centre. These checks are no guarantee
/// for arbitrary rotations or every intermediate rounding.
pub(super) fn refine(mesh: &Mesh, scale: f64) -> Option<Mesh> {
    if mesh.triangle_count() > MAX_FACES || mesh.vertex_count() > 3 * MAX_FACES {
        return None;
    }
    let (lo, hi) = mesh.bounds();
    let s = scale as f32;
    let local = |mask: u8| Grid {
        origin: std::array::from_fn(|k| {
            let delta = if mask & (1 << k) == 0 {
                -SNAP_GRID
            } else {
                SNAP_GRID
            };
            (f64::from(lo[k] * s) + f64::from(hi[k] * s) + delta) * 0.5
        }),
        ..FINE
    };
    let snapped = Grid {
        origin: std::array::from_fn(|k| {
            let centre = (f64::from(lo[k] * s) + f64::from(hi[k] * s)) * 0.5;
            (centre / SNAP_GRID).round() * SNAP_GRID
        }),
        ..FINE
    };
    let grids = || {
        [FINE, MILLIMETRE, snapped]
            .into_iter()
            .chain((0..8).map(local))
    };
    let mut candidate: Option<Mesh> = None;
    for grid in grids() {
        let current = candidate.as_ref().unwrap_or(mesh);
        let mut edges = grid.ledger(current, s);
        if edges.strictly_paired() || !edges.directed_closed() {
            continue;
        }
        // Try a coplanar flip first. At a crease the shared edge can
        // instead be subdivided in both incident faces without flattening it.
        let mut next = current.clone();
        repair_diagonals(&mut next, scale, Some((grid, &edges)));
        edges = grid.ledger(&next, s);
        while !edges.strictly_paired()
            && next.triangle_count() + 2 <= MAX_FACES
            && split_pair(&mut next, s, grid, &edges)
        {
            edges = grid.ledger(&next, s);
        }
        if !edges.is_empty() && edges.strictly_paired() {
            candidate = Some(next);
        }
    }
    let next = candidate?;
    // A later flip must not trade one diagonal collision for another.
    grids()
        .all(|grid| {
            let ledger = grid.ledger(&next, s);
            !ledger.is_empty() && ledger.strictly_paired()
        })
        .then_some(next)
}

// Only split a two-sided edge whose endpoints and both apexes have
// distinct grid keys. A fresh point then introduces four fresh edges,
// each paired once, and removes one forward/reverse use of the old edge.
pub(super) fn split_pair(mesh: &mut Mesh, scale: f32, grid: Grid, edges: &EdgeLedger) -> bool {
    split_pair_at(mesh, scale, grid, edges, None)
}

pub(super) fn split_pair_at(
    mesh: &mut Mesh,
    scale: f32,
    grid: Grid,
    edges: &EdgeLedger,
    fraction: Option<f64>,
) -> bool {
    if (fraction.is_none() && !mesh.restored_needles.is_empty())
        || mesh.normals.len() != mesh.positions.len()
    {
        return false;
    }
    let points = mesh.positions.as_chunks::<3>().0;
    let normals = mesh.normals.as_chunks::<3>().0;
    let p = |i: u32| points[i as usize];
    let physical = |q: [f32; 3]| q.map(|x| x * scale);
    let key = |q| grid.point(physical(q));
    let faces = mesh.indices.as_chunks::<3>().0;
    for (i, &face) in faces.iter().enumerate() {
        let mut first = face;
        for _ in 0..3 {
            first.rotate_left(1);
            let [a, b, c] = first;
            let (ka, kb, kc) = (key(p(a)), key(p(b)), key(p(c)));
            if ka == kb || kc == ka || kc == kb || edges.directed_uses(ka, kb).0 < 2 {
                continue;
            }
            let Some((j, [u, v, d])) = faces.iter().enumerate().skip(i + 1).find_map(|(j, &t)| {
                let mut other = t;
                other.rotate_left(t.iter().position(|&k| p(k) == p(b))?);
                (p(other[1]) == p(a)).then_some((j, other))
            }) else {
                continue;
            };
            // Only i and j are replaced. All other triangle numbers survive.
            if [ka, kb, kc].contains(&key(p(d)))
                || [i, j]
                    .iter()
                    .any(|&t| mesh.restored_needles.contains(&(t as u32)))
            {
                continue;
            }
            let x = p(a).map(f64::from);
            let y = p(b).map(f64::from);
            let mid: [f32; 3] = std::array::from_fn(|k| match fraction {
                None => x[k].midpoint(y[k]) as f32,
                Some(t) => (x[k] + t * (y[k] - x[k])) as f32,
            });
            // A crease needs an exactly collinear point. On a flat patch
            // f32 rounding may instead leave it inside the same two faces.
            if points.iter().any(|&q| key(q) == key(mid))
                || !inside_pair(
                    [x, y, p(c).map(f64::from), p(d).map(f64::from)],
                    mid.map(f64::from),
                )
            {
                continue;
            }
            if ![
                [p(a), mid, p(c)],
                [mid, p(b), p(c)],
                [p(u), mid, p(d)],
                [mid, p(v), p(d)],
            ]
            .iter()
            .all(|tri| clears_grid(tri.map(physical)))
            {
                continue;
            }
            let m = mesh.vertex_count() as u32;
            let n = m + 1;
            // u is the copy of b, v the copy of a. Keep the sides independent.
            let normal = |i: u32, j: u32| {
                super::placed::split_normal(normals[i as usize], normals[j as usize], fraction)
            };
            let (Some(left), Some(right)) = (normal(a, b), normal(v, u)) else {
                continue;
            };
            let copies = [left, right];
            mesh.positions.extend([mid, mid].into_iter().flatten());
            mesh.normals.extend(copies.into_iter().flatten());
            let out = mesh.indices.as_chunks_mut::<3>().0;
            out[i] = [a, m, c];
            out[j] = [u, n, d];
            mesh.indices.extend([m, b, c, n, v, d]);
            mesh.plane_tags = None;
            return true;
        }
    }
    false
}

fn inside_pair([a, b, c, d]: [[f64; 3]; 4], mid: [f64; 3]) -> bool {
    use crate::kernel::{predicates::orient3d_explicit, Sign};
    use crate::math::v3;
    if crate::kernel::retriangulate::projection_axis(&[a, mid, b]).is_none() {
        return true;
    }
    // The new fan must tile exactly the old planar perimeter. In particular
    // a rounded midpoint must not cross a short outside edge of a thin ear.
    let normal = v3::tri_normal(a, b, c);
    orient3d_explicit(a, b, c, d) == Sign::Zero
        && orient3d_explicit(a, b, c, mid) == Sign::Zero
        && v3::dot(normal, v3::tri_normal(b, a, d)) > 0.0
        && [(a, c), (c, b), (b, d), (d, a)]
            .into_iter()
            .all(|(u, v)| v3::dot(normal, v3::tri_normal(u, mid, v)) > 0.0)
}

#[cfg(test)]
pub(super) mod tests {
    use super::super::{recover, signed_volume, strict_closed_mesh, surface_area, Supported};
    use super::*;

    // A closed 100 mm square with #92642's 54 µm end thickness. The
    // two skins share a diagonal only after rounding. Tilt one corner
    // of each skin for the control where neither diagonal can flip.
    pub(crate) fn plate(alternate: bool, folded: bool) -> Mesh {
        let mut mesh = Mesh::new();
        for z in [110.0_f32, 110.054243182_f64 as f32] {
            for (i, [x, y]) in [[0., 0.], [100., 0.], [100., 100.], [0., 100.]]
                .into_iter()
                .enumerate()
            {
                let lift = if folded && i == usize::from(!alternate) {
                    0.015625
                } else {
                    0.0
                };
                mesh.positions.extend([x, y, z + lift]);
            }
        }
        mesh.normals.resize(mesh.positions.len(), 0.0);
        mesh.indices = if alternate {
            vec![0, 3, 1, 1, 3, 2, 4, 5, 7, 5, 6, 7]
        } else {
            vec![0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7]
        };
        for (a, b) in [(0, 1), (1, 2), (2, 3), (3, 0)] {
            mesh.indices.extend([a, b, b + 4, a, b + 4, a + 4]);
        }
        mesh
    }

    #[test]
    fn stored_midpoint_may_leave_a_flat_diagonal_but_not_a_crease_14671() {
        // #92642, local faces 16 and 18. Read back the printed f32 coordinates.
        let [a, b, c, mut d] = [
            [-1.8749939_f64, -0.007492747, 1.9175019],
            [-0.04999387, -0.007492747, 0.74750185],
            [0.040006164, -0.007492747, 0.74750185],
            [-1.8749939, -0.007492747, 0.74750185],
        ]
        .map(|p| p.map(|x| f64::from(x as f32)));
        let mid = std::array::from_fn(|k| f64::from(a[k].midpoint(b[k]) as f32));
        assert!(crate::kernel::retriangulate::projection_axis(&[a, mid, b]).is_some());
        assert!(inside_pair([a, b, c, d], mid));
        d[1] += SNAP_GRID;
        assert!(!inside_pair([a, b, c, d], mid));
    }

    #[test]
    fn placed_plate_keeps_its_frame_and_signed_volume_14671() {
        for alternate in [false, true] {
            let mut mesh = plate(alternate, false);
            for p in mesh.positions.as_chunks_mut::<3>().0 {
                *p = p.map(|x| x * 0.001);
                p[2] -= 0.117506;
            }
            mesh.origin = [0.0, 0.0, 0.117506];
            let before = mesh.clone();
            assert!(!FINE.ledger(&mesh, 1.0).strictly_paired());
            crate::csg::ClippingProcessor::separate_skin_edges(&mut mesh);
            assert_eq!(mesh.origin, before.origin);
            assert!(mesh.positions.starts_with(&before.positions));
            assert!(strict_closed_mesh(&mesh));
            let volume = signed_volume(&mesh);
            assert!(volume > 0.0);
            assert!((volume - signed_volume(&before)).abs() <= volume * f64::from(f32::EPSILON));
            for grid in [FINE, MILLIMETRE] {
                let ledger = grid.ledger(&mesh, 1.0);
                assert!(!ledger.is_empty() && ledger.strictly_paired());
            }
            let indices = mesh.indices.clone();
            crate::csg::ClippingProcessor::separate_skin_edges(&mut mesh);
            assert_eq!(mesh.indices, indices);
            let mut open = before;
            open.indices.truncate(open.indices.len() - 3);
            let indices = open.indices.clone();
            crate::csg::ClippingProcessor::separate_skin_edges(&mut open);
            assert_eq!(open.indices, indices);
        }
    }

    #[test]
    fn snapped_centre_between_the_two_endpoint_probes_14671() {
        for alternate in [false, true] {
            let mut original = plate(alternate, false);
            for (i, p) in original
                .positions
                .as_chunks_mut::<3>()
                .0
                .iter_mut()
                .enumerate()
            {
                p[2] = if i < 4 { 110.490 } else { 110.580 };
            }
            let snapped = Grid {
                origin: [3277.0 * SNAP_GRID, 3277.0 * SNAP_GRID, 7244.0 * SNAP_GRID],
                ..FINE
            };
            assert!(MILLIMETRE.ledger(&original, 0.001).strictly_paired());
            assert!(FINE.ledger(&original, 0.001).strictly_paired());
            assert_eq!(
                snapped
                    .ledger(&original, 0.001)
                    .multiplicity_defects()
                    .over_used,
                1
            );
            let fixed = recover(&original, Some(&original), 0.001, &Supported::default()).unwrap();
            assert!(strict_closed_mesh(&fixed) && signed_volume(&fixed) > 0.0);
            for grid in [snapped, FINE, MILLIMETRE] {
                let ledger = grid.ledger(&fixed, 0.001);
                assert!(!ledger.is_empty() && ledger.strictly_paired());
            }
        }
    }

    #[test]
    fn paired_diagonals_remain_distinct_after_recentering_14671() {
        let shifted = Grid {
            origin: [0.05, 0.05, 0.117506],
            ..FINE
        };
        for alternate in [false, true] {
            for folded in [false, true] {
                let original = plate(alternate, folded);
                assert!(strict_closed_mesh(&original));
                assert!(FINE.ledger(&original, 0.001).strictly_paired());
                let before = MILLIMETRE.ledger(&original, 0.001);
                assert_eq!(before.unbalanced().count(), 0);
                assert_eq!(before.multiplicity_defects().over_used, 1);
                if !folded {
                    assert!(!shifted.ledger(&original, 0.001).strictly_paired());
                }
                let fixed =
                    recover(&original, Some(&original), 0.001, &Supported::default()).unwrap();
                assert!(strict_closed_mesh(&fixed));
                for grid in [FINE, shifted, MILLIMETRE] {
                    let ledger = grid.ledger(&fixed, 0.001);
                    assert!(
                        !ledger.is_empty() && ledger.strictly_paired(),
                        "{alternate} {folded}"
                    );
                }
                assert_eq!(fixed.triangle_count(), if folded { 14 } else { 12 });
                assert!(fixed.positions.starts_with(&original.positions));
                let area = surface_area(&original).unwrap();
                let volume = signed_volume(&original);
                assert!(volume > 0.0 && signed_volume(&fixed) > 0.0);
                let relative = f64::from(f32::EPSILON);
                assert!((surface_area(&fixed).unwrap() - area).abs() <= relative * area);
                assert!((signed_volume(&fixed) - volume).abs() <= relative * volume);
            }
        }
    }
}
