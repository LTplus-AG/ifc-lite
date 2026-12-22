// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

mod regions;

use self::regions::Fill;
use super::halfspace_section_weld::{snap_to_section, weld_clipped_section};
use crate::math::tol;
use crate::mesh_check::EdgeLedger;
use crate::{Mesh, Point3, Vector3};

// Test-only seam for the `filled == attempted` accounting
// (`cap_clipped_section`, below): forces `triangulate_polygon_with_holes_refined_bounded`
// to fail for one specific OUTER ring index, so a "partial cap" (some outer
// regions triangulate, one CDT-fails) is reproducible without needing to
// construct real degenerate geometry that trips earcutr/CDT internals — the
// robustness `safe_earcut` deliberately provides makes that near-impossible
// to hit organically (kernel-gate review, PR #2260: "needs a CDT-failure
// fixture, which is genuinely harder"). `#[cfg(test)]`-gated in both
// directions, so it compiles to nothing (no thread-local, no branch) outside
// `cargo test` on this crate.
#[cfg(test)]
thread_local! {
    static FORCE_CDT_FAIL_ON_RING: std::cell::Cell<Option<usize>> =
        const { std::cell::Cell::new(None) };
}

/// Set which outer-ring index (0-based, in processing order) should fail
/// triangulation on the NEXT `cap_clipped_section` call. `None` disables it.
/// Test-only; see [`FORCE_CDT_FAIL_ON_RING`].
#[cfg(test)]
pub(crate) fn force_cdt_fail_on_ring_for_test(ring: Option<usize>) {
    FORCE_CDT_FAIL_ON_RING.with(|c| c.set(ring));
}

/// `IFC_LITE_HALFSPACE_CAP_OFF`: the escape hatch, read once per process
/// like every other output knob, so it cannot change while a pass runs. The
/// one accessor, shared with `crate::output_policy`.
pub(crate) fn disabled() -> bool {
    static OFF: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *OFF.get_or_init(|| std::env::var_os("IFC_LITE_HALFSPACE_CAP_OFF").is_some())
}

/// Close the planar cut left by an unbounded `IfcHalfSpaceSolid` DIFFERENCE.
///
/// `ClippingProcessor::clip_mesh` clips each triangle to the half-plane but
/// emits nothing for the cut cross-section — before #1024 the in-tree BSP
/// kernel's polygon cap closed it; deleting BSP left this path uncapped, so
/// gable roof-trims, mono-pitch eaves and Revit top-trim walls render as open,
/// inverted shells (negative signed volume, dozens of open edges).
///
/// A watertight host clipped by a plane has exactly one open boundary — the
/// section, lying on the cut plane. We weld coincident vertices on a grid of
/// 1e-5 of the mesh diagonal ([`weld_clipped_section`]), chain the on-plane boundary
/// half-edges into loops, classify them into outer rings and holes by
/// even-odd nesting, triangulate each region with the kernel's CDT, and
/// append the result wound to face `-clip_normal` (away from the kept
/// `+clip_normal` material). A closed cap then moves the cut wall's section
/// vertices onto the weld ([`snap_to_section`]). A failed walk or triangulation
/// leaves any successful regions in place, but the section stays unsnapped
/// and the verdict is false. A flat ring ([`Fill::BesideFlatRing`]) also makes
/// the verdict false, but the other rings' caps still meet their walls.
///
/// `clip_eps` is the epsilon the clip classified with
/// ([`crate::csg::ClippingProcessor::clip_mesh_with_eps`]), taken on the HOST:
/// the clip keeps a vertex up to that far behind the plane, so the section can
/// run through it. A host edge that touches the plane can sit there: an
/// extrusion rounds its depth to f32 before it is placed. A cap that looks
/// less far loses the ring at that edge and leaves the cut open (#14118).
///
/// Returns whether the cut was actually closed. This MUST be measured, never
/// seeded: the #2171 TS clipper set `capped: true` up front and relied on the
/// capping pass to correct it on failure, which is invisible whenever a plane
/// runs (the common case) but silently lies — reporting a watertight result
/// for what is actually an open shell — the moment a caller runs this over an
/// EMPTY plane list (a documented, supported input, e.g. a solid with no
/// applicable half-space cuts). Any future "no planes ran" path must return
/// `false` from having never called this, not inherit a seeded `true`.
#[must_use = "capped must be measured (this bool), never seeded — a discarded \
              result is exactly the #2171 bug where a caller assumed `true`"]
pub(crate) fn cap_clipped_section(
    mesh: &mut Mesh,
    plane_point: Point3<f64>,
    clip_normal: Vector3<f64>,
    clip_eps: f64,
) -> bool {
    // Escape hatch: revert to the pre-fix (uncapped) plane clip without a
    // rebuild, should the section cap ever misbehave on an unforeseen host.
    if disabled() {
        return false;
    }
    if mesh.indices.len() < 3 || mesh.positions.len() / 3 < 3 {
        return false;
    }
    let n = match clip_normal.try_normalize(tol::DIRECTION_MIN_LEN) {
        Some(v) => v,
        None => return false,
    };

    // A non-finite vertex has no place on the weld grid (a NaN coordinate
    // quantises to cell 0) and no section through it is closed.
    if mesh.positions.iter().any(|c| !c.is_finite()) {
        return false;
    }
    // Diagonal-relative spatial weld spacing, independent of plane admission.
    let weld_eps = (bounds_diagonal(mesh) * 1.0e-5).max(1.0e-6);

    // Weld coincident vertices on a diagonal-relative spatial grid,
    // NOT exact f32 bits. Exact-bit welding is too strict for the layer path: the
    // innermost slab is built by TWO successive plane clips (after_prev, then the
    // FLIPPED before_next), and each clip regenerates the section vertices via
    // independent f32 edge interpolation. On a non-convex IfcArbitraryClosedProfileDef
    // the two passes deposit geometrically-coincident cut points that differ by
    // ~1 ULP — both flagged on-plane yet left UNWELDED by an exact-bits key. That
    // 1-ULP gap breaks the boundary chain: a sub-loop dead-ends and is dropped,
    // leaving open edges (a non-watertight slab → "see inside" / no 2D fill).
    // Quantising to weld_eps (orders of magnitude finer than any real wall
    // feature) snaps the ULP-twins into one bucket so the loop closes.
    // Single-plane callers (opening cuts) have no such twins, so genuinely
    // distinct corners stay in distinct buckets.
    let (pos, on_plane, welded) = weld_clipped_section(mesh, plane_point, n, weld_eps, clip_eps);

    let Some(boundary) = section_loops(&mesh.indices, &welded, &on_plane) else {
        return false;
    };
    // A partial chain must not suppress other rings. The cap can contribute
    // triangles even when the section as a whole remains open.
    let fill = regions::fill(mesh, &pos, &boundary.loops, -n);
    if !boundary.complete || fill == Fill::Open {
        return false;
    }
    snap_to_section(mesh, plane_point, n, clip_eps, (&pos, &on_plane, &welded));
    fill == Fill::Whole
}

/// [`cap_clipped_section`] on a mesh with no larger host: the epsilon is the
/// one a clip of `mesh` itself uses.
#[cfg(test)]
pub(crate) fn cap_half_space_clip(
    mesh: &mut Mesh,
    plane_point: Point3<f64>,
    clip_normal: Vector3<f64>,
) -> bool {
    let plane = crate::csg::Plane::new(plane_point, clip_normal);
    let clip_eps = crate::csg::ClippingProcessor::new().clip_eps(mesh, &plane);
    cap_clipped_section(mesh, plane_point, clip_normal, clip_eps)
}

/// The bounding-box diagonal of `mesh`, whose positions are all finite.
///
/// It is taken in f32 as it always was, so every existing weld grid stays bit
/// for bit, unless that overflows: a span past ~1.8e19 squares to infinity in
/// f32, and an infinite tolerance quantised every vertex into one weld cell.
/// Then it is taken in f64, where no finite f32 span overflows.
fn bounds_diagonal(mesh: &Mesh) -> f64 {
    let (mn, mx) = mesh.bounds();
    let narrow = ((mx.x - mn.x).powi(2) + (mx.y - mn.y).powi(2) + (mx.z - mn.z).powi(2)).sqrt();
    if narrow.is_finite() {
        return f64::from(narrow);
    }
    let span = |lo: f32, hi: f32| f64::from(hi) - f64::from(lo);
    (span(mn.x, mx.x).powi(2) + span(mn.y, mx.y).powi(2) + span(mn.z, mx.z).powi(2)).sqrt()
}

struct Boundary {
    loops: Vec<Vec<u32>>,
    complete: bool,
}

/// Chain the unpaired half-edges on the cut plane. A branch makes the
/// section ambiguous. A dead end or a merge invalidates just that walk.
fn section_loops(indices: &[u32], welded: &[u32], on_plane: &[bool]) -> Option<Boundary> {
    let edges = EdgeLedger::section_boundary(indices, welded, on_plane)?;
    if edges.is_empty() {
        return None;
    }
    let mut next = vec![None; on_plane.len()];
    for (a, b) in edges {
        if next[a as usize].replace(b).is_some() {
            return None;
        }
    }

    // Keep ascending welded IDs, including for a cycle with a tail (#2260).
    // Taking each successor marks it visited for all later walks, even if
    // its walk ends early. Only a return to the start completes a ring.
    let mut loops = Vec::new();
    let mut complete = true;
    for start in 0..next.len() {
        if next[start].is_none() {
            continue;
        }
        let mut ring = Vec::new();
        let mut current = start;
        loop {
            let Some(successor) = next[current].take() else {
                complete = false;
                break;
            };
            ring.push(current as u32);
            current = successor as usize;
            if current == start {
                if ring.len() >= 3 {
                    loops.push(ring);
                }
                break;
            }
        }
    }
    (!loops.is_empty()).then_some(Boundary { loops, complete })
}
