// SPDX-License-Identifier: MPL-2.0
//! A narrow return in a Boolean skin can meet its neighbour after a cut.
//! Zero boundary alone then accepts multiple pairs on the same stored edge.
//! Retry the same rectangle once at placement precision, never a second
//! subtraction from the damaged result. Keep the caller's local origin.

use super::{execute, ClippingProcessor, Mesh, NumericalOutcome, TessellationQuality, VoidContext};
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::v3;
use crate::mesh_check::{
    bits_zero_folded, is_watertight, signed_volume, strictly_paired_at, surface_area, Degenerate,
    EdgeLedger, VertexKey,
};
use crate::router::voids::{hygiene::clean_void_output, CutterKind};
use rustc_hash::FxHashMap;

#[inline(never)]
pub(crate) fn cut(
    host: Mesh,
    ctx: &VoidContext,
    id: u32,
    quality: TessellationQuality,
    styled: bool,
) -> NumericalOutcome {
    if styled
        || host.origin == [0.; 3]
        || !matches!(ctx.openings.as_slice(), [CutterKind::Rectangular(..)])
        || !ClippingProcessor::has_close_skins(&host)
    {
        return execute(host, ctx, id, quality);
    }
    cut_paired(host, ctx, id, quality)
}

#[cold]
#[inline(never)]
fn cut_paired(
    host: Mesh,
    ctx: &VoidContext,
    id: u32,
    quality: TessellationQuality,
) -> NumericalOutcome {
    let mut first = execute(host.clone(), ctx, id, quality);
    let Ok(mesh) = &first.result else {
        return first;
    };
    if first.effects.has_failures()
        || first.effects.incomplete_since(0)
        || crate::resource::check_current().is_err()
        || !ClippingProcessor::small_skin_mesh(mesh)
    {
        return first;
    }
    // Match the common final hygiene without changing what a rejection emits.
    let mut original = mesh.clone();
    clean_void_output(&mut original);
    if !balanced_overlap(&original) || !strict_closed_mesh(&host) {
        return first;
    }
    let origin = host.origin;
    let before = signed_volume(&host);
    let Some(placed) = reframe(host, [0.; 3]) else {
        return first;
    };
    // Rectangular bounds are already in the placement frame. Each attempt
    // owns its effects. Only the selected outcome publishes cut telemetry.
    let mut trial = execute(placed, ctx, id, quality);
    let Ok(candidate) = &mut trial.result else {
        return trial; // resume the unwind at the normal publication boundary
    };
    if trial.effects.has_failures() {
        first.effects.append_failures(trial.effects);
        return first;
    }
    if !trial.effects.incomplete_since(0) && ClippingProcessor::small_skin_mesh(candidate) {
        clean_void_output(candidate);
        if let Some(restored) = restore(candidate, origin, before, &original) {
            *candidate = restored;
            return trial;
        }
    }
    first
}

#[cold]
#[inline(never)]
fn balanced_overlap(mesh: &Mesh) -> bool {
    let edges = EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::Reject);
    edges.directed_closed() && !edges.strictly_paired()
}

// A georeferenced placement may not fit in f32. Reject any displacement
// beyond half a reconcile cell, merged corner or reversed face. Reframing
// does not change indices, crease normals, or the host's placement metadata.
#[cold]
#[inline(never)]
fn reframe(mut mesh: Mesh, origin: [f64; 3]) -> Option<Mesh> {
    let old = mesh.positions.clone();
    let mut prior = FxHashMap::default();
    for point in mesh.positions.as_chunks_mut::<3>().0 {
        let source = *point;
        for (k, coordinate) in point.iter_mut().enumerate() {
            let x = f64::from(source[k]) + (mesh.origin[k] - origin[k]);
            *coordinate = x as f32;
            if !coordinate.is_finite()
                || x.abs() * f64::from(f32::EPSILON) > SNAP_GRID
                || (f64::from(*coordinate) - x).abs() > SNAP_GRID / 2.0
            {
                return None;
            }
        }
        if ClippingProcessor::key_point_entry(&mut prior, bits_zero_folded(*point), source, true)
            .is_some_and(|p| p != source)
        {
            return None;
        }
    }
    let old_pts = old.as_chunks::<3>().0;
    let new_pts = mesh.positions.as_chunks::<3>().0;
    let normal = |pts: &[[f32; 3]], face: [u32; 3]| {
        let a = pts[face[0] as usize];
        let b = pts[face[1] as usize];
        let c = pts[face[2] as usize];
        v3::tri_normal(
            [f64::from(a[0]), f64::from(a[1]), f64::from(a[2])],
            [f64::from(b[0]), f64::from(b[1]), f64::from(b[2])],
            [f64::from(c[0]), f64::from(c[1]), f64::from(c[2])],
        )
    };
    for &face in mesh.indices.as_chunks::<3>().0 {
        if v3::dot(normal(old_pts, face), normal(new_pts, face)) <= 0.0 {
            return None;
        }
    }
    mesh.origin = origin;
    mesh.plane_tags = None;
    Some(mesh)
}

#[cold]
#[inline(never)]
fn restore(candidate: &Mesh, origin: [f64; 3], before: f64, original: &Mesh) -> Option<Mesh> {
    if !strict_closed_mesh(candidate) {
        return None;
    }
    let mut local = reframe(candidate.clone(), origin)?;
    local.instance_meta = None;
    ClippingProcessor::separate_skin_edges(&mut local);
    // Limit volume drift to a sweep of one grid interval over the surface.
    // Both cuts must have removed more material than that error allowance.
    let budget = surface_area(original)? * SNAP_GRID;
    let first = signed_volume(original);
    let second = signed_volume(&local);
    (first > 0.0
        && second > 0.0
        && before - first.max(second) > budget
        && (second - first).abs() <= budget
        && strict_closed_mesh(&local)
        && is_watertight(&local)
        && strictly_paired_at(&local, 1e4)
        && strictly_paired_at(&local, 1e3))
    .then_some(local)
}

#[cfg(test)]
#[path = "paired_tests.rs"]
mod tests;
