// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Containment between the closed shells of one mesh (#7755).
//!
//! A solid whose cavity is a separate shell (a full 2π revolution of a holed
//! profile: outer surface plus bore) has components nested inside one another.
//! The producer winds the bore into the bore, so its own signed volume is
//! negative and the mesh volume is `outer - bore`. The orienter used to make
//! every closed component positive, which turned the bore inside out and read
//! `outer + bore`. Nesting alone is NOT a cavity signal: an element body is
//! many items merged, and window frames inside a window's envelope box are
//! nested, same-wound, separate solids (FM_ARC_DigitalHub). So a cavity is a
//! shell whose authored winding is opposite to its innermost container's,
//! when that container is itself solid: an island inside a cavity is solid
//! again, and a void inside a solid that sits in another solid stays a void
//! (#14136). `*BrepWithVoids` void shells are not rendered at all (#7688), so
//! no producer emits an outward-wound cavity.
//!
//! Containment is the winding number of the container at a point of the
//! candidate: the sum of the solid angles its triangles subtend, over 4π. It
//! is ±1 inside a consistently wound closed shell and 0 outside, and unlike a
//! ray-parity count it has no degenerate directions.

/// A point counts as inside only beyond this winding magnitude. A point ON the
/// container (two coincident duplicate shells) scores 0.5 up to rounding and
/// must stay "not inside", or the answer would depend on rounding noise.
const INSIDE_WINDING: f64 = 0.75;

/// Points of a candidate tested against each container.
const SAMPLES: usize = 8;

/// Work bound for one mesh: bounding-box pair tests plus triangles visited by
/// winding sums. Past it no shell is taken for a cavity, which is the
/// pre-#7755 behaviour (every closed shell positive), so an adversarial mesh
/// of many nested shells costs at most this much, never `O(C^2 * T)`.
pub(super) const NESTING_WORK_BUDGET: usize = 1 << 26;

/// Preliminary limit on candidate-to-shell comparisons and host triangle
/// visits. This omits host component pairs and other nesting work, so the
/// caller must still verify the actual winding of the combined mesh.
pub(crate) fn affords_cavities(count: usize, shells: usize, triangles: usize) -> bool {
    let each = shells.saturating_add(SAMPLES.saturating_mul(triangles));
    count.saturating_mul(each) <= NESTING_WORK_BUDGET - NESTING_WORK_BUDGET / 8
}

type Tri = [[f64; 3]; 3];

#[path = "mesh_orient_hull.rs"]
mod hull;

/// One closed orientable component: its triangles are `tris[start..end]`,
/// `vol6` is its signed volume * 6 as currently propagated, and `authored` is
/// the sign of its AS-AUTHORED volume when the input already wound it
/// consistently (no triangle had to flip), else 0.
#[derive(Clone, Copy, Debug)]
pub(super) struct ClosedSpan {
    pub start: usize,
    pub end: usize,
    pub vol6: f64,
    pub authored: i8,
}

impl ClosedSpan {
    /// The span of `comp` appended at `start`. As authored it is consistent
    /// iff the propagation flipped none of its triangles.
    pub fn new(start: usize, comp: &[usize], flip: &[bool], vol6: f64) -> Self {
        let consistent = !comp.iter().any(|&t| flip[t]);
        let authored = if !consistent || vol6 == 0.0 { 0 } else if vol6 < 0.0 { -1 } else { 1 };
        Self { start, end: start + comp.len(), vol6, authored }
    }

    /// Whether the piece can enclose anything. Fewer than four triangles
    /// cannot: two back to back, or one collapsed to a line, which pairs its
    /// own two half-edges and so passes as closed. Such a piece is neither a
    /// cavity nor a container, and no nesting work is charged for it.
    fn encloses(&self) -> bool {
        self.end - self.start >= 4
    }
}

/// Wind every closed component so its signed volume is positive, except a
/// CAVITY, which stays wound into itself (negative).
///
/// A cavity needs an explicit signal, not just nesting: the producer must have
/// authored it consistently and OPPOSITE to its innermost container (a full
/// revolution of a holed profile writes the bore that way, #7747), and that
/// container must be solid, not a cavity itself. A shell that
/// merely sits inside another with the same authored winding (window frames
/// and panes inside a window's envelope box, a pipe inside a sleeve, an
/// embedded duplicate) is a separate solid and is made positive as before.
/// `flip` is each triangle's current flip; `corners(t, flipped)` its corners.
///
/// Triangles of `mesh` outside every closed shell may join `spans` and `tris`
/// as one last span, the [`hull::open_hull`]: a container, never turned.
pub(super) fn face_closed_components(
    mesh: &crate::Mesh,
    spans: &mut Vec<ClosedSpan>,
    tris: &mut Vec<usize>,
    flip: &mut [bool],
    corners: &dyn Fn(usize, bool) -> Tri,
) {
    let ntri = flip.len();
    let hull = if tris.len() < ntri { hull::open_hull(mesh, spans, tris, ntri) } else { None };
    spans.extend(hull);
    let (hull, spans, tris) = (hull.is_some(), &spans[..], &tris[..]);
    let cavity = cavities(spans, hull, tris, &|t| corners(t, flip[t]));
    let closed = spans.len() - usize::from(hull);
    for (i, span) in spans[..closed].iter().enumerate() {
        let is_cavity = cavity.as_ref().is_some_and(|c| c[i]);
        if (span.vol6 < 0.0 && !is_cavity) || (span.vol6 > 0.0 && is_cavity) {
            for &t in &tris[span.start..span.end] {
                flip[t] = !flip[t];
            }
        }
    }
}

/// Point `k` of the [`SAMPLES`] spread over the shell `own`.
fn sample(own: &[usize], tri: &dyn Fn(usize) -> Tri, k: usize) -> [f64; 3] {
    tri(own[k * own.len() / SAMPLES])[k % 3]
}

/// Which closed components are cavities, or `None` when none can be (no two
/// shells with opposite authored windings) or the work budget ran out. With
/// `hull`, the last span is the [`hull::open_hull`] and the answer covers the rest.
fn cavities(spans: &[ClosedSpan], hull: bool, tris: &[usize], tri: &dyn Fn(usize) -> Tri) -> Option<Vec<bool>> {
    let (closed, rest) = spans.split_at(spans.len() - usize::from(hull));
    let has = |s: i8| closed.iter().any(|c| c.authored == s && c.encloses());
    if !has(-1) || !(hull || has(1)) {
        return None;
    }
    // Charge all box rows before walking any. Even an exact fit leaves no
    // room for the winding sum needed to identify a single cavity (#14136).
    let shells: Vec<usize> = (0..closed.len()).filter(|&o| closed[o].encloses()).collect();
    let rows = shells.iter().filter(|&&o| closed[o].authored != 0).count();
    let mut work = rows.saturating_mul(shells.len());
    if work >= NESTING_WORK_BUDGET {
        return None;
    }
    let members = |c: &ClosedSpan| &tris[c.start..c.end];
    let boxes: Vec<([f64; 3], [f64; 3])> = spans
        .iter()
        .map(|c| {
            let (mut lo, mut hi) = ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3]);
            for &t in members(c) {
                for p in tri(t) {
                    for k in 0..3 {
                        lo[k] = lo[k].min(p[k]);
                        hi[k] = hi[k].max(p[k]);
                    }
                }
            }
            (lo, hi)
        })
        .collect();
    // The hull has its own work limit, so it never uses up this one: past
    // it, the closed shells read as they do without a hull.
    let held = rest.first().and_then(|h| hull::holds(closed, &boxes, members(h), tris, tri));
    if held.is_none() && !has(1) {
        return None;
    }
    // Each candidate's innermost container, when that is wound the other way.
    let mut within = vec![usize::MAX; closed.len()];
    // Refilled per candidate, allocated once per mesh.
    let mut in_box: Vec<usize> = Vec::new();
    let mut samples: Vec<[f64; 3]> = Vec::with_capacity(SAMPLES);
    let mut containers: Vec<usize> = Vec::new();
    for (c, span) in closed.iter().enumerate() {
        let own = members(span);
        if span.authored == 0 || !span.encloses() {
            continue;
        }
        // Containers by bounding box first (cheap); the candidate must have
        // one authored the other way round before any winding is summed.
        in_box.clear();
        in_box.extend(shells.iter().copied().filter(|&o| o != c).filter(|&o| {
            let (lo, hi) = boxes[o];
            (0..3).all(|k| boxes[c].0[k] >= lo[k] && boxes[c].1[k] <= hi[k])
        }));
        let in_hull = held.as_ref().is_some_and(|held| held[c] == Some(true));
        let opposed = (in_hull && span.authored == -1) || in_box.iter().any(|&o| closed[o].authored == -span.authored);
        if !opposed {
            continue;
        }
        // Spread points of `c`: a shell is nested only when ALL of them are
        // inside, so one that merely overlaps another (a frame partly
        // embedded in a wall) is not taken for a cavity.
        samples.clear();
        samples.extend((0..SAMPLES).map(|k| sample(own, tri, k)));
        containers.clear();
        for &o in &in_box {
            let theirs = members(&closed[o]);
            work = work.saturating_add(SAMPLES.saturating_mul(theirs.len()));
            if work > NESTING_WORK_BUDGET {
                return None;
            }
            if samples.iter().all(|&p| crate::mesh_check::winding(theirs, tri, p).abs() > INSIDE_WINDING) {
                containers.push(o);
            }
        }
        let innermost = containers
            .iter()
            .copied()
            .min_by(|&a, &b| closed[a].vol6.abs().total_cmp(&closed[b].vol6.abs()));
        // The hull is the innermost container unless the innermost closed
        // one lies inside the hull itself, or may do: where the search does
        // not know (that container lies flush with one face of the hull, or
        // its rays met the seam), the container and what lies in it read as
        // without a hull. Taking the hull instead would settle the contents
        // by a container nobody placed, and a void with an island in it
        // would come out further from its volume than without this step.
        // A container flush with an edge or a corner of the hull is not
        // covered: its points there mostly read as outside, so the hull is
        // taken, and the island is then read by the hull while its void is
        // turned outward, as before.
        let innermost = match innermost {
            Some(o) if in_hull && held.as_ref().is_some_and(|held| held[o] == Some(false)) => Some(closed.len()),
            None if in_hull => Some(closed.len()),
            _ => innermost,
        };
        if let Some(o) = innermost.filter(|&o| spans[o].authored == -span.authored) {
            within[c] = o;
        }
    }
    // Outermost first: a cavity is wound against its innermost container,
    // and that container is solid. The hull, past the end, is always solid.
    let mut order: Vec<usize> = (0..closed.len()).filter(|&c| within[c] != usize::MAX).collect();
    order.sort_by(|&a, &b| closed[b].vol6.abs().total_cmp(&closed[a].vol6.abs()));
    let mut out = vec![false; closed.len()];
    for c in order {
        out[c] = !out.get(within[c]).copied().unwrap_or(false);
    }
    Some(out)
}
