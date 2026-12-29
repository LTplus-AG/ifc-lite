// SPDX-License-Identifier: MPL-2.0

//! Slab boundaries of a stepped prism. Test each candidate depth direction
//! before slicing it, then reconcile shared coordinates across the sections.

use super::kit::{dot, V2, V3};
use super::profile::MAX_SLABS;

/// Reject this direction if a cap is tilted or a side drifts in depth.
/// Projected extrema always bound the candidate, even without cap facets.
pub(super) fn depth_planes(
    verts: &[V3],
    tris: &[[usize; 3]],
    normals: &[Option<V3>],
    d: V3,
    plane_tol: f64,
) -> Option<Vec<f64>> {
    let mut wlo = f64::INFINITY;
    let mut whi = f64::NEG_INFINITY;
    for v in verts {
        let w = dot(*v, d);
        wlo = wlo.min(w);
        whi = whi.max(w);
    }
    if whi - wlo < 1.0e-4 {
        return None;
    }
    // Collect the depth planes carried by parallel facets.
    let mut plane_ws: Vec<f64> = vec![wlo, whi];
    for (t, n) in tris.iter().zip(normals) {
        let Some(n) = n else { continue };
        let a = dot(*n, d).abs();
        if a > 0.9999 {
            let w = dot(verts[t[0]], d);
            // Require every vertex within tolerance so NaN depths also fail.
            if !t.iter().all(|&i| (dot(verts[i], d) - w).abs() <= plane_tol) {
                return None;
            }
            if !plane_ws.iter().any(|p| (p - w).abs() <= plane_tol) {
                plane_ws.push(w);
            }
        } else if a > 0.002 {
            // Neither exactly parallel nor exactly perpendicular ⇒ the
            // cross-section varies along the depth ⇒ not a stepped
            // extrusion about this axis. The tight band matters: a ~1°
            // slanted side would make the mid-slab section drift ~0.5 mm
            // across the slab, poisoning the analytic cut at the weld
            // grid.
            return None;
        }
    }
    plane_ws.sort_by(f64::total_cmp);
    if plane_ws.len() > MAX_SLABS + 1 {
        return None;
    }
    Some(plane_ws)
}

/// Independent f32 jitter can make a shared jamb appear to be two edges.
/// Map each coordinate to the nearest canonical value across all rings
/// before computing the exposed region. Keep the lower value on a tie.
pub(super) fn snap_profiles(raw_rings: &mut [Vec<V2>], mag: f64) {
    let snap_tol = 3.0e-5_f64.max(mag * 6.0e-7);
    for axis in 0..2 {
        let mut vals: Vec<f64> = raw_rings
            .iter()
            .flat_map(|r| r.iter().map(|p| p[axis]))
            .collect();
        vals.sort_by(f64::total_cmp);
        let mut canon: Vec<f64> = Vec::new();
        for x in vals {
            match canon.last() {
                Some(&last) if (x - last).abs() <= snap_tol => {}
                _ => canon.push(x),
            }
        }
        for ring in raw_rings.iter_mut() {
            for pnt in ring.iter_mut() {
                // Nearest canonical value (canon sorted; linear scan is
                // fine at these sizes, deterministic).
                let mut best = canon[0];
                for &cv in &canon {
                    if (pnt[axis] - cv).abs() < (pnt[axis] - best).abs() {
                        best = cv;
                    }
                }
                pnt[axis] = best;
            }
        }
    }
}
