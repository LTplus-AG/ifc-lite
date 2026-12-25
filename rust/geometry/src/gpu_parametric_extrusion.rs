// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::profiles::ParametricProfileSpec;
use crate::gpu_parametric_wire::{eval_placed_f32, is_affine_invertible_f32, mat4_to_affine3x4, GpuParametricKind};
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::math::{geom2d::{on_segment, segments_intersect}, v2::{point_in_polygon, point_segment_distance}};
use crate::processors::extrusion::plan::ExtrusionPlan;
use crate::profile::Profile2D;
use crate::router::processing::SourceHygiene;
use crate::{coord_is_large, GeometryRouter};
use nalgebra::{Matrix4, Point2, Point3, Vector3};

/// The CPU rounds item positions before scaling to metres and placing the
/// product. The GPU rounds the rebased profile and the composed affine. Check
/// both frames: model RTC can cancel the output translation while the CPU
/// still loses thickness to its earlier file-unit roundings.
pub(super) fn extrusion_rounding_bound(
    profile: &Matrix4<f64>,
    item: &Matrix4<f64>,
    placed: &Matrix4<f64>,
    half_extents: Vector3<f64>,
    unit_scale: f64,
) -> Option<Vector3<f64>> {
    // The compute shader flips winding under any reflection. The CPU does so
    // where a mapping is applied, not in the extrusion's own transform, and the
    // two orders are not compared, so a reflected element stays on the CPU.
    if !(placed.fixed_view::<3, 3>(0, 0).determinant() > 0.0)
        || !is_affine_invertible_f32(&mat4_to_affine3x4(placed))
        || !(unit_scale as f32).is_normal()
    {
        return None;
    }
    let profile_error = local_rounding_bound(profile, half_extents, 1.0)?;
    let item_error = local_rounding_bound(item, half_extents, 3.0)?;
    let placed_error = local_rounding_bound(placed, half_extents, 1.0)?;
    Some(profile_error + item_error + placed_error)
}

pub(super) fn within_volume_budget(spread: Vector3<f64>, widths: Vector3<f64>) -> bool {
    // The directional widths convert a displacement range into first-order
    // relative area/volume error. Leave margin within 0.1% for cross terms.
    spread.component_div(&widths).sum() < 0.0009
}

pub(super) fn same_sampled_contours(cpu: &Profile2D, gpu: &Profile2D) -> bool {
    let same_ring = |cpu: &[Point2<f64>], gpu: &[Point2<f64>]| {
        // CPU side walls skip the zero-length closing edge. A repeated first
        // point at the end leaves all corresponding cap and side positions.
        cpu == gpu
            || cpu.split_last().is_some_and(|(last, rest)| {
                rest.first() == Some(last) && rest == gpu
            })
    };
    let cpu_holes = cpu.holes.iter().filter(|ring| !ring.is_empty());
    same_ring(&cpu.outer, &gpu.outer)
        && cpu_holes.clone().count() == gpu.holes.len()
        && cpu_holes.zip(&gpu.holes).all(|(cpu, gpu)| same_ring(cpu, gpu))
}

/// A profile more slender than this always gets the CPU closure probe. Such
/// profiles are rare: a 12 m wall of 115 mm is at about 100. A parametric
/// record has its dimensions rounded to f32, which moves their ratio by up to
/// one `f32::EPSILON`, so the limit is lowered by four.
const ELONGATED_PROFILE_RATIO: f64 = 1000.0 * (1.0 - 4.0 * f32::EPSILON as f64);

/// How slender a sampled profile is: perimeter squared over four areas, holes
/// included. A long rectangle has its length over its width. It is never less
/// than the ratio of the bounding box's sides, as the perimeter is at least
/// twice the long side and the area at most their product. Unlike that ratio
/// it does not change when the profile's `Position` turns the outline. An
/// outline without a positive area is infinitely slender.
pub(super) fn slenderness(profile: &Profile2D) -> f64 {
    let (mut perimeter, mut area) = (0.0, 0.0);
    for (i, ring) in std::iter::once(&profile.outer).chain(&profile.holes).enumerate() {
        let ring: Ring = ring.iter().map(|p| [p.x, p.y]).collect();
        perimeter += ring_edges(&ring).map(|(a, b)| (b[0] - a[0]).hypot(b[1] - a[1])).sum::<f64>();
        let ring_area = crate::math::v2::polygon_area(&ring).abs();
        area += if i == 0 { ring_area } else { -ring_area };
    }
    if area > 0.0 { perimeter * perimeter / (4.0 * area) } else { f64::INFINITY }
}

/// Whether source hygiene may drop whole faces of this extrusion on the CPU.
///
/// Hygiene removes triangles lower than [`SNAP_GRID`] metres; the shader keeps
/// every triangle. `thinnest` is the narrowest width of the profile and `depth`
/// the sweep length, both in file units; `rise` is the sweep's component normal
/// to the profile. A side `a` by `b` leaning by `rise` has triangles at least
/// `rise * min(a, b) / 2` high, hence the factor 2.
///
/// A width does not bound the chords of a fillet or an arc. An elongated
/// profile (`length_ratio`, measured in the profile's own frame or by
/// [`slenderness`]) is therefore always probed, whatever its widths (#15210).
/// Compact ones with tiny arcs are not: the CPU opens those solids (#14344).
pub(super) fn cpu_may_drop_faces(
    thinnest: f64, length_ratio: f64, depth: f64, rise: f64, unit_scale: f64,
) -> bool {
    let wide_enough = thinnest.min(depth) * rise.abs() * unit_scale >= 2.0 * SNAP_GRID;
    !(wide_enough && length_ratio <= ELONGATED_PROFILE_RATIO)
}

/// Whether the CPU mesh of this extrusion stays closed after source hygiene.
///
/// GPU sanitizing drops nearly collinear ring vertices that the CPU keeps on
/// its side walls. Its ear-clipped cap can then carry a sliver at such a
/// vertex, which source hygiene removes, leaving three open CPU edges where the
/// GPU mesh is closed. It also removes the caps and narrow sides of a very thin
/// extrusion. Callers ask only when sanitizing changed a ring or
/// [`cpu_may_drop_faces`].
pub(super) fn cpu_extrusion_closes(plan: &ExtrusionPlan, router: &GeometryRouter) -> bool {
    plan.evaluate().is_ok_and(|mut mesh| {
        // Hygiene's sliver cut is absolute, so it must see metres, as the CPU
        // item path scales before it. A far raw-coordinate item may also be
        // rebased there, which this probe cannot repeat: it stays on the CPU.
        crate::router::processing::finish_item_mesh(&mut mesh, router.unit_scale(), None);
        let far = |p: &[f32]| crate::coord_is_large((f64::from(p[0]), f64::from(p[1]), f64::from(p[2])));
        if router.has_rtc_offset() && mesh.positions.chunks_exact(3).any(far) {
            return false;
        }
        SourceHygiene::Watertight.for_router(router).apply(&mut mesh);
        crate::exact_topology::strict_closed_mesh(&mesh)
    })
}

/// Compare the actual rounding steps for translated, axis-aligned rectangles.
/// The CPU may publish in a per-element local frame or round once more into the
/// model frame. Require both answers to agree with the GPU's model-frame f32.
pub(super) fn axis_aligned_rect_matches_cpu(
    item: &Matrix4<f64>,
    placed: &Matrix4<f64>,
    hx: f64,
    hy: f64,
    depth: f64,
    unit_scale: f64,
) -> bool {
    use nalgebra::Matrix3;
    let scale = unit_scale as f32;
    if !scale.is_normal()
        || item.fixed_view::<3, 3>(0, 0) != Matrix3::identity()
        || placed.fixed_view::<3, 3>(0, 0) != Matrix3::identity() * unit_scale
    {
        return false;
    }
    let affine = mat4_to_affine3x4(placed);
    let lo = [-hx, -hy, 0.0];
    let hi = [hx, hy, depth];
    let gpu_lo = eval_placed_f32(&affine, lo[0], lo[1], lo[2]);
    let gpu_hi = eval_placed_f32(&affine, hi[0], hi[1], hi[2]);
    let bbox_tol = (2.0 * hx).max(2.0 * hy).max(depth) * unit_scale * 0.5e-6;
    let mut volumes = [1.0f64; 3];
    for axis in 0..3 {
        let shift = item[(axis, 3)];
        let world_shift = placed[(axis, 3)] - shift * unit_scale;
        let cpu = |end: f64| f64::from(((end as f32 as f64 + shift) as f32) * scale) + world_shift;
        let (cpu_lo, cpu_hi) = (cpu(lo[axis]), cpu(hi[axis]));
        let (gpu_lo, gpu_hi) = (f64::from(gpu_lo[axis]), f64::from(gpu_hi[axis]));
        let (abs_lo, abs_hi) = (cpu_lo as f32 as f64, cpu_hi as f32 as f64);
        if [(cpu_lo, gpu_lo), (cpu_hi, gpu_hi), (abs_lo, gpu_lo), (abs_hi, gpu_hi)]
            .iter().any(|(cpu, gpu)| !((cpu - gpu).abs() <= bbox_tol))
        {
            return false;
        }
        volumes[0] *= gpu_hi - gpu_lo;
        volumes[1] *= cpu_hi - cpu_lo;
        volumes[2] *= abs_hi - abs_lo;
    }
    volumes[0] > 0.0 && volumes[1..].iter().all(|&cpu| {
        cpu > 0.0 && (volumes[0] / cpu - 1.0).abs() < 0.0009
    })
}

/// The worst-case bound can charge every vertex for a full ULP even when
/// both paths round a face identically. Compare the actual contour for these
/// candidates. A uniform offset has no effect on volume, so accumulate the
/// spread of the CPU/GPU displacement in each local profile direction.
pub(super) fn sampled_contour_matches_cpu(
    profile: &Profile2D,
    local: &Matrix4<f64>,
    position: Option<&Matrix4<f64>>,
    base_world: &Matrix4<f64>,
    rebased: &[f64; 12],
    [cx, cy, depth]: [f64; 3],
    router: &GeometryRouter,
    widths: Vector3<f64>,
) -> bool {
    let placed = nalgebra::Matrix3::from_row_slice(&[
        rebased[0], rebased[1], rebased[2], rebased[4], rebased[5], rebased[6], rebased[8], rebased[9], rebased[10],
    ]);
    let Some(inverse) = placed.try_inverse() else { return false; };
    let mut min = Vector3::repeat(f64::INFINITY);
    let mut max = Vector3::repeat(f64::NEG_INFINITY);
    let mut cpu_min = min;
    let mut cpu_max = max;
    let abs_inverse = inverse.abs();
    let translation = Vector3::new(rebased[3], rebased[7], rebased[11]);
    let unit_scale = router.unit_scale();
    let has_rtc_offset = router.has_rtc_offset();
    let mut cpu_position_error = 0.0f64;
    for pt in std::iter::once(&profile.outer).chain(&profile.holes).flatten() {
        for z in [0.0, depth] {
            let src = Point3::new(pt.x, pt.y, z).cast::<f32>().cast::<f64>();
            let transformed = local.transform_point(&src).cast::<f32>().cast::<f64>();
            let item = match position {
                Some(m) => m.transform_point(&transformed).cast::<f32>(),
                None => transformed.cast::<f32>(),
            };
            let metres = (item.coords * unit_scale as f32).cast::<f64>();
            let cpu = base_world.transform_point(&Point3::from(metres / unit_scale)).coords;
            cpu_min = cpu_min.inf(&cpu);
            cpu_max = cpu_max.sup(&cpu);
            let p = Vector3::new(pt.x - cx, pt.y - cy, z);
            if has_rtc_offset || coord_is_large((metres.x, metres.y, metres.z)) {
                let ideal = placed * p + translation;
                cpu_position_error = cpu_position_error.max((cpu - ideal).abs().max());
            }
            let (gpu, radius) = placed_interval(rebased, [p.x as f32, p.y as f32, p.z as f32]);
            let delta = inverse * (gpu - cpu);
            let uncertainty = abs_inverse * radius;
            min = min.inf(&(delta - uncertainty));
            max = max.sup(&(delta + uncertainty));
        }
    }
    let extent = cpu_max - cpu_min;
    let cpu_frame_spread = abs_inverse * extent * f32::EPSILON as f64;
    // A uniform shift can become visible when a large intermediate file
    // position and the RTC translation cancel, so check absolute error there.
    cpu_position_error <= extent.norm() * 0.75e-6
        && within_volume_budget(max - min + cpu_frame_spread, widths)
}

fn placed_interval(affine: &[f64; 12], point: [f32; 3]) -> (Vector3<f64>, Vector3<f64>) {
    let mut midpoint = Vector3::zeros();
    let mut radius = Vector3::zeros();
    for (axis, row) in affine.chunks_exact(4).enumerate() {
        let hi = row[3] as f32 as f64;
        let lo = (row[3] - hi) as f32 as f64;
        let terms = [0, 1, 2].map(|i| row[i] as f32 as f64 * f64::from(point[i]));
        // Allow rounding and contraction of the WGSL dot and low part. The
        // high part is added last and the interval endpoints are then f32.
        let err = (terms.iter().map(|v| v.abs()).sum::<f64>() + lo.abs()) * (4.0 * f32::EPSILON as f64);
        let ideal = terms.iter().sum::<f64>() + lo + hi;
        let min = (ideal - err) as f32 as f64;
        let max = (ideal + err) as f32 as f64;
        midpoint[axis] = (min + max) * 0.5;
        radius[axis] = (max - min) * 0.5;
    }
    (midpoint, radius)
}

fn local_rounding_bound(
    transform: &Matrix4<f64>,
    half_extents: Vector3<f64>,
    translation_rounds: f64,
) -> Option<Vector3<f64>> {
    let linear = transform.fixed_view::<3, 3>(0, 0).into_owned();
    let shift = transform.fixed_view::<3, 1>(0, 3);
    let terms = linear.abs() * half_extents;
    let extent = terms + shift.abs();
    if !extent.iter().all(|&axis| (axis as f32).is_finite()) {
        return None;
    }
    // Allow CPU vertex and transform roundings or the WGSL dot product,
    // including rounded affine coefficients. The split translation is added
    // last, so its magnitude only contributes to the final GPU rounding.
    let error = (terms * 6.0 + shift.abs() * translation_rounds) * f32::EPSILON as f64;
    Some(linear.try_inverse()?.abs() * error)
}

pub(super) fn parametric_widths(spec: &ParametricProfileSpec, depth: f64) -> Vector3<f64> {
    use GpuParametricKind::*;
    let [p0, p1, p2, p3, _, p5, ..] = spec.params.map(f64::from);
    let (x, y) = match spec.kind {
        CircleHollow => {
            let width = p1.min(2.0 * (p0 - p1));
            (width, width)
        }
        RectangleHollow => (p2.min(p0 - 2.0 * p2), p2.min(p1 - 2.0 * p2)),
        LShape | CShape => (p2, p2),
        IShape | UShape | TShape => (p2, p3),
        AsymmetricIShape => (p2, p3.min(p5)),
        _ => (spec.hx * 2.0, spec.hy * 2.0),
    };
    Vector3::new(x, y, depth)
}

type Ring = Vec<[f64; 2]>;

fn ring_edges(ring: &[[f64; 2]]) -> impl Iterator<Item = ([f64; 2], [f64; 2])> + '_ {
    ring.iter().copied().zip(ring.iter().copied().cycle().skip(1))
}

fn ring_clearance(ring: &[[f64; 2]]) -> Option<f64> {
    let mut clearance = f64::INFINITY;
    for (i, (a, b)) in ring_edges(ring).enumerate() {
        let edge_len = (b[0] - a[0]).hypot(b[1] - a[1]);
        if edge_len == 0.0 {
            return None;
        }
        clearance = clearance.min(edge_len);
        let c = ring[(i + 2) % ring.len()];
        // Adjacent edges may only share their endpoint. Backtracking on a
        // collinear edge overlaps it even though the pair is adjacent.
        if on_segment(a, b, c) || on_segment(b, c, a) {
            return None;
        }
        let end = if i == 0 { ring.len() - 1 } else { ring.len() };
        for (c, d) in ring_edges(ring).take(end).skip(i + 2) {
            clearance = edge_clearance(clearance, a, b, c, d)?;
        }
    }
    Some(clearance)
}

fn edge_clearance(bound: f64, a: [f64; 2], b: [f64; 2], c: [f64; 2], d: [f64; 2]) -> Option<f64> {
    if (0..2).any(|i| a[i].min(b[i]) - c[i].max(d[i]) >= bound
        || c[i].min(d[i]) - a[i].max(b[i]) >= bound) {
        return Some(bound);
    }
    if segments_intersect(a, b, c, d) {
        return None;
    }
    Some(bound
        .min(point_segment_distance(a, c, d))
        .min(point_segment_distance(b, c, d))
        .min(point_segment_distance(c, a, b))
        .min(point_segment_distance(d, a, b)))
}

/// Validate the actual f32 rings read by WGSL, including contacts created by
/// quantization. Point containment alone misses a hole edge crossing a concave
/// outer boundary and cannot detect holes crossing or nesting in other holes.
pub(super) fn profile_widths(profile: &Profile2D, cx: f64, cy: f64) -> Option<([f64; 2], f64)> {
    let rings: Vec<Ring> = std::iter::once(&profile.outer).chain(&profile.holes).map(|ring| {
        ring.iter().map(|p| [((p.x - cx) as f32) as f64, ((p.y - cy) as f32) as f64]).collect()
    }).collect();
    let [outer, holes @ ..] = rings.as_slice() else { return None; };
    let mut area = 0.0;
    let mut clearance = f64::INFINITY;
    let (mut dx, mut dy) = (0.0, 0.0);
    for (i, ring) in rings.iter().enumerate() {
        clearance = clearance.min(ring_clearance(ring)?);
        let sign = if i == 0 { 1.0 } else { -1.0 };
        area += sign * crate::math::v2::polygon_area(ring).abs();
        for (a, b) in ring_edges(ring) {
            dx += (a[0] - b[0]).abs();
            dy += (a[1] - b[1]).abs();
        }
    }
    for (i, hole) in holes.iter().enumerate() {
        if !point_in_polygon(hole[0], outer) {
            return None;
        }
        for (j, other) in rings[..=i].iter().enumerate() {
            if j != 0 && (point_in_polygon(hole[0], other) || point_in_polygon(other[0], hole)) {
                return None;
            }
            for (a, b) in ring_edges(hole) {
                for (c, d) in ring_edges(other) {
                    clearance = edge_clearance(clearance, a, b, c, d)?;
                }
            }
        }
    }
    // Filled area divided by half the boundary's directional variation is the
    // rectangle width giving the same first-order area sensitivity. Including
    // every hole boundary accounts for thin webs and walls around voids.
    (area > 0.0).then_some(([2.0 * area / dy, 2.0 * area / dx], clearance))
}

#[cfg(test)]
mod tests {
    use super::{extrusion_rounding_bound, profile_widths, slenderness, Profile2D};
    use nalgebra::{Matrix4, Point2, Vector3};

    #[test]
    fn a_reflected_placement_stays_on_the_cpu_12952() {
        // The CPU mesher keeps index order under a reflection; the shader
        // flips it. A placed frame with det <= 0 must not reach the GPU.
        let half = Vector3::new(1., 1., 1.);
        let id = Matrix4::identity();
        assert!(extrusion_rounding_bound(&id, &id, &id, half, 1.).is_some());
        let mirror = Matrix4::new_nonuniform_scaling(&Vector3::new(1., 1., -1.));
        assert!(extrusion_rounding_bound(&id, &id, &mirror, half, 1.).is_none());
    }

    #[test]
    fn slenderness_is_length_over_width_in_any_position_15210() {
        let strip = |angle: f64| {
            let turn = nalgebra::Rotation2::new(angle);
            let outer = [[0., 0.], [4800., 0.], [4800., 0.4], [0., 0.4]]
                .map(|[x, y]| turn * Point2::new(x, y)).to_vec();
            slenderness(&Profile2D { outer, holes: vec![] })
        };
        for angle in [0., 0.002, 0.8, 2.5] {
            assert!((strip(angle) / 12_000. - 1.).abs() < 1e-3, "{angle}: {}", strip(angle));
        }
        let square = [[0., 0.], [3., 0.], [3., 3.], [0., 3.]].map(|[x, y]| Point2::new(x, y)).to_vec();
        assert_eq!(slenderness(&Profile2D { outer: square, holes: vec![] }), 4.);
        let line = [[0., 0.], [3., 0.], [3., 0.]].map(|[x, y]| Point2::new(x, y)).to_vec();
        assert_eq!(slenderness(&Profile2D { outer: line, holes: vec![] }), f64::INFINITY);
    }

    #[test]
    fn ambiguous_polygon_topologies_do_not_get_gpu_caps_12952() {
        fn ring(points: &[[f64; 2]]) -> Vec<Point2<f64>> {
            points.iter().map(|&[x, y]| Point2::new(x, y)).collect()
        }
        let rectangle = |a: f64, b: f64, c: f64, d: f64| ring(&[[a, b], [c, b], [c, d], [a, d]]);
        let outer = rectangle(0., 0., 10., 10.);
        let hole = rectangle(1., 1., 5., 5.);
        let profile = |outer, holes| profile_widths(&Profile2D { outer, holes }, 0., 0.);
        assert!(profile(outer.clone(), vec![hole.clone(), rectangle(6., 6., 8., 8.)]).is_some());
        assert!(profile(outer.clone(), vec![hole.clone(), rectangle(4., 4., 8., 8.)]).is_none());
        assert!(profile(outer.clone(), vec![hole.clone(), rectangle(2., 2., 3., 3.)]).is_none());
        assert!(profile(outer.clone(), vec![hole, rectangle(6., 6., 10., 8.)]).is_none());
        // Points inside a concave outline are insufficient: the hole's top edge
        // crosses the notch despite having both endpoints inside.
        let concave = ring(&[[0., 0.], [10., 0.], [10., 10.], [6., 10.], [6., 4.], [4., 4.], [4., 10.], [0., 10.]]);
        assert!(profile(concave, vec![rectangle(3., 2., 7., 6.)]).is_none());
        let self_touch = ring(&[[0., 0.], [10., 0.], [10., 10.], [0., 10.], [5., 0.]]);
        assert!(profile(self_touch, vec![]).is_none());
        let backtrack = ring(&[[0., 0.], [10., 0.], [5., 0.], [10., 10.], [0., 10.]]);
        assert!(profile(backtrack, vec![]).is_none());
        let quantized_duplicate = ring(&[[0., 0.], [10., 0.], [10. + 1e-8, 1e-49], [10., 10.], [0., 10.]]);
        assert!(profile(quantized_duplicate, vec![]).is_none());
    }
}
