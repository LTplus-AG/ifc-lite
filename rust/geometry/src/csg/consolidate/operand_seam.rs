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

mod cells;
mod coarse;
mod placed;
#[cfg(test)]
mod placed_tests;
mod strip;

use super::preservation::public_weld_closed;
use super::supported_cells::{has_uncertified_needle, Supported};
use crate::csg::ClippingProcessor;
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::mesh_check::{
    bits_zero_folded, is_watertight, signed_volume, surface_area, Degenerate, EdgeLedger, Key3,
    VertexKey,
};
use crate::router::processing::scale_positions;
use crate::Mesh;

impl ClippingProcessor {
    /// Whether moving the corners of `indices` from `before` to `after` keeps
    /// distinct corners distinct and every face turned the same way.
    #[cold] #[inline(never)]
    pub(crate) fn keeps_corners_and_faces(before: &[[f32; 3]], after: &[[f32; 3]], indices: &[u32]) -> bool {
        cells::sources(after, before).is_some() && !turns_face(before, after, indices, true)
    }
}

#[cold] #[inline(never)]
pub(super) fn tri_normal_f64(a: [f64; 3], b: [f64; 3], c: [f64; 3]) -> [f64; 3] { v3::tri_normal(a, b, c) }

#[inline]
pub(super) fn to_f64(p: [f32; 3]) -> [f64; 3] { [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])] }

#[inline]
pub(super) fn scale_point(p: [f32; 3], s: f32) -> [f32; 3] { [p[0] * s, p[1] * s, p[2] * s] }

#[cold] #[inline(never)]
pub(super) fn loses_face(mesh: &Mesh, scale: f64) -> bool {
    let mut physical = mesh.clone();
    scale_positions(&mut physical, scale);
    physical.needs_degenerate_cleanup()
}

/// Limit the diagonal search to small operands. Large or ambiguous
/// results keep the established fallback.
const MAX_FACES: usize = 256;

#[cold] #[inline(never)]
pub(super) fn recover(raw: &Mesh, patch: Option<&Mesh>, scale: f64, support: &Supported) -> Option<Mesh> {
    if !scale.is_finite() || scale <= 0.0 || scale >= 1.0 { return None; }
    let too_big = |m: &Mesh| m.triangle_count() > MAX_FACES || m.vertex_count() > 3 * MAX_FACES;
    if too_big(raw) || patch.is_some_and(too_big) || !strict_closed_mesh(raw) || !one_shell(raw) {
        return None;
    }

    // A nearest-point lookup per face can pick two different raw vertices
    // for the very same seam. Use the equivalence classes whose edge pairs
    // were just certified by public_weld_closed. Keep the per-face normals.
    patch.and_then(|source| common_corners(raw, source, scale))
        .and_then(|anchored| finish(raw, anchored, scale, support))
        .or_else(|| finish(raw, raw.clone(), scale, support))
}

#[cold] #[inline(never)]
fn common_corners(raw: &Mesh, patch: &Mesh, scale: f64) -> Option<Mesh> {
    // Match mesh_position_weld::weld_impl, including the f32 multiply.
    const PUBLIC_PITCH: f32 = 0.0001;
    let factor = 1.0 / PUBLIC_PITCH;
    let mut representatives = cells::CellPoints::new();
    let mut first = |p: [f32; 3]| {
        let key = [(p[0] * factor).round() as i64, (p[1] * factor).round() as i64, (p[2] * factor).round() as i64];
        representatives.entry(key, p, false).unwrap_or(p)
    };
    for &p in raw.positions.as_chunks::<3>().0 { first(p); }
    let (min, max) = raw.bounds();
    let mut positions = patch.positions.clone();
    for p in positions.as_chunks_mut::<3>().0 {
        let source = first(*p);
        if v3::dist(to_f64(*p), to_f64(source)) * scale >= SNAP_GRID { return None; }
        *p = source;
    }
    // A rebuilt mesh retains the input frame and may not grow its bounds.
    for p in positions.as_chunks::<3>().0 {
        if p[0] < min[0] || p[0] > max[0] || p[1] < min[1] || p[1] > max[1] || p[2] < min[2] || p[2] > max[2] {
            return None;
        }
    }
    let anchored = raw.rebuilt_like(positions, patch.normals.clone(), patch.indices.clone());
    let (before, after) = (patch.positions.as_chunks::<3>().0, anchored.positions.as_chunks::<3>().0);
    (!turns_face(before, after, &patch.indices, false)).then_some(anchored)
}

/// Whether the triangle, scaled by `s`, is no lower than the cleanup grid.
#[cold] #[inline(never)]
fn clears_grid(a: &[f32; 3], b: &[f32; 3], c: &[f32; 3], s: f32) -> bool {
    let [a, b, c] = [to_f64(scale_point(*a, s)), to_f64(scale_point(*b, s)), to_f64(scale_point(*c, s))];
    let span = v3::dist(a, b).max(v3::dist(b, c)).max(v3::dist(c, a));
    span > 0.0 && v3::norm(tri_normal_f64(a, b, c)) / span >= SNAP_GRID
}

#[cold] #[inline(never)]
fn tri_clears(points: &[[f32; 3]], [a, b, c]: [u32; 3], s: f32) -> bool {
    clears_grid(&points[a as usize], &points[b as usize], &points[c as usize], s)
}

// A shallow ear of a planar step can be lower than the cleanup grid even
// when every edge is long. In that case there need not be a representable
// split across its longest edge. Change the diagonal BEFORE dropping it.
// Only strict convex coplanar pairs qualify, with both new triangles clear
// of the grid. No change to the quadrilateral boundary or the crease angles.
#[cold] #[inline(never)]
fn repair_diagonals(mesh: &mut Mesh, scale: f64, collisions: Option<(coarse::Grid, &EdgeLedger)>) {
    let grid = collisions.map_or(coarse::FINE, |(key, _)| key);
    let points = mesh.positions.as_chunks::<3>().0;
    let scale_f32 = scale as f32;
    let point = |i: u32| to_f64(points[i as usize]);
    let key = |i: u32| grid.point(scale_point(points[i as usize], scale_f32));
    let survives = |tri: [u32; 3]| tri_clears(points, tri, scale_f32);
    // Two opposing faces can have both diagonals in common on the grid.
    // Count for each grid edge how often it was flipped away, then created.
    let mut flips = cells::slots();
    let triangles = mesh.indices.as_chunks_mut::<3>().0;
    for i in 0..triangles.len() {
        let mut first = triangles[i];
        if collisions.is_none() && survives(first) { continue; }
        'edges: for _ in 0..3 {
            first.rotate_left(1);
            let [a, b, c] = first;
            if let Some((_, edges)) = collisions {
                let (ka, kb) = (key(a), key(b));
                let (forward, reverse) = edges.directed_uses(ka, kb);
                let gone = flips.edge_slot(ka, kb).0.0;
                if forward.saturating_sub(gone) < 2 || reverse.saturating_sub(gone) < 2 { continue; }
            }
            let (p, q, r) = (point(a), point(b), point(c));
            let n = tri_normal_f64(p, q, r);
            let mut next_j = 0;
            while let Some((j, [u, _v, d])) = placed::find_directed_edge(
                points, triangles, next_j, points[b as usize], points[a as usize], &[i],
            ) {
                next_j = j + 1;
                if let Some((_, edges)) = collisions {
                    let (ka, kb, kc, kd) = (key(a), key(b), key(c), key(d));
                    if kc == ka || kc == kb || kd == ka || kd == kb || kc == kd
                        || edges.directed_uses(kc, kd) != (0, 0)
                        || flips.edge_slot(kc, kd).0.1 != 0
                    { continue; }
                }
                let s = point(d);
                if crate::kernel::predicates::orient3d_explicit(p, q, r, s) != crate::kernel::Sign::Zero
                    || v3::dot(n, tri_normal_f64(q, p, s)) <= 0.0
                    || v3::dot(n, tri_normal_f64(r, p, s)) <= 0.0
                    || v3::dot(n, tri_normal_f64(s, q, r)) <= 0.0
                { continue; }
                let (left, right) = ([c, a, d], [d, u, c]);
                if survives(left) && survives(right) {
                    if collisions.is_some() {
                        flips.edge_slot(key(a), key(b)).0.0 += 1;
                        flips.edge_slot(key(c), key(d)).0.1 += 1;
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
#[cold] #[inline(never)]
fn finish(raw: &Mesh, mut mesh: Mesh, scale: f64, support: &Supported) -> Option<Mesh> {
    repair_diagonals(&mut mesh, scale, None);
    strip::repair(&mut mesh, scale as f32);
    let original = mesh.positions.clone();
    scale_positions(&mut mesh, scale);
    let mut inverse = cells::sources(mesh.positions.as_chunks::<3>().0, original.as_chunks::<3>().0)?;
    mesh.clean_degenerate_watertight();
    if mesh.needs_degenerate_cleanup() || !strict_closed_mesh(&mesh) { return None; }
    let edges = EdgeLedger::build(&mesh, VertexKey::GridMul(1e4), Degenerate::SkipTriangle);
    for point in mesh.positions.as_chunks_mut::<3>().0 {
        *point = inverse.get(bits_zero_folded(*point))?;
    }
    mesh.plane_tags = None;
    if !edges.strictly_paired() && mesh.triangle_count() <= MAX_FACES {
        repair_diagonals(&mut mesh, scale, Some((coarse::FINE, &edges)));
    }
    // The coarse weld can identify two edges still distinct at 0.1 mm.
    // A failed refinement must not lose an already valid fine-grid rescue.
    coarse::refine(&mesh, scale)
        .and_then(|candidate| certify(raw, candidate, scale, support))
        .or_else(|| certify(raw, mesh, scale, support))
}

#[cold] #[inline(never)]
fn certify(raw: &Mesh, mesh: Mesh, scale: f64, support: &Supported) -> Option<Mesh> {
    let mut physical = mesh.clone();
    scale_positions(&mut physical, scale);
    if physical.needs_degenerate_cleanup() || !strict_closed_mesh(&physical) || !is_watertight(&physical) {
        return None;
    }
    if !strict_closed_mesh(&mesh) || !one_shell(&mesh)
        || !public_weld_closed(&mesh) || has_uncertified_needle(&mesh, support)
    { return None; }
    placed::preserves_measure(raw, &mesh, f64::from(f32::EPSILON).sqrt(), Some(scale)).then_some(mesh)
}

#[cold] #[inline(never)]
fn face_normal(points: &[[f32; 3]], [a, b, c]: [u32; 3]) -> [f64; 3] {
    tri_normal_f64(to_f64(points[a as usize]), to_f64(points[b as usize]), to_f64(points[c as usize]))
}

/// Whether a face reverses, or with `or_flattens` also loses its normal.
#[cold] #[inline(never)]
fn turns_face(before: &[[f32; 3]], after: &[[f32; 3]], indices: &[u32], or_flattens: bool) -> bool {
    indices.as_chunks::<3>().0.iter().any(|&tri| {
        let turn = v3::dot(face_normal(before, tri), face_normal(after, tri));
        turn < 0.0 || (or_flattens && turn == 0.0)
    })
}

/// Only rescue one edge-connected shell. Incidence and aggregate volume
/// alone cannot distinguish deletion of a small isolated second shell.
/// Both callers already require a nonempty, exactly paired triangle soup.
fn one_shell(mesh: &Mesh) -> bool { shell_count(mesh) == 1 }

#[cold] #[inline(never)]
fn find_root(parent: &mut [u32], mut x: u32) -> u32 {
    while parent[x as usize] != x { let p = parent[x as usize]; parent[x as usize] = parent[p as usize]; x = p; }
    x
}

#[cold] #[inline(never)]
fn link_shell_edge(owners: &mut EdgeLedger, parent: &mut [u32], face: u32, u: Key3, v: Key3) {
    let (slot, _) = owners.edge_slot(u, v);
    if slot.0 != 0 {
        let (ra, rb) = (find_root(parent, face), find_root(parent, slot.0 - 1));
        if ra != rb { parent[ra as usize] = rb; }
    }
    slot.0 = face + 1;
}

#[cold] #[inline(never)]
fn shell_count(mesh: &Mesh) -> usize {
    let mut parent: Vec<u32> = (0..mesh.triangle_count() as u32).collect();
    let mut owners = cells::slots();
    let points = mesh.positions.as_chunks::<3>().0;
    for (face, tri) in mesh.indices.as_chunks::<3>().0.iter().enumerate() {
        let face = face as u32;
        let [a, b, c] = [
            bits_zero_folded(points[tri[0] as usize]),
            bits_zero_folded(points[tri[1] as usize]),
            bits_zero_folded(points[tri[2] as usize]),
        ];
        link_shell_edge(&mut owners, &mut parent, face, a, b);
        link_shell_edge(&mut owners, &mut parent, face, b, c);
        link_shell_edge(&mut owners, &mut parent, face, c, a);
    }
    parent.iter().enumerate().filter(|&(i, &p)| p == i as u32).count()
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
