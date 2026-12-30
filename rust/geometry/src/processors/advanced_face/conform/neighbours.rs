// SPDX-License-Identifier: MPL-2.0
use super::{aspect, boundary, key, pack, points, Buffers, MAX_POINTS, P};
use std::collections::{BTreeMap, BTreeSet};

/// The cap plan is one planar outer ring without holes. Refine the
/// two sides of each original arc together. A chord fan at the old
/// midpoint cuts a thin ear, so constrain the whole new boundary.
pub(super) fn cap(buf: &Buffers, arcs: &[Vec<P>]) -> Option<Buffers> {
    let old = points(buf)?;
    let mut inserts = BTreeMap::new();
    for path in arcs {
        for triple in path.windows(3).step_by(2) {
            let e = (key(triple[2]), key(triple[0]));
            if inserts.insert(e, triple[1]).is_some() {
                return None;
            }
        }
    }
    let mut pts = Vec::new();
    for (&a, &b) in old.iter().zip(old.iter().cycle().skip(1)) {
        pts.push(a);
        if let Some(p) = inserts.remove(&(key(a), key(b))) {
            pts.push(p);
        }
    }
    if !inserts.is_empty() || pts.len() > MAX_POINTS {
        return None;
    }
    let normal = crate::triangulation::calculate_polygon_normal(&pts);
    let (uv, _, _, _) = crate::triangulation::project_to_2d(&pts, &normal);
    let edges: Vec<_> = (0..pts.len()).map(|i| (i, (i + 1) % pts.len())).collect();
    let (out, tris) = crate::cdt::triangulate_pslg_within_budget(&uv, &edges)?;
    if out != uv {
        return None;
    }
    let inside = super::super::bspline_trim_mesh::inside_triangles(&tris, &edges)?;
    let mut indices = Vec::new();
    for (tri, keep) in tris.chunks_exact(3).zip(inside) {
        if keep {
            indices.extend(tri.iter().map(|&v| v as u32));
        }
    }
    let ring: BTreeSet<_> = edges
        .iter()
        .map(|&(a, b)| (key(pts[a]), key(pts[b])))
        .collect();
    if indices.len() != 3 * (pts.len() - 2) || boundary(&pts, &indices)? != ring {
        return None;
    }
    let mesh = pack(&pts, indices);
    let stored = points(&mesh)?;
    for tri in mesh.1.chunks_exact(3) {
        let [a, b, c] = [tri[0], tri[1], tri[2]].map(|j| stored[j as usize]);
        if aspect(a, b, c) > 50. || (b - a).cross(&(c - a)).dot(&normal) <= 0. {
            return None;
        }
    }
    Some(mesh)
}

/// A planar triangulation may skip collinear generator samples, or
/// isolate them in flat ears. Replace the ears and split their support
/// triangle along the entire shared chain before shell cleanup.
pub(super) fn split(buf: &mut Buffers, chain: &[P]) -> Option<()> {
    let mut pts = points(buf)?;
    let mut offsets = BTreeMap::new();
    for (i, p) in pts.iter().enumerate() {
        if offsets.insert(key(*p), i).is_some() {
            return None;
        }
    }
    let mut ids = Vec::new();
    for p in chain.iter().rev() {
        ids.push(*offsets.get(&key(*p))?);
    }
    if !ids.windows(2).all(|w| (w[0] + 1) % pts.len() == w[1]) {
        return None;
    }
    let mut rank = vec![None; pts.len()];
    for (i, &v) in ids.iter().enumerate() {
        rank[v] = Some(i);
    }
    let mut result = Vec::new();
    let mut covered = vec![false; ids.len() - 1];
    for tri in buf.1.chunks_exact(3) {
        let t = [tri[0] as usize, tri[1] as usize, tri[2] as usize];
        if t.iter().any(|&v| v >= rank.len()) {
            return None;
        }
        if t.iter().all(|&v| rank[v].is_some()) {
            continue;
        }
        let Some((i, lo, hi)) = (0..3).find_map(|i| Some((i, rank[t[i]]?, rank[t[(i + 1) % 3]]?)))
        else {
            result.extend_from_slice(tri);
            continue;
        };
        if hi <= lo || covered[lo..hi].iter().any(|v| *v) {
            return None;
        }
        covered[lo..hi].fill(true);
        let apex = t[(i + 2) % 3];
        let path = &ids[lo..=hi];
        if path.len() == 2 {
            result.extend_from_slice(tri);
            continue;
        }
        let mut tip = apex;
        if path
            .windows(2)
            .any(|w| aspect(pts[w[0]], pts[w[1]], pts[apex]) > 50.)
        {
            // No diagonal flip can help when every off-line vertex is
            // too distant. Split the parent disk about its centroid,
            // keeping both off-generator edges with their original sense.
            let (a, b) = (ids[lo], ids[hi]);
            let center = P::from((pts[a].coords + pts[b].coords + pts[apex].coords) / 3.);
            if pts.len() >= MAX_POINTS
                || aspect(pts[b], pts[apex], center) > 50.
                || aspect(pts[apex], pts[a], center) > 50.
                || path
                    .windows(2)
                    .any(|w| aspect(pts[w[0]], pts[w[1]], center) > 50.)
            {
                return None;
            }
            tip = pts.len();
            pts.push(center);
            result.extend([
                b as u32,
                apex as u32,
                tip as u32,
                apex as u32,
                a as u32,
                tip as u32,
            ]);
        }
        for w in path.windows(2) {
            result.extend([w[0] as u32, w[1] as u32, tip as u32]);
        }
    }
    if !covered.iter().all(|v| *v) {
        return None;
    }
    *buf = pack(&pts, result);
    Some(())
}

/// An ear made entirely of rim samples can disappear at router precision.
/// Its opposite cylinder now keeps every step live, so cleanup may split a
/// long support into needles, or refuse the split and leave a T-junction.
pub(super) fn rim_ear(buf: &Buffers, rim: &[P]) -> Option<bool> {
    let pts = points(buf)?;
    let keys: BTreeSet<_> = rim.iter().copied().map(key).collect();
    for t in buf.1.chunks_exact(3) {
        let mut on_rim = true;
        for &i in t {
            on_rim &= keys.contains(&key(*pts.get(i as usize)?));
        }
        if on_rim {
            return Some(true);
        }
    }
    Some(false)
}

/// Only a hole-free planar disk spanning two point rims. Keep the entire
/// directed perimeter, including both lateral paths. Fan each short rim to
/// an inset on the strip centreline and join the fans at the side midpoints.
pub(super) fn flat_strip(buf: &Buffers, a: &[P], b: &[P]) -> Option<Buffers> {
    let original = points(buf)?;
    let expected = boundary(&original, &buf.1)?;
    let ab = super::path(buf, *a.last()?, *b.first()?)?;
    let ba = super::path(buf, *b.last()?, *a.first()?)?;
    let mut ring = Vec::new();
    let mut cuts = [0; 2];
    for (cut, (rim, side)) in cuts
        .iter_mut()
        .zip([(a, ab.as_slice()), (b, ba.as_slice())])
    {
        if side.len() < 3 || side.len().is_multiple_of(2) {
            return None;
        }
        ring.extend_from_slice(&rim[..rim.len() - 1]);
        *cut = ring.len() + side.len() / 2;
        ring.extend_from_slice(&side[..side.len() - 1]);
    }
    let n = ring.len();
    if n != original.len()
        || n + 2 > MAX_POINTS
        || buf.1.len() != 3 * (n - 2)
        || ring.iter().copied().map(key).collect::<BTreeSet<_>>().len() != n
    {
        return None;
    }
    let normal = crate::triangulation::calculate_polygon_normal(&ring);
    let mid = (ring[cuts[0]].coords + ring[cuts[1]].coords) * 0.5;
    for rim in [a, b] {
        let end = (rim.first()?.coords + rim.last()?.coords) * 0.5;
        // Halfway into the first quarter of the strip on a four-step side.
        ring.push(P::from(end + (mid - end) * 0.25));
    }
    let mut indices = Vec::with_capacity(3 * (n + 2));
    let mut emit = |i: usize, j: usize, k: usize| {
        indices.extend([i as u32, j as u32, k as u32]);
    };
    for i in 0..n {
        let tip = if (cuts[0]..cuts[1]).contains(&i) {
            n + 1
        } else {
            n
        };
        emit(i, (i + 1) % n, tip);
    }
    emit(n, cuts[0], n + 1);
    emit(n + 1, cuts[1], n);
    let result = pack(&ring, indices);
    let stored = points(&result)?;
    if boundary(&stored, &result.1)? != expected {
        return None;
    }
    for t in result.1.chunks_exact(3) {
        let [p, q, r] = [t[0], t[1], t[2]].map(|i| stored[i as usize]);
        if aspect(p, q, r) > 50. || (q - p).cross(&(r - p)).dot(&normal) <= 0. {
            return None;
        }
    }
    Some(result)
}
