// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Deterministic clustering and projection stages for [`super::weld_near_coplanar_facets`].
//!
//! Keeps every stage in FMA-free `f64` over `BTreeMap` / `total_cmp` sorted keys
//! so native and wasm32 outputs remain bit-identical.

use crate::mesh::Mesh;
use std::collections::BTreeMap;

use super::components;
use super::eligibility;
use super::fit::{self, Facet};
use super::{
    dedup_cell, qnorm, snap_grid, tri_normal, MAX_OFFSET_JITTER, MAX_VERTEX_MOVE,
};

/// Coordinates threshold above which the weld engages a local-frame bbox-min
/// anchor to suppress `δn · |v|` offset amplification (#2611).
const ANCHOR_ENGAGE_METERS: f64 = 100.0;

/// Step 1: dedup vertices by snapped position so shared corners become one
/// canonical vertex (watertight weld moves every incident facet together).
/// Each cell keeps its FIRST raw position; the post-cut canonicalization
/// shares this map.
pub(super) fn dedup_canonical_vertices(
    mesh: &Mesh,
    vertex_count: usize,
) -> (Vec<usize>, Vec<[f64; 3]>) {
    let mut canon_of: Vec<usize> = vec![0; vertex_count];
    let mut canon_pos: Vec<[f64; 3]> = Vec::new();
    // FxHashMap: canonical ids are insertion-ordered via `canon_pos.len()` and
    // the map is only queried by key, so output equals the BTreeMap's.
    let mut seen: rustc_hash::FxHashMap<(i64, i64, i64), usize> = rustc_hash::FxHashMap::default();
    for (i, slot) in canon_of.iter_mut().enumerate() {
        let p = [
            mesh.positions[i * 3] as f64,
            mesh.positions[i * 3 + 1] as f64,
            mesh.positions[i * 3 + 2] as f64,
        ];
        let mut fresh = || {
            canon_pos.push(p);
            canon_pos.len() - 1
        };
        *slot = match dedup_cell(p) {
            Some(key) => *seen.entry(key).or_insert_with(fresh),
            None => fresh(),
        };
    }
    (canon_of, canon_pos)
}

/// Step 1.5: order-independent local-frame anchor for large site coordinates.
///
/// Below [`ANCHOR_ENGAGE_METERS`], returns `[0.0; 3]` so ordinary building-scale
/// meshes stay bit-identical to the un-anchored `n·v` formulation (#2611).
///
/// Only finite corners of in-range triangles count, the vertices a facet can
/// be built from: one unreferenced `-inf` vertex dragged the anchor to `-inf`,
/// every anchored facet went non-finite, and nothing welded (#14048).
pub(super) fn compute_local_anchor(mesh: &Mesh, canon_of: &[usize], canon_pos: &[[f64; 3]]) -> [f64; 3] {
    let mut used = vec![false; canon_pos.len()];
    for c in mesh.indices.chunks_exact(3) {
        let at = |k: usize| canon_of.get(c[k] as usize).copied();
        if let (Some(a), Some(b), Some(d)) = (at(0), at(1), at(2)) {
            (used[a], used[b], used[d]) = (true, true, true);
        }
    }
    let corners = || {
        canon_pos.iter().zip(&used).filter(|&(p, &u)| u && p.iter().all(|c| c.is_finite())).map(|(p, _)| p)
    };
    let max_raw = corners().fold(0.0f64, |m, p| {
        m.max(p[0].abs()).max(p[1].abs()).max(p[2].abs())
    });
    if max_raw >= ANCHOR_ENGAGE_METERS {
        corners().fold([f64::INFINITY; 3], |acc, p| {
            [acc[0].min(p[0]), acc[1].min(p[1]), acc[2].min(p[2])]
        })
    } else {
        [0.0, 0.0, 0.0]
    }
}

/// Step 2: per-facet canonical triangle, unit normal, area, and anchored offset.
pub(super) fn collect_anchored_facets(
    mesh: &Mesh,
    vertex_count: usize,
    canon_of: &[usize],
    canon_pos: &[[f64; 3]],
    anchor: [f64; 3],
) -> Vec<Facet> {
    let anchored = |p: [f64; 3]| -> [f64; 3] {
        [p[0] - anchor[0], p[1] - anchor[1], p[2] - anchor[2]]
    };
    let mut facets: Vec<Facet> = Vec::with_capacity(mesh.indices.len() / 3);
    for c in mesh.indices.chunks_exact(3) {
        let (i0, i1, i2) = (c[0] as usize, c[1] as usize, c[2] as usize);
        if i0 >= vertex_count || i1 >= vertex_count || i2 >= vertex_count {
            continue;
        }
        let (a, b, d) = (canon_of[i0], canon_of[i1], canon_of[i2]);
        if a == b || b == d || a == d {
            continue;
        }
        let (la, lb, ld) = (
            anchored(canon_pos[a]),
            anchored(canon_pos[b]),
            anchored(canon_pos[d]),
        );
        if let Some((normal, area2)) = tri_normal(la, lb, ld) {
            let offset = normal[0] * la[0] + normal[1] * la[1] + normal[2] * la[2];
            facets.push(Facet {
                tri: [a, b, d],
                normal,
                offset,
                area2,
            });
        }
    }
    facets
}

/// Step 3: bucket facets by sign-canonicalised quantised normal direction.
pub(super) fn bucket_by_quantized_normal(facets: &[Facet]) -> BTreeMap<(i64, i64, i64), Vec<usize>> {
    let mut normal_buckets: BTreeMap<(i64, i64, i64), Vec<usize>> = BTreeMap::new();
    for (fi, f) in facets.iter().enumerate() {
        let n = f.normal;
        let qx = qnorm(n[0]);
        let qy = qnorm(n[1]);
        let qz = qnorm(n[2]);
        let sgn = if qx != 0 {
            qx.signum()
        } else if qy != 0 {
            qy.signum()
        } else if qz != 0 {
            qz.signum()
        } else {
            1
        };
        let key = (qx * sgn, qy * sgn, qz * sgn);
        normal_buckets.entry(key).or_default().push(fi);
    }
    normal_buckets
}

/// Step 4: single-linkage offset clustering per normal bucket and per-patch
/// fitted-plane projection (#7633).
pub(super) fn project_normal_buckets(
    mesh: &Mesh,
    facets: &[Facet],
    normal_buckets: &BTreeMap<(i64, i64, i64), Vec<usize>>,
    canon_of: &[usize],
    canon_pos: &[[f64; 3]],
    anchor: [f64; 3],
) -> Vec<Vec<[f64; 3]>> {
    let mut vertex_moves: Vec<Vec<[f64; 3]>> = vec![Vec::new(); canon_pos.len()];
    let mut partition_eligible = None;

    for fis in normal_buckets.values() {
        if fis.len() < 2 {
            continue;
        }
        let ref_n = facets[fis[0]].normal;
        let mut keyed: Vec<(f64, usize)> = fis
            .iter()
            .map(|&fi| {
                let n = facets[fi].normal;
                let dotv = n[0] * ref_n[0] + n[1] * ref_n[1] + n[2] * ref_n[2];
                let off = if dotv < 0.0 {
                    -facets[fi].offset
                } else {
                    facets[fi].offset
                };
                (off, fi)
            })
            .collect();
        debug_assert!(
            keyed.iter().all(|k| k.0.is_finite()),
            "facet offsets must be finite before the deterministic offset sort"
        );
        keyed.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)));

        let mut cluster_start = 0usize;
        let mut process_cluster = |slice: &[(f64, usize)]| {
            if slice.len() < 2 {
                return;
            }
            let mut members: Vec<usize> = slice.iter().map(|&(_, fi)| fi).collect();
            members.sort_unstable();
            components::for_each(
                &members,
                |fi| facets[fi].tri,
                |groups| {
                    *partition_eligible.get_or_insert_with(|| {
                        eligibility::source_is_conforming(mesh, canon_of, canon_pos)
                    }) && !eligibility::patch_is_planar(facets, &members, canon_pos, anchor)
                        && groups
                            .iter()
                            .all(|group| eligibility::patch_is_planar(facets, group, canon_pos, anchor))
                },
                |component| {
                    fit::project_component(facets, component, ref_n, canon_pos, anchor, &mut vertex_moves);
                },
            );
        };

        for i in 1..keyed.len() {
            // `!(gap <= ..)`: a NaN gap splits the cluster instead of joining it.
            if !(keyed[i].0 - keyed[i - 1].0 <= MAX_OFFSET_JITTER) {
                process_cluster(&keyed[cluster_start..i]);
                cluster_start = i;
            }
        }
        process_cluster(&keyed[cluster_start..]);
    }
    vertex_moves
}

/// Step 5: average candidate projections per canonical vertex, enforce
/// [`MAX_VERTEX_MOVE`], and snap welded positions onto [`super::SNAP_GRID`].
pub(super) fn average_and_snap_welds(
    canon_pos: &[[f64; 3]],
    vertex_moves: &[Vec<[f64; 3]>],
) -> Vec<Option<[f32; 3]>> {
    let n_canon = canon_pos.len();
    let mut welded: Vec<Option<[f32; 3]>> = vec![None; n_canon];
    for cv in 0..n_canon {
        let cands = &vertex_moves[cv];
        if cands.is_empty() {
            continue;
        }
        let mut s = [0.0f64, 0.0, 0.0];
        for c in cands {
            s[0] += c[0];
            s[1] += c[1];
            s[2] += c[2];
        }
        let inv = 1.0 / cands.len() as f64;
        let avg = [s[0] * inv, s[1] * inv, s[2] * inv];
        let p = canon_pos[cv];
        let d2 = (avg[0] - p[0]).powi(2) + (avg[1] - p[1]).powi(2) + (avg[2] - p[2]).powi(2);
        // `!(d2 <= ..)`: a NaN average never replaces a vertex.
        if !(d2 <= MAX_VERTEX_MOVE * MAX_VERTEX_MOVE) {
            continue;
        }
        welded[cv] = Some([
            snap_grid(avg[0]) as f32,
            snap_grid(avg[1]) as f32,
            snap_grid(avg[2]) as f32,
        ]);
    }
    welded
}
