// SPDX-License-Identifier: MPL-2.0
//! Opening reachability prisms in the actual cutting frame for [`super::reach`] (#14427).
//!
//! Each opening is projected into the exact cutting frame `wall_local_frame`
//! or the world cut route applies (not the authored rolled profile), then
//! lengthened along its authored depth through the **whole host's** cut-frame
//! bounds. Any opening whose cutting-frame bounds cannot be derived reliably
//! returns `None`, keeping the unsplit host on `main`'s path.

use nalgebra::Vector3;

use crate::router::voids::geom::is_axis_aligned_direction;
use crate::router::voids::{wall_frame_from_depth, CutterKind, ReachCutter, VoidContext};

/// An opening's cutting-frame cross-section lengthened along its authored depth
/// through the whole host's cut-frame bounds.
pub(super) struct SweptBox {
    axes: [Vector3<f64>; 3],
    min: [f64; 3],
    max: [f64; 3],
}

impl SweptBox {
    fn from_cutter(
        rc: ReachCutter<'_>,
        axes: [Vector3<f64>; 3],
        host_min: [f64; 3],
        host_max: [f64; 3],
    ) -> Option<Self> {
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

    /// True iff `reached` keeps the same depth extent and minimum cutting-frame
    /// extent as `whole`, so `extend_opening_along_direction` receives the same
    /// host thickness and depth span as on `main`.
    pub(super) fn preserves_extension_bounds(
        &self,
        whole: ([f64; 3], [f64; 3]),
        reached: ([f64; 3], [f64; 3]),
    ) -> bool {
        let (hd_lo, hd_hi) = project_aabb_axis(whole.0, whole.1, self.axes[2]);
        let (rd_lo, rd_hi) = project_aabb_axis(reached.0, reached.1, self.axes[2]);
        if (rd_lo - hd_lo).abs() > 1.0e-9 || (rd_hi - hd_hi).abs() > 1.0e-9 {
            return false;
        }
        let min_span = |b: ([f64; 3], [f64; 3])| {
            (0..3)
                .map(|k| {
                    let (lo, hi) = project_aabb_axis(b.0, b.1, self.axes[k]);
                    hi - lo
                })
                .fold(f64::INFINITY, f64::min)
        };
        (min_span(reached) - min_span(whole)).abs() <= 1.0e-9
    }
}

pub(super) fn swept_openings(
    ctx: &VoidContext,
    host_min: [f64; 3],
    host_max: [f64; 3],
) -> Option<Vec<SweptBox>> {
    let has_diagonal = ctx
        .merged_openings
        .iter()
        .any(|op| matches!(op, CutterKind::DiagonalRectangular(..)));
    let mut rotated_wall_normal: Option<Vector3<f64>> = None;
    let mut boxes = Vec::with_capacity(ctx.openings.len() + ctx.merged_openings.len());

    for opening in ctx.openings.iter().chain(&ctx.merged_openings) {
        let rc = opening.reach_cutter();
        let raw_depth = rc.authored_depth?;
        if !raw_depth.iter().all(|v| v.is_finite()) {
            return None;
        }
        let depth = raw_depth.try_normalize(1.0e-12)?;
        let axes = cutting_frame_axes(depth, has_diagonal, &mut rotated_wall_normal)?;
        boxes.push(SweptBox::from_cutter(rc, axes, host_min, host_max)?);
    }

    if let Some(param) = &ctx.param {
        for op in &param.openings {
            if !op.center.coords.iter().chain(&op.half).chain(op.r.iter()).all(|v| v.is_finite()) {
                return None;
            }
            let d = op.r.column(2).into_owned().try_normalize(1.0e-12)?;
            let axes = cutting_frame_axes(d, has_diagonal, &mut rotated_wall_normal)?;
            let c = op.center.coords;
            let mut min = [0.0_f64; 3];
            let mut max = [0.0_f64; 3];
            for k in 0..3 {
                let center_k = c.dot(&axes[k]);
                let ext_k = (0..3)
                    .map(|col| op.r.column(col).dot(&axes[k]).abs() * op.half[col])
                    .sum::<f64>();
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

/// Exact cutting-frame basis `[u, v, depth]` matching `wall_local_frame` and
/// the world rectangular cut route. Returns `None` when a frame cannot be
/// determined uniquely without running `wall_local_frame` (e.g. oblique roof
/// openings, mixed-angle plan openings, or vertical `DiagonalRectangular`
/// strips that trigger `vertical_depth_wall_frame`).
fn cutting_frame_axes(
    depth: Vector3<f64>,
    has_diagonal: bool,
    rotated_wall_normal: &mut Option<Vector3<f64>>,
) -> Option<[Vector3<f64>; 3]> {
    if depth.z.abs() <= 0.2 {
        if !is_axis_aligned_direction(&depth) {
            if let Some(prev) = *rotated_wall_normal {
                // `wall_local_frame` seeds one frame from the first rotated
                // horizontal opening; mixed-angle plan openings decline split.
                if prev.dot(&depth).abs() < 0.999_847_695 {
                    return None;
                }
            } else {
                *rotated_wall_normal = Some(depth);
            }
        }
        return wall_frame_from_depth(depth);
    }
    if is_axis_aligned_direction(&depth) && !has_diagonal {
        return Some([Vector3::x(), Vector3::y(), depth]);
    }
    None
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
