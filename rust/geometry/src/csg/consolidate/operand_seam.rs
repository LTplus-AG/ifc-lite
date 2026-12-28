// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! S_Office #92642 (#14671). The third difference is closed. Projecting
//! each face onto its plane and back can give one corner of a thin
//! patch two positions. Dropping the patch altogether leaves the next cut an open host.
//!
//! Only recover a rejected connected patch when ordinary consolidation is
//! open too. Use raw faces alone if the projected patch failed its guards. Keep
//! the cut in its own units. Do not run another Boolean or round a whole
//! operand onto a coarser grid.

mod coarse;
mod placed;
#[cfg(test)]
mod placed_tests;
mod strip;

use super::preservation::public_weld_closed;
use super::supported_cells::{has_uncertified_needle, Supported};
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::mesh_check::{
    bits_zero_folded, is_watertight, signed_volume, surface_area, Degenerate, EdgeLedger, VertexKey,
};
use crate::router::processing::scale_positions;
use crate::Mesh;
use rustc_hash::FxHashMap;

pub(super) fn loses_face(mesh: &Mesh, scale: f64) -> bool {
    let mut physical = mesh.clone();
    scale_positions(&mut physical, scale);
    physical.needs_degenerate_cleanup()
}

/// Limit the diagonal search to small operands. Large or ambiguous
/// results keep the established fallback.
const MAX_FACES: usize = 256;

pub(super) fn recover(raw: &Mesh, patch: Option<&Mesh>, scale: f64, support: &Supported) -> Option<Mesh> {
    if !scale.is_finite() || scale <= 0.0 || scale >= 1.0 {
        return None;
    }
    if std::iter::once(raw).chain(patch).any(|m| m.triangle_count() > MAX_FACES || m.vertex_count() > 3 * MAX_FACES) {
        return None;
    }
    if !strict_closed_mesh(raw) || !one_shell(raw) {
        return None;
    }

    // A nearest-point lookup per face can pick two different raw vertices
    // for the very same seam. Use the equivalence classes whose edge pairs
    // were just certified by public_weld_closed. Keep the per-face normals.
    patch.and_then(|source| common_corners(raw, source, scale))
        .and_then(|anchored| finish(raw, anchored, scale, support))
        .or_else(|| finish(raw, raw.clone(), scale, support))
}

fn common_corners(raw: &Mesh, patch: &Mesh, scale: f64) -> Option<Mesh> {
    // Match mesh_position_weld::weld_impl, including the f32 multiply.
    const PUBLIC_PITCH: f32 = 0.0001;
    let factor = 1.0 / PUBLIC_PITCH;
    let key = |p: [f32; 3]| p.map(|v| (v * factor).round() as i64);
    let mut representatives = FxHashMap::default();
    for &p in raw.positions.as_chunks::<3>().0 {
        representatives.entry(key(p)).or_insert(p);
    }
    let (min, max) = raw.bounds();
    let mut positions = patch.positions.clone();
    for p in positions.as_chunks_mut::<3>().0 {
        let source = *representatives.entry(key(*p)).or_insert(*p);
        if v3::dist(p.map(f64::from), source.map(f64::from)) * scale >= SNAP_GRID {
            return None;
        }
        *p = source;
    }
    // A rebuilt mesh retains the input frame and may not grow its bounds.
    if positions.as_chunks::<3>().0.iter().any(|p| {
        (0..3).any(|k| p[k] < min[k] || p[k] > max[k])
    }) {
        return None;
    }
    let anchored = raw.rebuilt_like(positions, patch.normals.clone(), patch.indices.clone());
    (!reverses_face(patch, &anchored)).then_some(anchored)
}

fn clears_grid(points: [[f32; 3]; 3]) -> bool {
    let [a, b, c] = points.map(|p| p.map(f64::from));
    let span = v3::dist(a, b).max(v3::dist(b, c)).max(v3::dist(c, a));
    span > 0.0 && v3::norm(v3::tri_normal(a, b, c)) / span >= SNAP_GRID
}

// A shallow ear of a planar step can be lower than the cleanup grid even
// when every edge is long. In that case there need not be a representable
// split across its longest edge. Change the diagonal BEFORE dropping it.
// Only strict convex coplanar pairs qualify, with both new triangles clear
// of the grid. No change to the quadrilateral boundary or the crease angles.
fn repair_diagonals(mesh: &mut Mesh, scale: f64, collisions: Option<(coarse::Grid, &EdgeLedger)>) {
    let grid = collisions.map_or(coarse::FINE, |(key, _)| key);
    let points = mesh.positions.as_chunks::<3>().0;
    let point = |i: u32| points[i as usize].map(f64::from);
    let physical = |i: u32| points[i as usize].map(|v| v * scale as f32);
    let key = |i| grid.point(physical(i));
    let survives = |tri: [u32; 3]| clears_grid(tri.map(physical));
    // Two opposing faces can have both diagonals in common on the grid.
    // Keep the directed counts current so the second face sees the first flip.
    let edge = |i, j| (key(i).min(key(j)), key(i).max(key(j)));
    let mut uses = collisions.map(|(_, edges)| {
        edges.edges().map(|(a, b)| ((a, b), edges.directed_uses(a, b)))
            .collect::<FxHashMap<_, _>>()
    });
    let triangles = mesh.indices.as_chunks_mut::<3>().0;
    // One bounded pass for low ears before cleanup. After cleanup only
    // revisit a diagonal shared on the grid by two distinct pairs of faces.
    // The final ledger is rebuilt, independent of this search.
    for i in 0..triangles.len() {
        let mut first = triangles[i];
        if uses.is_none() && survives(first) { continue; }
        'edges: for _ in 0..3 {
            first.rotate_left(1);
            let [a, b, c] = first;
            if let Some(counts) = &uses {
                let Some(&(forward, reverse)) = counts.get(&edge(a, b)) else { continue };
                if forward < 2 || reverse < 2 { continue; }
            }
            let [p, q, r] = first.map(point);
            let n = v3::tri_normal(p, q, r);
            for j in 0..triangles.len() {
                if i == j { continue; }
                let mut other = triangles[j];
                let Some(k) = other.iter().position(|&v| point(v) == q) else { continue };
                other.rotate_left(k);
                let [u, v, d] = other;
                if point(v) != p { continue; }
                // Both pairs must survive SkipTriangle. Only then do the
                // four perimeter edges keep exactly their previous counts.
                if uses.as_ref().is_some_and(|counts| {
                    let ends = [key(a), key(b)];
                    ends.contains(&key(c)) || ends.contains(&key(d))
                        || key(c) == key(d) || counts.contains_key(&edge(c, d))
                }) {
                    continue;
                }
                let s = point(d);
                if crate::kernel::predicates::orient3d_explicit(p, q, r, s) != crate::kernel::Sign::Zero
                    || v3::dot(n, v3::tri_normal(q, p, s)) <= 0.0
                    || v3::dot(n, v3::tri_normal(r, p, s)) <= 0.0
                    || v3::dot(n, v3::tri_normal(s, q, r)) <= 0.0
                {
                    continue;
                }
                let left = [c, a, d];
                let right = [d, u, c];
                if survives(left) && survives(right) {
                    if let Some(counts) = &mut uses {
                        let Some((f, r)) = counts.get_mut(&edge(a, b)) else { continue };
                        *f -= 1;
                        *r -= 1;
                        counts.insert(edge(c, d), (1, 1));
                    }
                    triangles[i] = left;
                    triangles[j] = right;
                    mesh.plane_tags = None;
                    break 'edges;
                }
            }
        }
    }
}

/// The ordinary index-only pass cannot split a neighbour across a face
/// normal seam. Do that here, before this untextured cut becomes an operand.
/// Each corner must map back to one pre-scaling file-unit point.
/// Reversing the scale by division would introduce a second rounding error.
fn finish(raw: &Mesh, mut mesh: Mesh, scale: f64, support: &Supported) -> Option<Mesh> {
    repair_diagonals(&mut mesh, scale, None);
    strip::repair(&mut mesh, scale as f32);
    let original = mesh.positions.clone();
    scale_positions(&mut mesh, scale);
    let mut inverse = FxHashMap::default();
    for (&physical, &file) in mesh.positions.as_chunks::<3>().0.iter().zip(original.as_chunks::<3>().0) {
        if inverse.insert(bits_zero_folded(physical), file).is_some_and(|prior| prior != file) {
            return None;
        }
    }
    mesh.clean_degenerate_watertight();
    if mesh.needs_degenerate_cleanup() || !strict_closed_mesh(&mesh) {
        return None;
    }
    let edges = EdgeLedger::build(&mesh, VertexKey::GridMul(1e4), Degenerate::SkipTriangle);
    for point in mesh.positions.as_chunks_mut::<3>().0 {
        *point = *inverse.get(&bits_zero_folded(*point))?;
    }
    mesh.plane_tags = None;
    if !edges.strictly_paired() && mesh.triangle_count() <= MAX_FACES {
        repair_diagonals(&mut mesh, scale, Some((coarse::FINE, &edges)));
    }
    // The coarse weld can identify two edges still distinct at 0.1 mm.
    // A failed refinement must not lose an already valid fine-grid rescue.
    // A different diagonal can already collide before placement. Give
    // that pair the split option before the fine-grid rejection as well.
    coarse::refine(&mesh, scale)
        .and_then(|candidate| certify(raw, candidate, scale, support))
        .or_else(|| certify(raw, mesh, scale, support))
}

fn certify(raw: &Mesh, mesh: Mesh, scale: f64, support: &Supported) -> Option<Mesh> {
    let mut physical = mesh.clone();
    scale_positions(&mut physical, scale);
    if physical.needs_degenerate_cleanup() || !strict_closed_mesh(&physical) || !is_watertight(&physical) {
        return None;
    }
    if !strict_closed_mesh(&mesh) || !one_shell(&mesh)
        || !public_weld_closed(&mesh) || has_uncertified_needle(&mesh, support)
    {
        return None;
    }
    // One grid interval swept over the surface bounds the volume change.
    // Also bound relative drift on thin material where this is too generous.
    let area = surface_area(raw)?;
    let volume = signed_volume(raw);
    let relative = f64::from(f32::EPSILON).sqrt();
    let budget = (area * SNAP_GRID / scale).min(volume.abs() * relative);
    ((surface_area(&mesh)? - area).abs() <= area * relative
        && (signed_volume(&mesh) - volume).abs() <= budget && volume > 0.0)
        .then_some(mesh)
}

fn reverses_face(before: &Mesh, after: &Mesh) -> bool {
    before.indices.as_chunks::<3>().0.iter().any(|tri| {
        let normal = |mesh: &Mesh| {
            let [a, b, c] = tri.map(|i| mesh.positions.as_chunks::<3>().0[i as usize].map(f64::from));
            v3::tri_normal(a, b, c)
        };
        v3::dot(normal(before), normal(after)) < 0.0
    })
}

/// Only rescue one edge-connected shell. Incidence and aggregate volume
/// alone cannot distinguish deletion of a small isolated second shell.
/// Both callers already require a nonempty, exactly paired triangle soup.
fn one_shell(mesh: &Mesh) -> bool {
    shell_count(mesh) == 1
}

fn shell_count(mesh: &Mesh) -> usize {
    let mut owners = FxHashMap::default();
    let mut adjacent: Vec<Vec<usize>> = vec![Vec::new(); mesh.triangle_count()];
    let points = mesh.positions.as_chunks::<3>().0;
    for (face, tri) in mesh.indices.as_chunks::<3>().0.iter().enumerate() {
        let [a, b, c] = tri.map(|i| bits_zero_folded(points[i as usize]));
        for (u, v) in [(a, b), (b, c), (c, a)] {
            if let Some(other) = owners.insert((u.min(v), u.max(v)), face) {
                adjacent[face].push(other);
                adjacent[other].push(face);
            }
        }
    }
    let mut seen = vec![false; adjacent.len()];
    let mut count = 0;
    let mut stack = Vec::new();
    for (seed, _) in adjacent.iter().enumerate() {
        if seen[seed] {
            continue;
        }
        count += 1;
        stack.push(seed);
        while let Some(face) = stack.pop() {
            if !seen[face] {
                seen[face] = true;
                stack.extend_from_slice(&adjacent[face]);
            }
        }
    }
    count
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_welded_corner_has_one_position_even_with_two_raw_samples_14671() {
        let mut patch = Mesh::new();
        patch.positions = vec![0., 0., 0., 1., 0., 0., 0., 1., 0., 0.00003, 0., 0., 0., -1., 0.];
        patch.indices = vec![0, 1, 2, 1, 3, 4];
        let mut raw = patch.clone();
        raw.origin = [5., 6., 7.];
        raw.rtc_applied = true;
        raw.local_bounds = Some([0., -1., 0., 1., 1., 0.]);
        raw.local_to_world = Some([1., 0., 0., 5., 0., 1., 0., 6., 0., 0., 1., 7., 0., 0., 0., 1.]);
        let anchored = common_corners(&raw, &patch, 0.001).unwrap();
        assert_eq!(anchored.origin, raw.origin);
        assert_eq!(anchored.rtc_applied, raw.rtc_applied);
        assert_eq!(anchored.local_bounds, raw.local_bounds);
        assert_eq!(anchored.local_to_world, raw.local_to_world);
        let ledger = |mesh: &Mesh| EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
        let (a, b) = (bits_zero_folded([0.; 3]), bits_zero_folded([1., 0., 0.]));
        assert_eq!(ledger(&patch).directed_uses(a, b), (1, 0));
        assert_eq!(ledger(&anchored).directed_uses(a, b), (1, 1));
        // At this scale the same displacement exceeds the cleanup grid.
        assert!(common_corners(&patch, &patch, 0.75).is_none());
    }

    // #14671. Two triangles in the plane of a stepped reveal. The lower
    // corner is 2665 mm away but the last 15 mm are only 26.4 µm wide.
    fn step(lift: f32) -> Mesh {
        let mut mesh = Mesh::new();
        mesh.positions = vec![
            0., 0., 0., 0.0264, 2665., 0., 0.0264, 2650., 0., 0., 2665., lift,
        ];
        mesh.indices = vec![0, 1, 2, 1, 0, 3];
        mesh
    }

    #[test]
    fn a_flat_step_survives_physical_cleanup_without_losing_area_14671() {
        let mut mesh = step(0.);
        let area = surface_area(&mesh).unwrap();
        assert!(loses_face(&mesh, 0.001));
        repair_diagonals(&mut mesh, 0.001, None);
        assert!(!loses_face(&mesh, 0.001));
        assert_eq!(surface_area(&mesh), Some(area));
        let edges = EdgeLedger::build(&mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
        let [a, b, c, d] = [0, 1, 2, 3].map(|i| bits_zero_folded(mesh.positions.as_chunks::<3>().0[i]));
        for (u, v) in [(a, d), (d, b), (b, c), (c, a)] {
            assert_eq!(edges.directed_uses(u, v), (1, 0));
        }
    }

    #[test]
    fn a_real_ridge_cannot_be_flipped_14671() {
        let mut mesh = step(0.001);
        let original = mesh.indices.clone();
        repair_diagonals(&mut mesh, 0.001, None);
        assert_eq!(mesh.indices, original);
    }

    #[test]
    fn separate_diagonals_that_coincide_on_the_grid_14671() {
        check_diagonals(0.75);
        check_diagonals(1.0);
    }

    fn check_diagonals(second_x: f32) {
        let mut mesh = Mesh::new();
        for (z, x) in [(0., 1.), (0.02, second_x)] {
            mesh.positions.extend([0., 0., z, 1., 1., z, x, 1. - x, z, 1. - x, x, z]);
        }
        // Opposite winding pairs the rims of the aligned faces on the grid.
        mesh.indices = vec![0, 1, 2, 1, 0, 3, 5, 4, 6, 4, 5, 7];
        let ledger = |mesh: &Mesh| {
            let mut physical = mesh.clone();
            scale_positions(&mut physical, 0.001);
            EdgeLedger::build(&physical, VertexKey::GridMul(1e4), Degenerate::SkipTriangle)
        };
        let edges = ledger(&mesh);
        assert_eq!(edges.directed_uses([0; 3], [10, 10, 0]), (2, 2));
        let area = surface_area(&mesh);
        repair_diagonals(&mut mesh, 0.001, Some((coarse::FINE, &edges)));
        let after = ledger(&mesh);
        assert!(after.each_direction_once());
        if second_x == 1.0 {
            assert!(after.strictly_paired());
            assert_eq!(after.directed_uses([0; 3], [10, 10, 0]), (1, 1));
            assert_eq!(after.directed_uses([10, 0, 0], [0, 10, 0]), (1, 1));
        }
        assert_eq!(surface_area(&mesh), area);
    }
}
