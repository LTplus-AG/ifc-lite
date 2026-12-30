// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Nested sections need a shared cap, but distant sections must not
//! enlarge one another's weld grid. Work in the cutting plane.
use super::super::halfspace_cap::{contact_section, spacing_for_bounds, weld_spacing, Section};
use super::Cut;
use crate::csg::Plane;
use crate::math::geom2d::segments_intersect;
use crate::math::v2::{point_in_polygon, P2};
use crate::{UnionFind, Vector3};

/// Encode the numeric sweep order for the shared integer heap. Both zeros
/// and all NaNs must tie within their group so the source index breaks ties.
#[inline]
fn f64_sort_key(x: f64) -> u64 {
    use std::cmp::Ordering;
    const SIGN: u64 = 1 << 63;
    match crate::cmp_f64_nan_last(x, 0.0) {
        Ordering::Less => !x.to_bits(),
        Ordering::Equal => SIGN,
        Ordering::Greater if x.is_nan() => u64::MAX,
        Ordering::Greater => x.to_bits() | SIGN,
    }
}

/// Iterative in-place heapsort for `(key, tag)` pairs. Worst-case O(n log n)
/// with zero allocation, shared across contact-sweep, seam-probe, and line helpers.
#[cold]
#[inline(never)]
pub(super) fn sort_u64_u32(items: &mut [(u64, u32)]) {
    fn sift_down(slice: &mut [(u64, u32)], mut root: usize, end: usize) {
        loop {
            let mut child = root * 2 + 1;
            if child >= end {
                break;
            }
            if child + 1 < end && slice[child] < slice[child + 1] {
                child += 1;
            }
            if slice[root] < slice[child] {
                slice.swap(root, child);
                root = child;
            } else {
                break;
            }
        }
    }
    let n = items.len();
    if n < 2 {
        return;
    }
    for start in (0..n / 2).rev() {
        sift_down(items, start, n);
    }
    for end in (1..n).rev() {
        items.swap(0, end);
        sift_down(items, 0, end);
    }
}

struct Footprint {
    low: P2,
    high: P2,
    rings: Vec<Vec<P2>>,
}

#[cold]
#[inline(never)]
fn footprint(section: Option<&Section>, plane: &Plane, axes: &[Vector3<f64>; 2]) -> Footprint {
    let mut low = [f64::INFINITY; 2];
    let mut high = [f64::NEG_INFINITY; 2];
    let mut rings = Vec::new();
    if let Some(section) = section {
        for ring in section.ring_ids() {
            let mut projected = Vec::with_capacity(ring.len());
            for &id in ring {
                let point = section.pos(id) - plane.point;
                let xy = [point.dot(&axes[0]), point.dot(&axes[1])];
                for i in 0..2 {
                    low[i] = low[i].min(xy[i]);
                    high[i] = high[i].max(xy[i]);
                }
                projected.push(xy);
            }
            rings.push(projected);
        }
    }
    Footprint { low, high, rings }
}

// For disjoint boundaries a single point decides containment. Crossing
// boundaries also need to be processed together even if both starts lie
// outside. The capper returns rings with at least three vertices.
#[cold]
#[inline(never)]
fn interact(a: &[P2], b: &[P2]) -> bool {
    if point_in_polygon(a[0], b) || point_in_polygon(b[0], a) {
        return true;
    }
    for i in 0..a.len() {
        let p = a[i];
        let q = a[if i + 1 < a.len() { i + 1 } else { 0 }];
        for j in 0..b.len() {
            let r = b[j];
            let s = b[if j + 1 < b.len() { j + 1 } else { 0 }];
            if segments_intersect(p, q, r, s) {
                return true;
            }
        }
    }
    false
}

// Use exactly the bounds that the whole clipped mesh would have had,
// including distant closed parts, but never put their vertices on this grid.
#[cold]
#[inline(never)]
fn host_spacing(parts: &[Cut]) -> Option<f64> {
    let mut low = [f32::INFINITY; 3];
    let mut high = [f32::NEG_INFINITY; 3];
    let mut any = false;
    for p in parts {
        if p.mesh.is_empty() {
            continue;
        }
        let (a, b) = p.mesh.bounds();
        for k in 0..3 {
            low[k] = low[k].min(a[k]);
            high[k] = high[k].max(b[k]);
        }
        any = true;
    }
    any.then(|| spacing_for_bounds((crate::Point3::from(low), crate::Point3::from(high))))
}

#[cold]
#[inline(never)]
fn groups(sets: &mut UnionFind, ids: &[u32], keep: Option<&[bool]>) -> Vec<Vec<u32>> {
    let mut slots = vec![u32::MAX; ids.len()];
    let mut out = Vec::<Vec<u32>>::new();
    for (i, &index) in ids.iter().enumerate() {
        if keep.is_some_and(|flags| !flags[i]) {
            continue;
        }
        let root = sets.find(i as u32) as usize;
        if slots[root] == u32::MAX {
            slots[root] = out.len() as u32;
            out.push(Vec::new());
        }
        out[slots[root] as usize].push(index);
    }
    out
}

// Only unfinished paths whose ends are close enough to share a weld
// need a joint probe. The sweep is a broad phase, never a weld. Use
// local scales first, then the clipped host grid for unresolved paths.
#[cold]
#[inline(never)]
fn nearby(parts: &[Cut], fragments: &[seams::Fragment], spacing: Option<f64>) -> Vec<Vec<u32>> {
    if spacing.is_none() && fragments.len() < 2 {
        return Vec::new();
    }
    let mut end_box: Vec<[f64; 4]> = Vec::new();
    let mut end_owner: Vec<u32> = Vec::new();
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for (i, fragment) in fragments.iter().enumerate() {
        let mesh = &parts[fragment.first()].mesh;
        let pad = 2.0 * spacing.unwrap_or_else(|| weld_spacing(mesh));
        let loose = fragment.loose();
        let mut verts = Vec::with_capacity(loose.len() * 2);
        for &(a, b) in loose {
            verts.push((u64::from(a) << 1) | 1);
            verts.push(u64::from(b) << 1);
        }
        verts.sort_unstable();
        let mut cursor = 0;
        while cursor < verts.len() {
            let id = (verts[cursor] >> 1) as u32;
            let mut degree = 0i32;
            while cursor < verts.len() && (verts[cursor] >> 1) as u32 == id {
                degree += if verts[cursor] & 1 != 0 { 1 } else { -1 };
                cursor += 1;
            }
            if degree == 0 {
                continue;
            }
            let (part, vertex) = fragment.source(id);
            let p = parts[part].mesh.positions.as_chunks::<3>().0[vertex].map(f64::from);
            for k in 0..3 {
                low[k] = low[k].min(p[k]);
                high[k] = high[k].max(p[k]);
            }
            end_box.push([p[0], p[1], p[2], pad]);
            end_owner.push(i as u32);
        }
    }
    let mut axis = 0;
    for k in 1..3 {
        if crate::cmp_f64_nan_last(high[k] - low[k], high[axis] - low[axis]).is_ge() {
            axis = k;
        }
    }
    let mut order: Vec<(u64, u32)> = Vec::with_capacity(end_box.len());
    for (k, a) in end_box.iter().enumerate() {
        order.push((f64_sort_key(a[axis] - a[3]), k as u32));
    }
    sort_u64_u32(&mut order);
    let mut sets = UnionFind::new(fragments.len());
    for (pos, &(_, idx_a)) in order.iter().enumerate() {
        let a = end_box[idx_a as usize];
        let x = end_owner[idx_a as usize];
        for &(_, idx_b) in &order[pos + 1..] {
            let b = end_box[idx_b as usize];
            if b[axis] - b[3] > a[axis] + a[3] {
                break;
            }
            let y = end_owner[idx_b as usize];
            if x != y && (0..3).all(|k| (a[k] - b[k]).abs() <= a[3] + b[3]) {
                sets.union(x, y);
            }
        }
    }
    let indices: Vec<u32> = (0..fragments.len() as u32).collect();
    let mut clusters = groups(&mut sets, &indices, None);
    if spacing.is_none() {
        clusters.retain(|ids| ids.len() > 1);
    }
    clusters
}

#[cold]
#[inline(never)]
pub(super) fn owner_range(loose_edges: &[(u64, u32)], edge: u64) -> Option<(u32, u32)> {
    let (mut lo, mut hi) = (0, loose_edges.len());
    while lo < hi {
        let mid = lo + (hi - lo) / 2;
        if loose_edges[mid].0 < edge {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    if lo >= loose_edges.len() || loose_edges[lo].0 != edge {
        return None;
    }
    let mut end = lo + 1;
    while end < loose_edges.len() && loose_edges[end].0 == edge {
        end += 1;
    }
    Some((lo as u32, end as u32))
}

#[path = "half_space_seams.rs"]
mod seams;

#[cold]
#[inline(never)]
fn axes(plane: &Plane) -> [Vector3<f64>; 2] {
    let n = plane.normal;
    let seed = if n.x.abs() < n.y.abs() {
        Vector3::x()
    } else {
        Vector3::y()
    };
    let u = n.cross(&seed).normalize();
    [u, n.cross(&u)]
}

#[cold]
#[inline(never)]
fn omit_orphan_shafts_slow(section: &mut Section, plane: &Plane) -> bool {
    let shape = footprint(Some(section), plane, &axes(plane));
    let mut omit = vec![false; shape.rings.len()];
    let mut any = false;
    for (i, ring) in shape.rings.iter().enumerate() {
        let [x, y] = ring[0];
        let mut area = 0.0;
        for k in 0..ring.len() {
            let [a, b] = ring[k];
            let [c, d] = ring[if k + 1 < ring.len() { k + 1 } else { 0 }];
            area += (a - x) * (d - y) - (b - y) * (c - x);
        }
        if area < 0.0 {
            let enclosed = shape
                .rings
                .iter()
                .enumerate()
                .any(|(j, other)| i != j && point_in_polygon(ring[0], other));
            if !enclosed {
                omit[i] = true;
                any = true;
            }
        }
    }
    section.omit_rings(&omit);
    any
}

// A broken outer chain leaves a shaft looking like a standalone
// polygon to the even-odd fill. In a partial section an inward wall
// needs an enclosing ring. Keep independent outer rings and their holes.
#[inline(never)]
pub(in super::super) fn omit_orphan_shafts(section: &mut Section, plane: &Plane) -> bool {
    if section.complete() || section.ring_ids().is_empty() {
        return false;
    }
    omit_orphan_shafts_slow(section, plane)
}

/// Sweep on the wider axis. Merge in input order, independently of
/// the sweep order, so the cap has deterministic vertex representatives.
#[cold]
#[inline(never)]
pub(super) fn overlapping(parts: &mut [Cut], plane: &Plane, eps: f64) -> Vec<Vec<u32>> {
    if parts.is_empty() {
        return Vec::new();
    }
    if parts.len() == 1 {
        return vec![vec![0]];
    }
    let axes = axes(plane);
    let mut sets = UnionFind::new(parts.len());
    let mut boxes = Vec::with_capacity(parts.len());
    let mut fragments = Vec::new();
    for (i, part) in parts.iter_mut().enumerate() {
        let section = contact_section(&part.mesh, plane, eps, None);
        if let Some(fragment) = section
            .as_ref()
            .and_then(|s| seams::Fragment::new(i as u32, &part.mesh, s))
        {
            fragments.push(fragment);
        }
        boxes.push(footprint(section.as_ref(), plane, &axes));
        part.section = Some(section);
    }
    seams::join(
        parts,
        fragments,
        plane,
        eps,
        &mut sets,
        &mut |i, section| {
            boxes[i] = footprint(Some(section), plane, &axes);
        },
    );
    let mut lo = [f64::INFINITY; 2];
    let mut hi = [f64::NEG_INFINITY; 2];
    for b in &boxes {
        for k in 0..2 {
            lo[k] = lo[k].min(b.low[k]);
            hi[k] = hi[k].max(b.high[k]);
        }
    }
    let x = usize::from((hi[1] - lo[1]) > (hi[0] - lo[0]));
    let y = 1 - x;
    let mut order: Vec<(u64, u32)> = Vec::new();
    for (i, b) in boxes.iter().enumerate() {
        if !b.rings.is_empty() {
            order.push((f64_sort_key(b.low[x]), i as u32));
        }
    }
    sort_u64_u32(&mut order);
    for (k, &(_, i_u32)) in order.iter().enumerate() {
        let i = i_u32 as usize;
        let a = &boxes[i];
        for &(_, j_u32) in &order[k + 1..] {
            let j = j_u32 as usize;
            let b = &boxes[j];
            if b.low[x] > a.high[x] + eps {
                break;
            }
            if a.low[y] <= b.high[y] + eps
                && b.low[y] <= a.high[y] + eps
                && sets.find(i_u32) != sets.find(j_u32)
                && a.rings
                    .iter()
                    .any(|u| b.rings.iter().any(|v| interact(u, v)))
            {
                sets.union(i_u32, j_u32);
            }
        }
    }
    let indices: Vec<u32> = (0..parts.len() as u32).collect();
    groups(&mut sets, &indices, None)
}

#[cfg(test)]
#[path = "half_space_sections_tests.rs"]
mod tests;
