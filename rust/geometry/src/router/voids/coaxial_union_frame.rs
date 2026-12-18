// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Box overlap and penetration frame for the coaxial opening union.

use nalgebra::Vector3;

/// AABB overlap on all three axes (the batching's disjoint test negated).
#[inline]
pub(super) fn aabb_overlap(alo: &[f64; 3], ahi: &[f64; 3], blo: &[f64; 3], bhi: &[f64; 3]) -> bool {
    !(ahi[0] < blo[0]
        || alo[0] > bhi[0]
        || ahi[1] < blo[1]
        || alo[1] > bhi[1]
        || ahi[2] < blo[2]
        || alo[2] > bhi[2])
}

/// Orthonormal frame `(u, v, d)` with `d` the unit penetration axis. The helper
/// world axis is the one LEAST aligned with `d` (deterministic via `total_cmp`),
/// so `u = normalize(helper × d)` is well-conditioned. `None` for a
/// non-normalisable axis.
pub(super) fn ortho_frame(axis: &Vector3<f64>) -> Option<(Vector3<f64>, Vector3<f64>, Vector3<f64>)> {
    let d = axis.try_normalize(1e-12)?;
    let ax = [d.x.abs(), d.y.abs(), d.z.abs()];
    // Least-aligned world axis: smallest |component|.
    let mut min_i = 0usize;
    for i in 1..3 {
        if ax[i].total_cmp(&ax[min_i]) == std::cmp::Ordering::Less {
            min_i = i;
        }
    }
    let helper = match min_i {
        0 => Vector3::new(1.0, 0.0, 0.0),
        1 => Vector3::new(0.0, 1.0, 0.0),
        _ => Vector3::new(0.0, 0.0, 1.0),
    };
    let u = helper.cross(&d).try_normalize(1e-12)?;
    let v = d.cross(&u);
    if !u.iter().chain(v.iter()).chain(d.iter()).all(|c| c.is_finite()) {
        return None;
    }
    Some((u, v, d))
}
