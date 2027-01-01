// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Ulp-scale unification of the analytic cut's new vertices.
//!
//! Split out of `prism_cut.rs` to keep it under the module-size ratchet.

use crate::mesh::Mesh;
use rustc_hash::FxHashMap;

/// Make the analytic cut's NEW vertices unique at ulp scale.
///
/// The cut derives a crossing point once per (host face, cutter plane) pair. Two
/// host faces that share an edge therefore compute the SAME geometric point
/// through different arithmetic and can land a float ulp apart. The two halves of
/// the split face then fail to share their seam, which is an unmatched half-edge
/// pair and renders as a hairline crack.
///
/// `dental_clinic #217` is the minimal case. The host arriving here is clean: 12
/// triangles, a single `x = -20.29`. The cut emits the mid-height seam at both
/// `x = -20.289999008` and `x = -20.290000916` — exactly 2^-19 apart — giving 8
/// unmatched edges.
///
/// Deliberately narrow, because a general weld is what broke this before: merging
/// at 1e-4 m collapsed real geometry and took corpus defects from 76 to 90. Here
/// the tolerance is 4 f32 ulps of the coordinate magnitude ([`weld_tolerance`]),
/// which is below any real feature and above the reconstruction scatter. Vertices that coincide with
/// a HOST vertex are pinned to the host value exactly, so the cut cannot move a
/// vertex it did not create; the rest are merged only with each other.
pub(crate) fn dedup_cut_vertices(cut: &Mesh, host: &Mesh) -> Mesh {
    dedup_cut_vertices_within(cut, host, false, f64::INFINITY)
}

/// [`dedup_cut_vertices`], with the tolerance taken from the stored coordinate
/// magnitude (`world == false`, the established weld) or from the world one, and
/// no longer than `reach`.
pub(super) fn dedup_cut_vertices_within(cut: &Mesh, host: &Mesh, world: bool, reach: f64) -> Mesh {
    let cn = cut.positions.len() / 3;
    if cn == 0 {
        return cut.clone();
    }
    // Hygiene removes triangles from the index buffer but intentionally leaves
    // the vertex arrays sparse. An orphaned sliver vertex must not seed the
    // weld pool or inflate its magnitude-derived tolerance (#4754).
    let mut referenced = vec![false; cn];
    for &index in &cut.indices {
        if let Some(slot) = referenced.get_mut(index as usize) {
            *slot = true;
        }
    }
    let tol = weld_tolerance(cut, host, &referenced, world).min(reach);
    let tol2 = tol * tol;
    let cell = (tol * 4.0).max(f64::MIN_POSITIVE);
    let key = |p: [f64; 3]| {
        [
            (p[0] / cell).floor() as i64,
            (p[1] / cell).floor() as i64,
            (p[2] / cell).floor() as i64,
        ]
    };
    let d2 = |a: [f64; 3], b: [f64; 3]| {
        let d = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
        d[0] * d[0] + d[1] * d[1] + d[2] * d[2]
    };

    // Host vertices seed the pool, so any cut vertex within tolerance of one is
    // pinned to the host's exact value rather than becoming its own
    // representative.
    let mut pool: FxHashMap<[i64; 3], Vec<[f64; 3]>> = FxHashMap::default();
    for i in 0..host.positions.len() / 3 {
        let p = [
            host.positions[i * 3] as f64,
            host.positions[i * 3 + 1] as f64,
            host.positions[i * 3 + 2] as f64,
        ];
        pool.entry(key(p)).or_default().push(p);
    }

    let mut out = cut.clone();
    for i in 0..cn {
        if !referenced[i] {
            continue;
        }
        let p = [
            out.positions[i * 3] as f64,
            out.positions[i * 3 + 1] as f64,
            out.positions[i * 3 + 2] as f64,
        ];
        let base = key(p);
        // Most vertices repeat one that is in the pool already, and none can be
        // closer than that: only the others have to look around.
        if let Some(q) = pool.get(&base).and_then(|cell| cell.iter().find(|&&q| q == p)) {
            write_point(&mut out.positions, i, *q);
            continue;
        }
        let mut best: Option<(f64, [f64; 3])> = None;
        for dx in -1..=1 {
            for dy in -1..=1 {
                for dz in -1..=1 {
                    if let Some(b) = pool.get(&[base[0] + dx, base[1] + dy, base[2] + dz]) {
                        for q in b {
                            let dd = d2(p, *q);
                            if dd <= tol2 && best.map(|(x, _)| dd < x).unwrap_or(true) {
                                best = Some((dd, *q));
                            }
                        }
                    }
                }
            }
        }
        match best {
            Some((_, q)) => write_point(&mut out.positions, i, q),
            None => pool.entry(base).or_default().push(p),
        }
    }
    out
}

fn write_point(positions: &mut [f32], i: usize, p: [f64; 3]) {
    positions[i * 3..i * 3 + 3].copy_from_slice(&p.map(|c| c as f32));
}

/// 4 f32 ulps of the coordinate magnitude of `host` and the referenced vertices
/// of `cut`: the scatter the analytic cut's arithmetic leaves.
///
/// `world` folds `host.origin` in (#5739). A host stored relative to a
/// per-element origin has small stored coordinates, but its vertices came from
/// f32 world positions and carry the world quantum, which the stored magnitude
/// understates by up to ~5x. The established weld keeps the stored magnitude;
/// for a world-frame host (`origin` zero) the two are identical.
pub(super) fn weld_tolerance(cut: &Mesh, host: &Mesh, referenced: &[bool], world: bool) -> f64 {
    let origin = if world { host.origin } else { [0.0; 3] };
    let mut mag = 1.0f64;
    let mut fold = |point: &[f32]| {
        for k in 0..3 {
            mag = mag.max((point[k] as f64 + origin[k]).abs());
        }
    };
    for point in host.positions.chunks_exact(3) {
        fold(point);
    }
    for (i, point) in cut.positions.chunks_exact(3).enumerate() {
        if referenced.get(i).copied().unwrap_or(false) {
            fold(point);
        }
    }
    mag * (4.0 / 8_388_608.0)
}
