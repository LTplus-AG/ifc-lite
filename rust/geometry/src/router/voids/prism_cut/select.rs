// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Order-independent selection between the extended and base prism-cut passes.

use super::super::VoidContext;
use super::kit::{dot, normalize, scale, sub, V3};
use super::{defer, record_cut};
use crate::mesh::Mesh;
use crate::mesh_check::{Degenerate, EdgeLedger, VertexKey};

/// Result and telemetry of one prism-cut pass (extended or base).
pub(in crate::router::voids) struct PassResult {
    pub(in crate::router::voids) outcome: Option<(Mesh, Option<VoidContext>)>,
    pub(super) committed_ops: usize,
    pub(super) residual_len: usize,
    pub(super) defers: Vec<usize>,
    pub(super) used_ext: bool,
}

impl PassResult {
    #[cfg(test)]
    pub(in crate::router::voids) fn for_test(outcome: Option<(Mesh, Option<VoidContext>)>) -> Self { Self { outcome, committed_ops: 0, residual_len: 0, defers: Vec::new(), used_ext: false } }
    pub(super) fn metrics(&self) -> Option<PassMetrics> {
        let (out, rem) = self.outcome.as_ref()?;
        Some(PassMetrics {
            open: open_edge_count(out),
            folded: folded_edge_count(out),
            residuals: rem.as_ref().map_or(0, |r| r.merged_openings.len()),
        })
    }
}

#[inline(never)]
pub(in crate::router::voids) fn commit_telemetry(pass: &PassResult) {
    for &reason in &pass.defers {
        defer(reason);
    }
    if pass.committed_ops > 0 {
        record_cut(pass.committed_ops, pass.residual_len);
    }
}

/// Order-independent geometry and residual metrics for one prism-cut pass.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) struct PassMetrics {
    pub(super) open: usize,
    pub(super) folded: usize,
    pub(super) residuals: usize,
}

/// Which candidate pass to adopt after comparing the extended and base runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum PassChoice {
    Extended,
    Base,
    ExactFallback,
}

/// Order-independent open-edge count on the 0.1 mm closure grid.
pub(in crate::router::voids) fn open_edge_count(mesh: &Mesh) -> usize {
    EdgeLedger::build(mesh, VertexKey::GridDiv(1.0e-4), Degenerate::SkipTriangle)
        .unbalanced()
        .count()
}

fn vertex_key(pos: &[f32], v: u32) -> [u32; 3] {
    let b = (v as usize) * 3;
    let bits = |f: f32| if f == 0.0 { 0u32 } else { f.to_bits() };
    [bits(pos[b]), bits(pos[b + 1]), bits(pos[b + 2])]
}

#[inline(never)]
fn edge_key(pos: &[f32], idx: &[u32], he: u32) -> [u32; 6] {
    let base = (he as usize / 3) * 3;
    let e = he as usize - base;
    let e1 = if e == 2 { 0 } else { e + 1 };
    let ka = vertex_key(pos, idx[base + e]);
    let kb = vertex_key(pos, idx[base + e1]);
    if ka < kb {
        [ka[0], ka[1], ka[2], kb[0], kb[1], kb[2]]
    } else {
        [kb[0], kb[1], kb[2], ka[0], ka[1], ka[2]]
    }
}

#[inline(never)]
fn edge_perp(pos: &[f32], idx: &[u32], he: u32) -> Option<V3> {
    let base = (he as usize / 3) * 3;
    let e = he as usize - base;
    let e1 = if e == 2 { 0 } else { e + 1 };
    let e2 = if e1 == 2 { 0 } else { e1 + 1 };
    let vpt = |v: u32| -> V3 {
        let b = (v as usize) * 3;
        [f64::from(pos[b]), f64::from(pos[b + 1]), f64::from(pos[b + 2])]
    };
    let pi = vpt(idx[base + e]);
    let pj = vpt(idx[base + e1]);
    let pk = vpt(idx[base + e2]);
    let ed = normalize(sub(pj, pi))?;
    let rel = sub(pk, pi);
    normalize(sub(rel, scale(ed, dot(rel, ed))))
}

#[inline(never)]
fn sift_down(pos: &[f32], idx: &[u32], s: &mut [u32], mut root: usize, end: usize) {
    // Each swap moves the same half-edge to the next root. A leaf needs no key.
    let mut root_key = None;
    loop {
        let mut child = root * 2 + 1;
        if child >= end {
            break;
        }
        let mut ck = edge_key(pos, idx, s[child]);
        if child + 1 < end {
            let rk = edge_key(pos, idx, s[child + 1]);
            if ck < rk {
                child += 1;
                ck = rk;
            }
        }
        let key = root_key.get_or_insert_with(|| edge_key(pos, idx, s[root]));
        if *key >= ck {
            break;
        }
        s.swap(root, child);
        root = child;
    }
}

/// Order-independent count of undirected exact edges carrying a folded /
/// back-to-back coplanar triangle pair (two incident triangles extending into
/// the same half-plane from the shared edge, `dot(u1, u2) > 0.9999`).
///
/// Unlike raw edge multiplicity (`over_used`), this catches zero-volume
/// doubled faces regardless of triangulation diagonal while scoring `0` on
/// valid non-manifold pinch edges where four orthogonal faces meet along a
/// line (e.g. `#14573` lower-edge step corners).
#[inline(never)]
pub(in crate::router::voids) fn folded_edge_count(mesh: &Mesh) -> usize {
    const FOLDED_COS: f64 = 0.9999;
    let pos = &mesh.positions;
    let idx = &mesh.indices;
    let n_verts = pos.len() / 3;

    let mut hes: Vec<u32> = Vec::with_capacity(idx.len());
    for (ti, tri) in idx.chunks_exact(3).enumerate() {
        let (a, b, c) = (tri[0], tri[1], tri[2]);
        if (a as usize) >= n_verts || (b as usize) >= n_verts || (c as usize) >= n_verts {
            continue;
        }
        let (ka, kb, kc) = (vertex_key(pos, a), vertex_key(pos, b), vertex_key(pos, c));
        if ka == kb || kb == kc || kc == ka {
            continue;
        }
        if let Ok(he2) = u32::try_from(ti * 3 + 2) {
            hes.push(he2 - 2);
            hes.push(he2 - 1);
            hes.push(he2);
        }
    }

    // In-place heapsort avoids monomorphizing std's ipnsort for a new tuple type in wasm.
    let mut n = hes.len();
    for start in (0..n / 2).rev() {
        sift_down(pos, idx, &mut hes, start, n);
    }
    while n > 1 {
        n -= 1;
        hes.swap(0, n);
        sift_down(pos, idx, &mut hes, 0, n);
    }

    let mut folded = 0usize;
    let mut i = 0usize;
    while i < hes.len() {
        let k = edge_key(pos, idx, hes[i]);
        let mut j = i + 1;
        while j < hes.len() && edge_key(pos, idx, hes[j]) == k {
            j += 1;
        }
        if j - i >= 2 {
            'pair: for p in i..j {
                let Some(up) = edge_perp(pos, idx, hes[p]) else {
                    continue;
                };
                for &hq in &hes[(p + 1)..j] {
                    if let Some(uq) = edge_perp(pos, idx, hq) {
                        if dot(up, uq) > FOLDED_COS {
                            folded += 1;
                            break 'pair;
                        }
                    }
                }
            }
        }
        i = j;
    }
    folded
}

/// Choose between the extended and base prism-cut candidates.
///
/// First checks geometry eligibility independently of defer reasons from other
/// openings: neither candidate may introduce more open edges than the uncut
/// host, and on a single-shell host (`host_folded == 0`) neither may introduce
/// any folded/back-to-back coplanar edges. On a multi-body host whose layers
/// already share touching interface faces (`host_folded > 0`), cutting across
/// a shared edge splits one edge into two collinear segments on the unmodified
/// base pass too, so a closed-enough base pass sets the folded-edge upper
/// bound. Only between eligible candidates are `(residuals, open, folded)`
/// compared, preferring `Base` on an exact tie. If neither candidate is
/// eligible, the host is handed to the exact kernel (`ExactFallback`).
#[inline(never)]
pub(super) fn choose_prism_pass(
    host_open: usize,
    host_folded: usize,
    ext: Option<PassMetrics>,
    base: Option<PassMetrics>,
) -> PassChoice {
    let folded_cap = if host_folded == 0 {
        0
    } else {
        let base_folded = base.filter(|b| b.open <= host_open).map_or(0, |b| b.folded);
        host_folded.max(base_folded)
    };
    let eligible = |m: PassMetrics| m.open <= host_open && m.folded <= folded_cap;
    match (ext.filter(|&m| eligible(m)), base.filter(|&m| eligible(m))) {
        (Some(e), Some(b)) => {
            if (e.residuals, e.open, e.folded) < (b.residuals, b.open, b.folded) {
                PassChoice::Extended
            } else {
                PassChoice::Base
            }
        }
        (Some(_), None) => PassChoice::Extended,
        (None, Some(_)) => PassChoice::Base,
        (None, None) => PassChoice::ExactFallback,
    }
}

/// Whether the unmodified base route's post-residual mesh beats an extended
/// cut whose residuals regressed or gave up. A complete cut beats an
/// incomplete one; never adopts an empty base.
#[inline(never)]
#[allow(clippy::too_many_arguments)]
pub(in crate::router::voids) fn prefer_base_after_residual(
    host_folded: usize,
    ext_open: usize,
    ext_folded: usize,
    ext_gave_up: bool,
    base_open: usize,
    base_folded: usize,
    base_gave_up: bool,
    base_nonempty: bool,
) -> bool {
    if !base_nonempty || (base_gave_up && !ext_gave_up) {
        return false;
    }
    if ext_gave_up && !base_gave_up {
        return true;
    }
    if base_open != ext_open {
        return base_open < ext_open;
    }
    host_folded == 0 && base_folded < ext_folded
}

#[cfg(test)]
mod tests {
    use super::{
        choose_prism_pass, folded_edge_count, prefer_base_after_residual, PassChoice, PassMetrics,
    };
    use crate::mesh::Mesh;

    #[test]
    fn choose_prism_pass_decision_table() {
        let cases = [
            // Closed host: (0 residuals, 3 open) must NOT beat (1 residual, 0 open).
            (
                "open_extended_loses_to_closed_base_with_residual",
                (0, 0),
                Some(PassMetrics { open: 3, folded: 0, residuals: 0 }),
                Some(PassMetrics { open: 0, folded: 0, residuals: 1 }),
                PassChoice::Base,
            ),
            // Closed host, extended failed: base with newly folded/doubled face
            // edges is ineligible regardless of any unrelated defer -> exact.
            (
                "folded_base_falls_back_to_exact_when_extended_failed",
                (0, 0),
                None,
                Some(PassMetrics { open: 0, folded: 2, residuals: 0 }),
                PassChoice::ExactFallback,
            ),
            // Both eligible: fewer residuals wins.
            (
                "both_eligible_prefers_fewer_residuals",
                (0, 0),
                Some(PassMetrics { open: 0, folded: 0, residuals: 0 }),
                Some(PassMetrics { open: 0, folded: 0, residuals: 1 }),
                PassChoice::Extended,
            ),
            // Closed host, only extended succeeds with open edges: hand off to exact.
            (
                "open_extended_without_base_falls_back_to_exact",
                (0, 0),
                Some(PassMetrics { open: 61, folded: 2, residuals: 0 }),
                None,
                PassChoice::ExactFallback,
            ),
            // Open host: improvement within host bounds stays eligible.
            (
                "improved_extended_within_host_bounds_wins",
                (10, 0),
                Some(PassMetrics { open: 6, folded: 0, residuals: 0 }),
                Some(PassMetrics { open: 10, folded: 0, residuals: 0 }),
                PassChoice::Extended,
            ),
            // Multi-body host: splitting a shared interface edge keeps Base.
            (
                "multi_body_split_shared_edge_keeps_base",
                (0, 4),
                Some(PassMetrics { open: 0, folded: 5, residuals: 0 }),
                Some(PassMetrics { open: 0, folded: 5, residuals: 0 }),
                PassChoice::Base,
            ),
            // Multi-body host: extended adding extra folded edges past base loses.
            (
                "multi_body_ext_extra_folded_loses_to_base",
                (0, 5),
                Some(PassMetrics { open: 0, folded: 6, residuals: 0 }),
                Some(PassMetrics { open: 0, folded: 5, residuals: 1 }),
                PassChoice::Base,
            ),
            // Multi-body host: an open base cannot inflate the folded cap.
            (
                "multi_body_open_base_cannot_inflate_folded_cap",
                (0, 4),
                Some(PassMetrics { open: 0, folded: 15, residuals: 0 }),
                Some(PassMetrics { open: 12, folded: 20, residuals: 0 }),
                PassChoice::ExactFallback,
            ),
        ];
        for (name, (ho, hf), ext, base, expected) in cases {
            assert_eq!(choose_prism_pass(ho, hf, ext, base), expected, "{name}");
        }
    }

    #[test]
    fn folded_edge_count_distinguishes_pinch_edge_from_doubled_face() {
        let mk = |positions: Vec<f32>, indices: Vec<u32>| {
            let mut m = Mesh::new();
            m.positions = positions;
            m.indices = indices;
            m
        };
        // Four orthogonal faces meeting along edge (0,0,0)-(0,1,0): pinch edge,
        // NOT a folded/doubled face.
        let pinch = mk(
            vec![
                0.0, 0.0, 0.0, // 0
                0.0, 1.0, 0.0, // 1
                1.0, 0.0, 0.0, // 2 (+X)
                0.0, 0.0, 1.0, // 3 (+Z)
                -1.0, 0.0, 0.0, // 4 (-X)
                0.0, 0.0, -1.0, // 5 (-Z)
            ],
            vec![0, 1, 2, 1, 0, 3, 0, 1, 4, 1, 0, 5],
        );
        assert_eq!(folded_edge_count(&pinch), 0);

        // Two opposite-winding triangles covering the same quad (different diagonals).
        let doubled = mk(
            vec![
                0.0, 0.0, 0.0, // 0
                1.0, 0.0, 0.0, // 1
                1.0, 1.0, 0.0, // 2
                0.0, 1.0, 0.0, // 3
            ],
            vec![0, 1, 2, 0, 2, 3, 0, 3, 1, 1, 3, 2],
        );
        assert_eq!(folded_edge_count(&doubled), 4);
    }

    #[test]
    fn prefer_base_after_residual_decision_table() {
        assert!(prefer_base_after_residual(0, 40, 0, false, 9, 0, false, true));
        assert!(!prefer_base_after_residual(0, 40, 0, false, 0, 0, true, true));
        assert!(prefer_base_after_residual(0, 0, 0, true, 0, 0, false, true));
        assert!(prefer_base_after_residual(0, 0, 0, true, 6, 0, false, true));
        assert!(!prefer_base_after_residual(0, 40, 0, false, 0, 0, false, false));
        assert!(prefer_base_after_residual(0, 40, 0, true, 9, 0, true, true));
        assert!(prefer_base_after_residual(0, 0, 2, false, 0, 0, false, true));
        assert!(!prefer_base_after_residual(4, 0, 6, false, 0, 4, false, true));
        assert!(!prefer_base_after_residual(0, 6, 0, false, 9, 0, false, true));
    }
}
