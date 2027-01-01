// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Give a merged boolean cut back the closed boundary the kernel cut had (#14762).
//!
//! Merging re-triangulates each plane on its own, which opens a closed cut in
//! two ways. A corner is laid onto each plane's own frame, so two faces store
//! it a rounding step apart. And a point where the diagonal of a cutter's flat
//! side crosses an edge can be dropped on one side of the edge only. Both leave
//! an open host for the next cut. The kernel cut still has every corner, so
//! nothing is guessed here: corners go back onto its points, and an open edge
//! is split at the points its other side kept.

#[cfg(test)]
use super::tests::REPAIR_GATE_VISITS;
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::mesh::Mesh;
use crate::mesh_check::{signed_volume, surface_area, Degenerate, EdgeLedger, Key3, VertexKey};
use crate::program::{connected_parts, fold_straight_points, MAX_RELATIVE_CHANGE};
use crate::router::processing::{scale_positions, SourceHygiene};
use crate::router::voids::prism_cut::close_t_junctions;
use rustc_hash::FxHashMap;

/// Cells per metre for the same coarse closure check as `fold_straight_points`.
const WINDING_CELLS: f64 = 1.0e5;

/// Point comparisons one repair may cost: those in crowded cells of
/// `restore_corners`, and separately each open edge against each open end.
/// Both grow with the square of the points. A cut that needs more stays merged.
const MAX_WORK: usize = 1 << 22;

/// A stopped conform retry can still leave a merged mesh. Keep it if stopped
/// before the boundary scan, before repair, or before adopting the repair.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn repair_operand(kernel: &Mesh, merged: Mesh, length_unit_scale: f64) -> Mesh {
    if crate::resource::is_stopped() || !tears_for_good(&merged, length_unit_scale) {
        return merged;
    }
    if crate::resource::is_stopped() {
        return merged;
    }
    reclose(kernel, &merged, length_unit_scale)
        .filter(|_| !crate::resource::is_stopped())
        .unwrap_or(merged)
}

/// Whether `merged` is torn in one of the two ways worth a repair.
///
/// An edge can miss a point its other side kept. And the source cleanup drops
/// triangles lower than its grid and mends the gap only where the edges around it
/// match, so there a torn corner becomes a hole.
///
/// Most open merges only store a shared corner a rounding step apart, within the
/// kernel's grid. That is left as it is, on purpose: it is common, repairing it
/// everywhere costs time and moves finished walls that end up closed anyway. Nothing
/// promises that they do. A body that no later step cuts or welds keeps the step.
fn tears_for_good(merged: &Mesh, length_unit_scale: f64) -> bool {
    #[cfg(test)]
    REPAIR_GATE_VISITS.set(REPAIR_GATE_VISITS.get() + 1);
    let open = open_edges(merged);
    !open.is_empty() && (lost_a_point(open, SNAP_GRID / length_unit_scale)
        || in_metres(merged, length_unit_scale).needs_degenerate_cleanup())
}

/// The edges of `mesh` used more often one way than the other, with the surplus.
///
/// Every merged cut is asked, and few of its edges are open. So each edge first adds
/// a number to one of a row of sums, or takes it off where it runs the other way, and
/// only the edges of a sum that is not zero are counted one by one. Two edges that
/// cancel by chance would leave a tear as it is, at odds of 2^-64.
fn open_edges(mesh: &Mesh) -> Vec<(Key3, Key3, i64)> {
    const MIX: u64 = 0x9e37_79b9_7f4a_7c15; // 2^64 over the golden ratio
    let points = mesh.positions.as_chunks::<3>().0;
    let numbers: Vec<u64> = points.iter().map(|p| {
        let [x, y, z] = p.map(|v| u64::from((v + 0.0).to_bits())); // -0 is 0
        let xy = (x | (y << 32)).wrapping_mul(MIX);
        let all = (xy ^ (xy >> 32) ^ z).wrapping_mul(MIX);
        all ^ (all >> 32)
    }).collect();
    let edges = || mesh.indices.as_chunks::<3>().0.iter().flat_map(|&[a, b, c]| [(a, b), (b, c), (c, a)]);
    let number = |a: u32, b: u32| {
        let (a, b) = (numbers[a as usize], numbers[b as usize]);
        ((a.min(b).rotate_left(32) ^ a.max(b)).wrapping_mul(MIX), a < b)
    };
    let mut sums = vec![0_u64; mesh.indices.len().next_power_of_two().max(2)];
    let shift = 64 - sums.len().ilog2();
    for (a, b) in edges() {
        let (n, forward) = number(a, b);
        let sum = &mut sums[(n >> shift) as usize];
        *sum = if forward { sum.wrapping_add(n) } else { sum.wrapping_sub(n) };
    }
    if sums.iter().all(|&sum| sum == 0) {
        return Vec::new();
    }
    let mut open = EdgeLedger::build_raw(&[], &[], VertexKey::BitsZeroFolded, Degenerate::SkipEdge);
    let key = |v: u32| VertexKey::BitsZeroFolded.point(points[v as usize]);
    for (a, b) in edges().filter(|&(a, b)| sums[(number(a, b).0 >> shift) as usize] != 0) {
        match (key(a), key(b)) {
            (Some(a), Some(b)) if a != b => _ = open.record_edge(a, b),
            _ => {}
        }
    }
    open.unbalanced().collect()
}

/// Whether an open edge has no partner even where ends within `reach` are one point.
fn lost_a_point(open: Vec<(Key3, Key3, i64)>, reach: f64) -> bool {
    let mut ends: Vec<Key3> = open.iter().flat_map(|&(a, b, _)| [a, b]).collect();
    #[cfg(not(target_arch = "wasm32"))]
    ends.sort_unstable();
    #[cfg(target_arch = "wasm32")]
    crate::router::voids::compact_sort_by(&mut ends, Ord::cmp);
    ends.dedup();
    // Too many to compare here. The repair has its own limits, and may stay within
    // them: it first puts corners back, which can leave few edges open.
    if ends.len().saturating_mul(ends.len()) > MAX_WORK {
        return true;
    }
    let at = |end: Key3| end.map(|bits| f64::from(f32::from_bits(bits as u32)));
    let near = |a: Key3, b: Key3| v3::dist(at(a), at(b)) <= reach;
    // Sorted, so the point that stands for a group does not depend on the map's order.
    let mut kept: Vec<Key3> = Vec::new();
    let mut point = FxHashMap::default();
    for end in ends {
        let first = kept.iter().copied().find(|&other| near(end, other));
        point.insert(end, first.unwrap_or(end));
        if first.is_none() {
            kept.push(end);
        }
    }
    let mut remapped = EdgeLedger::build_raw(&[], &[], VertexKey::BitsZeroFolded, Degenerate::SkipEdge);
    for (a, b, uses) in open {
        let (a, b) = (point[&a], point[&b]);
        if a != b && remapped.record_edge_uses(a, b, uses).is_none() {
            // As above, defer to the full repair if this screen cannot decide.
            return true;
        }
    }
    !remapped.directed_closed()
}

/// `merged` with the boundary of `kernel`, or `None` where `merged` is closed
/// already, `kernel` is not, or the result would not be the same closed solid.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn reclose(kernel: &Mesh, merged: &Mesh, length_unit_scale: f64) -> Option<Mesh> {
    // About 15 µm, in the unit of the mesh.
    let reach = SNAP_GRID / length_unit_scale;
    if !(reach > 0.0 && reach.is_finite()) || strict_closed_mesh(merged) || !strict_closed_mesh(kernel) {
        return None;
    }
    let mut closed = restore_corners(merged, kernel, reach)?;
    if !strict_closed_mesh(&closed) {
        closed = close_t_junctions(&closed, reach, VertexKey::BitsZeroFolded, None, MAX_WORK, false)?;
        if !strict_closed_mesh(&closed) {
            return None;
        }
    }
    let same = |a: f64, b: f64| (a - b).abs() <= MAX_RELATIVE_CHANGE * a.abs();
    let kept = same(signed_volume(kernel), signed_volume(&closed))
        && same(surface_area(kernel)?, surface_area(&closed)?);
    (kept && usable_in_metres(&closed, kernel, merged, length_unit_scale)).then_some(closed)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn in_metres(mesh: &Mesh, length_unit_scale: f64) -> Mesh {
    let mut mesh = mesh.clone();
    scale_positions(&mut mesh, length_unit_scale);
    mesh
}

/// Whether `closed` is as good as `kernel`, and better than `merged`, in what later
/// happens to it in metres.
///
/// Keep edge pairing on the 10 µm grid used to accept folded results. Without
/// this check the next cut of the S_Office columns ended with more open edges.
///
/// Source cleanup can drop a triangle that only the split made thin (#8051).
/// Check both the finished body and its use as an operand.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn usable_in_metres(closed: &Mesh, kernel: &Mesh, merged: &Mesh, length_unit_scale: f64) -> bool {
    let physical = |mesh: &Mesh| in_metres(mesh, length_unit_scale);
    let closed = physical(closed);
    // Closed also means finite and not empty, so the pairing is of real edges.
    // `restore_corners` has refused what the coarse grid cannot hold.
    if !strict_closed_mesh(&closed)
        || !EdgeLedger::build(&closed, VertexKey::GridMul(WINDING_CELLS), Degenerate::SkipEdge).strictly_paired()
    {
        return false;
    }
    if !closed.needs_degenerate_cleanup() {
        return true;
    }
    let mut finished = closed.clone();
    fold_straight_points(&mut finished);
    SourceHygiene::Watertight.apply(&mut finished);
    if !strict_closed_mesh(&finished) {
        return false;
    }
    // Boolean operands skip folding. On beam #23211 the cleanup opens even
    // the kernel cut. Only allow this on the same shell, and only if that
    // shell has no more unmatched edges than it had after merging.
    let mut operand = closed.clone();
    SourceHygiene::BooleanOperand.apply(&mut operand);
    strict_closed_mesh(&operand)
        || preserves_shells(&closed, &operand, physical(kernel), physical(merged)) == Some(true)
}

/// Identify shells before cleanup can disconnect them. The restored mesh keeps
/// the merged vertex indices (edge splits only append vertices). The kernel can
/// have a different triangulation and order, so match by restored positions.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn preserves_shells(closed: &Mesh, operand: &Mesh, mut kernel: Mesh, mut merged: Mesh) -> Option<bool> {
    let (original, shared) = connected_parts(&kernel);
    let (restored, touching) = connected_parts(closed);
    let count = original.len();
    if count != restored.len() || !shared.is_empty() || !touching.is_empty() {
        return None;
    }
    SourceHygiene::BooleanOperand.apply(&mut kernel);
    SourceHygiene::BooleanOperand.apply(&mut merged);
    if count == 1 {
        let defects = |mesh: &Mesh| {
            EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipEdge).undirected_defects()
        };
        let after = defects(operand);
        return Some(after > 0 && defects(&kernel) > 0 && after <= defects(&merged));
    }

    let key = |mesh: &Mesh, v: u32| {
        VertexKey::BitsZeroFolded.point(mesh.positions.as_chunks::<3>().0[v as usize])
    };
    let mut shell_at = FxHashMap::default();
    let mut kernel_owner = vec![usize::MAX; kernel.vertex_count()];
    for (shell, indices) in original.iter().enumerate() {
        for &v in indices {
            kernel_owner[v as usize] = shell;
            shell_at.insert(key(&kernel, v)?, shell);
        }
    }
    let mut owner = vec![usize::MAX; closed.vertex_count()];
    let mut matched = vec![false; count];
    for indices in restored {
        let shell = *shell_at.get(&key(closed, indices[0])?)?;
        if matched[shell] {
            return None;
        }
        matched[shell] = true;
        for v in indices {
            if shell_at.get(&key(closed, v)?) != Some(&shell) {
                return None;
            }
            owner[v as usize] = shell;
        }
    }

    let before = shell_defects(&kernel, &kernel_owner, count)?;
    let unrepaired = shell_defects(&merged, &owner, count)?;
    let after = shell_defects(operand, &owner, count)?;
    Some((0..count).all(|i| after[i] == 0 || (before[i] > 0 && after[i] <= unrepaired[i])))
}

/// BooleanOperand changes indices only. Group its surviving triangles in one
/// pass so even a cut with many shells needs just one cleanup per input.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn shell_defects(mesh: &Mesh, owner: &[usize], count: usize) -> Option<Vec<usize>> {
    let mut shells = vec![Vec::new(); count];
    for &[a, b, c] in mesh.indices.as_chunks::<3>().0 {
        let shell = owner[a as usize];
        if owner[b as usize] != shell || owner[c as usize] != shell {
            return None;
        }
        shells.get_mut(shell)?.extend([a, b, c]);
    }
    shells.iter().map(|indices| {
        let edges = EdgeLedger::build_raw(&mesh.positions, indices, VertexKey::BitsZeroFolded, Degenerate::SkipEdge);
        (!edges.is_empty()).then(|| edges.undirected_defects())
    }).collect()
}

/// The grid cell of `p`, or `None` where it or a neighbour leaves the `i64` range.
/// The limit leaves room for the coarse grid's key of the same point, which is
/// about 1.5 times as large.
fn cell_of(p: [f32; 3], reach: f64) -> Option<[i64; 3]> {
    const LIMIT: f64 = (1_i64 << 62) as f64;
    let cell = p.map(|v| (f64::from(v) / reach).floor());
    // Not finite is not less either.
    cell.iter().all(|v| v.abs() < LIMIT).then(|| cell.map(|v| v as i64))
}

/// `mesh` with every vertex on the nearest vertex of `kernel` within `reach`. Ties
/// go to the lower position, so the triangle order decides nothing. `None` where
/// that turns a triangle over, a coordinate has no cell or the work runs out.
/// Normals stay: they are those of the merged plane, which has not changed.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn restore_corners(mesh: &Mesh, kernel: &Mesh, reach: f64) -> Option<Mesh> {
    let mut work = MAX_WORK;
    let mut cells: FxHashMap<[i64; 3], Vec<[f32; 3]>> = FxHashMap::default();
    for p in kernel.positions.as_chunks::<3>().0 {
        let points = cells.entry(cell_of(*p, reach)?).or_default();
        work = work.checked_sub(points.len())?;
        if !points.contains(p) {
            points.push(*p);
        }
    }
    let mut restored = mesh.clone();
    restored.plane_tags = None; // Moving a corner invalidates its original plane.
    for p in restored.positions.as_chunks_mut::<3>().0 {
        let [x, y, z] = cell_of(*p, reach)?;
        let mut nearest: Option<(f64, [f32; 3])> = None;
        for i in 0..27 {
            let near = [x + (i % 3 - 1), y + (i / 3 % 3 - 1), z + (i / 9 - 1)];
            let Some(points) = cells.get(&near) else { continue };
            work = work.checked_sub(points.len())?;
            for &to in points {
                let d2: f64 = (0..3).map(|k| (f64::from(to[k]) - f64::from(p[k])).powi(2)).sum();
                let closer = nearest.is_none_or(|(best, at)| {
                    let lower = || to.iter().zip(&at).map(|(t, a)| t.total_cmp(a)).find(|o| o.is_ne());
                    d2.total_cmp(&best).then_with(|| lower().unwrap_or(std::cmp::Ordering::Equal)).is_lt()
                });
                if d2 <= reach * reach && closer {
                    nearest = Some((d2, to));
                }
            }
        }
        if let Some((_, to)) = nearest {
            *p = to;
        }
    }
    let normal = |mesh: &Mesh, t: &[u32; 3]| {
        let points = mesh.positions.as_chunks::<3>().0;
        let at = |i: u32| points.get(i as usize).map(|p| p.map(f64::from));
        Some(v3::tri_normal(at(t[0])?, at(t[1])?, at(t[2])?))
    };
    let faces_as_before = |t| Some(v3::dot(normal(mesh, t)?, normal(&restored, t)?) > 0.0);
    mesh.indices.as_chunks::<3>().0.iter().all(|t| faces_as_before(t) == Some(true)).then_some(restored)
}

#[cfg(test)]
#[path = "reclose_tests.rs"]
mod tests;
