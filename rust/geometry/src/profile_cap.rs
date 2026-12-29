// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Recover cap boundaries lost with unrepresentable faces (#7631,
//! the source-cap defect isolated from #6940's opening-weld defect).
//!
//! The multi-ring path retries an earcut TRIANGLE DEFICIT on a profile with
//! holes and an exact-positive f64 face that collapses or reverses in local
//! f32. Representable caps retain established triangulation and hygiene,
//! including geometrically valid collinear subdivisions. A complete cap
//! over N nonduplicate boundary vertices and H disjoint interior holes has
//! N + 2H - 2 triangles. An equal-count result keeps the established path.
//! A deficit only triggers inspection: actual missing boundaries, a valid
//! ring domain, and a complete oriented CDT are required before adoption.
//! Faces outside the missing/collapsed vertex stars retain their diagonals;
//! opening arrangements must not change merely because a remote cap is repaired.

use crate::math::geom2d::{on_segment, orientation, segments_intersect};
use nalgebra::Point2;

type Edge = (usize, usize);

// The optional domain proof scans segment pairs. Bound that work independently
// of file size: at most 32,640 pairs, before entering the existing bounded CDT.
// Larger profiles retain safe_earcut, just as a declined constrained retry does.
const MAX_RECOVERY_VERTICES: usize = 256;

fn point(data: &[f64], i: usize) -> [f64; 2] {
    [data[2 * i], data[2 * i + 1]]
}
fn edge(a: usize, b: usize) -> Edge {
    (a.min(b), a.max(b))
}

/// Normalise only consecutive and closing coordinate duplicates, exactly as
/// safe_earcut does. Retain collinear corners and distinct nearly equal points.
/// `original` supplies an index remap, never a floating-point coordinate lookup.
#[cold] #[inline(never)]
fn normalized_ring(data: &[f64], start: usize, end: usize) -> Vec<usize> {
    let mut original = Vec::with_capacity((end - start).min(MAX_RECOVERY_VERTICES));
    for i in start..end {
        if original
            .last()
            .is_none_or(|&j| point(data, i) != point(data, j))
        {
            original.push(i);
        }
    }
    if matches!(original.as_slice(), [first, .., last] if point(data, *first) == point(data, *last)) {
        original.pop();
    }
    original
}

/// Effective vertex count without allocating the retry's rings/maps on the
/// ordinary path. Closing/consecutive duplicates contribute no profile edge.
fn ring_len(data: &[f64], start: usize, end: usize) -> usize {
    if start == end {
        return 0;
    }
    let count = 1
        + (start + 1..end)
            .filter(|&i| point(data, i) != point(data, i - 1))
            .count();
    count - usize::from(count > 1 && point(data, start) == point(data, end - 1))
}

#[cold] #[inline(never)]
fn contains(p: [f64; 2], ring: &[usize], data: &[f64]) -> bool {
    let mut inside = false;
    for i in 0..ring.len() {
        let (a, b) = (
            point(data, ring[i]),
            point(data, ring[(i + 1) % ring.len()]),
        );
        if (a[1] > p[1]) != (b[1] > p[1]) && (orientation(a, b, p) > 0) == (b[1] > a[1]) {
            inside = !inside;
        }
    }
    inside
}

/// Decline malformed profiles rather than reinterpret safe_earcut's outside
/// rings (separate polygons), straddlers, touching rings or nested holes.
#[cold] #[inline(never)]
fn simple_domain(rings: &[Vec<usize>], data: &[f64]) -> bool {
    let mut edges = Vec::new();
    for r in rings {
        for i in 0..r.len() {
            edges.push((r[i], r[(i + 1) % r.len()]));
        }
    }
    for (i, &(a, b)) in edges.iter().enumerate() {
        for &(c, d) in &edges[i + 1..] {
            let (pa, pb, pc, pd) = (
                point(data, a),
                point(data, b),
                point(data, c),
                point(data, d),
            );
            // Adjacent edges may meet at their common endpoint, but may not
            // double back and overlap. All other contact is rejected.
            if b == c {
                if on_segment(pb, pa, pd) || on_segment(pb, pd, pa) {
                    return false;
                }
            } else if a == d {
                if on_segment(pa, pb, pc) || on_segment(pa, pc, pb) {
                    return false;
                }
            } else if segments_intersect(pa, pb, pc, pd) {
                return false;
            }
        }
    }
    for (i, ring) in rings.iter().enumerate().skip(1) {
        let p = point(data, ring[0]);
        if !contains(p, &rings[0], data) {
            return false;
        }
        for (j, other) in rings.iter().enumerate().skip(1) {
            if i != j && contains(p, other, data) {
                return false;
            }
        }
    }
    true
}

/// A CCW planar cap has every boundary edge once and every other edge once
/// each way. Requiring the COMPLETE edge set also rejects extra boundaries,
/// duplicate faces, zero-area triangles and a missing disconnected region.
#[cold] #[inline(never)]
fn complete_cap(indices: &[usize], rings: &[Vec<usize>], data: &[f64]) -> bool {
    if !indices.len().is_multiple_of(3) {
        return false;
    }
    let n_pts = data.len() / 2;
    let mut boundary = Vec::new();
    for r in rings {
        for i in 0..r.len() {
            boundary.push(edge(r[i], r[(i + 1) % r.len()]));
        }
    }
    boundary.sort_unstable();
    boundary.dedup();
    let mut dir = Vec::with_capacity(indices.len());
    for t in indices.chunks_exact(3) {
        if t[0] >= n_pts || t[1] >= n_pts || t[2] >= n_pts
            || orientation(point(data, t[0]), point(data, t[1]), point(data, t[2])) <= 0
        { return false; }
        dir.push((t[0], t[1]));
        dir.push((t[1], t[2]));
        dir.push((t[2], t[0]));
    }
    dir.sort_unstable();
    if dir.windows(2).any(|w| w[0] == w[1]) { return false; }
    boundary.iter().all(|&(a, b)| dir.binary_search(&(a, b)).is_ok() ^ dir.binary_search(&(b, a)).is_ok())
        && dir.iter().all(|&(a, b)| {
            let on_boundary = boundary.binary_search(&edge(a, b)).is_ok();
            let has_twin = dir.binary_search(&(b, a)).is_ok();
            if on_boundary { !has_twin } else { has_twin }
        })
}

/// `Some(true)` identifies the measured lost-face class: every input triangle
/// is finite and positive in f64, but at least one is zero/reversed after the
/// mesh's local f32 cast. Nonfinite casts are unsupported, not a repair trigger.
/// This selects a bounded retry; it does not certify later placement or RTC.
#[cold] #[inline(never)]
fn unrepresentable_face(data: &[f64], indices: &[usize]) -> Option<bool> {
    if !indices.len().is_multiple_of(3) {
        return None;
    }
    let mut found = false;
    for t in indices.chunks_exact(3) {
        if t.iter().any(|&i| i >= data.len() / 2) {
            return None;
        }
        let original = [point(data, t[0]), point(data, t[1]), point(data, t[2])];
        if !original.iter().flatten().all(|v| v.is_finite())
            || orientation(original[0], original[1], original[2]) <= 0
        {
            return None;
        }
        let rounded = original.map(|p| p.map(|v| f64::from(v as f32)));
        if !rounded.iter().flatten().all(|v| v.is_finite()) {
            return None;
        }
        found |= orientation(rounded[0], rounded[1], rounded[2]) <= 0;
    }
    Some(found)
}

fn stored_point(data: &[f64], i: usize) -> [f64; 2] { [f64::from(data[2 * i] as f32), f64::from(data[2 * i + 1] as f32)] }

#[inline(never)]
fn tri_height_sq(a: [f64; 2], b: [f64; 2], c: [f64; 2]) -> (f64, f64) {
    let area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    let edge = |p: [f64; 2], q: [f64; 2]| { let (dx, dy) = (p[0] - q[0], p[1] - q[1]); dx * dx + dy * dy };
    let span = edge(a, b).max(edge(b, c)).max(edge(c, a));
    (area * area / span, span)
}

/// Try a fan from an existing corner on a straight single rim (#14671).
#[inline(never)]
fn recover_straight_rim(data: &[f64], indices: &[usize]) -> Option<Vec<usize>> {
    let n = data.len() / 2;
    if !(4..=33).contains(&n) || indices.is_empty() { return None; }
    let count = ring_len(data, 0, n);
    if !(4..=32).contains(&count) || indices.len() > 3 * (count - 2)
        || !indices.len().is_multiple_of(3) || indices.iter().any(|&i| i >= n)
    { return None; }
    const ASPECT: f64 = 65536.0;
    let mut height_sq = 0.0;
    if indices.len() == 3 * (count - 2) {
        let mut thin = false;
        height_sq = f64::INFINITY;
        for &tri in indices.as_chunks::<3>().0 {
            let (h, span) = tri_height_sq(stored_point(data, tri[0]), stored_point(data, tri[1]), stored_point(data, tri[2]));
            thin |= h * ASPECT * ASPECT < span;
            height_sq = height_sq.min(h);
        }
        if !thin { return None; }
    }
    search_straight_rim(data, n, count, height_sq)
}

#[cold] #[inline(never)]
fn search_straight_rim(data: &[f64], n: usize, count: usize, mut height_sq: f64) -> Option<Vec<usize>> {
    let ring = normalized_ring(data, 0, n);
    let mut rounded = Vec::with_capacity(2 * n);
    for i in 0..n {
        let p = stored_point(data, i);
        if !p[0].is_finite() || !p[1].is_finite() { return None; }
        rounded.push(p[0]);
        rounded.push(p[1]);
    }
    if !simple_domain(std::slice::from_ref(&ring), data) || !simple_domain(std::slice::from_ref(&ring), &rounded) {
        return None;
    }
    let at = |i: usize| ring[i % count];
    if !(0..count).any(|i| orientation(stored_point(data, at(i)), stored_point(data, at(i + 1)), stored_point(data, at(i + 2))) == 0) {
        return None;
    }
    let mut best = None;
    for root in 0..count {
        let mut fan = Vec::with_capacity(3 * (count - 2));
        let mut minimum = f64::INFINITY;
        let clockwise = orientation(stored_point(data, at(root)), stored_point(data, at(root + 1)), stored_point(data, at(root + 2))) < 0;
        for k in 1..count - 1 {
            let mut tri = [at(root), at(root + k), at(root + k + 1)];
            if clockwise { tri.swap(1, 2); }
            minimum = minimum.min(tri_height_sq(stored_point(data, tri[0]), stored_point(data, tri[1]), stored_point(data, tri[2])).0);
            fan.extend_from_slice(&tri);
        }
        if minimum > height_sq && complete_cap(&fan, std::slice::from_ref(&ring), data)
            && unrepresentable_face(data, &fan) == Some(false)
        { height_sq = minimum; best = Some(fan); }
    }
    best
}

#[inline(never)]
pub(super) fn recover_missing_boundaries(data: &[f64], holes: &[usize], earcut: &[usize]) -> Option<Vec<usize>> {
    if holes.is_empty() { return recover_straight_rim(data, earcut); }
    recover_holed_boundaries(data, holes, earcut)
}

#[cold] #[inline(never)]
fn recover_holed_boundaries(data: &[f64], holes: &[usize], earcut: &[usize]) -> Option<Vec<usize>> {
    let mut count = 0usize;
    let mut start = 0;
    for end in holes.iter().copied().chain(std::iter::once(data.len() / 2)) {
        let n = ring_len(data, start, end);
        if n < 3 {
            return None;
        }
        count += n;
        start = end;
    }
    let expected = count + 2 * holes.len() - 2;
    if earcut.len() / 3 >= expected
        || count > MAX_RECOVERY_VERTICES
        || unrepresentable_face(data, earcut) != Some(true)
    {
        return None;
    }

    let mut rings = Vec::with_capacity(holes.len() + 1);
    start = 0;
    for end in holes.iter().copied().chain(std::iter::once(data.len() / 2)) {
        rings.push(normalized_ring(data, start, end));
        start = end;
    }
    // safe_earcut already remaps its indices to the first nonduplicate source
    // vertex, which is also the normalization convention above.
    if complete_cap(earcut, &rings, data) || !simple_domain(&rings, data) {
        return None;
    }

    let n_pts = data.len() / 2;
    let mut original = Vec::with_capacity(count);
    let mut points = Vec::with_capacity(count);
    let mut remap = vec![0usize; n_pts];
    for r in &rings {
        for &i in r {
            remap[i] = original.len();
            original.push(i);
            let p = point(data, i);
            points.push(Point2::new(p[0], p[1]));
        }
    }
    // Preserve earcut faces outside the affected vertex stars: changing unrelated diagonals
    // changes the exact-kernel opening arrangement (#7631, Revit 13797).
    // Only the affected vertex stars may be retriangulated.
    let mut constraints = Vec::with_capacity(count + earcut.len());
    for r in &rings {
        for i in 0..r.len() {
            constraints.push(edge(remap[r[i]], remap[r[(i + 1) % r.len()]]));
        }
    }
    let mut existing = Vec::with_capacity(earcut.len());
    let mut repair = vec![false; n_pts];
    for t in earcut.chunks_exact(3) {
        existing.push(edge(t[0], t[1]));
        existing.push(edge(t[1], t[2]));
        existing.push(edge(t[2], t[0]));
        if unrepresentable_face(data, t) == Some(true) {
            repair[t[0]] = true;
            repair[t[1]] = true;
            repair[t[2]] = true;
        }
    }
    existing.sort_unstable();
    for ring in &rings {
        for i in 0..ring.len() {
            let (a, b) = (ring[i], ring[(i + 1) % ring.len()]);
            if existing.binary_search(&edge(a, b)).is_err() {
                repair[a] = true;
                repair[b] = true;
            }
        }
    }
    for triangle in earcut.chunks_exact(3) {
        // A collapsed face needs its incident vertex star to change diagonals;
        // locking its neighbouring faces would lock the collapsed face too.
        if !repair[triangle[0]] && !repair[triangle[1]] && !repair[triangle[2]] {
            constraints.push(edge(remap[triangle[0]], remap[triangle[1]]));
            constraints.push(edge(remap[triangle[1]], remap[triangle[2]]));
            constraints.push(edge(remap[triangle[2]], remap[triangle[0]]));
        }
    }
    constraints.sort_unstable();
    constraints.dedup();
    let (points, all_indices) = crate::cdt::triangulate_pslg(&points, &constraints)?;
    let mut indices = Vec::with_capacity(all_indices.len());
    for t in all_indices.chunks_exact(3) {
        let p = [
            (points[t[0]].x + points[t[1]].x + points[t[2]].x) / 3.0,
            (points[t[0]].y + points[t[1]].y + points[t[2]].y) / 3.0,
        ];
        if contains(p, &rings[0], data) && !rings[1..].iter().any(|r| contains(p, r, data)) {
            indices.extend_from_slice(t);
        }
    }
    // No Steiner vertices and no reordered/replaced inputs: keep the generic
    // scalar coordinates, not f64 values reconstructed from a coordinate map.
    if points.len() != original.len()
        || indices.len() / 3 != expected
        || !points
            .iter()
            .zip(&original)
            .all(|(p, &i)| [p.x, p.y] == point(data, i))
    {
        return None;
    }
    let remapped: Option<Vec<usize>> = indices.iter().map(|&i| original.get(i).copied()).collect();
    let remapped = remapped?;
    (complete_cap(&remapped, &rings, data) && unrepresentable_face(data, &remapped) == Some(false))
        .then_some(remapped)
}

#[cfg(test)]
#[path = "profile_cap_predicate_tests.rs"]
mod predicate_tests;
