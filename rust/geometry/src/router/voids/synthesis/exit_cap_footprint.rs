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
    /// Host behind all of the cap that lies within the host's extent. A cap
    /// that has at least this contact with a facet is a jamb.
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
    /// `extent` is the host's box in the cutter's frame. `any_host_decides`:
    /// the caller treats [`Beyond::Host`] and [`Beyond::HostInPart`] alike.
    pub fn beyond(&self, host: &Mesh, extent: (Point3<f64>, Point3<f64>), any_host_decides: bool) -> Beyond {
        let (lo, hi) = ([extent.0.x, extent.0.y], [extent.1.x, extent.1.y]);
        let centre = [(lo[0] + hi[0]) * 0.5, (lo[1] + hi[1]) * 0.5];
        let cap = self.triangles();
        // Not the cutter's own centre: these cutters routinely run tens of
        // metres through a 0.2 m layer, where that lies in mid-air. Towards the
        // host's centre is where the two meet.
        let near = nearest_in(&cap, centre, self.frame.probe_offset());
        let mut need = self.behind(host, near);
        if need.is_none() && self.undivided(host) {
            return Beyond::Nothing;
        }
        if any_host_decides && need.is_some() {
            return Beyond::HostInPart;
        }
        let points = spread(&cap, lo, hi);
        // A point outside the host's extent says nothing about the host, and
        // the nearest one can be. It counts alone only if no other is left.
        let mut empty = points.is_empty() && need.is_none();
        for point in points {
            match self.behind(host, point) {
                Some(contact) => need = Some(need.map_or(contact, |n| n.min(contact))),
                None => empty = true,
            }
            if need.is_some() && (empty || any_host_decides) {
                return Beyond::HostInPart;
            }
        }
        need.map_or(Beyond::Nothing, Beyond::Host)
    }

    /// Where the cap lies along the axis, and which way it faces.
    fn cap(&self) -> (f64, f64) {
        if self.max_cap { (self.frame.hi.z, 1.0) } else { (self.frame.lo.z, -1.0) }
    }

    /// The weakest contact that makes the cap a jamb, judged behind `point`:
    /// any overlap where the deep samples see host, a facet ON the cap where
    /// only the skin sample does. `None`: no host behind the cap there.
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
    fn triangles(&self) -> Vec<[P2; 3]> {
        let f = self.frame;
        let ring = f.span() * RING_BAND_FRACTION;
        let on_cap = |s: f64| if self.max_cap { s >= f.hi.z - ring } else { s <= f.lo.z + ring };
        let corner = |i: u32| {
            let p = mesh_point(self.cutter, i)?.coords;
            on_cap(p.dot(&f.frame.depth)).then(|| [p.dot(&f.frame.cross_a), p.dot(&f.frame.cross_b)])
        };
        let triangles = self.cutter.indices.chunks_exact(3);
        let mut cap: Vec<[P2; 3]> = triangles
            .filter_map(|t| Some([corner(t[0])?, corner(t[1])?, corner(t[2])?]))
            .filter(|t| area2(*t).abs() > 1.0e-12)
            .collect();
        if cap.is_empty() {
            let [a, b, c, d] = [[f.lo.x, f.lo.y], [f.hi.x, f.lo.y], [f.hi.x, f.hi.y], [f.lo.x, f.hi.y]];
            cap = vec![[a, b, c], [a, c, d]];
        }
        cap
    }
}

type P2 = [f64; 2];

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

/// The point of `triangle` nearest to `p`.
fn nearest(triangle: [P2; 3], p: P2) -> P2 {
    let [a, b, c] = triangle;
    let sides = [area2([a, b, p]), area2([b, c, p]), area2([c, a, p])];
    if sides.iter().all(|s| *s >= 0.0) || sides.iter().all(|s| *s <= 0.0) {
        return p;
    }
    let mut best = (f64::INFINITY, a);
    for (q, r) in [(a, b), (b, c), (c, a)] {
        let d = sub(r, q);
        let len2 = dot(d, d);
        let t = if len2 > 0.0 { (dot(sub(p, q), d) / len2).clamp(0.0, 1.0) } else { 0.0 };
        let at = lerp(q, r, t);
        let gap = sub(p, at);
        if dot(gap, gap) < best.0 {
            best = (dot(gap, gap), at);
        }
    }
    best.1
}

/// The point of the cap nearest to `target`, `inset` off the cap's rim.
fn nearest_in(cap: &[[P2; 3]], target: P2, inset: f64) -> P2 {
    let mut best = (f64::INFINITY, target);
    for t in cap {
        let mut at = nearest(*t, target);
        let gap = sub(target, at);
        if dot(gap, gap) >= best.0 {
            continue;
        }
        if at != target {
            let mid = [0, 1].map(|k| (t[0][k] + t[1][k] + t[2][k]) / 3.0);
            let way = sub(mid, at);
            at = lerp(at, mid, (inset / dot(way, way).sqrt()).min(0.5));
        }
        best = (dot(gap, gap), at);
    }
    best.1
}

/// Points spread over the part of the cap that lies within the host's extent
/// `lo..hi`: its middle and its corners towards eight sides, a tenth inwards.
fn spread(cap: &[[P2; 3]], lo: P2, hi: P2) -> Vec<P2> {
    let mut corners: Vec<P2> = Vec::new();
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
        corners.extend(part);
    }
    let Some(first) = corners.first().copied() else {
        return Vec::new();
    };
    let n = corners.len() as f64;
    let mid = [0, 1].map(|k| corners.iter().map(|c| c[k]).sum::<f64>() / n);
    let mut points = vec![mid];
    for way in [[1., 0.], [1., 1.], [0., 1.], [-1., 1.], [-1., 0.], [-1., -1.], [0., -1.], [1., -1.]] {
        let far = corners.iter().fold(first, |m, c| if dot(*c, way) > dot(m, way) { *c } else { m });
        let at = lerp(far, mid, 0.1);
        if !points.contains(&at) {
            points.push(at);
        }
    }
    points
}
