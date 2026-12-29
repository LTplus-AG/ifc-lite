// SPDX-License-Identifier: MPL-2.0

//! Recover shared topology from both indexed geometry and triangle soup.

use crate::Mesh;
use rustc_hash::FxHashMap;

/// Reference scale for the range check and 5 µm boundary radius (#13373).
/// Exact keys use position bits. Spatial cells only accelerate the search.
pub(super) const WELD_SCALE: f64 = 1.0e5;

/// Retain the orienter's finite grid range contract (#14122) even when
/// exact duplicates close the mesh without a spatial search.
#[inline(always)]
fn check_grid_range(v: f32, exact: &mut bool) {
    // Test builds count the coordinates quantised without libm.
    #[cfg(test)]
    super::tests::note_inline_round();
    crate::grid::round_i64_exact(v as f64 * WELD_SCALE, exact);
}

/// Canonical `f32` bit pattern treating `-0.0` as `+0.0` using integer ops.
#[inline(always)]
fn canonical_bits(v: f32) -> u32 {
    let bits = v.to_bits();
    if bits == (-0.0_f32).to_bits() { 0 } else { bits }
}

/// Map each triangle to its three welded vertex IDs in source winding, and
/// report whether all positions are in range (see [`check_grid_range`]).
/// The caller has checked all indices against the position buffer.
pub(super) fn triangle_vertices(
    mesh: &Mesh,
    vertex_count: usize,
    vid_of: &mut FxHashMap<[u32; 3], u32>,
    vpos: &mut Vec<[f64; 3]>,
    corner: &mut Vec<u32>,
) -> bool {
    // #3988: indexed corners repeatedly use the SAME source vertex. Reuse its
    // welded id, keeping the original first-corner insertion order. Sparse meshes
    // use corner slots instead, so scratch never exceeds the old corner budget.
    let indexed = vertex_count < mesh.indices.len();
    // At most `min(vertex_count, corners)` distinct vertices are welded: an
    // unreferenced position is never keyed, so it is not room the map needs.
    let keyed = vertex_count.min(mesh.indices.len());
    // Empty before use so no stale data leaks in. `reset_for` keeps the reset
    // O(this mesh) after an outsized one (the map is never iterated, so its
    // size is unseen). `corner` is sized to what this mesh fills: one slot per
    // source vertex when indexed, one per corner otherwise. A corner-count
    // reserve on an indexed mesh asked for ~6x that, and the pooled buffer kept
    // the excess for the worker's lifetime.
    crate::scratch_map::reset_for(vid_of, keyed);
    vpos.clear();
    corner.clear();
    if indexed {
        corner.resize(vertex_count, u32::MAX);
    } else {
        corner.reserve(mesh.indices.len());
    }
    let positions = mesh.positions.as_chunks::<3>().0;
    let mut exact = true;
    for &idx in &mesh.indices {
        if indexed && corner[idx as usize] != u32::MAX {
            continue;
        }
        let point = positions[idx as usize];
        // Exact copies (including opposite signs of zero) share an ID. Keep
        // the original position for distances, volume and containment.
        let key = point.map(canonical_bits);
        let vid = *vid_of.entry(key).or_insert_with(|| {
            let id = vpos.len() as u32;
            for v in point {
                check_grid_range(v, &mut exact);
            }
            vpos.push(point.map(f64::from));
            id
        });
        if indexed {
            corner[idx as usize] = vid;
        } else {
            corner.push(vid);
        }
    }
    exact
}

pub(super) fn triangle_lookup<'a>(
    mesh: &'a Mesh,
    corner: &'a [u32],
) -> impl Fn(usize) -> [u32; 3] + Copy + 'a {
    let indexed = mesh.positions.len() / 3 < mesh.indices.len();
    // Each lookup reads one complete triangle. Indexed meshes keep a
    // vertex-to-weld map, while soup already stores one ID per corner.
    let source = if indexed { mesh.indices.as_slice() } else { corner };
    let triangles = source.as_chunks::<3>().0;
    move |t: usize| {
        let ids = triangles[t];
        if indexed { ids.map(|i| corner[i as usize]) } else { ids }
    }
}

const RADIUS: f64 = 0.5 / WELD_SCALE;
// At most one representable step per axis, capped at the spacing at 512 m.
// Beyond that a coarse placement must not turn mm-scale holes into seams.
const MAX_STEP: f64 = f32::EPSILON as f64 * 512.0;
const CELL: f64 = RADIUS + MAX_STEP;

/// Two separately rounded f32 coordinates can each contribute half a step.
/// Measure the Euclidean distance between their rounding intervals. In
/// particular a large X offset never relaxes the tolerance along Y or Z.
fn nearby(a: [f64; 3], b: [f64; 3]) -> bool {
    let mut squared = 0.0;
    for (x, y) in a.into_iter().zip(b) {
        if x == y {
            continue;
        }
        // The spacing changes at powers of two. At 512 m the step toward
        // a lower neighbour is half the step toward a higher neighbour.
        let (lo, hi) = if x < y { (x, y) } else { (y, x) };
        let up = (f64::from((lo as f32).next_up()) - lo).min(MAX_STEP);
        let down = (hi - f64::from((hi as f32).next_down())).min(MAX_STEP);
        let gap = (hi - lo - 0.5 * (up + down)).max(0.0);
        squared += gap * gap;
    }
    squared <= RADIUS * RADIUS
}

/// Exact `x.floor() as i64` without a libm call, valid for every finite
/// coordinate inside the `exact_weld` range (`|x| < 2^62`).
#[inline(always)]
fn floor_i64(x: f64) -> i64 {
    let truncated = x as i64;
    truncated - i64::from((truncated as f64) > x)
}

/// Order-preserving IEEE-754 `f32 -> u32` bijection matching `f32::total_cmp`
/// (and `f64::total_cmp` for finite `f32` values widened via `f64::from`).
#[inline(always)]
fn f32_sort_key(v: f32) -> u32 {
    let bits = v.to_bits();
    let mask = if (bits >> 31) != 0 { u32::MAX } else { 1u32 << 31 };
    bits ^ mask
}

/// Narrow boundary vertices to those that have at least one other boundary
/// vertex within `CELL` on every axis. Returns `Some(any)` when the bounded
/// sweep completed (`flags[id] == 2` for candidates), or `None` when a dense
/// cluster exceeded the window cap and all boundary vertices (`>= 1`) should
/// enter the spatial hash.
#[cold]
#[inline(never)]
fn filter_close_boundary(vpos: &[[f64; 3]], bverts: &[u32], flags: &mut [u8]) -> Option<bool> {
    let mut lo = [f64::INFINITY; 3];
    let mut hi = [f64::NEG_INFINITY; 3];
    for &id in bverts {
        let p = vpos[id as usize];
        for k in 0..3 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    let spans = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    let ax = if spans[0] >= spans[1] && spans[0] >= spans[2] {
        0
    } else if spans[1] >= spans[2] {
        1
    } else {
        2
    };
    let (ay, az) = match ax {
        0 => (1, 2),
        1 => (0, 2),
        _ => (0, 1),
    };
    // Pack the order-preserving f32 key with the vertex ID so sorting reuses
    // the workspace's existing `<[u64]>::sort_unstable` instead of emitting a
    // closure-specialized `sort_unstable_by` instance in WASM.
    let mut keys: Vec<u64> = bverts
        .iter()
        .map(|&id| (u64::from(f32_sort_key(vpos[id as usize][ax] as f32)) << 32) | u64::from(id))
        .collect();
    keys.sort_unstable();
    let mut any = false;
    let mut start = 0usize;
    for end in 0..keys.len() {
        let u = (keys[end] as u32) as usize;
        let pu = vpos[u];
        while start < end && pu[ax] - vpos[(keys[start] as u32) as usize][ax] > CELL {
            start += 1;
        }
        if end - start > 16 {
            return None;
        }
        for &key in &keys[start..end] {
            let v = (key as u32) as usize;
            let pv = vpos[v];
            if (pu[ay] - pv[ay]).abs() <= CELL && (pu[az] - pv[az]).abs() <= CELL {
                flags[u] = 2;
                flags[v] = 2;
                any = true;
            }
        }
    }
    Some(any)
}

#[cold]
#[inline(never)]
fn probe_cell(
    heads: &FxHashMap<(i64, i64, i64), u32>,
    vpos: &[[f64; 3]],
    next: &[u32],
    p: [f64; 3],
    cell: (i64, i64, i64),
    mut target: u32,
) -> u32 {
    let Some(&first) = heads.get(&cell) else {
        return target;
    };
    let mut other = first;
    while other != u32::MAX {
        if nearby(p, vpos[other as usize]) {
            target = target.min(other);
        }
        other = next[other as usize];
    }
    target
}

/// #15035. Only boundary vertices are candidates. Index representatives,
/// never their followers, so a chain of small gaps cannot bridge a wide one.
/// Representatives are at least RADIUS apart, bounding the population of
/// each fixed-size cell and keeping expected work linear even for soup.
#[cold]
#[inline(never)]
pub(super) fn join_boundaries(mesh: &Mesh, scratch: &mut super::OrientScratch) -> bool {
    let tv = triangle_lookup(mesh, &scratch.corner);
    let ntri = mesh.indices.len() / 3;
    let nv = scratch.vpos.len();
    let mut flags = vec![0u8; nv];
    let mut bverts = Vec::new();
    for t in 0..ntri {
        let [a, b, c] = tv(t);
        for (slot, (i, j)) in [(a, b), (b, c), (c, a)].into_iter().enumerate() {
            if i != j && !scratch.edge_tris.neighbors((i.min(j), i.max(j)), 3 * t + slot).0 {
                if flags[i as usize] == 0 {
                    flags[i as usize] = 1;
                    bverts.push(i);
                }
                if flags[j as usize] == 0 {
                    flags[j as usize] = 1;
                    bverts.push(j);
                }
            }
        }
    }
    if bverts.len() < 2 {
        return false;
    }

    let min_flag = match filter_close_boundary(&scratch.vpos, &bverts, &mut flags) {
        Some(false) => return false,
        Some(true) => 2u8,
        None => 1u8,
    };

    let heads = &mut scratch.cell_heads;
    crate::scratch_map::reset_for(heads, bverts.len());
    let mut next = vec![u32::MAX; nv];
    let mut remap = Vec::with_capacity(nv);
    let mut changed = false;
    for (id, &p) in scratch.vpos.iter().enumerate() {
        let mut target = id as u32;
        if flags[id] >= min_flag {
            let [x, y, z] = p.map(|v| floor_i64(v / CELL));
            // Check all possible cells and prefer the first source corner,
            // independent of cell traversal order or the grid's phase.
            if !heads.is_empty() {
                for i in (x - 1)..=(x + 1) {
                    for j in (y - 1)..=(y + 1) {
                        for k in (z - 1)..=(z + 1) {
                            target = probe_cell(heads, &scratch.vpos, &next, p, (i, j, k), target);
                        }
                    }
                }
            }
            if target == id as u32 {
                next[id] = heads.insert((x, y, z), target).unwrap_or(u32::MAX);
            } else {
                changed = true;
            }
        }
        remap.push(target);
    }
    if !changed {
        return false;
    }
    // Reuse the flags buffer to veto only representatives that would
    // erase a real edge. A short edge on an unrelated sheet must not stop
    // a closed shell from recovering its shared corners (#15035).
    flags.fill(0);
    for t in 0..ntri {
        let [a, b, c] = tv(t);
        for (i, j) in [(a, b), (b, c), (c, a)] {
            let target = remap[i as usize];
            if i != j && target == remap[j as usize] {
                flags[target as usize] = 1;
            }
        }
    }
    let mut joined = false;
    for id in &mut scratch.corner {
        if *id != u32::MAX {
            let target = remap[*id as usize];
            if target != *id && flags[target as usize] == 0 {
                *id = target;
                joined = true;
            }
        }
    }
    joined
}

#[cfg(test)]
mod tests {
    use super::{f32_sort_key, floor_i64};

    #[test]
    fn floor_i64_matches_f64_floor_in_grid_range_15035() {
        for x in [
            0.0, -0.0, 0.25, -0.25, 1.0, -1.0, 1.9999999, -1.0000001,
            1e9 + 0.5, -1e9 - 0.5, 4_503_599_627_370_495.5, -4_503_599_627_370_495.5,
            4_503_599_627_370_496.0, -4_503_599_627_370_496.0, 1.0e18, -1.0e18,
        ] {
            assert_eq!(floor_i64(x), x.floor() as i64, "{x}");
        }
    }

    #[test]
    fn f32_sort_key_matches_total_cmp_15035() {
        let vals = [
            -f32::MAX, -1e6, -512.0, -1.0, -f32::MIN_POSITIVE, -f32::from_bits(1),
            -0.0, 0.0, f32::from_bits(1), f32::MIN_POSITIVE, 1.0, 512.0, 1e6, f32::MAX,
        ];
        for pair in vals.windows(2) {
            assert!(
                f32_sort_key(pair[0]) < f32_sort_key(pair[1]),
                "{} vs {}",
                pair[0],
                pair[1]
            );
            assert_eq!(
                f32_sort_key(pair[0]).cmp(&f32_sort_key(pair[1])),
                f64::from(pair[0]).total_cmp(&f64::from(pair[1]))
            );
        }
    }
}
