// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Make a mesh's per-triangle winding consistent and OUTWARD, per connected
//! component.
//!
//! IFC faceted breps (whose face loops are not reliably outward) and merged
//! multi-item bodies (an extrusion unioned with a boolean cut) can arrive with
//! MIXED per-triangle winding: some faces wound outward, some inward. That
//! corrupts signed volume (quantities) and the smooth normals
//! [`crate::csg::calculate_normals`] accumulates from the winding (lighting). The
//! kernel's whole-operand `orient_outward` only flips an ENTIRE mesh by its
//! global signed volume, so it cannot repair a mesh that is internally
//! inconsistent.
//!
//! [`orient_mesh_outward`] recovers face adjacency (the meshes are flat-shaded,
//! so exact duplicates share an ID and boundary gaps are checked by distance),
//! propagates a consistent orientation
//! across shared edges per connected component, then flips each CLOSED component
//! so its signed volume is positive (outward); a closed component nested an odd number of closed shells deep AND authored opposite to its innermost container (a revolved bore) is kept wound into its cavity, so its volume is negative (#7755); a same-wound nested solid is a separate solid and is made positive. An OPEN component (a TIN /
//! `SurfaceModel` sheet with boundary edges — no meaningful enclosed volume) or a
//! non-manifold / non-orientable one is left untouched: re-orienting it is
//! ambiguous and would reverse authored normals. The winding-invariant geometry
//! hash and the summary snapshots are unaffected; only normals/quantities change,
//! which is the point.
//!
//! Deciding all of that requires knowing, per connected component, whether it is
//! closed and whether it is orientable — and this pass is the ONLY place in the
//! pipeline that knows. [`orient_mesh_outward_verdict`] hands that verdict back
//! (it used to be computed and dropped on the floor); see [`OrientVerdict`].

use crate::Mesh;
use rustc_hash::FxHashMap;
use std::cell::RefCell;

#[path = "mesh_orient_adjacency.rs"]
mod adjacency;
#[path = "mesh_orient_nesting.rs"]
mod nesting;
pub(crate) use nesting::affords_cavities;
use adjacency::EdgeAdjacency;
#[cfg(test)]
use adjacency::EdgeInc;

mod closure;
mod weld;
#[cfg(test)]
use weld::WELD_SCALE;

/// Per-worker reusable scratch for [`orient_mesh_outward`], cleared (never freed)
/// between meshes. The pass runs once per assembled submesh (~109k times on a
/// mesh-heavy model), so each fresh call's two `FxHashMap`s + the traversal `Vec`s were
/// ~4-6% of busy CPU on pure-brep/steel models; pooling makes it allocate-once,
/// clear-many. Neither map is iterated. Source order fixes insertion order,
/// so bucket count / residual capacity can't reach the output; every `Vec` is
/// fully overwritten before it is read. A cleared, reused buffer replays the
/// identical fill sequence, so the flip decisions and `indices.swap`s are unchanged.
#[derive(Default)]
struct OrientScratch {
    vid_of: FxHashMap<[u32; 3], u32>,
    vpos: Vec<[f64; 3]>,
    corner: Vec<u32>,
    edge_tris: EdgeAdjacency,
    boundary: weld::BoundaryVertices,
    flip: Vec<bool>,
    visited: Vec<bool>,
    /// One seed per open component before joining boundary corners.
    open_seeds: Vec<bool>,
    comp: Vec<usize>,
    stack: Vec<usize>,
    /// Triangles of every closed orientable component, back to back, and each
    /// component's span, signed volume and authored winding in it (#7755).
    closed_tris: Vec<usize>,
    closed_spans: Vec<nesting::ClosedSpan>,
}

thread_local! {
    /// One scratch per rayon worker (and the main / wasm single thread). A
    /// `thread_local!`, not the `Vec<Mutex<_>>` worker-slot pattern: this LEAF
    /// buffer never crosses a crate boundary, needs no lock (so no deadlock risk,
    /// unlike the CartesianPoint cache #1572), and works when
    /// `rayon::current_thread_index()` is `None` (direct calls, tests, wasm). Each
    /// worker owns its instance — no cross-thread sharing, fully deterministic.
    /// Re-entrancy is TAKE / put-back (below): the `RefCell` borrow is never held
    /// across the computation, so a nested-`par_iter` re-entrant call on the same
    /// thread mints a fresh scratch instead of panicking on a double borrow.
    static ORIENT_SCRATCH: RefCell<Option<OrientScratch>> = const { RefCell::new(None) };
}

/// What [`orient_mesh_outward_verdict`] concluded about a mesh's SURFACE
/// TOPOLOGY, on top of whether it re-wound anything.
///
/// The orienter has to decide, per connected component, whether that component
/// is CLOSED (every welded edge shared by exactly two triangles) and ORIENTABLE
/// (no winding contradiction closes a cycle), because only such a component has
/// a meaningful "outward" to flip toward. It then discarded the answer. Nothing
/// downstream can recover it: by the time a mesh reaches the hasher or the FFI
/// boundary the adjacency has not been rebuilt, and rebuilding it is this pass's
/// whole cost.
///
/// The consumer that needs it is a divergence-theorem volume. Over an OPEN
/// surface that sum is not approximate, it is ARBITRARY — the boundary-loop flux
/// grows with the distance to the reference point, so the "volume" of a sheet is
/// whatever you referenced it to. There is no way to spot that from the number
/// itself; it looks like an ordinary positive volume. This verdict is what lets
/// a consumer refuse instead of guessing.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct OrientVerdict {
    /// At least one triangle's winding was flipped, so any baked normals are
    /// stale. Exactly the `bool` [`orient_mesh_outward`] returns.
    pub flipped: bool,
    /// EVERY connected component is closed (no boundary edge, no non-manifold
    /// edge) and has more than one triangle, so a lone needle or collapsed
    /// triangle is not a closed shell. False if there are no components at all
    /// — see [`Self::INDETERMINATE`] — and, with `all_orientable`, when a
    /// referenced corner is NaN, infinite or too large to key exactly.
    pub all_closed: bool,
    /// EVERY connected component is orientable (consistent winding propagated
    /// without contradiction). Independent of `all_closed`: a Klein-bottle-like
    /// or self-touching component can be edge-manifold yet non-orientable.
    pub all_orientable: bool,
    /// Connected components found (BFS over welded-edge adjacency). A single
    /// closed body is 1; a faceted brep holding two disjoint solids, or a solid
    /// plus the shell of its own cavity, is 2.
    pub components: u32,
}

impl OrientVerdict {
    /// The verdict for a mesh the orienter refused to analyse: fewer than two
    /// triangles, or a malformed position/index buffer. Nothing is known, so
    /// nothing is claimed — `all_closed` is FALSE rather than vacuously true, so
    /// a consumer gating on it emits nothing. That is also the correct geometric
    /// answer: a mesh of under two triangles cannot enclose anything.
    pub const INDETERMINATE: Self = Self {
        flipped: false,
        all_closed: false,
        all_orientable: false,
        components: 0,
    };

    /// The one shape for which a divergence-theorem volume over this mesh is
    /// trustworthy: EXACTLY ONE closed, orientable component.
    ///
    /// Why not the weaker "all components closed". Two disjoint solids sum
    /// correctly, and a solid whose cavity is a second, inner shell now does
    /// too (the orienter faces a shell nested an odd number of levels deep INTO
    /// its cavity, #7755), but a volume consumer still has to know which
    /// arrangement it has, and the containment is not part of this verdict.
    /// One component has no such ambiguity.
    #[inline]
    pub fn is_single_closed_solid(&self) -> bool {
        self.components == 1 && self.all_closed && self.all_orientable
    }

    /// Clear both topology claims if a referenced corner lies outside the
    /// supported finite coordinate range.
    /// The flips stand: no flip decision reads the verdict.
    fn withdraw_topology_unless(&mut self, exact_weld: bool) {
        if !exact_weld {
            self.all_closed = false;
            self.all_orientable = false;
        }
    }
}

/// Orient every connected component of `mesh` consistently and outward, in place.
/// Returns `true` iff any triangle's winding was flipped (the caller must then
/// recompute normals — the existing ones were baked with the old winding).
///
/// Thin wrapper over [`orient_mesh_outward_verdict`], kept because most callers
/// only ever needed the "did you touch my normals" bit.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn orient_mesh_outward(mesh: &mut Mesh) -> bool {
    orient_mesh_outward_verdict(mesh).flipped
}

/// [`orient_mesh_outward`], also reporting the per-component topology it had to
/// work out along the way. See [`OrientVerdict`].
///
/// Identical mutation: this IS the orienting pass, and no flip decision reads
/// the verdict fields.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub fn orient_mesh_outward_verdict(mesh: &mut Mesh) -> OrientVerdict {
    let ntri = mesh.indices.len() / 3;
    if ntri < 2 || !mesh.indices.len().is_multiple_of(3) {
        return OrientVerdict::INDETERMINATE;
    }
    // Bail cleanly on malformed buffers instead of panicking on an out-of-range
    // index below. (Before any scratch is taken — the bail path allocates nothing.)
    let vertex_count = mesh.positions.len() / 3;
    if !mesh.positions.len().is_multiple_of(3)
        || mesh.indices.iter().any(|&idx| idx as usize >= vertex_count)
    {
        return OrientVerdict::INDETERMINATE;
    }

    // Take this worker's warm scratch (or mint one on the first call / a re-entrant
    // borrow). The momentary `.with` borrow is never held across the pass, so a
    // nested-`par_iter` re-entrant call on this thread can't trip a double borrow;
    // the scratch is handed back on the single return path (byte-for-byte the
    // pre-pool algorithm). The disjoint `&mut` field bindings (the borrow checker
    // splits struct fields) let a read-only closure borrow one buffer while another
    // is mutated.
    let mut scratch = ORIENT_SCRATCH.with(|c| c.borrow_mut().take()).unwrap_or_default();
    let exact_weld = weld::triangle_vertices(mesh, vertex_count, &mut scratch.vid_of,
        &mut scratch.vpos, &mut scratch.corner);
    let first = if exact_weld { Pass::Exact } else { Pass::OutOfRange };
    let mut verdict = orient_components(mesh, &mut scratch, first);
    // #15035: exact duplicates already close ordinary solids. Only search for
    // nearby boundary corners when that failed, before committing any flips.
    if exact_weld && !verdict.all_closed && weld::join_boundaries(mesh, &mut scratch) {
        verdict = orient_components(mesh, &mut scratch, Pass::Joined);
    }
    for (t, &flip) in scratch.flip.iter().enumerate() {
        if flip {
            mesh.indices.swap(3 * t + 1, 3 * t + 2);
            verdict.flipped = true;
        }
    }
    verdict.withdraw_topology_unless(exact_weld);
    ORIENT_SCRATCH.with(|c| *c.borrow_mut() = Some(scratch));
    verdict
}

fn build_edges(
    edge_tris: &mut EdgeAdjacency,
    ntri: usize,
    vertices: usize,
    tv: weld::WeldTris<'_>,
) {
    // Undirected welded edge -> incident triangles. >2 incident ⇒ non-manifold.
    edge_tris.reset(ntri, vertices);
    for t in 0..ntri {
        let v = tv.tri_ids(t);
        let base = t * 3;
        if v[0] != v[1] {
            edge_tris.push(v[0], v[1], base);
        }
        if v[1] != v[2] {
            edge_tris.push(v[1], v[2], base + 1);
        }
        if v[2] != v[0] {
            edge_tris.push(v[2], v[0], base + 2);
        }
    }
}

enum Pass {
    Exact,
    OutOfRange,
    Joined,
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn orient_components(mesh: &Mesh, scratch: &mut OrientScratch, pass: Pass) -> OrientVerdict {
    let joined = matches!(pass, Pass::Joined);
    let ntri = mesh.indices.len() / 3;
    let OrientScratch {
        vpos, corner, edge_tris, boundary, flip, visited, open_seeds, comp, stack, closed_tris, closed_spans, ..
    } = scratch;
    boundary.clear();
    if !joined {
        open_seeds.clear();
    }
    let tv = weld::WeldTris::new(mesh, corner);

    // A triangle's welded corners, wound as `flipped` says.
    let corners = |t: usize, flipped: bool| tv.corners(vpos, t, flipped);

    build_edges(edge_tris, ntri, vpos.len(), tv);

    // `clear()` + `resize(ntri, false)` reproduces the original `vec![false; ntri]`.
    flip.clear();
    flip.resize(ntri, false);
    visited.clear();
    visited.resize(ntri, false);
    closed_tris.clear(); closed_spans.clear();
    // The verdict, folded across components as they are discovered. `all_*`
    // start TRUE because they are conjunctions over the components; a mesh with
    // zero components never reaches here (`ntri < 2` bailed above), and a
    // vacuously closed component or an inexact weld clears them below.
    let mut verdict = OrientVerdict {
        flipped: false,
        all_closed: true,
        all_orientable: true,
        components: 0,
    };

    for seed in 0..ntri {
        if visited[seed] {
            continue;
        }
        verdict.components += 1;
        // BFS the component, propagating a consistent orientation. `comp`/`stack`
        // are cleared per component (pre-pool freshly allocated them) — identical order.
        comp.clear();
        stack.clear();
        stack.push(seed);
        visited[seed] = true;
        let mut orientable = true;
        // Only a CLOSED manifold (every welded edge shared by exactly two tris) has
        // a meaningful "outward". An OPEN component — an `IfcTriangulatedFaceSet`
        // TIN (`Closed=.F.`), a `SurfaceModel` sheet — would be flipped by its
        // (meaningless) signed volume, reversing the authored normals. Track any
        // boundary/non-manifold edge and leave such a component untouched.
        let mut closed = true;

        while let Some(t) = stack.pop() {
            comp.push(t);
            let v = tv.tri_ids(t);
            // Effective directed edges of t given its current flip.
            let dirs = if flip[t] {
                [(v[0], v[2]), (v[2], v[1]), (v[1], v[0])]
            } else {
                [(v[0], v[1]), (v[1], v[2]), (v[2], v[0])]
            };
            for (slot, &(a, b)) in dirs.iter().enumerate() {
                if a == b {
                    continue;
                }
                let key = if a < b { (a, b) } else { (b, a) };
                let original_slot = if flip[t] { 2 - slot } else { slot };
                let (closed_edge, neighbors) = edge_tris.neighbors(key, t * 3 + original_slot);
                if !closed_edge {
                    closed = false;
                    if matches!(pass, Pass::Exact) {
                        boundary.record(a, b, vpos.len());
                    }
                }
                for (nb, same_dir) in neighbors {
                    if nb == usize::MAX || nb == t { continue; }
                    let need_flip = same_dir.map_or_else(|| {
                        let nv = tv.tri_ids(nb);
                        [(nv[0], nv[1]), (nv[1], nv[2]), (nv[2], nv[0])].contains(&(a, b))
                    }, |same| flip[t] ^ same);
                    if !visited[nb] {
                        visited[nb] = true;
                        flip[nb] = need_flip;
                        stack.push(nb);
                    } else if flip[nb] != need_flip {
                        orientable = false; // contradiction (non-orientable)
                    }
                }
            }
        }

        // A lone needle or collapsed triangle is closed only vacuously (it
        // pairs with itself or has no edge); the flips keep the plain answer.
        verdict.all_closed &= closed && comp.len() > 1;
        verdict.all_orientable &= orientable;

        if !joined && !closed {
            if open_seeds.is_empty() {
                open_seeds.resize(ntri, false);
            }
            open_seeds[seed] = true;
        }
        if !orientable || !closed {
            for &t in comp.iter() {
                flip[t] = false; // open / non-orientable — leave winding as authored
            }
            continue;
        }

        // Which way it faces is decided once all are known (`nesting`); only its
        // signed volume (AABB-centred, `kernel::signed_volume`) is taken here.
        let pieces = if joined && !open_seeds.is_empty() {
            comp.iter().filter(|&&t| open_seeds[t]).count()
        } else {
            0
        };
        let vol6 = if pieces == 0 {
            closure::closed_volume(vpos, tv, comp, flip)
        } else {
            match closure::joined_component_volume(mesh, vpos, tv, comp, pieces, flip) {
                Some(volume) => volume,
                None => {
                    verdict.all_closed = false;
                    verdict.components += (pieces - 1) as u32;
                    for &t in comp.iter() {
                        flip[t] = false;
                    }
                    continue; // Neither a container nor a cavity in the nesting pass.
                }
            }
        };
        closed_spans.push(nesting::ClosedSpan::new(closed_tris.len(), comp, flip, vol6));
        closed_tris.extend_from_slice(comp);
    }

    // Face every closed component outward; a nested cavity faces inward (#7755).
    nesting::face_closed_components(closed_spans, closed_tris, flip, &corners);

    verdict
}

#[cfg(test)]
#[path = "mesh_orient_tests.rs"]
mod tests;
