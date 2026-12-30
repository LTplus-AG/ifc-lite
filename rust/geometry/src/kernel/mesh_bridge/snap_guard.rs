// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Operand coordinate snapping with fold protection for [`super::mesh_to_tris`].

use super::solid_boolean::{cross3, dot3, sub3};
use super::Tri;
use crate::mesh::Mesh;
use rustc_hash::FxHashMap;

/// f32-near-coplanar reconciliation snap grid, in the CALLER's unit — NOT
/// metres (#2684): 15 µm on the METRE path (`router/voids`), 15 nm on the
/// FILE-UNIT boolean path. Past |c| = 128 CALLER UNITS the f32 spacing is
/// itself a multiple of the grid, so every f32 is already on it and the snap
/// is INERT — 12.8 cm in a millimetre file (so all of it), 128 m in a metre
/// one. `csg/plane_eps.rs` records the same divergence for the clipper's
/// floor; `tests/snap_grid_unit_denomination.rs` measures both. A POWER OF TWO
/// so `(c/G).round()*G` is EXACT f64 ⇒ bit-deterministic across
/// x86_64/aarch64/wasm. Real IFC is f32-authored, so an intended-flush face is
/// NOT coplanar after import; the grid is what makes it so.
///
/// Canonical definition — `tritri` and `arrangement` size their near-coplanar
/// bands to the scatter envelope this snap produces, so they import this
/// constant rather than mirroring it.
pub(crate) const SNAP_GRID: f64 = 1.0 / 65536.0;

/// Finer exact-predicate grid scale (`2^36`, matching `kernel::fixed::FINE`),
/// used only for vertices whose coarse `SNAP_GRID` rounding would invert or
/// flatten a non-degenerate triangle (#14980).
const FINE_SCALE: f64 = 68_719_476_736.0;
/// Above `2^17`, f64 spacing is already `>= 2^-35`, so every finite value is
/// already on the `FINE_SCALE` grid without scaling.
const FINE_LIMIT: f64 = 131_072.0;

#[inline]
pub(crate) fn snap(c: f64) -> f64 {
    (c / SNAP_GRID).round() * SNAP_GRID
}

#[inline]
fn fine_snap(c: f64) -> f64 {
    if c == 0.0 {
        0.0
    } else if c.abs() >= FINE_LIMIT {
        c
    } else {
        (c * FINE_SCALE).round() / FINE_SCALE
    }
}

#[inline]
fn pos_key(p: [f64; 3]) -> [u64; 3] {
    p.map(|x| if x == 0.0 { 0 } else { x.to_bits() })
}

#[inline]
fn raw_vertex(m: &Mesh, scale: f64, i: u32) -> Option<[f64; 3]> {
    // Checked: a wasm32 index past 2^32/3 must drop, not wrap (#7688).
    let b = (i as usize).checked_mul(3)?;
    let p = m.positions.get(b..b.checked_add(3)?)?;
    let c = if scale == 1.0 {
        [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])]
    } else {
        [f64::from(p[0]) * scale, f64::from(p[1]) * scale, f64::from(p[2]) * scale]
    };
    c.iter().all(|v| v.is_finite()).then_some(c)
}

#[inline]
fn pow2_normalized(n: [f64; 3]) -> [f64; 3] {
    let m = n[0].abs().max(n[1].abs()).max(n[2].abs());
    if m == 0.0 || !m.is_finite() {
        return n;
    }
    let e = (m.to_bits() >> 52) & 0x7ff;
    let s = f64::from_bits((2046 - e).max(1) << 52);
    [n[0] * s, n[1] * s, n[2] * s]
}

/// Did snapping invert a non-degenerate triangle's normal or flatten three
/// still-distinct vertices to collinearity? Vertex-welding collapses
/// (`cur[i] == cur[j]`) preserve manifold edge balance and are allowed.
#[inline]
fn tri_folded_or_flattened(raw: &Tri, cur: &Tri) -> bool {
    if cur[0] == cur[1] || cur[1] == cur[2] || cur[2] == cur[0] {
        return false;
    }
    let n_raw = cross3(sub3(raw[1], raw[0]), sub3(raw[2], raw[0]));
    if n_raw == [0.0; 3] || !n_raw.iter().all(|v| v.is_finite()) {
        return false;
    }
    let n_cur = cross3(sub3(cur[1], cur[0]), sub3(cur[2], cur[0]));
    if !n_cur.iter().all(|v| v.is_finite()) {
        return false;
    }
    if n_cur == [0.0; 3] {
        return true;
    }
    dot3(pow2_normalized(n_raw), pow2_normalized(n_cur)) <= 0.0
}

#[inline]
fn commit_promotion(
    uses: Vec<(usize, u8)>,
    fine: [f64; 3],
    tris: &mut [Tri],
    in_queue: &mut [bool],
    queue: &mut Vec<usize>,
) {
    for (adj_ti, corner) in uses {
        tris[adj_ti][usize::from(corner)] = fine;
        if !in_queue[adj_ti] {
            in_queue[adj_ti] = true;
            queue.push(adj_ti);
        }
    }
}

/// Promote vertices of snap-folded or snap-flattened triangles to `FINE_SCALE`
/// consistently by canonical raw position key using a position-to-incident
/// triangle worklist so cascaded promotions stay O(T) (#14980). Distinct raw
/// vertices that collide onto one coarse `SNAP_GRID` cell stay pinned there;
/// free corners promote first, and pinned-adjacent corners are vetoed if
/// moving them would flip a currently healthy pinned-incident triangle.
#[cold]
#[inline(never)]
fn repair_snap_folds(m: &Mesh, scale: f64, tris: &mut [Tri]) {
    let raw_tris: Vec<Tri> = m
        .indices
        .chunks_exact(3)
        .filter_map(|c| {
            Some([
                raw_vertex(m, scale, c[0])?,
                raw_vertex(m, scale, c[1])?,
                raw_vertex(m, scale, c[2])?,
            ])
        })
        .collect();
    let mut coarse_owner: FxHashMap<[u64; 3], Option<[u64; 3]>> = FxHashMap::default();
    for (raw, cur) in raw_tris.iter().zip(tris.iter()) {
        for (&p, &q) in raw.iter().zip(cur.iter()) {
            let raw_key = pos_key(p);
            coarse_owner
                .entry(pos_key(q))
                .and_modify(|owner| {
                    if *owner != Some(raw_key) {
                        *owner = None;
                    }
                })
                .or_insert(Some(raw_key));
        }
    }
    // Only non-pinned raw positions enter `incidents`; `.0` marks positions
    // shared with at least one pinned-incident triangle.
    let mut has_pinned = vec![false; tris.len()];
    let mut incidents: FxHashMap<[u64; 3], (bool, Vec<(usize, u8)>)> = FxHashMap::default();
    let mut queue: Vec<usize> = Vec::new();
    let mut in_queue = vec![false; tris.len()];
    for (ti, (raw, cur)) in raw_tris.iter().zip(tris.iter()).enumerate() {
        let mut pinned = [false; 3];
        for (k, (&p, &q)) in raw.iter().zip(cur.iter()).enumerate() {
            pinned[k] = coarse_owner.get(&pos_key(q)).copied().flatten() != Some(pos_key(p));
        }
        let tri_pinned = pinned[0] || pinned[1] || pinned[2];
        has_pinned[ti] = tri_pinned;
        for (k, &p) in raw.iter().enumerate() {
            if !pinned[k] {
                let entry = incidents.entry(pos_key(p)).or_insert_with(|| (false, Vec::new()));
                entry.0 |= tri_pinned;
                entry.1.push((ti, k as u8));
            }
        }
        if tri_folded_or_flattened(raw, cur) {
            in_queue[ti] = true;
            queue.push(ti);
        }
    }
    drop(coarse_owner);

    let mut head = 0usize;
    while head < queue.len() {
        let ti = queue[head];
        head += 1;
        in_queue[ti] = false;
        if !tri_folded_or_flattened(&raw_tris[ti], &tris[ti]) {
            continue;
        }
        // Phase 1: promote free corners (not adjacent to any pinned cell) first.
        for &p in &raw_tris[ti] {
            let raw_key = pos_key(p);
            if incidents.get(&raw_key).is_none_or(|(adj_pinned, _)| *adj_pinned) {
                continue;
            }
            if let Some((_, uses)) = incidents.remove(&raw_key) {
                commit_promotion(uses, p.map(fine_snap), tris, &mut in_queue, &mut queue);
            }
        }
        if !tri_folded_or_flattened(&raw_tris[ti], &tris[ti]) {
            continue;
        }
        // Phase 2: try pinned-adjacent corners at most once, vetoing any move
        // that would irreversibly flip a healthy pinned-incident triangle.
        for &p in &raw_tris[ti] {
            let Some((_, uses)) = incidents.remove(&pos_key(p)) else {
                continue;
            };
            let fine = p.map(fine_snap);
            let flips_healthy_pinned = uses.iter().any(|&(adj_ti, corner)| {
                if !has_pinned[adj_ti] || tri_folded_or_flattened(&raw_tris[adj_ti], &tris[adj_ti]) {
                    return false;
                }
                let mut trial = tris[adj_ti];
                trial[usize::from(corner)] = fine;
                tri_folded_or_flattened(&raw_tris[adj_ti], &trial)
            });
            if flips_healthy_pinned {
                continue;
            }
            commit_promotion(uses, fine, tris, &mut in_queue, &mut queue);
            if !tri_folded_or_flattened(&raw_tris[ti], &tris[ti]) {
                break;
            }
        }
    }
}

/// Convert `m` into snapped kernel triangles, promoting only vertices whose
/// coarse `SNAP_GRID` snap would invert or flatten a non-degenerate triangle.
pub(super) fn mesh_to_tris_checked(m: &Mesh, scale: f64, drop_invalid: bool) -> Option<Vec<Tri>> {
    let mut tris = Vec::with_capacity(m.indices.len() / 3);
    let mut folded = false;
    for chunk in m.indices.chunks_exact(3) {
        let Some(raw) = raw_vertex(m, scale, chunk[0])
            .and_then(|a| Some([a, raw_vertex(m, scale, chunk[1])?, raw_vertex(m, scale, chunk[2])?]))
        else {
            if drop_invalid {
                continue;
            }
            return None;
        };
        let snapped = raw.map(|p| p.map(snap));
        if !folded && tri_folded_or_flattened(&raw, &snapped) {
            folded = true;
        }
        tris.push(snapped);
    }
    if folded {
        repair_snap_folds(m, scale, &mut tris);
    }
    Some(tris)
}

/// Strict `SNAP_GRID` conversion without fine-grid promotion, for callers
/// (`capped_host`) that index corners in integer `SNAP_GRID` steps.
pub(super) fn mesh_to_tris_on_grid(m: &Mesh, scale: f64) -> Option<Vec<Tri>> {
    let mut tris = Vec::with_capacity(m.indices.len() / 3);
    for chunk in m.indices.chunks_exact(3) {
        let Some(raw) = raw_vertex(m, scale, chunk[0])
            .and_then(|a| Some([a, raw_vertex(m, scale, chunk[1])?, raw_vertex(m, scale, chunk[2])?]))
        else {
            if scale == 1.0 {
                continue;
            }
            return None;
        };
        tris.push(raw.map(|p| p.map(snap)));
    }
    Some(tris)
}
