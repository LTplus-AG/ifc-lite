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
use rustc_hash::FxHashMap;

impl ClippingProcessor {
    /// Shared cold map helper so all `FxHashMap<Key3, [f32; 3]>` sites reuse
    /// one out-of-line `entry` instantiation in WASM. When `overwrite` is true,
    /// replaces an existing entry (preserving last-write `-0.0`/`+0.0` sign
    /// bits like `HashMap::insert`) and returns the prior value.
    #[cold] #[inline(never)]
    pub(crate) fn key_point_entry(
        map: &mut FxHashMap<Key3, [f32; 3]>, key: Key3, point: [f32; 3], overwrite: bool,
    ) -> Option<[f32; 3]> {
        match map.entry(key) {
            std::collections::hash_map::Entry::Occupied(mut e) => {
                Some(if overwrite { std::mem::replace(e.get_mut(), point) } else { *e.get() })
            }
            std::collections::hash_map::Entry::Vacant(e) => { e.insert(point); None }
        }
    }
}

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
    let key = |p: [f32; 3]| [(p[0] * factor).round() as i64, (p[1] * factor).round() as i64, (p[2] * factor).round() as i64];
    let mut representatives = FxHashMap::default();
    for &p in raw.positions.as_chunks::<3>().0 {
        ClippingProcessor::key_point_entry(&mut representatives, key(p), p, false);
    }
    let (min, max) = raw.bounds();
    let mut positions = patch.positions.clone();
    for p in positions.as_chunks_mut::<3>().0 {
        let source = ClippingProcessor::key_point_entry(&mut representatives, key(*p), *p, false).unwrap_or(*p);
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
    (!reverses_face(patch, &anchored)).then_some(anchored)
}

#[cold] #[inline(never)]
fn clears_grid(points: [[f32; 3]; 3]) -> bool {
    let [a, b, c] = [to_f64(points[0]), to_f64(points[1]), to_f64(points[2])];
    let span = v3::dist(a, b).max(v3::dist(b, c)).max(v3::dist(c, a));
    span > 0.0 && v3::norm(v3::tri_normal(a, b, c)) / span >= SNAP_GRID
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
    let physical = |i: u32| scale_point(points[i as usize], scale_f32);
    let key = |i: u32| grid.point(physical(i));
    let survives = |tri: [u32; 3]| clears_grid([physical(tri[0]), physical(tri[1]), physical(tri[2])]);
    // Two opposing faces can have both diagonals in common on the grid.
    // Track flipped edges as delta lists over the existing EdgeLedger.
    let edge = |i: u32, j: u32| { let (ka, kb) = (key(i), key(j)); (ka.min(kb), ka.max(kb)) };
    let (mut decremented, mut added): (Vec<(Key3, Key3)>, Vec<(Key3, Key3)>) = (Vec::new(), Vec::new());
    let triangles = mesh.indices.as_chunks_mut::<3>().0;
    for i in 0..triangles.len() {
        let mut first = triangles[i];
        if collisions.is_none() && survives(first) { continue; }
        'edges: for _ in 0..3 {
            first.rotate_left(1);
            let [a, b, c] = first;
            if let Some((_, edges)) = collisions {
                let e = edge(a, b);
                let (forward, reverse) = edges.directed_uses(e.0, e.1);
                let dec = decremented.iter().filter(|&&d| d == e).count() as u32;
                if forward.saturating_sub(dec) < 2 || reverse.saturating_sub(dec) < 2 { continue; }
            }
            let (p, q, r) = (point(a), point(b), point(c));
            let n = v3::tri_normal(p, q, r);
            for j in 0..triangles.len() {
                if i == j { continue; }
                let mut other = triangles[j];
                let Some(k) = other.iter().position(|&v| point(v) == q) else { continue };
                other.rotate_left(k);
                let [u, v, d] = other;
                if point(v) != p { continue; }
                if let Some((_, edges)) = collisions {
                    let (ka, kb, kc, kd) = (key(a), key(b), key(c), key(d));
                    let new_edge = (kc.min(kd), kc.max(kd));
                    if kc == ka || kc == kb || kd == ka || kd == kb || kc == kd
                        || edges.directed_uses(new_edge.0, new_edge.1) != (0, 0)
                        || added.contains(&new_edge)
                    { continue; }
                }
                let s = point(d);
                if crate::kernel::predicates::orient3d_explicit(p, q, r, s) != crate::kernel::Sign::Zero
                    || v3::dot(n, v3::tri_normal(q, p, s)) <= 0.0
                    || v3::dot(n, v3::tri_normal(r, p, s)) <= 0.0
                    || v3::dot(n, v3::tri_normal(s, q, r)) <= 0.0
                { continue; }
                let (left, right) = ([c, a, d], [d, u, c]);
                if survives(left) && survives(right) {
                    if collisions.is_some() { decremented.push(edge(a, b)); added.push(edge(c, d)); }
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
    let mut inverse = FxHashMap::default();
    for (&physical, &file) in mesh.positions.as_chunks::<3>().0.iter().zip(original.as_chunks::<3>().0) {
        if ClippingProcessor::key_point_entry(&mut inverse, bits_zero_folded(physical), file, true)
            .is_some_and(|prior| prior != file)
        {
            return None;
        }
    }
    mesh.clean_degenerate_watertight();
    if mesh.needs_degenerate_cleanup() || !strict_closed_mesh(&mesh) { return None; }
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

#[cold] #[inline(never)]
fn tri_normal_f32(points: &[[f32; 3]], tri: [u32; 3]) -> [f64; 3] {
    v3::tri_normal(to_f64(points[tri[0] as usize]), to_f64(points[tri[1] as usize]), to_f64(points[tri[2] as usize]))
}

#[cold] #[inline(never)]
fn reverses_face(before: &Mesh, after: &Mesh) -> bool {
    let (bp, ap) = (before.positions.as_chunks::<3>().0, after.positions.as_chunks::<3>().0);
    before.indices.as_chunks::<3>().0.iter().any(|&tri| v3::dot(tri_normal_f32(bp, tri), tri_normal_f32(ap, tri)) < 0.0)
}

/// Only rescue one edge-connected shell. Incidence and aggregate volume
/// alone cannot distinguish deletion of a small isolated second shell.
/// Both callers already require a nonempty, exactly paired triangle soup.
fn one_shell(mesh: &Mesh) -> bool { shell_count(mesh) == 1 }

#[cold] #[inline(never)]
fn shell_count(mesh: &Mesh) -> usize {
    let mut parent: Vec<u32> = (0..mesh.triangle_count() as u32).collect();
    // Reuse EdgeLedger's `FxHashMap<(Key3, Key3), (u32, u32)>::entry().or_default()`
    // instead of instantiating a new `FxHashMap<(Key3, Key3), usize>` in WASM.
    let mut owners: FxHashMap<(Key3, Key3), (u32, u32)> = FxHashMap::default();
    let points = mesh.positions.as_chunks::<3>().0;
    for (face, tri) in mesh.indices.as_chunks::<3>().0.iter().enumerate() {
        let face = face as u32;
        let [a, b, c] = [
            bits_zero_folded(points[tri[0] as usize]),
            bits_zero_folded(points[tri[1] as usize]),
            bits_zero_folded(points[tri[2] as usize]),
        ];
        for (u, v) in [(a, b), (b, c), (c, a)] {
            let slot = owners.entry((u.min(v), u.max(v))).or_default();
            if slot.0 != 0 {
                let (mut ra, mut rb) = (face, slot.0 - 1);
                while parent[ra as usize] != ra { let p = parent[ra as usize]; parent[ra as usize] = parent[p as usize]; ra = p; }
                while parent[rb as usize] != rb { let p = parent[rb as usize]; parent[rb as usize] = parent[p as usize]; rb = p; }
                if ra != rb { parent[ra as usize] = rb; }
            }
            slot.0 = face + 1;
        }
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
