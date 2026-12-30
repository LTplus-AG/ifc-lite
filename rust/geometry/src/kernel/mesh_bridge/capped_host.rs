// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings in a host whose surface is not closed (#14572).
//!
//! The kernel asks for each triangle, by one ray, whether it lies inside the
//! host. Where faces of the host are missing, that ray can leave through the gap,
//! and nothing splits an opening's face where the host ends. A face that is half
//! in the host is then kept or dropped as a whole.
//!
//! Here each flat gap gets a cap for the length of the cut. The caps are not part
//! of the result: it is open where the host was.

use super::snap_guard::mesh_to_tris_on_grid;
use super::solid_boolean::{cross3, dot3, is_thin, sub3, WIDEST_GAP};
use super::{cutters_on_host, tris_to_mesh_without_plane_tags, SNAP_GRID};
use crate::kernel::abutting::abut_candidates;
use crate::kernel::arrangement::{difference_capped, Tri};
use crate::kernel::broadphase::{tris_aabb, Aabb};
use crate::kernel::budget;
use crate::union_find::UnionFind;
use crate::Mesh;

mod corners;
use corners::{number, number_corners, place, Key};

/// The most open edges whose gaps are looked for. It bounds the caps too, which are
/// compared with each other. A host torn in more places has no gaps to speak of.
const MOST_OPEN_EDGES: usize = 256;

/// The longest side of the host's box, in steps of the grid (8 km). The area of
/// three corners in it is exact in an `i64`, and the volume of four in an `i128`.
const FURTHEST: f64 = (1u64 << 29) as f64;

/// `host` minus the openings `cutters`, as [`super::subtract_many`] takes them,
/// with the gaps in the host's surface capped. `None` when the host has no gap,
/// when it is not sure what the gaps enclose, when the kernel gives no sure cut, and
/// when the element has no work left for a second cut ([`budget::second_try`]).
///
/// Cutters that may touch each other are not cut a second time either: they would
/// have to be united first, and that work has no limit of its own.
/// Also returns the cap triangles that closed the host (in caller units), so the
/// caller can tell intended cap-rim openings apart from missing reveal faces.
pub(crate) fn subtract_from_capped(
    host: &Mesh, cutters: &[&Mesh], length_unit_scale: f64,
) -> Option<(Mesh, Vec<Tri>)> {
    let scale = crate::mesh_check::validated_length_unit_scale(length_unit_scale);
    let cutting: usize = cutters.iter().map(|c| c.triangle_count()).fold(0, usize::saturating_add);
    let pairs = host.triangle_count().saturating_add(MOST_OPEN_EDGES).saturating_mul(cutting);
    budget::second_try(pairs, || {
        let host = mesh_to_tris_on_grid(host, scale)?;
        let owned = host.len();
        let capped = close(host)?;
        // Only the host's own faces: a cap is not a face to weld to.
        let parts = cutters_on_host(&capped[..owned], cutters, true, scale)?;
        let boxes: Vec<Aabb> = parts.iter().map(|part| tris_aabb(part)).collect();
        for (k, a) in boxes.iter().enumerate() {
            if boxes[..k].iter().any(|b| abut_candidates(a, b)) {
                return None;
            }
        }
        let refs: Vec<&[Tri]> = parts.iter().map(Vec::as_slice).collect();
        let (mut cut, changed) = difference_capped(&capped, owned, &refs)?;
        if !changed { return None; }
        let mut caps = capped[owned..].to_vec();
        if scale != 1.0 && (!unscale_tris(&mut cut, scale) || !unscale_tris(&mut caps, scale)) {
            return None;
        }
        Some((tris_to_mesh_without_plane_tags(&cut), caps))
    })
}

fn unscale_tris(tris: &mut [Tri], scale: f64) -> bool {
    for c in tris.iter_mut().flatten().flatten() {
        *c /= scale;
        if !c.is_finite() { return false; }
    }
    true
}

/// `tris` followed by the caps that close every gap between them, facing outwards.
/// `None` when there is no gap, or when it is not sure what the caps would enclose:
/// a gap that is not flat, caps that meet other than along an edge, an edge of
/// several surfaces that is open, and parts of the host that face opposite ways.
#[inline(never)]
fn close(mut tris: Vec<Tri>) -> Option<Vec<Tri>> {
    // The box does not depend on the order of the triangles, and so neither does
    // whether the host is too large.
    let (base, high) = tris_aabb(&tris);
    let size = sub3(high, base);
    if tris.is_empty() || size[0].max(size[1]).max(size[2]) / SNAP_GRID > FURTHEST {
        return None;
    }
    let (corners, places) = number_corners(&tris, base);
    let mut parts = UnionFind::new(tris.len());
    let mut open = open_edges(&corners, &mut parts)?;
    let mut caps: Vec<Cap> = Vec::new();
    // As many open edges end at a point as start there, so a walk along them
    // comes back to a point it has passed. The part since then is a ring. Each
    // choice goes by position, which is how the corners are numbered.
    let mut path: Vec<(usize, usize)> = Vec::new();
    let mut at = None;
    while !open.is_empty() {
        // On from where the walk is, to the last corner; else from the first corner.
        let mut next: Option<usize> = None;
        for (k, &(from, to, _)) in open.iter().enumerate() {
            let better = next.is_none_or(|n| from < open[n].0 || (from == open[n].0 && to > open[n].1));
            if better && at.is_none_or(|at| at == from) {
                next = Some(k);
            }
        }
        let (from, to, tri) = open.swap_remove(next?);
        path.push((from, tri));
        at = Some(to);
        let Some(first) = path.iter().position(|p| p.0 == to) else { continue; };
        let mut ring: Vec<Key> = Vec::new();
        for &(corner, owner) in &path[first..] {
            ring.push(places[corner]);
            parts.union(tri as u32, owner as u32);
        }
        path.truncate(first);
        if path.is_empty() {
            at = None;
        }
        // A thin ring is a seam that one side splits and the other does not.
        let seen: Vec<[f64; 3]> = ring.iter().map(|&p| place(p, [0.0; 3])).collect();
        if !is_thin(&seen) {
            fill(ring, tri, &mut caps)?;
        }
    }
    if caps.is_empty() {
        return None;
    }
    for (k, a) in caps.iter().enumerate() {
        for b in &caps[..k] {
            if !a.clear_of(b) && !b.clear_of(a) {
                return None;
            }
        }
    }
    let solid = solids(&corners, &places, &mut parts);
    let owned = tris.len();
    for cap in &caps {
        tris.push(cap.corners.map(|p| place(p, base)));
    }
    if inwards(&tris, owned, &caps, &solid, &mut parts)? {
        for tri in &mut tris {
            tri.swap(1, 2);
        }
    }
    Some(tris)
}

/// Every edge that one triangle has and no other, from corner to corner the way it
/// runs there, with that triangle. Triangles that share an edge become one of `parts`.
fn open_edges(corners: &[usize], parts: &mut UnionFind) -> Option<Vec<(usize, usize, usize)>> {
    let edge = |c: usize| (corners[c], corners[c - c % 3 + (c + 1) % 3]);
    let (mut low, mut high) = (vec![0; corners.len()], vec![0; corners.len()]);
    for c in 0..corners.len() {
        let [p, q, r] = [0, 1, 2].map(|i| corners[c - c % 3 + i]);
        // Two edges of such a triangle run along each other: it closes nothing.
        if p != q && q != r && r != p {
            let (from, to) = edge(c);
            (low[c], high[c]) = (from.min(to), from.max(to));
        }
    }
    let edges = number(&low, &high);
    // How often an edge is used either way, and the last triangle to do so.
    let mut uses = vec![[0; 3]; corners.len()];
    for (c, &e) in edges.iter().enumerate() {
        uses[e][usize::from(corners[c] == low[c])] += 1;
        uses[e][2] = c / 3;
    }
    let mut open = Vec::new();
    for (c, &e) in edges.iter().enumerate() {
        let [down, up, last] = uses[e];
        if low[c] == high[c] {
            continue;
        }
        if down + up == 1 {
            if open.len() == MOST_OPEN_EDGES {
                return None;
            }
            let (from, to) = edge(c);
            open.push((from, to, c / 3));
        } else if down != up {
            return None;
        } else if up == 1 {
            parts.union(last as u32, (c / 3) as u32);
        }
        // The others are surfaces that touch along an edge.
    }
    Some(open)
}

/// Which parts enclose something, by the number [`UnionFind::find`] gives them: all but
/// those that lie exactly in one plane, as a loose face does or two walls that run along
/// each other. The caps of such a part lie in that plane too.
fn solids(corners: &[usize], places: &[Key], parts: &mut UnionFind) -> Vec<u8> {
    let mut planes = vec![([0; 3], [0; 3]); corners.len() / 3];
    let mut solid = vec![0u8; planes.len()];
    // First the plane of some triangle of each part, then every corner against it.
    for checking in [false, true] {
        for k in 0..planes.len() {
            let tri = [0, 1, 2].map(|i| places[corners[3 * k + i]]);
            let part = parts.find(k as u32) as usize;
            let (from, across) = planes[part];
            if checking {
                for p in tri {
                    solid[part] |= u8::from(height(from, across, p) != 0);
                }
            } else if across == [0; 3] {
                planes[part] = (tri[0], normal(&tri));
            }
        }
    }
    solid
}

/// Whether the parts of a closed surface all face inwards. `None` when some do and
/// some do not, or when one encloses too little to tell. Turning only some would be
/// a guess: a shell that faces the other way can be a hollow. A part that is not
/// `solid` faces neither way, and the others decide.
fn inwards(tris: &[Tri], owned: usize, caps: &[Cap], solid: &[u8], parts: &mut UnionFind) -> Option<bool> {
    let mut sums = vec![[0.0; 2]; owned];
    for (k, tri) in tris.iter().enumerate() {
        let owner = if k < owned { k } else { caps[k - owned].part };
        let part = parts.find(owner as u32) as usize;
        let at = tris[part][0];
        let [a, b, c] = tri.map(|p| sub3(p, at));
        let area = cross3(sub3(b, a), sub3(c, a));
        sums[part][0] += dot3(a, area);
        sums[part][1] += dot3(area, area).sqrt();
    }
    let mut way = None;
    for (&[volume, area], &solid) in sums.iter().zip(solid) {
        if solid == 0 {
            continue;
        }
        // Six times the volume against twice the area: thicker than the widest gap.
        let sure = volume.abs() > 3.0 * WIDEST_GAP * area;
        if !sure || way.is_some_and(|way| way != (volume < 0.0)) {
            return None;
        }
        way = Some(volume < 0.0);
    }
    way
}

/// A triangle of a cap, the plane it was made in, and the part of the host it closes.
struct Cap {
    corners: [Key; 3],
    view: View,
    part: usize,
}

impl Cap {
    /// Whether a plane is sure to lie between this triangle and the `other`: one
    /// upright in this view, along a side of either, or the plane of this one. They
    /// may touch it. All of it is exact. Two in nearly the same plane that lie over
    /// each other are not clear, though a plane may lie between them.
    fn clear_of(&self, other: &Cap) -> bool {
        self.view.apart(&self.corners, &other.corners) || self.view.apart(&other.corners, &self.corners) || {
            let across = normal(&self.corners);
            let length = across.map(|n| n as f64);
            let near = 2.0 * WIDEST_GAP / SNAP_GRID * dot3(length, length).sqrt();
            let (mut over, mut under) = (0, 0);
            for p in other.corners {
                let height = height(self.corners[0], across, p);
                over = over.max(height);
                under = under.min(height);
            }
            (over == 0 || under == 0) && (over - under) as f64 > near
        }
    }
}

/// Normal to a triangle, as long as twice its area.
#[inline(never)]
fn normal([a, b, c]: &[Key; 3]) -> Key {
    let [u, v] = [b, c].map(|p| [p[0] - a[0], p[1] - a[1], p[2] - a[2]]);
    [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
}

/// How far `p` lies over the plane through `from`, times the length of its `normal`.
#[inline(never)]
fn height(from: Key, normal: Key, p: Key) -> i128 {
    let along = |i: usize| i128::from(p[i] - from[i]) * i128::from(normal[i]);
    along(0) + along(1) + along(2)
}

/// The two axes along which the plane of a gap is seen best, in the order in which
/// the ring around it runs to the left.
#[derive(Clone, Copy)]
struct View([usize; 2]);

impl View {
    /// `None` when the corners do not lie in one plane, within [`WIDEST_GAP`].
    fn new(ring: &[Key]) -> Option<Self> {
        let steps = |p: Key| -> [f64; 3] { std::array::from_fn(|i| (p[i] - ring[0][i]) as f64) };
        let mut normal = [0.0; 3];
        for pair in ring[1..].windows(2) {
            let area = cross3(steps(pair[0]), steps(pair[1]));
            normal = std::array::from_fn(|i| normal[i] + area[i]);
        }
        let length = dot3(normal, normal).sqrt();
        if length == 0.0 {
            return None;
        }
        let normal = normal.map(|c| c / length);
        let up = (0..3).fold(0, |m, k| if normal[k].abs() > normal[m].abs() { k } else { m });
        let (u, v) = ((up + 1) % 3, (up + 2) % 3);
        let flat = ring.iter().all(|&p| dot3(steps(p), normal).abs() <= WIDEST_GAP / SNAP_GRID);
        flat.then_some(Self(if normal[up] > 0.0 { [u, v] } else { [v, u] }))
    }

    /// Twice the area of the triangle as it is seen, positive where it runs to the left.
    #[inline(never)]
    fn area(&self, a: Key, b: Key, c: Key) -> i64 {
        let [u, v] = self.0;
        (b[u] - a[u]) * (c[v] - a[v]) - (b[v] - a[v]) * (c[u] - a[u])
    }

    /// Whether a side of `a` has all of `a` on one hand and all of `b` on the other.
    #[inline(never)]
    fn apart(&self, a: &[Key; 3], b: &[Key; 3]) -> bool {
        let turn = self.area(a[0], a[1], a[2]);
        for k in 0..3 {
            let (mut left, mut right) = (false, false);
            for &p in b {
                let side = self.area(a[k], a[(k + 1) % 3], p);
                left |= side > 0;
                right |= side < 0;
            }
            // Where `a` is seen from its edge, either hand will do. A side that is seen
            // as a point has nothing on any.
            if (turn > 0 && !left) || (turn < 0 && !right) || (turn == 0 && left != right) {
                return true;
            }
        }
        false
    }
}

/// Adds the triangles that fill `ring` to `caps`. They run the other way: the ring
/// runs the way the surface does. `None` when the ring is not flat or crosses itself.
///
/// One corner after the other is cut off where the triangle there lies inside and
/// holds no other corner. All of them turn the same way, so where no two overlap
/// ([`Cap::clear_of`]) they are what the ring encloses. A corner that is seen on one line
/// with its neighbours can still lie before or behind it, by the little a flat ring
/// may. Its triangle is seen as a line, and is a cap like the others. It has no area
/// only where the three are on one line, and then the ring without it is the same.
#[inline(never)]
fn fill(mut ring: Vec<Key>, part: usize, caps: &mut Vec<Cap>) -> Option<()> {
    let view = View::new(&ring)?;
    while ring.len() > 2 {
        let n = ring.len();
        let around = |k: usize| [ring[(k + n - 1) % n], ring[k], ring[(k + 1) % n]];
        let ear = (0..n).find(|&k| {
            let [a, b, c] = around(k);
            let holds = |p: Key| view.area(a, b, p) >= 0 && view.area(b, c, p) >= 0 && view.area(c, a, p) >= 0;
            match view.area(a, b, c) {
                0 => true,
                turn => turn > 0 && !ring.iter().any(|&p| p != a && p != b && p != c && holds(p)),
            }
        })?;
        let [a, b, c] = around(ear);
        let corners = [a, c, b];
        if normal(&corners) != [0; 3] {
            caps.push(Cap { corners, view, part });
        }
        ring.remove(ear);
    }
    Some(())
}

#[cfg(test)]
#[path = "capped_host_tests.rs"]
mod tests;
