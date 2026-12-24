// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Is a point on a face's plane inside its outline, and is a point inside a
//! solid?

use super::gate::NEAR;
use super::{Edge, Face, Refuse, Solid};
use crate::math::v3::{add, cross, dot, norm, scale, sub, V3};

/// The two axes a face with normal `n` is read in: the plane's flattest view.
pub(super) fn view(n: V3) -> [usize; 2] {
    let a = n.map(f64::abs);
    if a[0] >= a[1] && a[0] >= a[2] {
        [1, 2]
    } else if a[1] >= a[2] {
        [2, 0]
    } else {
        [0, 1]
    }
}

fn distance_to_segment(p: V3, a: V3, b: V3) -> f64 {
    let ab = sub(b, a);
    let len2 = dot(ab, ab);
    let t = if len2 > 0.0 { (dot(sub(p, a), ab) / len2).clamp(0.0, 1.0) } else { 0.0 };
    norm(sub(p, add(a, scale(ab, t))))
}

/// Even-odd reading of `p` against the outline, and the edges so close to it
/// that a line through `p` can come within [`NEAR`] of them.
fn read(p: V3, face: &Face, pts: &[V3]) -> (bool, Vec<Edge>) {
    let reach = 4.0 * NEAR;
    let [u, v] = view(face.n);
    let (x, y) = (p[u], p[v]);
    let mut inside = false;
    let mut close = Vec::new();
    for &(a, b) in &face.edges {
        let (s, e) = (pts[a as usize], pts[b as usize]);
        if (s[v] > y) != (e[v] > y) && x < s[u] + (y - s[v]) / (e[v] - s[v]) * (e[u] - s[u]) {
            inside = !inside;
        }
        if x >= s[u].min(e[u]) - reach
            && x <= s[u].max(e[u]) + reach
            && y >= s[v].min(e[v]) - reach
            && y <= s[v].max(e[v]) + reach
            && distance_to_segment(p, s, e) <= reach
        {
            close.push((a, b));
        }
    }
    (inside, close)
}

/// Whether a line crossing `face` at `p` crosses it inside its outline.
///
/// Away from the outline plain arithmetic decides. In contact with it the
/// answer comes from `outside`, which says for one boundary edge whether the
/// line passes on its outer side and whether that was a contact. The face
/// across that edge asks about the same pair and so gets the matching answer.
///
/// `None` for a miss; for a hit, the boundary edges it was in contact with.
pub(super) fn crossed_inside(
    p: V3,
    face: &Face,
    pts: &[V3],
    outside: impl Fn(Edge) -> Result<(bool, bool), Refuse>,
) -> Result<Option<Vec<Edge>>, Refuse> {
    let (inside, close) = read(p, face, pts);
    if close.is_empty() {
        return Ok(inside.then(Vec::new));
    }
    let sides = close.iter().map(|&e| outside(e)).collect::<Result<Vec<_>, _>>()?;
    if sides.iter().all(|&(_, contact)| !contact) {
        return Ok(inside.then(Vec::new));
    }
    let inside = match close[..] {
        [_] => !sides[0].0,
        [first, second] => {
            let (before, after) = if first.1 == second.0 {
                (first, second)
            } else if second.1 == first.0 {
                (second, first)
            } else {
                return Err(Refuse::Tie);
            };
            let dir = |e: Edge| sub(pts[e.1 as usize], pts[e.0 as usize]);
            let (a, b) = (!sides[0].0, !sides[1].0);
            let convex = dot(cross(dir(before), dir(after)), face.n) > 0.0;
            if convex { a && b } else { a || b }
        }
        _ => return Err(Refuse::Tie),
    };
    let met = close.iter().zip(&sides).filter(|(_, side)| side.1).map(|(&e, _)| e);
    Ok(inside.then(|| met.collect()))
}

/// Whether `p` is inside `solid`; `None` when it is on the surface or no
/// probe direction misses every edge.
pub(super) fn contains(solid: &Solid, p: V3) -> Option<bool> {
    const PROBES: [V3; 3] = [
        [0.812_376_1, 0.471_298_7, 0.343_117_9],
        [-0.310_472_3, 0.843_917_1, 0.437_512_7],
        [0.417_231_9, -0.365_871_3, 0.831_920_3],
    ];
    'probe: for dir in PROBES {
        let mut inside = false;
        for face in &solid.faces {
            let height = face.d - dot(face.n, p);
            let slope = dot(face.n, dir);
            if height.abs() <= NEAR {
                let (over, close) = read(p, face, &solid.pts);
                if over || !close.is_empty() {
                    return None;
                }
                continue;
            }
            if slope.abs() < 1.0e-9 || height / slope < 0.0 {
                continue;
            }
            let q = add(p, scale(dir, height / slope));
            let (over, close) = read(q, face, &solid.pts);
            if !close.is_empty() {
                continue 'probe;
            }
            inside ^= over;
        }
        return Some(inside);
    }
    None
}
