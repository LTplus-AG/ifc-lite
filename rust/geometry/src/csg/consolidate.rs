// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use crate::mesh::Mesh;
use nalgebra::{Point3, Vector3};
mod buckets;
mod candidates;
mod conform;
mod plans;
mod plan;
mod recovery;
mod outcome;
pub(crate) use outcome::{ConsolidationBoundary, ConsolidationOutcome};
mod plane_merge;
mod ring_ops;
mod preservation;
mod supported_cells;
mod source_boundary;
mod source_boundary_graph;
mod sub_results;
mod stitch;

use super::ClippingProcessor;
use conform::{count_open_boundary_edges_at, open_edge_endpoints_at};
#[cfg(test)]
use conform::{build_seam_map, conform_plans, PlanBucket};
use ring_ops::floor_pow2;
#[cfg(test)]
use ring_ops::{ring_is_noise, weld_near_coincident_2d};

/// Is `v` a degenerate NEEDLE — its shortest edge a hairline relative to its
/// longest? Such a triangle is a zero-area-intended sliver: the exact kernel
/// faithfully spans two near-coincident-but-distinct rim Vids (an f32-import /
/// shallow-dihedral near-duplicate the interner correctly does NOT weld) out to a
/// far vertex (issue #1007 / schependomlaan: the diagonal flap over an opening).
///
/// The test is `min_edge < floor_pow2(max_edge) · 2⁻¹³` — POWER-OF-TWO and
/// scale-relative, so it is bit-deterministic AND catches the needle (min 6.6 µm
/// vs max ~5 m ⇒ threshold ~5·10⁻⁴) while never touching a real thin sliver at
/// that scale (e.g. a 0.2 m × 2 m face, min 0.2 m ≫ 2·10⁻⁴). Dropping such a
/// needle cannot open a gap: the hole/seam is already framed by the neighbouring
/// non-degenerate triangles, exactly as Manifold (which welds the near-duplicate)
/// produces. That holds for a short edge on a region's ring only: a needle whose
/// short edge is shared inside a triangulated region spans a real neck, and
/// `conform::emit`'s region path keeps it (#8156).
///
/// The cost of scale-relativity, documented behaviour rather than a defect
/// (#4698): a REAL face thinner than `floor_pow2(max_edge) / 8192` is dropped
/// with the needles — 7.8 mm across a 64 m span, so a 64 m × 5 mm plate edge
/// does not survive the needle filter. Consolidation retains a source cell, or a patch joined only along convex
/// ridges, when its complete boundary has healthy opposite supports in
/// nonoverlapping source buckets (#7292, #8047); the predicate stays unchanged. Its
/// removal DOES leave a gap — the framing argument above covers a needle, not a
/// face. No absolute floor is threaded here: this runs in the CALLER's unit
/// (metres on the void path, millimetres on the file-unit boolean path, #2684),
/// and the corpus needles it must keep dropping reach 1.7 mm (ISSUE_129
/// #296868) and 0.054 file units (S_Office #92642) — within 3× of a plausible
/// real thin face. Every absolute floor from 2⁻¹² to 2⁻²⁰ re-tore both hosts.
/// #4744 did thread a metres-per-unit scale into the sibling RING gate; doing the
/// same here would still need that call, since the `aabb_clip` site has no scale.
pub(crate) fn tri_is_needle(v: &[Point3<f64>; 3]) -> bool {
    let d = |a: &Point3<f64>, b: &Point3<f64>| (a - b).norm();
    let (e0, e1, e2) = (d(&v[0], &v[1]), d(&v[1], &v[2]), d(&v[2], &v[0]));
    let mn = e0.min(e1).min(e2);
    let mx = e0.max(e1).max(e2);
    if !mx.is_finite() || mx <= 0.0 {
        return true; // fully degenerate
    }
    mn < floor_pow2(mx) * 2.0_f64.powi(-13)
}

/// Push a single triangle (with the supplied face normal applied to all
/// three vertices) onto `mesh`, UNLESS it is a degenerate needle ([`tri_is_needle`]).
/// Used by `consolidate_coplanar` for plane buckets that don't go through the
/// 2D-union round-trip (single-triangle buckets and the union-collapse fallback);
/// the needle drop here is what removes the #1007 diagonal sliver, since each
/// tilted opening face lands in its own single-triangle plane bucket and would
/// otherwise pass the raw kernel needle through verbatim. See [`tri_is_needle`]
/// for what else the rule drops at long spans.
pub(super) fn emit_triangle(mesh: &mut Mesh, v: &[Point3<f64>; 3], normal: &Vector3<f64>) {
    if tri_is_needle(v) {
        return;
    }
    let base = mesh.vertex_count() as u32;
    mesh.add_vertex(v[0], *normal);
    mesh.add_vertex(v[1], *normal);
    mesh.add_vertex(v[2], *normal);
    mesh.add_triangle(base, base + 1, base + 2);
}

/// Count OPEN boundary edges: undirected edges whose directed half-edges do not
/// pair (one forward + one reverse). Vertices are merged on a 1 mm grid — bigger
/// than the few-ULP spread between the per-bucket duplicate vertices
/// `consolidate_coplanar` emits at a shared position (a finer grid would read every
/// inter-bucket edge as "open"), yet far smaller than a genuine crack (which spans a
/// facet width, cm). A watertight closed mesh returns 0; the consolidation tear
/// shows up as a positive count the (watertight) raw kernel output lacks.
fn count_open_boundary_edges(mesh: &Mesh) -> usize {
    count_open_boundary_edges_at(mesh, 1.0e3)
}

/// Count spike triangles (longest-edge / shortest-edge > 50:1) — the same quality
/// bar the `csg_quality_regression` tests use. Combined with the open-edge count
/// into a "badness" score so the consolidation fallback reverts to raw ONLY when raw
/// is the cleaner mesh overall (a curved / offset-jittered host's raw is watertight
/// AND well-formed), never when raw carries needle fans consolidation would merge.
fn count_spike_triangles(mesh: &Mesh) -> usize {
    let mut n = 0usize;
    for tri in mesh.indices.chunks_exact(3) {
        let p = |i: u32| {
            let i = i as usize;
            [
                mesh.positions[i * 3],
                mesh.positions[i * 3 + 1],
                mesh.positions[i * 3 + 2],
            ]
        };
        let (a, b, c) = (p(tri[0]), p(tri[1]), p(tri[2]));
        let d = |u: [f32; 3], v: [f32; 3]| {
            ((u[0] - v[0]).powi(2) + (u[1] - v[1]).powi(2) + (u[2] - v[2]).powi(2)).sqrt()
        };
        let (e0, e1, e2) = (d(a, b), d(b, c), d(c, a));
        let mn = e0.min(e1).min(e2);
        let mx = e0.max(e1).max(e2);
        if mn > 1.0e-6 && mx / mn > 50.0 {
            n += 1;
        }
    }
    n
}

use plans::ConsolidationUse;

impl ClippingProcessor {
    /// Re-merge the kernel's per-plane fragments via 2D polygon union, then
    /// earcut each result back to triangles. CSG over-fragments host faces
    /// along operand cut lines; a naive edge-walk merge fails on the
    /// "X" crossings that appear at cutter-outline corners (four fragments
    /// sharing only a vertex), so we project each plane bucket to 2D, run
    /// the same `i_overlay` boolean engine `bool2d.rs` already uses elsewhere
    /// in the crate, and earcut the resulting (possibly annular) shapes.
    /// This is what brought the bath from 189 → ~50
    /// triangles with the cavity outline intact (issue #780); it also hosts
    /// the needle/weld cleanup passes for #1007.
    ///
    /// Returns the input mesh unchanged if the consolidate fails or yields
    /// nothing — never worse than the raw kernel output.
    pub(crate) fn consolidate_coplanar(mesh: Mesh) -> Mesh {
        Self::consolidate_coplanar_with_unit_scale(mesh, 1.0)
    }

    /// Construct a clipper for operands that are still expressed in file units.
    pub(crate) fn with_unit_scale(length_unit_scale: f64) -> Self {
        Self { length_unit_scale, ..Self::new() }
    }

    /// Consolidate using this processor's caller-unit-to-metre scale.
    pub(crate) fn consolidate(&self, mesh: Mesh) -> Mesh {
        Self::consolidate_coplanar_with_unit_scale(mesh, self.length_unit_scale)
    }

    fn consolidate_coplanar_with_unit_scale(mesh: Mesh, length_unit_scale: f64) -> Mesh {
        Self::consolidate_with_supported_cells(mesh, length_unit_scale, true, true, None)
    }

    /// Analytic prism output may contain newly generated subgrid fragments.
    /// Keep ordinary consolidation unchanged; source provenance is available
    /// only to the existing bounded remote-plane recovery (#7633).
    pub(crate) fn consolidate_prism_cut(mesh: Mesh, host: &Mesh) -> ConsolidationOutcome {
        Self::consolidate_with_outcome(mesh, 1.0, true, true,
            ConsolidationUse::ClosedOutput, true, Some(host), &mut Default::default())
    }

    /// IFC boolean operands receive source hygiene after scaling to metres;
    /// void outputs instead retain represented closed subgrid boundaries.
    pub(super) fn consolidate_operand(&self, mesh: Mesh) -> Mesh {
        let raw = mesh.clone();
        let mut out = Self::consolidate_with_use(mesh, self.length_unit_scale, true, true,
            ConsolidationUse::BooleanOperand, true);
        // R3PROBE
        let mode = std::env::var("R3_STITCH").unwrap_or_default();
        let log = std::env::var_os("R3_LOG").is_some();
        let closed = crate::exact_topology::strict_closed_mesh;
        let state = |m: &Mesh| format!("{}t open1mm {} 0.1mm {} spikes {} closed {}", m.indices.len() / 3,
            count_open_boundary_edges(m), count_open_boundary_edges_at(m, 1.0e4), count_spike_triangles(m), closed(m));
        let was = closed(&out);
        if log && !was {
            // The largest plane bucket of the raw cut: triangles, and edges used once.
            let (mut cells, mut rim) = (0, 0);
            for tris in buckets::build(&raw).values() {
                let mut uses = std::collections::HashMap::<[[u64; 3]; 2], i32>::new();
                for t in tris {
                    let k = t.v.map(|p| [p.x, p.y, p.z].map(|v| (v + 0.0).to_bits()));
                    for i in 0..3 {
                        let mut e = [k[i], k[(i + 1) % 3]];
                        e.sort_unstable();
                        *uses.entry(e).or_default() += 1;
                    }
                }
                cells = cells.max(tris.len());
                rim = rim.max(uses.values().filter(|&&n| n == 1).count());
            }
            eprintln!("  torn rawclosed {} cells {cells} rim {rim}", closed(&raw));
        }
        if log && !was { eprintln!("  merge: raw [{}] out [{}]", state(&raw), state(&out)); }
        if mode == "1" {
            stitch::close_split_edges(&raw, &mut out);
            if log && !was { eprintln!("    stitched [{}]", state(&out)); }
        }
        out
    }

    fn consolidate_with_supported_cells(mesh: Mesh, length_unit_scale: f64, preserve_supported: bool, preserve_folds: bool, prism_host: Option<&Mesh>) -> Mesh {
        Self::consolidate_with_outcome(mesh, length_unit_scale, preserve_supported, preserve_folds,
            ConsolidationUse::ClosedOutput, true, prism_host, &mut Default::default()).mesh
    }

    fn consolidate_with_use(mesh: Mesh, length_unit_scale: f64, preserve_supported: bool,
        preserve_folds: bool, usage: ConsolidationUse, preserve_connected: bool) -> Mesh {
        Self::consolidate_with_outcome(mesh, length_unit_scale, preserve_supported, preserve_folds,
            usage, preserve_connected, None, &mut Default::default()).mesh
    }

    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn consolidate_with_outcome(mesh: Mesh, length_unit_scale: f64, preserve_supported: bool,
        preserve_folds: bool, usage: ConsolidationUse, preserve_connected: bool,
        prism_host: Option<&Mesh>, subs: &mut sub_results::SubResults) -> ConsolidationOutcome {
        if mesh.indices.len() < 6 { return ConsolidationOutcome::established(mesh); }
        let shared = subs.shared_geometry(&mesh, length_unit_scale, usage);
        let buckets = &shared.buckets;
        let mut supported = supported_cells::find_with_policy(buckets, preserve_folds, preserve_connected);
        if !preserve_supported {
            // Healthy folds have a separate exact source-topology certificate.
            // Keep their finite surface in the ordinary baseline while still
            // dropping thin cells and applying the unchanged adoption guards.
            supported.cells.clear();
            supported.buckets.clear();
            supported.buckets.extend(supported.folded_buckets.iter().copied());
            supported.buckets.extend(supported.fold_support_buckets.iter().copied());
        }
        let mut planned = plans::build_with_cache(
            buckets, &shared.merged_bucket_keys, &supported, length_unit_scale, usage, subs.baseline_plans(),
        );
        let Some(output) = candidates::emit(&mut planned, buckets, &supported) else {
            return ConsolidationOutcome::established(mesh);
        };
        if output.is_empty() { return ConsolidationOutcome::established(mesh); }
        let output = candidates::prefer_raw_if_cleaner(&mesh, output, buckets, &supported);
        // Fold retention may leave the fold's own boundary open, never the rest
        // of the host: where it does, the fold-free result is the better one.
        // The fold-free consolidation is the same call in both checks below, so
        // it runs at most once.
        let mut fold_free: Option<Mesh> = None;
        if !supported.folded_buckets.is_empty()
            && preservation::tears_beyond_folds(&output, buckets, &supported)
        {
            subs.record_baseline_plans(&planned.plans, &planned.supported_bids);
            let ordinary = subs.run(&mesh, length_unit_scale, preserve_supported, false, usage, preserve_connected);
            // Only a fully closed fold-free host replaces the fold output; one
            // that is merely less open gives up the fold's finite support for
            // nothing (rvt01 #26681 pins that trade).
            //
            // `has_uncertified_needle` is deliberately NOT asked here, unlike the
            // partial-closure fallback below: on the hosts this exists for
            // (ISSUE_068 #43810, #54549) the closed fold-free result does carry
            // uncertified needles, so that guard would reject the only closed
            // answer and ship the torn candidate. A sliver needle is the lesser
            // defect than an open boundary, and the #7292 star, which forbids
            // restored needles, tears nothing beyond its fold and never gets here.
            if crate::exact_topology::strict_closed_mesh(&ordinary)
                && preservation::public_weld_closed(&ordinary) {
                return ConsolidationOutcome::established(ordinary);
            }
            fold_free = Some(ordinary);
        }
        // A local healthy fold cannot reopen a boundary ordinary cleanup
        // already closes. Only an open candidate pays for this comparison;
        // the no-fold call retains the original thin-cell policy.
        if !supported.folded_buckets.is_empty() {
            let exact = crate::exact_topology::strict_closed_mesh(&output);
            let public = preservation::public_weld_closed(&output);
            if !exact || !public {
                let ordinary = fold_free.take().unwrap_or_else(|| {
                    subs.record_baseline_plans(&planned.plans, &planned.supported_bids);
                    subs.run(&mesh, length_unit_scale, preserve_supported, false, usage, preserve_connected)
                });
                if ((!exact && crate::exact_topology::strict_closed_mesh(&ordinary))
                    || (!public && preservation::public_weld_closed(&ordinary)))
                    && !supported_cells::has_uncertified_needle(&ordinary, &supported) {
                    return ConsolidationOutcome::established(ordinary);
                }
            }
        }
        // Retention may not restore unrelated needles through the whole-raw
        // fallback (#1007, #5739). Preserve the established exact/public closure
        // and signed boundary bars, including partially conforming source meshes.
        if !supported.cells.is_empty() {
            // Rejecting the connected extension must retain the established
            // isolated-cell policy, not silently remove its certified cells.
            subs.record_baseline_plans(&planned.plans, &planned.supported_bids);
            let baseline = subs.run(&mesh, length_unit_scale,
                supported.has_connected_patch, preserve_folds, usage, false);
            // An already closed ordinary boundary needs no source-cell rescue.
            if crate::exact_topology::strict_closed_mesh(&baseline) { return ConsolidationOutcome::established(baseline); }
            let exact = crate::exact_topology::strict_closed_mesh(&output);
            let certified = !supported_cells::has_uncertified_needle(&output, &supported);
            let public = preservation::public_weld_closed(&output);
            // Connected thin patches change the input to subsequent boolean
            // cuts. A partial boundary improvement cannot certify that input
            // (#8051): require closure before adopting a connected rescue.
            if supported.has_connected_patch {
                // Boolean source hygiene runs after file-unit output is scaled
                // to metres. A locally closed patch that this established
                // cleanup removes is not a usable rescue (#8051, S_Office).
                if !exact || !public { return ConsolidationOutcome::established(baseline); }
                if matches!(usage, ConsolidationUse::BooleanOperand) {
                    let mut physical = output.clone();
                    crate::router::processing::scale_positions(&mut physical, length_unit_scale);
                    if physical.needs_degenerate_cleanup() { return ConsolidationOutcome::established(baseline); }
                }
            }
            if (!certified || !exact || !public)
                && (!certified
                    || (!public && preservation::public_weld_closed(&baseline))
                    || preservation::signed_boundary_worse(&output, &baseline))
            {
                return ConsolidationOutcome::established(baseline);
            }
        }
        let mut output = recovery::retry_closed_input(
            &mesh, output, buckets, planned, length_unit_scale, &supported, prism_host,
        );
        // Carry the input's placement / frame metadata (`origin` local-frame
        // translation, `rtc_applied`, and the #1474 world-capture `local_bounds` /
        // `local_to_world`) onto the re-triangulated output. `consolidate_coplanar`
        // only re-triangulates coplanar faces — the geometry stays in the SAME
        // frame — but `output` is a bare `Mesh::new()` whose defaults reset those
        // fields to zero/None. For a LOCAL-FRAME caller (origin != 0: the prism /
        // coaxial-union void fast paths, #1806/#1815) that reset drops the host's
        // per-element origin and mis-places the whole cut host at the world origin
        // (the mesh.rs #1474 hazard; mirrors the cut vertex canonicalizer's
        // `rebuilt_like`). World-frame callers (origin 0) are unaffected. The early
        // `return mesh` branches above already carry the original frame.
        output.mesh.rtc_applied = mesh.rtc_applied;
        output.mesh.origin = mesh.origin;
        output.mesh.local_bounds = mesh.local_bounds;
        output.mesh.local_to_world = mesh.local_to_world;
        output
    }
}

/// Apply the router's mesh hygiene before judging the all-or-nothing conform
/// candidate. Triangulation can emit sub-grid collinear slivers beside an
/// otherwise paired seam; they are not geometry and must not make a closed
/// candidate look open at the acceptance bar.
///
/// The index-only cleanup is tried first and kept wherever it passes. It opens
/// the candidate when a sliver's apex is a vertex the abutting bucket keeps:
/// three rim vertices of a faceted arc collinear to under the sub-grid height,
/// the side facets ending at the middle one (#8190 slab: six cap slivers, 18
/// open edges). The candidate is then cleaned the way void output is, splitting
/// the triangle across each dropped sliver at its apex, and judged again.
fn complete_conformed_candidate(
    mut candidate: Mesh,
    complete: bool,
    require_exact: bool,
) -> Option<Mesh> {
    if !complete {
        return None;
    }
    let closed = |mesh: &Mesh| {
        !mesh.is_empty()
            && count_open_boundary_edges_at(mesh, 1.0e4) == 0
            && (!require_exact || count_open_boundary_edges_exact(mesh) == 0)
    };
    let original = candidate.indices.clone(); // the index-only cleanup moves nothing else
    candidate.clean_degenerate();
    if closed(&candidate) {
        return Some(candidate);
    }
    if candidate.indices.len() == original.len() {
        return None; // nothing was dropped, so there is nothing to repair
    }
    candidate.indices = original;
    candidate.clean_degenerate_watertight();
    closed(&candidate).then_some(candidate)
}

fn count_open_boundary_edges_exact(mesh: &Mesh) -> usize {
    let mut vertices: rustc_hash::FxHashMap<[u32; 3], u32> = Default::default();
    let mut id_of = |index: usize| -> u32 {
        let base = index * 3;
        let key = [
            mesh.positions[base].to_bits(),
            mesh.positions[base + 1].to_bits(),
            mesh.positions[base + 2].to_bits(),
        ];
        let next = vertices.len() as u32;
        *vertices.entry(key).or_insert(next)
    };
    let mut balance: rustc_hash::FxHashMap<(u32, u32), i32> = Default::default();
    for triangle in mesh.indices.chunks_exact(3) {
        let ids = [
            id_of(triangle[0] as usize),
            id_of(triangle[1] as usize),
            id_of(triangle[2] as usize),
        ];
        for (a, b) in [(ids[0], ids[1]), (ids[1], ids[2]), (ids[2], ids[0])] {
            let (edge, sign) = if a < b { ((a, b), 1) } else { ((b, a), -1) };
            *balance.entry(edge).or_default() += sign;
        }
    }
    balance.values().filter(|&&value| value != 0).count()
}

#[cfg(test)]
#[path = "consolidate_threshold_tests.rs"]
mod threshold_tests;

#[cfg(test)]
#[path = "consolidate_3977_tests.rs"]
mod issue_3977_tests;

#[cfg(test)]
#[path = "consolidate_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "consolidate/healthy_fold_adoption_tests.rs"]
mod healthy_fold_adoption_tests;
