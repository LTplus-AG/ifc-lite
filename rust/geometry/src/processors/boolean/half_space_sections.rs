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

/// Order-preserving IEEE-754 f64 bit bijection matching `f64::total_cmp`.
#[inline]
fn f64_sort_key(x: f64) -> u64 {
    let bits = x.to_bits();
    let mask = ((bits as i64) >> 63) as u64 | 0x8000_0000_0000_0000;
    bits ^ mask
}

/// Iterative in-place heapsort for `(key, tag)` pairs. Worst-case O(n log n)
/// with zero allocation, shared across contact-sweep, seam-probe, and line helpers.
#[cold] #[inline(never)]
pub(super) fn sort_u64_u32(items: &mut [(u64, u32)]) {
    fn sift_down(slice: &mut [(u64, u32)], mut root: usize, end: usize) {
        loop {
            let mut child = root * 2 + 1;
            if child >= end { break; }
            if child + 1 < end && slice[child] < slice[child + 1] { child += 1; }
            if slice[root] < slice[child] {
                slice.swap(root, child);
                root = child;
            } else {
                break;
            }
        }
    }
    let n = items.len();
    if n < 2 { return; }
    for start in (0..n / 2).rev() { sift_down(items, start, n); }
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
    let mut bounds = parts
        .iter()
        .filter(|p| !p.mesh.is_empty())
        .map(|p| p.mesh.bounds());
    let (mut low, mut high) = bounds.next()?;
    for (a, b) in bounds {
        for k in 0..3 {
            low[k] = low[k].min(a[k]);
            high[k] = high[k].max(b[k]);
        }
    }
    Some(spacing_for_bounds((low, high)))
}

#[cold]
#[inline(never)]
fn groups(sets: &mut UnionFind, ids: &[usize], keep: Option<&[bool]>) -> Vec<Vec<usize>> {
    let mut slots = vec![u32::MAX; ids.len()];
    let mut out = Vec::<Vec<usize>>::new();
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
fn nearby(parts: &[Cut], fragments: &[seams::Fragment], spacing: Option<f64>) -> Vec<Vec<usize>> {
    if spacing.is_none() && fragments.len() < 2 {
        return Vec::new();
    }
    let mut ends = Vec::new();
    let mut low = [f64::INFINITY; 3];
    let mut high = [f64::NEG_INFINITY; 3];
    for (i, fragment) in fragments.iter().enumerate() {
        let mesh = &parts[fragment.first()].mesh;
        let pad = 2.0 * spacing.unwrap_or_else(|| weld_spacing(mesh));
        let loose = fragment.loose();
        let mut verts = Vec::with_capacity(loose.len() * 2);
        for &(a, b) in loose {
            verts.push(((a as u64) << 1) | 1);
            verts.push((b as u64) << 1);
        }
        verts.sort_unstable();
        let mut cursor = 0;
        while cursor < verts.len() {
            let id = (verts[cursor] >> 1) as usize;
            let mut degree = 0isize;
            while cursor < verts.len() && (verts[cursor] >> 1) as usize == id {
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
            ends.push((p, pad, i));
        }
    }
    let mut axis = 0;
    for k in 1..3 {
        if (high[k] - low[k]).total_cmp(&(high[axis] - low[axis])).is_ge() {
            axis = k;
        }
    }
    let mut order: Vec<(u64, u32)> = ends
        .iter()
        .enumerate()
        .map(|(k, &(a, r, _))| (f64_sort_key(a[axis] - r), k as u32))
        .collect();
    sort_u64_u32(&mut order);
    let mut sets = UnionFind::new(fragments.len());
    for (pos, &(_, idx_a)) in order.iter().enumerate() {
        let (a, r, x) = ends[idx_a as usize];
        for &(_, idx_b) in &order[pos + 1..] {
            let (b, s, y) = ends[idx_b as usize];
            if b[axis] - s > a[axis] + r {
                break;
            }
            if x != y && (0..3).all(|k| (a[k] - b[k]).abs() <= r + s) {
                sets.union(x as u32, y as u32);
            }
        }
    }
    let indices: Vec<_> = (0..fragments.len()).collect();
    let mut clusters = groups(&mut sets, &indices, None);
    if spacing.is_none() {
        clusters.retain(|ids| ids.len() > 1);
    }
    clusters
}

#[cold]
#[inline(never)]
pub(super) fn owner_range(loose_edges: &[(u64, u32)], edge: u64) -> Option<std::ops::Range<usize>> {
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
    Some(lo..end)
}

#[path = "half_space_seams.rs"]
mod seams;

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

// A broken outer chain leaves a shaft looking like a standalone
// polygon to the even-odd fill. In a partial section an inward wall
// needs an enclosing ring. Keep independent outer rings and their holes.
#[inline(never)]
pub(in super::super) fn omit_orphan_shafts(section: &mut Section, plane: &Plane) -> bool {
    if section.complete() || section.ring_ids().is_empty() {
        return false;
    }
    let shape = footprint(Some(section), plane, &axes(plane));
    let omit: Vec<bool> = shape
        .rings
        .iter()
        .enumerate()
        .map(|(i, ring)| {
            let [x, y] = ring[0];
            let mut area = 0.0;
            for k in 0..ring.len() {
                let [a, b] = ring[k];
                let [c, d] = ring[if k + 1 < ring.len() { k + 1 } else { 0 }];
                area += (a - x) * (d - y) - (b - y) * (c - x);
            }
            area < 0.
                && !shape
                    .rings
                    .iter()
                    .enumerate()
                    .any(|(j, other)| i != j && point_in_polygon(ring[0], other))
        })
        .collect();
    section.omit_rings(&omit);
    omit.contains(&true)
}

/// Sweep on the wider axis. Merge in input order, independently of
/// the sweep order, so the cap has deterministic vertex representatives.
#[inline(never)]
pub(super) fn overlapping(mut parts: Vec<Cut>, plane: &Plane, eps: f64) -> Vec<Vec<Cut>> {
    if parts.len() <= 1 {
        return parts.into_iter().map(|part| vec![part]).collect();
    }
    let axes = axes(plane);
    let mut sets = UnionFind::new(parts.len());
    let mut boxes = Vec::with_capacity(parts.len());
    let mut fragments = Vec::new();
    for (i, part) in parts.iter_mut().enumerate() {
        let section = contact_section(&part.mesh, plane, eps, None);
        if let Some(fragment) = section
            .as_ref()
            .and_then(|s| seams::Fragment::new(i, &part.mesh, s))
        {
            fragments.push(fragment);
        }
        boxes.push(footprint(section.as_ref(), plane, &axes));
        part.section = Some(section);
    }
    seams::join(
        &mut parts,
        fragments,
        plane,
        eps,
        &mut sets,
        &mut |i, section| {
            boxes[i] = footprint(Some(section), plane, &axes);
        },
    );
    let span = |i: usize| {
        let lo = boxes.iter().map(|b| b.low[i]).fold(f64::INFINITY, f64::min);
        let hi = boxes
            .iter()
            .map(|b| b.high[i])
            .fold(f64::NEG_INFINITY, f64::max);
        hi - lo
    };
    let x = usize::from(span(1) > span(0));
    let y = 1 - x;
    let mut order: Vec<(u64, u32)> = (0..parts.len())
        .filter(|&i| !boxes[i].rings.is_empty())
        .map(|i| (f64_sort_key(boxes[i].low[x]), i as u32))
        .collect();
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
                && sets.find(i as u32) != sets.find(j as u32)
                && a.rings
                    .iter()
                    .any(|u| b.rings.iter().any(|v| interact(u, v)))
            {
                sets.union(i as u32, j as u32);
            }
        }
    }
    let mut groups = Vec::<Vec<Cut>>::new();
    let mut slots = vec![u32::MAX; parts.len()];
    for (i, part) in parts.into_iter().enumerate() {
        let root = sets.find(i as u32) as usize;
        if slots[root] == u32::MAX {
            slots[root] = groups.len() as u32;
            groups.push(Vec::new());
        }
        groups[slots[root] as usize].push(part);
    }
    groups
}
