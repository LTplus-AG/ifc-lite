// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Insert vertices into the current subdivision and fill the pockets
//! left by constraint recovery.

use super::prefilter::{aabb_excludes, coord2d_approx, coord2d_cached, PREFILTER_MIN};
use super::{cmp_lex_v, lex_cmp, orient2d_v, Mesh2d, SubTri};
use crate::kernel::interner::{Interner, Vid};
use crate::kernel::{DropAxis, Sign};

enum Locate {
    Interior,
    OnEdge,
    OnVertex,
    Outside,
}

/// Classify point `p` against sub-triangle `tri` (oriented `w0`): the three edge
/// `orient2d` signs say inside (all `w0`), on an edge (one `Zero`), on a vertex,
/// or outside (any sign opposite `w0`).
fn locate(it: &Interner, tri: SubTri, p: Vid, axis: DropAxis, w0: Sign) -> Locate {
    if tri.contains(&p) {
        return Locate::OnVertex;
    }
    let s = [
        orient2d_v(it, tri[0], tri[1], p, axis),
        orient2d_v(it, tri[1], tri[2], p, axis),
        orient2d_v(it, tri[2], tri[0], p, axis),
    ];
    if s.iter().any(|&x| x == w0.flip()) {
        return Locate::Outside;
    }
    match s.iter().filter(|&&x| x == Sign::Zero).count() {
        0 => Locate::Interior,
        1 => Locate::OnEdge,
        _ => Locate::OnVertex, // 2+ zeros ⇒ coincident with a vertex
    }
}

/// PHASE C — insert point `p` (interned), splitting the triangle(s) containing
/// it. Uniform cavity-fan: gather the triangles that contain `p` (one if
/// interior, two across a shared edge), take the cavity's boundary edges, and
/// fan `p` to each. `p` is interior to the cavity, so every boundary edge `u→v`
/// has `p` on its left ⇒ `[u,v,p]` preserves `w0`. Handles interior (1→3) and
/// on-edge (→4) uniformly; an already-present vertex is a no-op.
pub(crate) fn insert_point(mesh: &mut Mesh2d, it: &Interner, p: Vid) {
    let axis = mesh.axis;
    let w0 = mesh.w0;
    // Conservative broadphase prefilter. `pc` is `p`'s f64 image dropped to the
    // projection axis; for each triangle we skip the (possibly BigRational)
    // exact `locate` when `p` lies outside that triangle's widened f64 AABB. The
    // margin guarantees a triangle truly containing `p` (interior / on-edge /
    // on-vertex) is NEVER skipped on any platform, so the cavity — and the whole
    // resulting topology — is bit-identical to the unfiltered scan. This
    // collapses the per-host-face O(points·triangles) exact-predicate blowup on
    // heavily fragmented faces (many openings in one wall) toward O(points +
    // triangles) exact calls — the cause of the WASM stall on dense facades.
    // Engaged only once the triangle set is large enough to amortise the cache.
    let pc = if mesh.tris.len() > PREFILTER_MIN {
        coord2d_cached(it, p, axis, &mut mesh.coords)
    } else {
        None
    };
    crate::kernel::zz::add(4, 1); crate::kernel::zz::add(5, mesh.tris.len());
    let mut cavity = Vec::new();
    for ti in 0..mesh.tris.len() {
        let tri = mesh.tris[ti];
        if let Some(p2) = pc {
            if aabb_excludes(it, tri, p2, axis, &mut mesh.coords) {
                continue;
            }
        }
        match locate(it, tri, p, axis, w0) {
            Locate::OnVertex => return,
            Locate::Interior | Locate::OnEdge => cavity.push(ti),
            Locate::Outside => {}
        }
    }
    if cavity.is_empty() {
        return; // p not inside T
    }
    let mut edges: Vec<(Vid, Vid)> = Vec::with_capacity(cavity.len() * 3);
    for &ti in &cavity {
        let [a, b, c] = mesh.tris[ti];
        edges.push((a, b));
        edges.push((b, c));
        edges.push((c, a));
    }
    edges.sort_unstable();
    edges.dedup();
    // Preserve exact sorted `(u, v)` boundary order without BTreeSet/Vec clone.
    let mut ci = 0usize;
    let mut ti = 0usize;
    mesh.tris.retain(|_| {
        let drop_it = ci < cavity.len() && cavity[ci] == ti;
        if drop_it { ci += 1; }
        ti += 1;
        !drop_it
    });
    for &(u, v) in &edges {
        if edges.binary_search(&(v, u)).is_err() && orient2d_v(it, u, v, p, axis) != Sign::Zero {
            mesh.tris.push([u, v, p]);
        }
    }
}

/// Is `p` strictly OUTSIDE the closed triangle `(a,b,c)` (oriented `w0`)? — true
/// iff some edge has `p` on its far (opposite-`w0`) side. Used by the ear test:
/// an ear is valid only when every other vertex is strictly outside (a vertex on
/// the ear's boundary blocks it, else clipping leaves a degenerate sliver).
fn strictly_outside(it: &Interner, a: Vid, b: Vid, c: Vid, p: Vid, axis: DropAxis, w0: Sign) -> bool {
    let opp = w0.flip();
    orient2d_v(it, a, b, p, axis) == opp
        || orient2d_v(it, b, c, p, axis) == opp
        || orient2d_v(it, c, a, p, axis) == opp
}

#[derive(Clone, Copy)]
enum EarState { Unknown, NotConvex, Ear, BlockedBy(Vid) }

/// PHASE E — triangulate a simple polygon `ring` (oriented `w0`) by deterministic
/// ear clipping (lexicographically-least apex). Maintains exact per-vertex ear
/// status across clips (`NotConvex`/`Ear` stay valid until a neighbor clips;
/// `BlockedBy(v)` stays valid until `v` or a neighbor clips), keeping output
/// bit-identical while avoiding O(n³) rescans on large pockets. A ring of
/// fewer than three vertices yields no triangles; only its length is checked.
pub fn earcut(it: &Interner, ring: &[Vid], axis: DropAxis, w0: Sign) -> Vec<SubTri> {
    if ring.len() < 3 {
        return Vec::new();
    }
    let mut poly: Vec<Vid> = ring.to_vec();
    let mut pc: Vec<Option<[f64; 2]>> = if poly.len() > PREFILTER_MIN {
        poly.iter().map(|&v| coord2d_approx(it, v, axis)).collect()
    } else {
        Vec::new()
    };
    let mut state: Vec<EarState> = vec![EarState::Unknown; poly.len()];
    let mut out = Vec::with_capacity(poly.len().saturating_sub(2));
    while poly.len() > 3 {
        let n = poly.len();
        let prefilter = n > PREFILTER_MIN;
        let mut best: Option<usize> = None;
        for i in 0..n {
            if matches!(state[i], EarState::Unknown) {
                let (ia, ic) = ((i + n - 1) % n, (i + 1) % n);
                let (a, b, c) = (poly[ia], poly[i], poly[ic]);
                if orient2d_v(it, a, b, c, axis) != w0 {
                    state[i] = EarState::NotConvex;
                    continue;
                }
                let ear_box = if prefilter {
                    match (pc[ia], pc[i], pc[ic]) {
                        (Some(pa), Some(pb), Some(pc2)) => Some([
                            pa[0].min(pb[0]).min(pc2[0]), pa[1].min(pb[1]).min(pc2[1]),
                            pa[0].max(pb[0]).max(pc2[0]), pa[1].max(pb[1]).max(pc2[1]),
                        ]),
                        _ => None,
                    }
                } else { None };
                let mut blocker = None;
                for (k, &v) in poly.iter().enumerate() {
                    if v == a || v == b || v == c { continue; }
                    if let (Some(bx), Some(p)) = (ear_box, pc.get(k).copied().flatten()) {
                        let m = crate::math::tol::COARSE_DIRECTION_MIN_LEN + bx[2].abs().max(bx[3].abs()).max(p[0].abs()).max(p[1].abs()) * crate::math::tol::POINT_COINCIDENT_EPS;
                        if p[0] < bx[0] - m || p[0] > bx[2] + m || p[1] < bx[1] - m || p[1] > bx[3] + m {
                            continue;
                        }
                    }
                    if !strictly_outside(it, a, b, c, v, axis, w0) { blocker = Some(v); break; }
                }
                state[i] = match blocker { Some(v) => EarState::BlockedBy(v), None => EarState::Ear };
            }
            if matches!(state[i], EarState::Ear) {
                best = Some(match best {
                    None => i,
                    Some(j) if cmp_lex_v(it, poly[i], poly[j]) == Sign::Negative => i,
                    Some(j) => j,
                });
            }
        }
        let Some(i) = best else {
            for k in 1..poly.len() - 1 { out.push([poly[0], poly[k], poly[k + 1]]); }
            return out;
        };
        let clipped = poly[i];
        out.push([poly[(i + n - 1) % n], clipped, poly[(i + 1) % n]]);
        poly.remove(i);
        if !pc.is_empty() { pc.remove(i); }
        state.remove(i);
        let nn = poly.len();
        state[(i + nn - 1) % nn] = EarState::Unknown;
        state[i % nn] = EarState::Unknown;
        for s in &mut state {
            if matches!(*s, EarState::BlockedBy(v) if v == clipped) { *s = EarState::Unknown; }
        }
    }
    out.push([poly[0], poly[1], poly[2]]);
    out
}

/// Reverse `ring` if its winding doesn't match `w0`, so earcut sees a CCW polygon.
/// The lexicographically-least vertex is convex, so its turn gives the winding.
pub(crate) fn orient_ring(it: &Interner, ring: Vec<Vid>, axis: DropAxis, w0: Sign) -> Vec<Vid> {
    let n = ring.len();
    debug_assert!(!ring.is_empty(), "recovery never orients an empty ring");
    // Recovery passes either a loop seeded by a boundary vertex or a
    // chain with at least three vertices. An empty ring has no winding.
    let Some(i) = (0..n).min_by(|&x, &y| lex_cmp(it, ring[x], ring[y])) else {
        return ring;
    };
    let w = orient2d_v(it, ring[(i + n - 1) % n], ring[i], ring[(i + 1) % n], axis);
    if w == w0 {
        ring
    } else {
        let mut r = ring;
        r.reverse();
        r
    }
}
