// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether the host goes on past a cap, asked inside the cap's own area.
//!
//! The rule: a cap is an exit only where the host ends at it over its whole
//! area. Where the host goes on past a part of it, a push would cut that part
//! deeper than authored, so the cap stays (#14980). The box around a turned or
//! round opening reaches past the opening, so no point is taken from the box:
//! on a slab turned by 33 degrees one lay in the hole beside a pocket, and the
//! pocket was cut 60 mm too deep.

use super::super::super::geom::{mesh_point, point_inside_mesh_agreed};
use super::local::Contact;
use super::{CutterFrame, Point3, RING_BAND_FRACTION};
use crate::Mesh;

/// What lies behind a cap, within the reach of its push.
pub(super) enum Beyond {
    /// No host anywhere, or no evidence of any.
    Nothing,
    /// Backing across the cap, or a one-sided jamb with no evidence of
    /// a step. The caller also requires the indicated facet contact.
    Host(Contact),
    /// Host behind a part of the cap.
    HostInPart,
}

/// One cap of a cutter and the interval past it that is asked about.
pub(super) struct Side<'a> {
    pub frame: &'a CutterFrame,
    pub cutter: &'a Mesh,
    pub max_cap: bool,
    /// The flush band, and how far the push reaches.
    pub flush: f64,
    pub pad: f64,
}

impl Side<'_> {
    /// `extent` is the host's box in the cutter's frame. Without local
    /// contact any backing suffices to leave the cap alone.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    pub fn beyond(&self, host: &Mesh, extent: (Point3<f64>, Point3<f64>), contact: Contact) -> Beyond {
        let any_host_decides = contact == Contact::Clear;
        let (lo, hi) = ([extent.0.x, extent.0.y], [extent.1.x, extent.1.y]);
        let centre = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5];
        let cap = self.triangles();
        // Not the cutter's own centre: these cutters routinely run tens of
        // metres through a 0.2 m layer, where that lies in mid-air. Towards the
        // host's centre is where the two meet.
        let (rim, near) = nearest_in(&cap, centre, self.frame.probe_offset());
        let mut need = self.behind(host, near);
        if need.is_none() && self.undivided(host) {
            return Beyond::Nothing;
        }
        if any_host_decides && need.is_some() {
            return Beyond::HostInPart;
        }
        // #14980: an inset can cross a step in either direction. A backed
        // rim prevents an overcut. An empty rim prevents a jamb pull-in
        // sealing the opening. Outside the host box an empty ray says nothing.
        let in_bounds = |p: P2| (0..2).all(|k| lo[k] <= p[k] && p[k] <= hi[k]);
        let mut empty = need.is_none() && in_bounds(near);
        // A local jamb (#14571) can share the cap with a real step
        // (#14980). Check both sides of each column. A disjoint strip
        // can supply an exit, but cannot supply a continuous column.
        let jamb = contact == Contact::On && need.is_some()
            && self.skins(host, near) == (Some(true), Some(false));
        let (mut crosses, mut exits) = (false, false);
        let mut mixed = |point| {
            if jamb {
                match self.skins(host, point) {
                    (Some(true), Some(true)) => crosses = true,
                    (Some(false), Some(true)) if !exits && self.behind(host, point).is_none() => exits = true,
                    _ => {}
                }
                return crosses && exits;
            }
            match self.behind(host, point) {
                Some(contact) => need = Some(need.map_or(contact, |n| n.min(contact))),
                None => empty = true,
            }
            need.is_some() && (empty || any_host_decides)
        };
        if rim != near && in_bounds(rim) && mixed(rim) {
            return Beyond::HostInPart;
        }
        if spread(&cap, lo, hi).into_iter().any(mixed) {
            return Beyond::HostInPart;
        }
        need.map_or(Beyond::Nothing, Beyond::Host)
    }

    /// Where the cap lies along the axis, and which way it faces.
    fn cap(&self) -> (f64, f64) {
        if self.max_cap { (self.frame.hi.z, 1.0) } else { (self.frame.lo.z, -1.0) }
    }

    /// Host just outside and just inside the cutter. Disagreement on
    /// either side supplies no evidence of a jamb, crossing or exit.
    fn skins(&self, host: &Mesh, [u, v]: P2) -> (Option<bool>, Option<bool>) {
        let (from, dir) = self.cap();
        let at = |t: f64| point_inside_mesh_agreed(host, self.frame.point_at(u, v, from + dir * t));
        (at(self.flush), at(-self.flush.min(self.frame.span() * 0.5)))
    }

    /// The weakest contact that makes the cap a jamb, judged behind `point`:
    /// any overlap where the deep samples see host, a facet ON the cap where
    /// only the skin sample does. `None`: no host behind the cap there.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn behind(&self, host: &Mesh, [u, v]: P2) -> Option<Contact> {
        let (from, dir) = self.cap();
        // Sample ACROSS the swept interval, not at one offset. A pier thinner
        // than a single probe offset reads empty at that one depth and then
        // takes the full 30%-of-span push straight through it.
        //
        // A depth whose parity does not AGREE between two ray directions is not
        // evidence and is skipped rather than counted either way: the surface
        // there is not closed to a ray, and a coin flip must not remove a push.
        let at = |t: f64| {
            point_inside_mesh_agreed(host, self.frame.point_at(u, v, from + dir * t)).unwrap_or(false)
        };
        if [self.frame.probe_offset(), self.pad * 0.5, self.pad].into_iter().any(at) {
            return Some(Contact::Band);
        }
        // Then just past the flush band: a skin thinner than `probe_offset`
        // (4 mm or more) behind the cap is host all the same.
        at(self.flush).then_some(Contact::On)
    }

    /// Whether no face of the host reaches between the flush band and the end
    /// of the push over the box around the cutter. One point then answers for
    /// all of them, which is the common case of an opening that exits. In a
    /// host that is not closed the points can still differ. There the nearest
    /// one decides alone, and where its two rays disagree the cap is pushed.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn undivided(&self, host: &Mesh) -> bool {
        let (f, (from, dir)) = (self.frame, self.cap());
        let axes = [f.frame.cross_a, f.frame.cross_b, f.frame.depth * dir];
        let lo = [f.lo.x, f.lo.y, from * dir + self.flush];
        let hi = [f.hi.x, f.hi.y, from * dir + self.pad];
        host.indices.chunks_exact(3).all(|t| {
            let (Some(a), Some(b), Some(c)) =
                (mesh_point(host, t[0]), mesh_point(host, t[1]), mesh_point(host, t[2]))
            else {
                return true;
            };
            axes.iter().zip(lo.iter().zip(&hi)).any(|(axis, (lo, hi))| {
                let at = [a, b, c].map(|p| p.coords.dot(axis));
                at.iter().all(|x| x <= lo) || at.iter().all(|x| x >= hi)
            })
        })
    }

    /// The triangles of the ring that moves with the cap, across the axis. The
    /// box around a cutter that has none there.
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn triangles(&self) -> Vec<[P2; 3]> {
        let f = self.frame;
        let ring = f.span() * RING_BAND_FRACTION;
        let on_cap = |s: f64| if self.max_cap { s >= f.hi.z - ring } else { s <= f.lo.z + ring };
        let corner = |i: u32| {
            let p = mesh_point(self.cutter, i)?.coords;
            on_cap(p.dot(&f.frame.depth)).then(|| [p.dot(&f.frame.cross_a), p.dot(&f.frame.cross_b)])
        };
        // Sort only projected copies. Canonical order keeps the area
        // filter, equal-distance ties and floating-point sums independent
        // of face order, winding and starting vertex.
        let triangles = self.cutter.indices.chunks_exact(3);
        let mut cap: Vec<[P2; 3]> = triangles
            .filter_map(|t| {
                let mut points = [corner(t[0])?, corner(t[1])?, corner(t[2])?];
                for (i, j) in [(0, 1), (1, 2), (0, 1)] {
                    if point_order(&points[i], &points[j]).is_gt() { points.swap(i, j); }
                }
                Some(points)
            })
            .filter(|t| area2(*t).abs() > 1.0e-12)
            .collect();
        if cap.is_empty() {
            let [a, b, c, d] = [[f.lo.x, f.lo.y], [f.hi.x, f.lo.y], [f.hi.x, f.hi.y], [f.lo.x, f.hi.y]];
            return vec![[a, b, c], [a, c, d]];
        }
        sort_cap_tris(&mut cap);
        cap
    }
}

type P2 = [f64; 2];

fn point_order(a: &P2, b: &P2) -> std::cmp::Ordering {
    a[0].total_cmp(&b[0]).then_with(|| a[1].total_cmp(&b[1]))
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn sort_cap_tris(cap: &mut [[P2; 3]]) {
    let lt = |a: &[P2; 3], b: &[P2; 3]| point_order(&a[0], &b[0])
        .then_with(|| point_order(&a[1], &b[1])).then_with(|| point_order(&a[2], &b[2])).is_lt();
    let sift = |s: &mut [[P2; 3]], mut root: usize, end: usize| {
        while 2 * root + 1 < end {
            let mut child = 2 * root + 1;
            if child + 1 < end && lt(&s[child], &s[child + 1]) { child += 1; }
            if !lt(&s[root], &s[child]) { break; }
            s.swap(root, child);
            root = child;
        }
    };
    let n = cap.len();
    for start in (0..n / 2).rev() { sift(cap, start, n); }
    for end in (1..n).rev() { cap.swap(0, end); sift(cap, 0, end); }
}

fn sub(a: P2, b: P2) -> P2 {
    [a[0] - b[0], a[1] - b[1]]
}

fn dot(a: P2, b: P2) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}

fn lerp(a: P2, b: P2, t: f64) -> P2 {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}

fn area2([a, b, c]: [P2; 3]) -> f64 {
    let (d, e) = (sub(b, a), sub(c, a));
    d[0] * e[1] - d[1] * e[0]
}

/// Include the boundary, for either winding of a cap triangle.
fn contains([a, b, c]: [P2; 3], p: P2) -> bool {
    let sides = [area2([a, b, p]), area2([b, c, p]), area2([c, a, p])];
    sides.iter().all(|s| *s >= 0.0) || sides.iter().all(|s| *s <= 0.0)
}

fn nearest_on_segment(a: P2, b: P2, p: P2) -> P2 {
    let d = sub(b, a);
    let len2 = dot(d, d);
    let along = dot(sub(p, a), d);
    if along <= 0.0 || len2 == 0.0 {
        a
    } else if along >= len2 {
        b
    } else {
        lerp(a, b, along / len2)
    }
}

/// The point of `triangle` nearest to `p`.
fn nearest(triangle: [P2; 3], p: P2) -> P2 {
    let [a, b, c] = triangle;
    if contains(triangle, p) {
        return p;
    }
    let mut best = (f64::INFINITY, a);
    for (q, r) in [(a, b), (b, c), (c, a)] {
        let at = nearest_on_segment(q, r, p);
        let gap = sub(p, at);
        if dot(gap, gap) < best.0 {
            best = (dot(gap, gap), at);
        }
    }
    best.1
}

/// Return the nearest point and its inset on the same triangle.
fn nearest_in(cap: &[[P2; 3]], target: P2, inset: f64) -> (P2, P2) {
    let mut best = (f64::INFINITY, (target, target));
    for t in cap {
        let rim = nearest(*t, target);
        let gap = sub(target, rim);
        if dot(gap, gap) >= best.0 {
            continue;
        }
        let mut at = rim;
        if rim != target {
            let mid = [0, 1].map(|k| (t[0][k] + t[1][k] + t[2][k]) / 3.0);
            let way = sub(mid, at);
            at = lerp(at, mid, (inset / dot(way, way).sqrt()).min(0.5));
        }
        best = (dot(gap, gap), (rim, at));
    }
    best.1
}

struct Edge {
    corner: P2,
    end: P2,
    local: P2,
}

/// #14980: two halves of the same rail have equally extreme midpoints.
/// Project the centre onto each tied segment and keep the closest point.
/// If two segments meet there, canonical triangle order breaks the last
/// tie. Move inward using only the winning clipped triangle.
fn rail_inset(edges: &[Edge], way: P2, centre: P2) -> Option<P2> {
    let (mut reach, mut gap) = (f64::NEG_INFINITY, f64::INFINITY);
    let mut sample = None;
    for e in edges {
        let score = dot(lerp(e.corner, e.end, 0.5), way);
        if score < reach || e.corner == e.end {
            continue;
        }
        let p = nearest_on_segment(e.corner, e.end, centre);
        let delta = sub(p, centre);
        let d2 = dot(delta, delta);
        if score > reach || d2 < gap {
            reach = score;
            gap = d2;
            sample = Some(lerp(p, e.local, 0.1));
        }
    }
    sample
}

/// Points spread over the part of the cap that lies within the host's extent
/// `lo..hi`: its middle and its corners towards eight sides, a tenth inwards.
/// Where a chord crosses a hole, also probe the interior of the rail.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn spread(cap: &[[P2; 3]], lo: P2, hi: P2) -> Vec<P2> {
    let mut edges = Vec::new();
    for t in cap {
        let mut part = t.to_vec();
        for (k, bound, above) in [(0, lo[0], true), (0, hi[0], false), (1, lo[1], true), (1, hi[1], false)] {
            let inside = |p: &P2| if above { p[k] >= bound } else { p[k] <= bound };
            let mut kept = Vec::with_capacity(part.len() + 1);
            for (i, a) in part.iter().enumerate() {
                let b = &part[(i + 1) % part.len()];
                if inside(a) {
                    kept.push(*a);
                }
                if inside(a) != inside(b) {
                    kept.push(lerp(*a, *b, (bound - a[k]) / (b[k] - a[k])));
                }
            }
            part = kept;
        }
        if !part.is_empty() {
            // A clipped triangle is convex. Its centre gives each corner
            // an inward direction even if the whole cap has a hole.
            let local = [0, 1].map(|k| part.iter().map(|c| c[k]).sum::<f64>() / part.len() as f64);
            for (i, &corner) in part.iter().enumerate() {
                let end = part[(i + 1) % part.len()];
                edges.push(Edge { corner, end, local });
            }
        }
    }
    let Some(first) = edges.first() else {
        return Vec::new();
    };
    let n = edges.len() as f64;
    let mid = [0, 1].map(|k| edges.iter().map(|s| s.corner[k]).sum::<f64>() / n);
    // Averages and chords can cross a notch or the hole in an annulus.
    let on_cap = |p| cap.iter().any(|&t| contains(t, p));
    let mut points = Vec::new();
    let mut crossed_gap = !on_cap(mid);
    if !crossed_gap {
        points.push(mid);
    }
    let ways = [[1., 0.], [1., 1.], [0., 1.], [-1., 1.], [-1., 0.], [-1., -1.], [0., -1.], [1., -1.]];
    for way in ways {
        let far = edges.iter().fold(first, |best, s| {
            if dot(s.corner, way) > dot(best.corner, way) { s } else { best }
        });
        let mut at = lerp(far.corner, mid, 0.1);
        if !on_cap(at) {
            crossed_gap = true;
            at = lerp(far.corner, far.local, 0.1);
            if !on_cap(at) {
                continue;
            }
        }
        if !points.contains(&at) {
            points.push(at);
        }
    }
    // A segment split changes the vertex average. Aim at the centre of
    // the clipped bounds instead, with at most one extra probe per direction.
    if crossed_gap {
        let centre = [0, 1].map(|k| {
            let mut low = first.corner[k];
            let mut high = low;
            for e in &edges {
                low = low.min(e.corner[k]);
                high = high.max(e.corner[k]);
            }
            (low + high) * 0.5
        });
        for way in ways {
            let Some(at) = rail_inset(&edges, way, centre) else { continue };
            if on_cap(at) && !points.contains(&at) {
                points.push(at);
            }
        }
    }
    points
}
