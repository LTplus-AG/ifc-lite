// SPDX-License-Identifier: MPL-2.0
//! Diagnostic only. Compare one original host part to its accepted cut,
//! never to an intermediate partition, trial or unplaced residual (#14997).

use super::flush::flush_band_at;
use super::geom::project_aabb_in_frame;
use super::strategy::{openings_in_frame, HostPose};
use super::{CutterKind, VoidContext};
use crate::csg::plane_eps::PlaneEps;
use crate::math::aabb::Aabb3;
use crate::mesh_check::{cut_measures, directed_closed, has_conflicting_shell_winding, referenced_bounds, CutMeasures};
use crate::program::openings::execute::Execution;
use crate::{Mesh, Point3, Vector3};

pub(crate) enum Verdict {
    Plausible,
    Impossible,
    Unchecked,
}

pub(crate) struct Before {
    area: f64,
    volume: f64,
    reference: [f64; 3],
    origin: [f64; 3],
    magnitude: f64,
    allowance: Option<Allowance>,
    wall: Option<Wall>,
}

#[derive(Clone, Copy)]
struct Allowance {
    boxes: f64,
    solids: f64,
}

enum FramePolicy<'a, 'h> {
    Host { pose: &'a HostPose<'h>, frame: Option<(PlaneEps, &'a Axes)> },
    Wall { eps: &'a PlaneEps, axes: &'a Axes, flat: bool },
}

impl FramePolicy<'_, '_> {
    fn rounding(&self, dir: &Vector3<f64>) -> f64 {
        match self {
            Self::Host { frame: Some((eps, axes)), .. } => HostPose::rounding_in_frame(eps, axes, dir),
            Self::Host { pose, frame: None } => pose.world_rounding_along(dir),
            Self::Wall { eps, axes, .. } => HostPose::rounding_in_frame(eps, axes, dir),
        }
    }

    fn lies_flat(&self) -> bool {
        match self {
            Self::Host { pose, .. } => pose.lies_flat(),
            Self::Wall { flat, .. } => *flat,
        }
    }
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn before(execution: &Execution, host: &Mesh, ctx: &VoidContext) -> Option<Before> {
    let (lo, hi) = referenced_bounds(host)?;
    let bounds = Aabb3 { min: lo.map(f64::from), max: hi.map(f64::from) };
    let reference = std::array::from_fn(|k| (bounds.min[k] + bounds.max[k]) * 0.5);
    let CutMeasures { area, volume, unbalanced, mixed_signs } = cut_measures(host, &reference)?;
    if area == 0.0 {
        return None;
    }
    // f32 positions are local. A large f64 origin by itself loses no f32
    // precision and must not hide an impossible cut in a small local mesh.
    let magnitude = bounds.to_array6().into_iter().map(f64::abs).fold(0.0, f64::max);
    // Only the cutter extension needs world rounding. Keep the volume
    // comparison itself in the original stored frame.
    let pose = HostPose::with_world_bounds(host, false, None, super::world_host_bounds(host));
    let before_tol = area * flush_band_at(magnitude);
    let allowance = if volume > before_tol
        && (!unbalanced || directed_closed(host))
        && (!mixed_signs || !has_conflicting_shell_winding(host, &reference))
    {
        let axes = common_axes(ctx);
        let wall = match &axes {
            Some(axes) => project_aabb_in_frame(host, axes, Vector3::zeros())?,
            None => (Point3::from(bounds.min), Point3::from(bounds.max)),
        };
        let policy = FramePolicy::Host {
            pose: &pose,
            frame: axes.as_ref().map(|basis| (pose.frame_eps(), basis)),
        };
        upper_bound(execution, &ctx.merged_openings, None, wall, host.origin, axes.as_ref(), &policy)
    } else {
        None
    };
    let wall = allowance.as_ref().and_then(|_| Wall::capture(execution, host, ctx, &pose));
    Some(Before { area, volume, reference, origin: host.origin, magnitude, allowance, wall })
}

/// Return the independent rectangular no-op measurement even for surfaces
/// whose volume we cannot use. Its comparison has always used a common
/// reference so an untouched open face contributes the same on both sides.
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(crate) fn after(
    execution: &Execution,
    before: Option<Before>,
    cut: &Mesh,
    ctx: &VoidContext,
) -> (bool, Verdict) {
    let Some(before) = before else {
        return (false, Verdict::Unchecked);
    };
    let reference = std::array::from_fn(|k| before.reference[k] + (before.origin[k] - cut.origin[k]));
    let Some(CutMeasures { area, volume, unbalanced, mixed_signs }) = cut_measures(cut, &reference) else {
        return (false, Verdict::Unchecked);
    };
    const RELATIVE_TOLERANCE: f64 = 1.0e-3;
    let unchanged = |a: f64, b: f64| (a - b).abs() <= a * RELATIVE_TOLERANCE;
    let same = unchanged(before.area, area) && unchanged(before.volume, volume);
    let Some(allowance) = before.allowance else {
        return (same, Verdict::Unchecked);
    };
    let cap = execution.exact_volume_cap(ctx.openings.len());
    let limit = allowance.capped(cap).limit(execution);
    let magnitude = reference.into_iter().map(f64::abs).fold(before.magnitude, f64::max);
    let tolerance = (before.area + area) * flush_band_at(magnitude);
    let removed = before.volume - volume;
    let excessive = removed > limit + tolerance
        && before.wall.is_none_or(|wall| {
            wall.allowance(execution, ctx, before.origin)
                .is_none_or(|local| removed > local.capped(cap).limit(execution) + tolerance)
        });
    let suspect = removed < -tolerance || excessive;
    // An empty result is the deliberate consumption of an entire host.
    // Its volume is known, unlike a nonempty surface with a missing face.
    // Confirm every proposed failure with the directed ledger. An
    // exact-bit seam can also be closed on the standard 0.1 mm grid.
    let verdict = if !cut.indices.is_empty()
        && (area == 0.0
            || ((suspect || unbalanced) && !directed_closed(cut))
            || (suspect && mixed_signs && has_conflicting_shell_winding(cut, &reference)))
    {
        Verdict::Unchecked
    } else if suspect {
        Verdict::Impossible
    } else {
        Verdict::Plausible
    };
    (same, verdict)
}

type Axes = [Vector3<f64>; 3];

type Bounds = (Point3<f64>, Point3<f64>);

impl Allowance {
    fn capped(mut self, cap: Option<(f64, f64)>) -> Self {
        if let Some((boxes, solids)) = cap {
            self.boxes = self.boxes.min(boxes);
            self.solids = self.solids.min(solids);
        }
        self
    }

    fn limit(self, execution: &Execution) -> f64 {
        // A sequential fallback (#635) can substitute a box for a mesh.
        if self.solids < self.boxes && !execution.gave_up_since(0) {
            self.solids
        } else {
            self.boxes
        }
    }
}

/// Keep only the original wall frame. The second allowance is needed
/// only if the ordinary estimate would report excessive removal. Never
/// let the output itself decide the wall thickness or penetration axis.
struct Wall {
    axes: Axes,
    center: Vector3<f64>,
    bounds: Bounds,
    world_eps: PlaneEps,
    flat: bool,
}

impl Wall {
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn capture(
        execution: &Execution,
        host: &Mesh,
        ctx: &VoidContext,
        pose: &HostPose<'_>,
    ) -> Option<Self> {
        // Only a diagonal box can become a new rectangular window in
        // the wall frame. A vertical authored sweep keeps its own axis.
        if !ctx.merged_openings.iter().any(|op| {
            op.cutter().frame().is_some_and(|f| {
                !f.depth_is_authored || f.depth.z.abs() < super::WALL_NORMAL_DEPTH_COS
            })
        }) {
            return None;
        }
        let (axes, center, _) = execution.wall_frame(host, ctx)?;
        let bounds = project_aabb_in_frame(host, &axes, center)?;
        Some(Self {
            axes,
            center,
            bounds,
            // The original mesh is consumed before the deferred allowance.
            world_eps: pose.frame_eps(),
            flat: pose.lies_flat(),
        })
    }

    #[cold]
    #[cfg_attr(target_arch = "wasm32", inline(never))]
    fn allowance(self, execution: &Execution, ctx: &VoidContext, origin: [f64; 3]) -> Option<Allowance> {
        // Use the cut's reclassification, including the wall normal for
        // an inferred depth, exact meshes for arched lights, near-axis
        // boxes and the second rectangular merge in the wall frame.
        let local;
        let ctx = if origin == [0.0; 3] && ctx.all_cutters_world_framed() {
            ctx
        } else {
            local = ctx.relativized_by(origin);
            &local
        };
        let turned = openings_in_frame(ctx, &self.axes, self.center)?;
        // The cutters are already in the wall frame. Transform only the
        // penetration direction back to world space for the rounding term.
        let policy = FramePolicy::Wall { eps: &self.world_eps, axes: &self.axes, flat: self.flat };
        upper_bound(execution, &turned.merged_openings, None, self.bounds, [0.0; 3], None, &policy)
    }
}

/// A common orthonormal frame keeps the estimate tight when the slab and
/// cavities turn together. Projecting each box into world axes independently
/// can almost double its footprint. The bounds retry of a near-axis box
/// really can cut its world bounds, so keep those in the estimate.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn common_axes(ctx: &VoidContext) -> Option<Axes> {
    let frame = ctx.merged_openings.first()?.cutter().frame()?;
    ctx.merged_openings
        .iter()
        .all(|op| op.cutter().frame().is_some_and(|f| f.near_axis_bounds.is_none()))
        .then_some([frame.cross_a, frame.cross_b, frame.depth])
}

/// Recompute from surviving merged inputs, never by subtracting a miss's
/// entire box from a union. That could also erase a later cutter's overlap.
#[cold]
#[cfg_attr(target_arch = "wasm32", inline(never))]
pub(super) fn record_retained_misses(
    execution: &Execution,
    ctx: &VoidContext,
    missed: &[bool],
    wall: Bounds,
    pose: &HostPose<'_>,
) {
    // Preparation stably partitions rectangles before mesh cutters. If it
    // omitted a malformed or rejected operand, keep the conservative bound.
    if missed.len() != ctx.merged_openings.len() {
        return;
    }
    let policy = FramePolicy::Host { pose, frame: None };
    let skip = Some((missed, ctx.rect_opening_count()));
    if let Some(cap) = upper_bound(execution, &ctx.merged_openings, skip, wall, [0.0; 3], None, &policy) {
        execution.record_exact_volume_cap(ctx.openings.len(), cap.boxes, cap.solids);
    }
}

/// Sum clipped enclosing boxes, discounting only proven overlap. For every
/// added box its overlap with the preceding union is AT LEAST the largest
/// single intersection with a previous box. Subtract only that much, never
/// all pair intersections (which would undercount triple overlaps). The
/// bounded window uses constant space and linear overlap work.
/// This is exact for a sequence of separated pairs, including #14976.
#[cfg_attr(target_arch = "wasm32", inline(never))]
fn upper_bound(
    execution: &Execution,
    openings: &[CutterKind],
    skip: Option<(&[bool], usize)>,
    wall: Bounds,
    origin: [f64; 3],
    axes: Option<&Axes>,
    policy: &FramePolicy<'_, '_>,
) -> Option<Allowance> {
    let mut boxes = 0.0;
    let mut solids = 0.0;
    let mut recent = [Aabb3::EMPTY; 8];
    let origin = Vector3::from(origin);
    let mut rect = 0;
    let mut mesh_slot = skip.map_or(0, |(_, count)| count);
    let mut kept = 0_usize;
    // Two adjacent embedded boxes may together span enough of the
    // host to be extended. Use the same merged list as RectFast and exact.
    for opening in openings {
        if let Some((missed, _)) = skip {
            let next = match opening {
                CutterKind::Rectangular(..) | CutterKind::Cavity(..) => &mut rect,
                _ => &mut mesh_slot,
            };
            let drop = missed[*next];
            *next += 1;
            if drop {
                continue;
            }
        }
        let cutter = opening.cutter();
        let (mut lo, mut hi, direction) = if let Some(axes) = axes {
            let mesh = cutter.mesh()?;
            let offset = origin - Vector3::from(mesh.origin);
            let (lo, hi) = project_aabb_in_frame(mesh, axes, offset)?;
            let direction = cutter
                .authored_depth()
                .map(|d| Vector3::new(d.dot(&axes[0]), d.dot(&axes[1]), d.dot(&axes[2])));
            (lo, hi, direction)
        } else {
            let (lo, hi) = cutter.world_bounds();
            (lo - origin, hi - origin, cutter.authored_depth())
        };
        if !finite3([lo.x, lo.y, lo.z]) || !finite3([hi.x, hi.y, hi.z]) {
            return None;
        }
        // Use the production short-window policy, including its recess and
        // covered-slab exceptions. Never grant every opening full depth.
        let authored = (lo, hi);
        if let Some(dir) = direction {
            if !finite3([dir.x, dir.y, dir.z]) {
                return None;
            }
            let axis = dir.iamax();
            if lo[axis] > wall.0[axis] || hi[axis] < wall.1[axis] {
                (lo, hi) = execution.extend_opening_along_direction(
                    (lo, hi), wall, dir, policy.rounding(&dir), &|| policy.lies_flat(),
                );
            }
        }
        let clipped = Aabb3 {
            min: std::array::from_fn(|k| lo[k].max(wall.0[k])),
            max: std::array::from_fn(|k| hi[k].min(wall.1[k])),
        };
        let volume = overlap(clipped, clipped);
        let shared = recent[..kept.min(recent.len())]
            .iter()
            .map(|other| overlap(clipped, *other))
            .fold(0.0, f64::max);
        boxes += volume - shared;
        // This second bound is independent. Subtracting a box overlap
        // from a solid volume would charge empty corners as material.
        solids += match opening {
            CutterKind::NonRectangular(mesh, ..) if (lo, hi) == authored && volume > 0.0 => {
                solid_volume(mesh).map_or(volume, |solid| solid.min(volume))
            }
            _ => volume,
        };
        let slot = kept % recent.len();
        recent[slot] = clipped;
        kept += 1;
    }
    boxes.is_finite().then_some(Allowance { boxes, solids })
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn solid_volume(mesh: &Mesh) -> Option<f64> {
    let (lo, hi) = referenced_bounds(mesh)?;
    let bounds = Aabb3 { min: lo.map(f64::from), max: hi.map(f64::from) };
    let reference = std::array::from_fn(|k| (bounds.min[k] + bounds.max[k]) * 0.5);
    let measures = cut_measures(mesh, &reference)?;
    let tol = measures.area
        * flush_band_at(bounds.to_array6().into_iter().map(f64::abs).fold(0.0, f64::max));
    (measures.volume > tol
        && (!measures.unbalanced || directed_closed(mesh))
        && (!measures.mixed_signs || !has_conflicting_shell_winding(mesh, &reference)))
    .then_some(measures.volume)
}

#[cfg_attr(target_arch = "wasm32", inline(never))]
fn overlap(a: Aabb3, b: Aabb3) -> f64 {
    let mut v = 1.0;
    for k in 0..3 {
        v *= (a.max[k].min(b.max[k]) - a.min[k].max(b.min[k])).max(0.0);
    }
    v
}

#[inline]
fn finite3(v: [f64; 3]) -> bool {
    v[0].is_finite() && v[1].is_finite() && v[2].is_finite()
}

#[cfg(test)]
impl Before {
    /// Inspect the independently estimated credit before the host volume
    /// limits how much loss a final-result comparison can expose (#14997).
    pub(crate) fn credit_for_test(&self, execution: &Execution, ctx: &VoidContext) -> (f64, f64) {
        let cap = execution.exact_volume_cap(ctx.openings.len());
        let credit = self.allowance.expect("measurable closed host").capped(cap);
        (credit.boxes, credit.solids)
    }
}
