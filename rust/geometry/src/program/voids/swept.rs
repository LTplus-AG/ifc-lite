// SPDX-License-Identifier: MPL-2.0
//! Opening reachability prisms for [`super::reach`] (#14427).
//!
//! Every opening is lengthened along its authored penetration depth through
//! the **whole host's** cut-frame bounds so a turned multi-skin cavity wall
//! whose skins sit outside an unextended cutter never skips cutting. Any
//! opening without a reliable finite authored depth returns `None`, which
//! treats every component as reached ("when in doubt: reached").

use nalgebra::Vector3;

use crate::router::voids::{ReachCutter, VoidContext};

/// An opening's oriented cross-section lengthened along its authored depth axis
/// through the whole host's cut-frame bounds.
pub(super) struct SweptBox {
    axes: [Vector3<f64>; 3],
    min: [f64; 3],
    max: [f64; 3],
}

impl SweptBox {
    fn from_cutter(rc: ReachCutter<'_>, host_min: [f64; 3], host_max: [f64; 3]) -> Option<Self> {
        let raw_depth = rc.authored_depth?;
        if !raw_depth.iter().all(|v| v.is_finite()) {
            return None;
        }
        let depth = raw_depth.try_normalize(1.0e-12)?;
        let axes = orthonormal_basis(depth, rc.cross)?;

        let mut min = [f64::INFINITY; 3];
        let mut max = [f64::NEG_INFINITY; 3];
        let mut any_point = false;

        if rc.use_aabb_corners {
            let lo = [rc.lo.x, rc.lo.y, rc.lo.z];
            let hi = [rc.hi.x, rc.hi.y, rc.hi.z];
            if !lo.iter().chain(&hi).all(|v| v.is_finite()) {
                return None;
            }
            for k in 0..3 {
                let (p_lo, p_hi) = project_aabb_axis(lo, hi, axes[k]);
                min[k] = min[k].min(p_lo);
                max[k] = max[k].max(p_hi);
            }
            any_point = true;
        }
        if let Some(mesh) = rc.mesh {
            if !mesh.origin.iter().all(|v| v.is_finite()) {
                return None;
            }
            let o = mesh.origin;
            for chunk in mesh.positions.chunks_exact(3) {
                let p = [chunk[0] as f64 + o[0], chunk[1] as f64 + o[1], chunk[2] as f64 + o[2]];
                if !p.iter().all(|v| v.is_finite()) {
                    return None;
                }
                for k in 0..3 {
                    let v = p[0] * axes[k].x + p[1] * axes[k].y + p[2] * axes[k].z;
                    min[k] = min[k].min(v);
                    max[k] = max[k].max(v);
                }
                any_point = true;
            }
        }
        if !any_point || !min.iter().chain(&max).all(|v| v.is_finite()) {
            return None;
        }
        let (hd_lo, hd_hi) = project_aabb_axis(host_min, host_max, axes[2]);
        min[2] = min[2].min(hd_lo);
        max[2] = max[2].max(hd_hi);
        Some(Self { axes, min, max })
    }

    pub(super) fn touches(&self, c_min: [f64; 3], c_max: [f64; 3]) -> bool {
        let mag = c_min
            .into_iter()
            .chain(c_max)
            .chain(self.min)
            .chain(self.max)
            .fold(0.0_f64, |m, v| m.max(v.abs()));
        let pad = 1.0e-4_f64.max(mag * 1.0e-5);
        (0..3).all(|k| {
            let (lo, hi) = project_aabb_axis(c_min, c_max, self.axes[k]);
            lo <= self.max[k] + pad && self.min[k] <= hi + pad
        })
    }
}

pub(super) fn swept_openings(
    ctx: &VoidContext,
    host_min: [f64; 3],
    host_max: [f64; 3],
) -> Option<Vec<SweptBox>> {
    let mut boxes = Vec::with_capacity(ctx.openings.len() + ctx.merged_openings.len());
    for opening in ctx.openings.iter().chain(&ctx.merged_openings) {
        boxes.push(SweptBox::from_cutter(opening.reach_cutter(), host_min, host_max)?);
    }
    if let Some(param) = &ctx.param {
        for op in &param.openings {
            if !op.center.coords.iter().chain(&op.half).chain(op.r.iter()).all(|v| v.is_finite()) {
                return None;
            }
            let d = op.r.column(2).into_owned().try_normalize(1.0e-12)?;
            let cross = (op.r.column(0).into_owned(), op.r.column(1).into_owned());
            let axes = orthonormal_basis(d, Some(cross))?;
            let c = op.center.coords;
            let mut min = [0.0_f64; 3];
            let mut max = [0.0_f64; 3];
            for k in 0..3 {
                let center_k = c.dot(&axes[k]);
                let ext_k = (0..3).map(|col| op.r.column(col).dot(&axes[k]).abs() * op.half[col]).sum::<f64>();
                min[k] = center_k - ext_k;
                max[k] = center_k + ext_k;
            }
            let (hd_lo, hd_hi) = project_aabb_axis(host_min, host_max, axes[2]);
            min[2] = min[2].min(hd_lo);
            max[2] = max[2].max(hd_hi);
            boxes.push(SweptBox { axes, min, max });
        }
    }
    Some(boxes)
}

fn orthonormal_basis(
    depth: Vector3<f64>,
    cross: Option<(Vector3<f64>, Vector3<f64>)>,
) -> Option<[Vector3<f64>; 3]> {
    let try_seed = |seed: Vector3<f64>| -> Option<Vector3<f64>> {
        if !seed.iter().all(|v| v.is_finite()) {
            return None;
        }
        (seed - depth * seed.dot(&depth)).try_normalize(1.0e-12)
    };
    let u = cross
        .and_then(|(a, b)| try_seed(a).or_else(|| try_seed(b)))
        .or_else(|| {
            let a = depth.abs();
            let seed = if a.x <= a.y && a.x <= a.z {
                Vector3::x()
            } else if a.y <= a.z {
                Vector3::y()
            } else {
                Vector3::z()
            };
            try_seed(seed)
        })?;
    let v = depth.cross(&u).try_normalize(1.0e-12)?;
    Some([u, v, depth])
}

#[inline]
fn project_aabb_axis(lo: [f64; 3], hi: [f64; 3], axis: Vector3<f64>) -> (f64, f64) {
    let mut mn = 0.0_f64;
    let mut mx = 0.0_f64;
    for k in 0..3 {
        let a = lo[k] * axis[k];
        let b = hi[k] * axis[k];
        mn += a.min(b);
        mx += a.max(b);
    }
    (mn, mx)
}
