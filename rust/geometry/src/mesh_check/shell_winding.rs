// SPDX-License-Identifier: MPL-2.0
//! Cold check for multi-shell meshes whose opposite windings cancel in the
//! single signed-volume sum (`cut_measures`), while keeping genuine nested
//! hollow cavities checked (#14997).

use super::area::{stored_corners, widen};
use super::closure::CLOSURE_PITCH;
use super::ledger::Key3;
use super::shell_contact::{boxes_overlap, shells_disjoint, MAX_WINDING_WORK};
use crate::kernel::signed_volume::tetra_volume6;
use crate::mesh::Mesh;
use rustc_hash::FxHashMap;
use std::collections::hash_map::Entry;

/// Coordinate bound below `i64::MAX * CLOSURE_PITCH` (~9.22e14) so snapped
/// grid keys never saturate silently.
const MAX_SNAP_COORD: f64 = 1.0e14;
/// Maximum mixed-sign shell count scanned; meshes above decline as `Unchecked`.
const MAX_SHELLS: usize = 64;
const INSIDE_WINDING: f64 = 0.75;

#[derive(Clone, Copy)]
enum EdgeSlot {
    One(u32),
    Two(u32, u32),
    Multi,
}

struct Shell {
    six: f64,
    min: [f32; 3],
    max: [f32; 3],
    tris: Vec<usize>,
}

/// Return `true` when `mesh` contains conflicting opposite-winding closed
/// shells (disjoint, edge-touching, crossing, partially overlapping,
/// boundary-touching, same-sign nested duplicates, or equal-`|V|` pairs) or an
/// ambiguous/unbounded shell layout whose single signed-volume sum cannot be
/// trusted. A valid hollow body whose shells are pairwise strictly disjoint and
/// alternate sign across every nesting level returns `false`.
#[cold]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn has_conflicting_shell_winding(mesh: &Mesh, reference: &[f64; 3]) -> bool {
    let (triangles, rest) = mesh.indices.as_chunks::<3>();
    if !rest.is_empty() {
        return true;
    }
    let Ok(tri_count) = u32::try_from(triangles.len()) else {
        return true;
    };
    if tri_count == u32::MAX {
        return true;
    }
    let mut parent: Vec<u32> = (0..tri_count).collect();
    let mut edge_ids: FxHashMap<(Key3, Key3), u32> = FxHashMap::default();
    let mut edge_slots: Vec<EdgeSlot> = Vec::new();
    let mut has_multi_edge = false;
    for (ti, t) in triangles.iter().enumerate() {
        let Some([p0, p1, p2]) = stored_corners(mesh, t) else {
            return true;
        };
        let (Some(k0), Some(k1), Some(k2)) = (snap_corner(p0), snap_corner(p1), snap_corner(p2))
        else {
            return true;
        };
        if k0 == k1 || k1 == k2 || k2 == k0 {
            parent[ti] = u32::MAX;
            continue;
        }
        let ti = ti as u32;
        for (a, b) in [(k0, k1), (k1, k2), (k2, k0)] {
            let edge = if a < b { (a, b) } else { (b, a) };
            match edge_ids.entry(edge) {
                Entry::Vacant(slot) => {
                    let id = edge_slots.len() as u32;
                    slot.insert(id);
                    edge_slots.push(EdgeSlot::One(ti));
                }
                Entry::Occupied(slot) => {
                    let idx = *slot.get() as usize;
                    edge_slots[idx] = match edge_slots[idx] {
                        EdgeSlot::One(first) => EdgeSlot::Two(first, ti),
                        EdgeSlot::Two(..) | EdgeSlot::Multi => {
                            has_multi_edge = true;
                            EdgeSlot::Multi
                        }
                    };
                }
            }
        }
    }
    // Union only across exact multiplicity-2 manifold edges so independent
    // shells kissing along a shared (2, 2) edge stay separate components.
    for &slot in &edge_slots {
        if let EdgeSlot::Two(a, b) = slot {
            let (ra, rb) = (uf_find(&mut parent, a), uf_find(&mut parent, b));
            if ra != rb {
                parent[rb as usize] = ra;
            }
        }
    }
    let mut slot_of = vec![u32::MAX; triangles.len()];
    let mut shells: Vec<Shell> = Vec::new();
    for (ti, t) in triangles.iter().enumerate() {
        if parent[ti] == u32::MAX {
            continue;
        }
        let Some(corners) = stored_corners(mesh, t) else {
            return true;
        };
        let root = uf_find(&mut parent, ti as u32) as usize;
        let idx = if slot_of[root] == u32::MAX {
            let next = shells.len() as u32;
            slot_of[root] = next;
            shells.push(Shell {
                six: 0.0,
                min: [f32::MAX; 3],
                max: [f32::MIN; 3],
                tris: Vec::new(),
            });
            next as usize
        } else {
            slot_of[root] as usize
        };
        let shell = &mut shells[idx];
        let [a, b, c] = corners.map(widen);
        shell.six += tetra_volume6(&a, &b, &c, reference);
        for p in corners {
            for k in 0..3 {
                shell.min[k] = shell.min[k].min(p[k]);
                shell.max[k] = shell.max[k].max(p[k]);
            }
        }
        shell.tris.push(ti);
    }
    if (!triangles.is_empty() && shells.is_empty()) || shells.iter().any(|s| !s.six.is_finite()) {
        return true;
    }
    if shells.len() <= 1
        || !(shells.iter().any(|s| s.six > 0.0) && shells.iter().any(|s| s.six < 0.0))
    {
        return false;
    }
    if shells.len() > MAX_SHELLS || (has_multi_edge && !all_shells_closed(mesh, triangles, &shells))
    {
        return true;
    }
    has_uncontained_opposite_winding(mesh, triangles, &shells)
}

#[cold]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn all_shells_closed(mesh: &Mesh, triangles: &[[u32; 3]], shells: &[Shell]) -> bool {
    let mut counts: FxHashMap<(Key3, Key3), i32> = FxHashMap::default();
    for shell in shells {
        counts.clear();
        for &ti in &shell.tris {
            let Some([p0, p1, p2]) = stored_corners(mesh, &triangles[ti]) else {
                return false;
            };
            let (Some(k0), Some(k1), Some(k2)) =
                (snap_corner(p0), snap_corner(p1), snap_corner(p2))
            else {
                return false;
            };
            for (a, b) in [(k0, k1), (k1, k2), (k2, k0)] {
                let (edge, delta) = if a < b { ((a, b), 1) } else { ((b, a), -1) };
                *counts.entry(edge).or_insert(0) += delta;
            }
        }
        if counts.values().any(|&c| c != 0) {
            return false;
        }
    }
    true
}

#[cold]
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn has_uncontained_opposite_winding(mesh: &Mesh, triangles: &[[u32; 3]], shells: &[Shell]) -> bool {
    let tri_of = |ti: usize| -> [[f64; 3]; 3] {
        stored_corners(mesh, &triangles[ti]).map_or([[0.0; 3]; 3], |c| c.map(widen))
    };
    let mut work = 0usize;
    // 1. Every pair of shells with overlapping AABBs must be strictly disjoint.
    //    Any crossing, boundary contact, or budget overflow declines as Unchecked.
    for (i, si) in shells.iter().enumerate() {
        if si.tris.is_empty() {
            continue;
        }
        let (min_i, max_i) = (widen(si.min), widen(si.max));
        for sj in &shells[(i + 1)..] {
            if sj.tris.is_empty() {
                continue;
            }
            let (min_j, max_j) = (widen(sj.min), widen(sj.max));
            if !boxes_overlap(&min_i, &max_i, &min_j, &max_j) {
                continue;
            }
            let ov_min = [
                min_i[0].max(min_j[0]),
                min_i[1].max(min_j[1]),
                min_i[2].max(min_j[2]),
            ];
            let ov_max = [
                max_i[0].min(max_j[0]),
                max_i[1].min(max_j[1]),
                max_i[2].min(max_j[2]),
            ];
            if shells_disjoint(&tri_of, &si.tris, &sj.tris, &ov_min, &ov_max, &mut work)
                != Some(true)
            {
                return true;
            }
        }
    }
    // 2. All shells are pairwise strictly disjoint and closed. By Jordan-Brouwer,
    //    a single canonical face centroid determines exact containment. Every
    //    nested shell must oppose its innermost container's sign, and all
    //    top-level shells must share one sign.
    let (mut top_pos, mut top_neg) = (false, false);
    for (i, s) in shells.iter().enumerate() {
        if s.tris.is_empty() {
            continue;
        }
        if s.six == 0.0 {
            return true;
        }
        let s_pos = s.six > 0.0;
        let s_abs = s.six.abs();
        let [a, b, c] = tri_of(s.tris[0]);
        let probe = [
            (a[0] + b[0] + c[0]) / 3.0,
            (a[1] + b[1] + c[1]) / 3.0,
            (a[2] + b[2] + c[2]) / 3.0,
        ];
        let mut innermost: Option<(f64, bool)> = None;
        for (j, outer) in shells.iter().enumerate() {
            let outer_abs = outer.six.abs();
            if j == i
                || outer_abs <= s_abs * (1.0 + 1.0e-6)
                || innermost.is_some_and(|(best, _)| outer_abs >= best)
                || !(0..3).all(|k| outer.min[k] <= s.min[k] && s.max[k] <= outer.max[k])
            {
                continue;
            }
            work = work.saturating_add(outer.tris.len());
            if work > MAX_WINDING_WORK {
                return true;
            }
            if winding(&outer.tris, &tri_of, probe).abs() > INSIDE_WINDING {
                innermost = Some((outer_abs, outer.six > 0.0));
            }
        }
        match innermost {
            Some((_, outer_pos)) => {
                if outer_pos == s_pos {
                    return true;
                }
            }
            None => {
                if s_pos {
                    top_pos = true;
                } else {
                    top_neg = true;
                }
                if top_pos && top_neg {
                    return true;
                }
            }
        }
    }
    false
}

#[inline]
fn snap_corner(p: [f32; 3]) -> Option<Key3> {
    let mut out = [0_i64; 3];
    for k in 0..3 {
        let c = f64::from(p[k]);
        if !c.is_finite() || c.abs() >= MAX_SNAP_COORD {
            return None;
        }
        out[k] = (c / CLOSURE_PITCH).round() as i64;
    }
    Some(out)
}

fn uf_find(parent: &mut [u32], mut x: u32) -> u32 {
    while parent[x as usize] != x {
        let p = parent[x as usize];
        parent[x as usize] = parent[p as usize];
        x = p;
    }
    x
}

/// Winding number of the closed shell `tris` about `p`.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn winding(tris: &[usize], tri: &dyn Fn(usize) -> [[f64; 3]; 3], p: [f64; 3]) -> f64 {
    let sub = |a: [f64; 3]| [a[0] - p[0], a[1] - p[1], a[2] - p[2]];
    let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let norm = |a: [f64; 3]| dot(a, a).sqrt();
    let cross = |a: [f64; 3], b: [f64; 3]| {
        [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    };
    let total: f64 = tris
        .iter()
        .map(|&t| {
            let [a, b, c] = tri(t).map(sub);
            let (la, lb, lc) = (norm(a), norm(b), norm(c));
            let denom = la * lb * lc + dot(a, b) * lc + dot(b, c) * la + dot(c, a) * lb;
            // Van Oosterom-Strackee solid angle of the triangle seen from `p`.
            2.0 * dot(a, cross(b, c)).atan2(denom)
        })
        .sum();
    total / (4.0 * std::f64::consts::PI)
}
