// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Whether the CPU mesh of an extrusion stays closed after source hygiene. The
//! shader keeps every triangle, so a record must not replace an open CPU mesh.

use super::extrusion::{ring_edges, Ring};
use super::profiles::ParametricProfileSpec;
use crate::kernel::mesh_bridge::SNAP_GRID;
use crate::processors::extrusion::plan::ExtrusionPlan;
use crate::processors::ExtrudedAreaSolidProcessor;
use crate::profile::Profile2D;
use crate::router::processing::SourceHygiene;
use crate::{GeometryRouter, TessellationQuality};
use ifc_lite_core::{DecodedEntity, EntityDecoder};
use nalgebra::Vector3;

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

/// Whether a parametric record may stand in for the CPU mesh of `item`: no
/// face is at risk ([`cpu_may_drop_faces`]), or the CPU mesh stays closed.
/// `widths` are the profile's narrowest widths and the sweep length. Ask last,
/// as it may mesh the extrusion on the CPU.
pub(super) fn parametric_record_matches_closure(
    spec: &ParametricProfileSpec,
    widths: Vector3<f64>,
    rise: f64,
    item: &DecodedEntity,
    decoder: &mut EntityDecoder,
    quality: TessellationQuality,
    router: &GeometryRouter,
) -> bool {
    let length_ratio = (spec.hx / spec.hy).max(spec.hy / spec.hx);
    !cpu_may_drop_faces(widths.x.min(widths.y), length_ratio, widths.z, rise, router.unit_scale())
        || ExtrudedAreaSolidProcessor::new(router.schema().clone())
            .lower(item, decoder, quality)
            .is_ok_and(|plan| cpu_extrusion_closes(&plan, router))
}

#[cfg(test)]
mod tests {
    use super::{slenderness, Profile2D};
    use nalgebra::Point2;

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
}
