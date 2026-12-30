// SPDX-License-Identifier: MPL-2.0
//! An opening belongs to the product, but may already be present in only
//! some of its layers. Test the source before welding or extending caps.

use super::exact::prepare::intersects_inset;
use crate::kernel::mesh_bridge::{snap, SNAP_GRID};
use crate::mesh_check::{directed_closed_exact, Degenerate, EdgeLedger, VertexKey};
use crate::program::openings::execute::Execution;
use crate::router::voids::geom::{is_axis_aligned_direction, point_outside_mesh_agreed};
use crate::router::voids::{CutterKind, VoidContext};
use crate::Mesh;

pub(super) enum Layer {
    Ordinary,
    Clear,
    Through(usize),
}

// An edge shorter than a 1 mm cell diagonal can collapse after undoing
// the wall frame. Rounded coordinates here would depend on the temporary
// rotation and grid origin. Defer to ordinary cutting and cleanup (#15940).
#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
fn may_collapse_at_millimetre_scale(host: &Mesh) -> bool {
    const CELL_DIAGONAL_SQUARED: f64 = 3.0 * 0.001 * 0.001;
    for face in host.indices.chunks_exact(3) {
        for (u, v) in [(face[0], face[1]), (face[1], face[2]), (face[2], face[0])] {
            let a = 3 * u as usize;
            let b = 3 * v as usize;
            let pa = &host.positions[a..a + 3];
            let pb = &host.positions[b..b + 3];
            let dx = f64::from(pa[0]) - f64::from(pb[0]);
            let dy = f64::from(pa[1]) - f64::from(pb[1]);
            let dz = f64::from(pa[2]) - f64::from(pb[2]);
            if dx * dx + dy * dy + dz * dz <= CELL_DIAGONAL_SQUARED {
                return true;
            }
        }
    }
    false
}

#[cfg_attr(target_arch = "wasm32", cold, inline(never))]
pub(super) fn classify(execution: &Execution, host: &Mesh, ctx: &VoidContext) -> Layer {
    // Empty space inside a single solid's bounds — or alongside a disconnected
    // sibling — does not prove a pre-cut layer. Require the geometric proof of
    // ordered face-to-face layer adjacency bound to the cutting axis (#15940).
    if !execution.has_proven_layer_axis() {
        return Layer::Ordinary;
    }
    let (lo, hi) = host.bounds();
    let mut axis = None;
    let mut clear = false;
    let mut cut = false;
    for opening in &ctx.merged_openings {
        let CutterKind::Rectangular(min, max, Some(dir)) = opening else {
            return Layer::Ordinary;
        };
        if !min.iter().all(|x| x.is_finite()) || !max.iter().all(|x| x.is_finite()) {
            return Layer::Ordinary;
        }
        let depth = dir.iamax();
        if !is_axis_aligned_direction(dir)
            || !execution.layer_proven_along(depth)
            || axis.replace(depth).is_some_and(|d| d != depth)
        {
            return Layer::Ordinary;
        }
        // Allow only f32 placement noise, capped at half a kernel cell.
        let mag = min.coords.amax().max(max.coords.amax()).max(1.0);
        let eps = (2.0 * f64::from(f32::EPSILON) * mag).min(SNAP_GRID / 2.0);
        if (0..3).any(|i| max[i] - min[i] <= 2.0 * eps) {
            return Layer::Ordinary;
        }
        // #15940: a short window floating in air can still pierce a
        // clipped wall. Defer changed partial cutters to the normal chain.
        // A false flatness probe permits every possible extension, even
        // when the actual pose would suppress one.
        let through =
            min[depth] <= f64::from(lo[depth]) + eps && max[depth] >= f64::from(hi[depth]) - eps;
        let extended = execution.extend_opening_along_direction(
            *min,
            *max,
            lo.cast::<f64>(),
            hi.cast::<f64>(),
            *dir,
            || false,
        );
        // A tilted extension may enlarge the footprint as well.
        if extended != (*min, *max)
            && (!through
                || (0..3)
                    .any(|i| i != depth && (extended.0[i] != min[i] || extended.1[i] != max[i])))
        {
            return Layer::Ordinary;
        }
        if (0..3).any(|i| max[i] < f64::from(lo[i]) - eps || min[i] > f64::from(hi[i]) + eps) {
            continue;
        }
        // A finish opening may end flush with the core. Before treating
        // contact as clear, prove even the through projection is empty.
        let (mut lower, mut upper) = (*min, *max);
        if max[depth] <= f64::from(lo[depth]) + eps || min[depth] >= f64::from(hi[depth]) - eps {
            lower[depth] = f64::from(lo[depth]);
            upper[depth] = f64::from(hi[depth]);
            if upper[depth] - lower[depth] <= 2.0 * eps {
                return Layer::Ordinary;
            }
        }
        // An open box is connected. If no boundary enters it, its centre
        // decides occupancy everywhere, including a box buried in solid.
        if !intersects_inset(host, lower, upper, eps)
            && point_outside_mesh_agreed(host, lower + (upper - lower) * 0.5)
        {
            clear = true;
        } else if through {
            cut = true;
        } else {
            return Layer::Ordinary;
        }
    }
    // Parity on a doubled shell can cancel real material. Require one
    // oppositely wound pair per edge. Validate indices before the ledger.
    if !clear
        || host.indices.is_empty()
        || !host.indices.len().is_multiple_of(3)
        || host
            .indices
            .iter()
            .any(|&i| i as usize >= host.vertex_count())
        || host.positions.iter().any(|p| !p.is_finite())
        || (!cut && may_collapse_at_millimetre_scale(host))
        || !EdgeLedger::build(host, VertexKey::BitsZeroFolded, Degenerate::Reject).strictly_paired()
    {
        return Layer::Ordinary;
    }
    // Strict pairing alone allows two overlapping closed shells. Require
    // one edge-connected solid before trusting odd/even occupancy. The
    // orienter may rewrite winding, so keep the source mesh untouched.
    if !crate::orient_mesh_outward_verdict(&mut host.clone()).is_single_closed_solid() {
        return Layer::Ordinary;
    }
    match axis {
        Some(d) if cut => Layer::Through(d),
        _ => Layer::Clear,
    }
}

impl Layer {
    pub(super) fn is_clear(&self) -> bool {
        matches!(self, Self::Clear)
    }

    /// Through cuts add no depth planes. Undo the kernel grid's thickness
    /// change only when every output level has one unambiguous source level.
    #[cfg_attr(target_arch = "wasm32", cold, inline(never))]
    pub(super) fn restore_depth(&self, source: &Mesh, cut: &mut Mesh) {
        let Self::Through(d) = *self else { return };
        if cut.origin != source.origin || !directed_closed_exact(cut) {
            return;
        }
        // Reuse the crate's existing `FxHashMap<u32, u32>` instantiation
        // instead of monomorphizing `BTreeMap<u32, f32>` in `-O3` WASM.
        let mut planes: rustc_hash::FxHashMap<u32, u32> = rustc_hash::FxHashMap::default();
        for p in source.positions.chunks_exact(3) {
            let cell = (snap(f64::from(p[d])) as f32).to_bits();
            let bits = p[d].to_bits();
            if planes.insert(cell, bits).is_some_and(|v| f32::from_bits(v) != p[d]) {
                return;
            }
        }
        if cut
            .positions
            .chunks_exact(3)
            .all(|p| planes.contains_key(&p[d].to_bits()))
        {
            for p in cut.positions.chunks_exact_mut(3) {
                p[d] = f32::from_bits(planes[&p[d].to_bits()]);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::router::voids::layer_adjacency::{prove_ordered_layer_parts, ProvenAxes};
    use crate::{GeometryRouter, Point3, Vector3};

    fn layer(host: &Mesh, min: Point3<f64>, max: Point3<f64>) -> Layer {
        classify_with_proof(host, min, max, ProvenAxes::from_axis(Vector3::y()))
    }

    fn classify_with_proof(
        host: &Mesh,
        min: Point3<f64>,
        max: Point3<f64>,
        layer_axes: ProvenAxes,
    ) -> Layer {
        let opening = CutterKind::Rectangular(min, max, Some(Vector3::y()));
        let ctx = VoidContext {
            openings: vec![opening.clone()],
            merged_openings: vec![opening],
            param: None,
            bool2d: None,
        };
        let execution = Execution::new(Default::default());
        execution.set_layer_axes(layer_axes);
        classify(&execution, host, &ctx)
    }

    #[test]
    fn disconnected_sibling_never_qualifies_sheared_box_for_clear_15940() {
        let mut host = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(4., 1., 4.));
        for p in host.positions.chunks_exact_mut(3) {
            p[0] += p[2] * 0.5;
        }
        let sibling = GeometryRouter::make_box_mesh(
            Point3::new(0., 1.25, 0.),
            Point3::new(4., 1.5, 4.),
        );
        let min = Point3::new(0.25, -1., 2.);
        let max = Point3::new(0.75, 2., 3.);
        let opening = CutterKind::Rectangular(min, max, Some(Vector3::y()));
        let ctx = VoidContext {
            openings: vec![opening.clone()],
            merged_openings: vec![opening],
            param: None,
            bool2d: None,
        };
        let proven = prove_ordered_layer_parts(&[&host, &sibling], &ctx);
        assert!(proven.iter().all(|p| p.is_empty()));
        assert!(matches!(classify_with_proof(&host, min, max, proven[0]), Layer::Ordinary));
    }

    #[test]
    fn short_window_in_air_must_reach_clipped_wall_15940() {
        let mut wall = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(5., 0.25, 4.));
        for p in wall.positions.chunks_exact_mut(3) {
            if p[1] == 0. {
                p[1] = 3. * p[2] / 64.;
            }
        }
        // Extension crosses 0.1328125 m³ even though the raw box misses.
        let min = Point3::new(1., 0.03125, 2.);
        let max = Point3::new(2., 0.0625, 3.);
        assert!(matches!(layer(&wall, min, max), Layer::Ordinary));
    }

    #[test]
    fn overlapping_boxes_do_not_cancel_occupancy_15940() {
        let mut wall = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(3., 1., 3.));
        wall.merge(&GeometryRouter::make_box_mesh(
            Point3::new(1., 0.125, 0.25),
            Point3::new(4., 1.125, 3.25),
        ));
        // Both shells contain all 0.0625 m³. Even parity would skip it.
        let min = Point3::new(1.5, 0.375, 1.);
        let max = Point3::new(2., 0.625, 1.5);
        assert!(matches!(layer(&wall, min, max), Layer::Ordinary));
    }

    #[test]
    fn ordered_adjacent_layers_qualify_precut_core_for_clear_and_through_15940() {
        use crate::extrusion::extrude_profile_watertight;
        use crate::profile::Profile2D;
        use nalgebra::{Matrix4, Point2};

        let render = GeometryRouter::make_box_mesh(
            Point3::new(0.0, -0.012, 0.0),
            Point3::new(5.0, 0.0, 3.0),
        );
        let mut profile = Profile2D::new(vec![
            Point2::new(0.0, 0.0),
            Point2::new(5.0, 0.0),
            Point2::new(5.0, 3.0),
            Point2::new(0.0, 3.0),
        ]);
        profile.holes.push(vec![
            Point2::new(1.0, 1.0),
            Point2::new(1.0, 2.0),
            Point2::new(2.0, 2.0),
            Point2::new(2.0, 1.0),
        ]);
        let tf = Matrix4::new(
            1.0, 0.0, 0.0, 0.0,
            0.0, 0.0, -1.0, 0.25,
            0.0, 1.0, 0.0, 0.0,
            0.0, 0.0, 0.0, 1.0,
        );
        let core = extrude_profile_watertight(&profile, 0.25, Some(tf)).expect("pre-cut core");

        // Single opening matching the pre-cut hole: core -> Clear, uncut render -> Ordinary.
        let op1 = CutterKind::Rectangular(
            Point3::new(1.0, -0.012, 1.0),
            Point3::new(2.0, 0.25, 2.0),
            Some(Vector3::y()),
        );
        let ctx1 = VoidContext {
            openings: vec![op1.clone()],
            merged_openings: vec![op1.clone()],
            param: None,
            bool2d: None,
        };
        let proven1 = prove_ordered_layer_parts(&[&render, &core], &ctx1);
        assert!(proven1[0].aligned_with_cardinal(1) && proven1[1].aligned_with_cardinal(1));
        let exec = Execution::new(Default::default());
        exec.set_layer_axes(proven1[1]);
        assert!(matches!(classify(&exec, &core, &ctx1), Layer::Clear));
        // Wrong-axis proof (X instead of Y) must be rejected even on a clean pre-cut core.
        exec.set_layer_axes(ProvenAxes::from_axis(Vector3::x()));
        assert!(matches!(classify(&exec, &core, &ctx1), Layer::Ordinary));
        exec.set_layer_axes(proven1[0]);
        assert!(matches!(classify(&exec, &render, &ctx1), Layer::Ordinary));

        // Mixed openings (one clear, one through-cut): core -> Through(1).
        let op2 = CutterKind::Rectangular(
            Point3::new(3.0, -0.012, 1.0),
            Point3::new(3.5, 0.25, 2.0),
            Some(Vector3::y()),
        );
        let ctx2 = VoidContext {
            openings: vec![op1.clone(), op2.clone()],
            merged_openings: vec![op1, op2],
            param: None,
            bool2d: None,
        };
        let proven2 = prove_ordered_layer_parts(&[&render, &core], &ctx2);
        assert!(proven2[0].aligned_with_cardinal(1) && proven2[1].aligned_with_cardinal(1));
        exec.set_layer_axes(proven2[1]);
        assert!(matches!(classify(&exec, &core, &ctx2), Layer::Through(1)));
    }
}
