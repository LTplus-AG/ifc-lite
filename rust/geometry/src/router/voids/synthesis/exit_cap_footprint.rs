// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Where to ask whether the host goes on past a cap: inside the cap's own
//! area. The box around a turned or round opening reaches past the opening, so
//! a point in that box can lie in a hole beside it.

use super::super::super::geom::mesh_point;
use super::{CutterFrame, RING_BAND_FRACTION};
use crate::Mesh;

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

/// The triangles of the cap that moves, across the axis.
pub(super) fn cap_triangles(f: &CutterFrame, cutter: &Mesh, max_cap: bool) -> Vec<[P2; 3]> {
    let ring = f.span() * RING_BAND_FRACTION;
    let on_cap = |s: f64| if max_cap { s >= f.hi.z - ring } else { s <= f.lo.z + ring };
    let corner = |i: u32| {
        let p = mesh_point(cutter, i)?.coords;
        on_cap(p.dot(&f.frame.depth)).then(|| [p.dot(&f.frame.cross_a), p.dot(&f.frame.cross_b)])
    };
    cutter
        .indices
        .chunks_exact(3)
        .filter_map(|t| Some([corner(t[0])?, corner(t[1])?, corner(t[2])?]))
        .filter(|t| area2(*t).abs() > 1.0e-12)
        .collect()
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
pub(super) fn one(cap: &[[P2; 3]], target: P2, inset: f64) -> Option<P2> {
    let mut best: Option<(f64, P2)> = None;
    for t in cap {
        let mut at = nearest(*t, target);
        let gap = sub(target, at);
        if best.is_some_and(|(d, _)| dot(gap, gap) >= d) {
            continue;
        }
        if at != target {
            let mid = [0, 1].map(|k| (t[0][k] + t[1][k] + t[2][k]) / 3.0);
            let way = sub(mid, at);
            at = lerp(at, mid, (inset / dot(way, way).sqrt()).min(0.5));
        }
        best = Some((dot(gap, gap), at));
    }
    best.map(|(_, at)| at)
}

/// Points spread over the part of the cap that lies within the host's extent
/// `lo..hi`: its middle and its corners towards eight sides, a tenth inwards.
pub(super) fn spread(cap: &[[P2; 3]], lo: P2, hi: P2) -> Vec<P2> {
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
