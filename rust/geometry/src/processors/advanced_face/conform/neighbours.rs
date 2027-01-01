// SPDX-License-Identifier: MPL-2.0
use super::super::analytic_plan::strip::push_tri;
use super::flat::{perimeter, PointIndex, Step};
use super::{aspect, boundary, key, pack, points, Buffers, MAX_POINTS, P};
use nalgebra::Vector3;

/// Pack a planar replacement. Refuse it if the stored f32 triangles change the
/// directed boundary, face away from `normal` or are slivers.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn planar(pts: &[P], indices: Vec<u32>, normal: &Vector3<f64>, ring: &[Step]) -> Option<Buffers> {
    let mesh = pack(pts, indices);
    if boundary(&mesh)? != ring {
        return None;
    }
    let stored = points(&mesh)?;
    for t in mesh.1.chunks_exact(3) {
        let [a, b, c] = [t[0], t[1], t[2]].map(|i| stored[i as usize]);
        if aspect(&a, &b, &c) > 50. || (b - a).cross(&(c - a)).dot(normal) <= 0. {
            return None;
        }
    }
    Some(mesh)
}

/// Where `step`'s new point is listed. At most 64 of them: 16 patches, two
/// circles each, two halves per circle.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn place(inserts: &[(Step, &P)], step: &Step) -> Option<usize> {
    inserts.iter().position(|entry| entry.0 == *step)
}

/// The cap plan is one planar outer ring without holes. Refine the
/// two sides of each original arc together. A chord fan at the old
/// midpoint cuts a thin ear, so constrain the whole new boundary.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn cap(buf: &Buffers, arcs: &[Vec<P>]) -> Option<Buffers> {
    let old = points(buf)?;
    // Each patch contributes at most two five-point arcs (two inserts each).
    let mut inserts: Vec<(Step, &P)> = Vec::new();
    for path in arcs {
        let mut i = 0;
        while i + 2 < path.len() {
            let e = [key(&path[i + 2]), key(&path[i])];
            if place(&inserts, &e).is_some() {
                return None;
            }
            inserts.push((e, &path[i + 1]));
            i += 2;
        }
    }
    let mut pts = Vec::new();
    for (i, a) in old.iter().enumerate() {
        pts.push(*a);
        if let Some(i) = place(&inserts, &[key(a), key(&old[(i + 1) % old.len()])]) {
            pts.push(*inserts.swap_remove(i).1);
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
            push_tri(&mut indices, tri[0] as u32, tri[1] as u32, tri[2] as u32);
        }
    }
    if indices.len() != 3 * (pts.len() - 2) {
        return None;
    }
    planar(&pts, indices, &normal, &perimeter(&pts))
}

/// Whether a fan from `tip` over consecutive points has a sliver.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn thin_fan(pts: &[P], path: &[usize], tip: &P) -> bool {
    path.windows(2)
        .any(|w| aspect(&pts[w[0]], &pts[w[1]], tip) > 50.)
}

/// A planar triangulation may skip collinear generator samples, or
/// isolate them in flat ears. Replace the ears and split their support
/// triangle along the entire shared chain before shell cleanup.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn split(buf: &mut Buffers, chain: &[P]) -> Option<()> {
    let mut pts = points(buf)?;
    let offsets = PointIndex::unique(&pts)?;
    let mut ids = Vec::new();
    for p in chain.iter().rev() {
        ids.push(offsets.find(p)?);
    }
    if !ids.windows(2).all(|w| (w[0] + 1) % pts.len() == w[1]) {
        return None;
    }
    // One more than a vertex's place on the chain, zero off it.
    let mut rank = vec![0usize; pts.len()];
    for (i, &v) in ids.iter().enumerate() {
        rank[v] = i + 1;
    }
    let mut result = Vec::new();
    let mut covered = vec![false; ids.len() - 1];
    for tri in buf.1.chunks_exact(3) {
        let t = [tri[0] as usize, tri[1] as usize, tri[2] as usize];
        let on = [rank[t[0]], rank[t[1]], rank[t[2]]];
        if !on.contains(&0) {
            continue;
        }
        let Some(i) = (0..3).find(|&i| on[i] > 0 && on[(i + 1) % 3] > 0) else {
            push_tri(&mut result, tri[0], tri[1], tri[2]);
            continue;
        };
        let (lo, hi) = (on[i] - 1, on[(i + 1) % 3] - 1);
        if hi <= lo || covered[lo..hi].contains(&true) {
            return None;
        }
        covered[lo..hi].fill(true);
        let apex = t[(i + 2) % 3];
        let path = &ids[lo..=hi];
        if path.len() == 2 {
            push_tri(&mut result, tri[0], tri[1], tri[2]);
            continue;
        }
        let mut tip = apex;
        if thin_fan(&pts, path, &pts[apex]) {
            // No diagonal flip can help when every off-line vertex is
            // too distant. Split the parent disk about its centroid,
            // keeping both off-generator edges with their original sense.
            let (a, b) = (ids[lo], ids[hi]);
            let center = P::from((pts[a].coords + pts[b].coords + pts[apex].coords) / 3.);
            if pts.len() >= MAX_POINTS
                || aspect(&pts[b], &pts[apex], &center) > 50.
                || aspect(&pts[apex], &pts[a], &center) > 50.
                || thin_fan(&pts, path, &center)
            {
                return None;
            }
            tip = pts.len();
            pts.push(center);
            push_tri(&mut result, b as u32, apex as u32, tip as u32);
            push_tri(&mut result, apex as u32, a as u32, tip as u32);
        }
        for w in path.windows(2) {
            push_tri(&mut result, w[0] as u32, w[1] as u32, tip as u32);
        }
    }
    if covered.contains(&false) {
        return None;
    }
    *buf = pack(&pts, result);
    Some(())
}

/// An ear made entirely of rim samples can disappear at router precision.
/// Its opposite cylinder now keeps every step live, so cleanup may split a
/// long support into needles, or refuse the split and leave a T-junction.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn rim_ear(buf: &Buffers, rim: &[P]) -> Option<bool> {
    let pts = points(buf)?;
    let keys = PointIndex::new(rim);
    for t in buf.1.chunks_exact(3) {
        let mut on_rim = true;
        for &i in t {
            on_rim &= keys.find(pts.get(i as usize)?).is_some();
        }
        if on_rim {
            return Some(true);
        }
    }
    Some(false)
}

/// Append a rim and the lateral path after it. Returns that path's midpoint.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn add_side(ring: &mut Vec<P>, rim: &[P], side: &[P]) -> Option<usize> {
    if side.len() < 3 || side.len().is_multiple_of(2) {
        return None;
    }
    ring.extend_from_slice(&rim[..rim.len() - 1]);
    let middle = ring.len() + side.len() / 2;
    ring.extend_from_slice(&side[..side.len() - 1]);
    Some(middle)
}

/// Only a hole-free planar disk spanning two point rims. Keep the entire
/// directed perimeter, including both lateral paths. Fan each short rim to
/// an inset on the strip centreline and join the fans at the side midpoints.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn flat_strip(buf: &Buffers, a: &[P], b: &[P]) -> Option<Buffers> {
    let expected = boundary(buf)?;
    let ab = super::trace(&expected, a.last()?, b.first()?)?;
    let ba = super::trace(&expected, b.last()?, a.first()?)?;
    let mut ring = Vec::new();
    let cuts = [add_side(&mut ring, a, &ab)?, add_side(&mut ring, b, &ba)?];
    let n = ring.len();
    if n != buf.0.len() / 3
        || n + 2 > MAX_POINTS
        || buf.1.len() != 3 * (n - 2)
        || PointIndex::unique(&ring).is_none()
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
    let mut indices = Vec::new();
    for i in 0..n {
        let tip = if (cuts[0]..cuts[1]).contains(&i) {
            n + 1
        } else {
            n
        };
        push_tri(&mut indices, i as u32, ((i + 1) % n) as u32, tip as u32);
    }
    push_tri(&mut indices, n as u32, cuts[0] as u32, n as u32 + 1);
    push_tri(&mut indices, n as u32 + 1, cuts[1] as u32, n as u32);
    planar(&ring, indices, &normal, &expected)
}
