// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Fold the redundant points a boolean leaves on straight edges (#14444).
//!
//! The kernel cuts triangles, so the diagonal of a cutter's flat side adds a
//! point where it crosses a host face. That point lies on the straight edge
//! between two real corners, often a few micrometres from one of them, and
//! every face there ends in a triangle lower than the source cleanup keeps.
//! The cleanup drops those triangles but cannot always split the neighbour at
//! the dropped point, so a closed result came out open. Keeping them is no
//! answer either: the winding pass merges points at 10 µm, and a row of such
//! points then repeats edges.
//!
//! Moving the redundant point onto its neighbour removes both triangles on the
//! edge between them and leaves the surface where it was. It runs only on a
//! closed result that the cleanup would open, there only on the connected parts
//! that open, and is kept only if the result then stays closed through the
//! cleanup and at the winding pass's merge.

use crate::exact_topology::strict_closed_mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::mesh_check::{signed_volume, surface_area, Degenerate, EdgeLedger, VertexKey};
use crate::union_find::UnionFind;
use crate::Mesh;
use ifc_lite_core::{DecodedEntity, IfcType};
use rustc_hash::FxHashMap;

/// Edges up to this length are folded even when no triangle on them is thin,
/// because their ends can still become one point later. Between 512 m and the
/// 1 km rebase threshold a stored f32 steps by 61 µm, so two points nearer
/// than 106 µm (its cell diagonal) can meet at placement. The winding pass's
/// 10 µm cells are well inside that.
const MERGE_REACH: f64 = 1.1e-4;
/// Cells per metre of the winding pass's grid (`mesh_orient`'s `WELD_SCALE`).
const WINDING_CELLS: f64 = 1.0e5;
/// How far folding may move the surface in total: half the height below which
/// the cleanup already treats a triangle as nothing.
const MAX_SHIFT: f64 = SNAP_GRID / 2.0;
/// Largest relative change of the volume, and of the area, of an adopted result
/// and of each part folded in it.
const MAX_RELATIVE_CHANGE: f64 = 1.0e-6;
/// Steps one mesh may take. Every edge tried reads the mesh again and counts one
/// step per corner, which is cheap at the size of a boolean result.
/// A mesh that needs more is not folded, so the cleanup can still open it.
const MAX_STEPS: usize = 1 << 22;

type Point = [f64; 3];
type Corner = [Point; 3];
/// An edge to try: `[length, 0, 0]`, its lower and its higher end. They are
/// tried in this order, so no choice depends on the order of the triangles or on
/// their start corners.
type Edge = [Point; 3];

/// Whether `item` is meshed by a boolean, so its result can hold such points.
pub(crate) fn is_boolean(item: &DecodedEntity) -> bool {
    item.ifc_type.is_subtype_of(IfcType::IfcBooleanResult) || item.ifc_type == IfcType::IfcCsgSolid
}

/// Fold redundant points of `mesh` (metres) if the source cleanup would
/// otherwise open it. Leaves every other mesh bit for bit as it was.
/// `inline(never)` here and below keeps one copy of each step in the engine.
#[inline(never)]
pub(in crate::program) fn fold_straight_points(mesh: &mut Mesh) {
    fold_within(mesh, MAX_STEPS);
}

fn fold_within(mesh: &mut Mesh, mut steps: usize) {
    // Cheapest test first: most results have no thin triangle, and only one
    // that has pays for hashing its edges.
    if !mesh.needs_degenerate_cleanup() || !strict_closed_mesh(mesh) || strict_closed_mesh(&cleaned(mesh)) {
        return;
    }
    let mut folded = mesh.clone();
    let (parts, fixed) = parts(mesh);
    let several = parts.len() > 1;
    for part in parts {
        // A point of two parts is fixed, so what moves in one leaves the others alone.
        folded.indices = part;
        if several && !folded.needs_degenerate_cleanup() {
            continue;
        }
        // A single part is the whole mesh, which is tested above and below.
        let before = several.then(|| folded.clone());
        if let Some(part) = &before {
            // Each copy holds the points of the whole mesh.
            let cost = mesh.vertex_count() + mesh.indices.len();
            if steps < cost {
                return;
            }
            steps -= cost;
            let after = cleaned(part);
            // The cleanup copes, so short edges here are details, not leftovers.
            // It may also remove a speck whole, which opens nothing.
            if after.indices.is_empty() || strict_closed_mesh(&after) {
                continue;
            }
        }
        if !fold_all(&mut folded, &fixed, &mut steps)
            || before.is_some_and(|part| !acceptable(&part, &cleaned(&folded)))
        {
            return; // one part left open leaves the whole open
        }
    }
    folded.indices.clone_from(&mesh.indices);
    // Takes the triangles that were folded flat with it.
    folded = cleaned(&folded);
    if acceptable(mesh, &folded) {
        *mesh = folded;
    }
}

#[inline(never)]
fn cleaned(mesh: &Mesh) -> Mesh {
    let mut cleaned = mesh.clone();
    cleaned.clean_degenerate_watertight();
    cleaned
}

/// The indices of each connected part, in the order of the mesh, and the points
/// that lie in more than one, as already moved too far. Triangles that share an
/// edge belong to one part; bodies that only touch at a point do not.
#[inline(never)]
fn parts(mesh: &Mesh) -> (Vec<Vec<u32>>, Vec<(Point, f64)>) {
    const SEVERAL: usize = usize::MAX - 1;
    let key = |v| point(mesh, v).map(|c| (c + 0.0).to_bits()); // -0 is 0
    let mut first_on = FxHashMap::default();
    let mut joined = UnionFind::new(mesh.triangle_count());
    for (n, t) in (0..).zip(mesh.indices.chunks_exact(3)) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            let (a, b) = (key(a), key(b));
            joined.union(*first_on.entry([a.min(b), a.max(b)]).or_insert(n), n);
        }
    }
    let (mut parts, mut fixed) = (Vec::<Vec<u32>>::new(), Vec::new());
    let mut part_of = vec![usize::MAX; mesh.triangle_count()];
    let mut part_at = FxHashMap::default();
    for (n, t) in (0..).zip(mesh.indices.chunks_exact(3)) {
        let part = &mut part_of[joined.find(n) as usize];
        if *part == usize::MAX {
            *part = parts.len();
            parts.push(Vec::new());
        }
        parts[*part].extend_from_slice(t);
        for &v in t {
            let first = part_at.entry(key(v)).or_insert(*part);
            if *first != *part && *first != SEVERAL {
                *first = SEVERAL;
                fixed.push((point(mesh, v), f64::INFINITY));
            }
        }
    }
    (parts, fixed)
}

/// Whether `folded` is still the surface `mesh` was, and usable by the passes
/// that follow. Volume alone would miss a triangle that left its plane or
/// turned over between two others; that changes the area.
#[inline(never)]
fn acceptable(mesh: &Mesh, folded: &Mesh) -> bool {
    let kept = |before: f64, after: f64| (after - before).abs() <= MAX_RELATIVE_CHANGE * before.abs();
    let area = |mesh| surface_area(mesh).unwrap_or(f64::NAN); // NaN is never kept
    kept(signed_volume(mesh), signed_volume(folded))
        && kept(area(mesh), area(folded))
        && strict_closed_mesh(folded)
        && EdgeLedger::build(folded, VertexKey::GridMul(WINDING_CELLS), Degenerate::SkipEdge).strictly_paired()
}

#[inline(never)]
fn point(mesh: &Mesh, vertex: u32) -> Point {
    let p = &mesh.positions[vertex as usize * 3..][..3];
    [p[0], p[1], p[2]].map(f64::from)
}

/// Hands every triangle to `each` that is not folded flat onto an edge: all of
/// them, or those around a point, from there on. One loop for every step below.
#[inline(never)]
fn visit(mesh: &Mesh, around: Option<&Point>, each: &mut dyn FnMut(&Corner)) {
    let at = around.map(|p| p.map(|c| c as f32)); // exact: every point is a stored one
    for t in mesh.indices.chunks_exact(3) {
        // Most triangles are not around the point, so tell those apart first.
        if at.is_some_and(|p| !t.iter().any(|&v| mesh.positions[v as usize * 3..][..3] == p)) {
            continue;
        }
        let mut t = [point(mesh, t[0]), point(mesh, t[1]), point(mesh, t[2])];
        if t[0] == t[1] || t[1] == t[2] || t[2] == t[0] {
            continue;
        }
        if let Some(p) = around {
            // At most two turns bring `p` to the front, if it is a corner.
            if t[0] != *p {
                t = [t[1], t[2], t[0]];
            }
            if t[0] != *p {
                t = [t[1], t[2], t[0]];
            }
            if t[0] != *p {
                continue;
            }
        }
        each(&t);
    }
}

#[inline(never)]
fn normal(t: &Corner) -> Point {
    v3::tri_normal(t[0], t[1], t[2])
}

#[inline(never)]
fn twice_area(t: &Corner) -> f64 {
    v3::norm(normal(t))
}

#[inline(never)]
fn distance(a: &Point, b: &Point) -> f64 {
    v3::dist(*a, *b)
}

#[inline(never)]
fn longest_edge(t: &Corner) -> f64 {
    distance(&t[0], &t[1]).max(distance(&t[1], &t[2])).max(distance(&t[2], &t[0]))
}

#[inline(never)]
fn is_thin(t: &Corner) -> bool {
    twice_area(t) < SNAP_GRID * longest_edge(t)
}

/// Distance of `p` from the plane of `t`, or 0 for a triangle too thin to
/// have a reliable plane.
#[inline(never)]
fn off_plane(t: &Corner, p: &Point) -> f64 {
    if is_thin(t) {
        return 0.0;
    }
    v3::dot(v3::sub(*p, t[0]), normal(t)).abs() / twice_area(t)
}

/// Folds the redundant points of `mesh`, but none that is `fixed`. `false` when
/// there is none or `steps` run out; the mesh is then only partly folded.
#[inline(never)]
fn fold_all(mesh: &mut Mesh, fixed: &[(Point, f64)], steps: &mut usize) -> bool {
    // How far the surface at a point may already have moved: the largest entry.
    let mut shifts = fixed.to_vec();
    let (mut last, mut before) = ([[0.0; 3]; 3], fixed.len());
    let mut edges = edges_to_try(mesh);
    loop {
        let cost = mesh.indices.len() + shifts.len();
        if *steps < cost {
            return false;
        }
        *steps -= cost;
        last = next_edge(&edges, &last);
        if last[0][0] == f64::INFINITY {
            if shifts.len() == before {
                return before > fixed.len(); // a fold can make another one possible, so try until none is
            }
            (last, before) = ([[0.0; 3]; 3], shifts.len());
            continue;
        }
        // Drop the point the surface needs least; at a tie, the lower one.
        let (mut from, mut to) = (&last[1], &last[2]);
        let (mut shift, other) = (shift_of(mesh, from, to, &shifts), shift_of(mesh, to, from, &shifts));
        if other < shift {
            (from, to, shift) = (to, from, other);
        }
        if shift > MAX_SHIFT || pinches(mesh, from, to, steps) {
            continue;
        }
        // Later folds next to this one add to the same stretch of surface.
        visit(mesh, Some(from), &mut |t| shifts.push((t[1], shift)));
        move_point(mesh, from, to);
        // That read every point, also those of other parts.
        *steps = steps.saturating_sub(mesh.vertex_count());
        edges = edges_to_try(mesh);
    }
}

#[inline(never)]
fn move_point(mesh: &mut Mesh, from: &Point, to: &Point) {
    for p in mesh.positions.chunks_exact_mut(3) {
        if (0..3).all(|k| f64::from(p[k]) == from[k]) {
            for k in 0..3 {
                p[k] = to[k] as f32;
            }
        }
    }
}

/// The edges that may need folding: those of a triangle the cleanup would drop,
/// and those whose ends could meet later. An edge can be listed twice.
#[inline(never)]
fn edges_to_try(mesh: &Mesh) -> Vec<Edge> {
    let mut edges = Vec::new();
    visit(mesh, None, &mut |t| {
        let reach = if is_thin(t) { f64::INFINITY } else { MERGE_REACH };
        for (a, b) in [(0, 1), (1, 2), (2, 0)] {
            let (a, b) = if less(&t[b], &t[a]) { (&t[b], &t[a]) } else { (&t[a], &t[b]) };
            let length = distance(a, b);
            if length < reach {
                edges.push([[length, 0.0, 0.0], *a, *b]);
            }
        }
    });
    edges
}

/// The shortest of `edges` after `last`. Infinitely long when there is none.
#[inline(never)]
fn next_edge(edges: &[Edge], last: &Edge) -> Edge {
    let mut next = [[f64::INFINITY; 3]; 3];
    for edge in edges {
        if less(last.as_flattened(), edge.as_flattened()) && less(edge.as_flattened(), next.as_flattened()) {
            next = *edge;
        }
    }
    next
}

#[inline(never)]
fn less(a: &[f64], b: &[f64]) -> bool {
    a < b
}

/// Whether folding `from` onto `to` would pinch the surface, or fold a
/// tetrahedron flat. The two triangles on their edge must be the only link
/// between them. The surface is closed, so each neighbour of a point is the
/// second corner of exactly one triangle around it. Also true when `steps` run
/// out, which then are 0: two large fans would take too many comparisons.
#[inline(never)]
fn pinches(mesh: &Mesh, from: &Point, to: &Point, steps: &mut usize) -> bool {
    let mut ring = Vec::new();
    visit(mesh, Some(from), &mut |t| ring.push(t[1]));
    let (mut size, mut common) = (ring.len(), 0);
    visit(mesh, Some(to), &mut |t| {
        size += 1;
        if *steps < ring.len() {
            *steps = 0;
            return;
        }
        *steps -= ring.len();
        common += usize::from(ring.contains(&t[1]));
    });
    *steps == 0 || size <= 6 || common != 2
}

/// How far the surface moves in total when the point `start` is folded onto
/// `end`. Infinite when that turns a triangle over, makes a new thin one,
/// changes the area, or when nothing on the edge needs it.
#[inline(never)]
fn shift_of(mesh: &Mesh, start: &Point, end: &Point, shifts: &[(Point, f64)]) -> f64 {
    let (mut on_edge, mut refused) = (0, false);
    let mut needed = distance(start, end) < MERGE_REACH;
    // Folding along a straight edge keeps the area. A thin triangle has no
    // reliable plane to compare, so one that leaves its plane or turns over
    // shows only here: as area that was not there before.
    let (mut grown, mut reach, mut moved) = (0.0f64, 0.0f64, 0.0f64);
    visit(mesh, Some(start), &mut |old| {
        let thin = is_thin(old);
        grown -= twice_area(old);
        reach = reach.max(longest_edge(old));
        if old.contains(end) {
            on_edge += 1;
            needed |= thin;
            return;
        }
        let new = &[*end, old[1], old[2]];
        refused |= v3::dot(normal(old), normal(new)) <= 0.0 || (is_thin(new) && !thin);
        moved = moved.max(off_plane(old, end)).max(off_plane(new, start));
        grown += twice_area(new);
        reach = reach.max(longest_edge(new));
    });
    // The area may change as much as moving the longest edge by `MAX_SHIFT` could.
    if refused || !needed || on_edge != 2 || grown.abs() > 2.0 * MAX_SHIFT * reach {
        return f64::INFINITY;
    }
    let earlier = shifts.iter().filter(|(p, _)| p == start).fold(0.0f64, |most, (_, shift)| most.max(*shift));
    earlier + moved
}

#[cfg(test)]
#[path = "straight_points_tests.rs"]
mod tests;
