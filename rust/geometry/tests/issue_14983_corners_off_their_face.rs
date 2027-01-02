// SPDX-License-Identifier: MPL-2.0
//! #14983: a cylindrical face of an `IfcAdvancedBrep` whose corner lies up to
//! half a millimetre off it meets the faces beside it. Some sockets of
//! `ISSUE_159_kleine_Wohnung_R22.ifc` end an arc at the corner of an arc of
//! another radius. The flat face there has the corner of the file, so the round
//! one has to have it too. The solids are made in `support/round_solids.rs`.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::mesh_check::{signed_volume, Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{GeometryRouter, Mesh, TessellationQuality};
use std::collections::HashMap;
use std::f64::consts::PI;

#[path = "support/round_solids.rs"]
mod solids;
use solids::{bar_with_a_recess, bar_with_corners_off, tube_of_crescents, tube_on_a_plate, H, PLATE, R, RECESS};

const QUALITIES: [TessellationQuality; 5] = [
    TessellationQuality::Lowest,
    TessellationQuality::Low,
    TessellationQuality::Medium,
    TessellationQuality::High,
    TessellationQuality::Highest,
];

/// The member 26 of `source`, a file with `unit` units a metre, in metres.
fn tessellate(source: &str, unit: f64, quality: TessellationQuality) -> Mesh {
    let mut decoder = EntityDecoder::new(source);
    decoder.seed_unit_scales(1.0 / unit, 1.0);
    let member = decoder.decode_by_id(26).unwrap();
    let mut router = GeometryRouter::with_scale(1.0 / unit);
    router.set_tessellation_quality(quality);
    router.process_element(&member, &mut decoder).expect("solid meshes")
}

fn points(mesh: &Mesh) -> impl Iterator<Item = [f64; 3]> + '_ {
    mesh.positions.chunks_exact(3).map(|p| [p[0], p[1], p[2]].map(f64::from))
}

fn apart(a: [f64; 3], b: [f64; 3]) -> f64 {
    a.iter().zip(b).map(|(a, b)| (a - b).powi(2)).sum::<f64>().sqrt()
}

/// A bar with one or both of its upper corners off its round face. With its
/// flat side beside the axis such a corner is also turned against the one below
/// it, one way or the other, as most of those in the file are.
#[test]
fn a_bar_with_a_corner_off_its_round_face_is_closed_14983() {
    for (level, off, unit) in [-0.01, 0.0, 0.01].into_iter().flat_map(|level| {
        [[0.0005, 0.0], [0.0, 0.0005], [0.0005, 0.0005], [-0.0004, 0.0]].into_iter().flat_map(move |off| [1.0, 1000.0].map(|unit| (level, off, unit)))
    }) {
        let (source, corners) = bar_with_corners_off(level, off, unit);
        let volume = H * (R * R * (level / R).acos() - level * (R * R - level * level).sqrt());
        for quality in QUALITIES {
            let name = format!("level {level}, off {off:?}, {unit} units a metre, {quality:?}");
            let mesh = tessellate(&source, unit, quality);
            let edges = EdgeLedger::build(&mesh, VertexKey::GridMul(1e5), Degenerate::Reject);
            assert!(!edges.rejected() && !edges.is_empty() && edges.strictly_paired(), "{name}: not closed");
            let vol = signed_volume(&mesh);
            assert!(vol > 0.8 * volume && vol < 1.001 * volume, "{name}: volume {vol}, exact {volume}");

            // Every point is a corner of the file or lies on the circle: only
            // the corners leave it, not the points between them.
            for corner in corners {
                assert!(points(&mesh).any(|p| apart(p, corner) < 1e-6), "{name}: no point at the corner {corner:?}");
            }
            for p in points(&mesh).filter(|&p| corners.iter().all(|&corner| apart(p, corner) >= 1e-6)) {
                assert!((p[0].hypot(p[1]) - R).abs() < 1e-6, "{name}: {p:?} is no corner and not on the circle");
                assert!(p[2].abs() < 1e-6 || (p[2] - H).abs() < 1e-6, "{name}: {p:?} is on no edge");
            }
        }
    }
}

/// A corner nearer than a tenth of a millimetre or further than half a
/// millimetre off stays as it was: the round face has it on its own radius.
#[test]
fn a_round_face_keeps_its_radius_at_a_corner_too_near_or_too_far_14983() {
    for (off, follows) in [(0.000_09, false), (0.000_5, true), (0.000_505, true), (0.000_52, false)] {
        for (unit, quality) in [1.0, 1000.0].into_iter().flat_map(|unit| QUALITIES.map(|quality| (unit, quality))) {
            let (source, _) = bar_with_corners_off(0.0, [off, 0.0], unit);
            let mesh = tessellate(&source, unit, quality);
            let on_radius = points(&mesh).any(|p| apart(p, [R, 0.0, H]) < 1e-6);
            assert_eq!(on_radius, !follows, "{off} m off, {unit} units a metre, {quality:?}");
        }
    }
}

/// The inside and the outside of a tube that share their corners. The straight
/// edges between those corners belong to four faces. Every edge is used as
/// often forward as backward, and only those two more than once each way.
#[test]
fn a_tube_whose_inside_ends_at_the_corners_of_its_outside_is_closed_14983() {
    let wall = 0.0004;
    let volume = PI * (R * R - (R - wall) * (R - wall)) * H;
    let source = tube_of_crescents(wall);
    for quality in QUALITIES {
        let mesh = tessellate(&source, 1.0, quality);
        let key = VertexKey::GridMul(1e5);
        let edges = EdgeLedger::build(&mesh, key, Degenerate::Reject);
        assert!(!edges.rejected() && !edges.is_empty() && edges.directed_closed(), "{quality:?}: not closed");
        let vol = signed_volume(&mesh);
        assert!(vol > 0.5 * volume && vol < 1.001 * volume, "{quality:?}: volume {vol}, exact {volume}");

        let mut uses = HashMap::new();
        for t in mesh.indices.chunks_exact(3) {
            let corner = |i: usize| {
                let at = 3 * t[i % 3] as usize;
                key.point([mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]]).unwrap()
            };
            for i in 0..3 {
                let (a, b) = (corner(i), corner(i + 1));
                *uses.entry((a.min(b), a.max(b))).or_insert(0) += 1;
            }
        }
        let mut shared: Vec<_> = uses.into_iter().filter(|&(_, n)| n != 2).collect();
        shared.sort_unstable();
        let (near, high) = ((R * 1e5).round() as i64, (H * 1e5).round() as i64);
        let side = |x: i64| (([x, 0, 0], [x, 0, high]), 4);
        assert_eq!(shared, [side(-near), side(near)], "{quality:?}: edges of more or fewer than two triangles");
    }
}

/// Eleven of the twelve sockets have such a corner and also a flat side with filled
/// openings whose outline is marked the wrong way round (#16094). The round face takes
/// the corner, the openings are cut and the flat side is turned, none at the cost of
/// another. The faces are looked at as they are drawn, before a closed solid is turned
/// outward as a whole: an edge used twice the same way would show a side from behind.
#[test]
fn a_bar_with_a_corner_off_and_a_flat_side_marked_the_wrong_way_is_closed_14983() {
    let (half, low, high, deep) = RECESS;
    let volume = 0.5 * PI * R * R * H - 2.0 * half * (high - low) * deep;
    for (off, wrong) in [[0.0, 0.0], [0.0005, 0.0], [0.0005, -0.0004]].into_iter().flat_map(|off| [false, true].map(|wrong| (off, wrong))) {
        let source = bar_with_a_recess(off, wrong);
        for quality in QUALITIES {
            let name = format!("off {off:?}, marked the wrong way: {wrong}, {quality:?}");
            let mesh = tessellate(&source, 1.0, quality);
            let edges = EdgeLedger::build(&mesh, VertexKey::GridMul(1e5), Degenerate::Reject);
            assert!(!edges.rejected() && !edges.is_empty(), "{name}: no mesh or a collapsed edge");
            assert!(edges.strictly_paired(), "{name}: {} edges without one use each way", edges.unbalanced().count());
            let vol = signed_volume(&mesh);
            assert!(vol > 0.8 * volume && vol < 1.001 * volume, "{name}: volume {vol}, exact {volume}");
        }
    }
}

/// One of the twelve solids also touches itself where its inside ends at the corners of its
/// outside, and its flat side with a filled opening is marked the wrong way round. That flat
/// side is turned all the same: only round faces are at the edges that are used four times.
#[test]
fn a_tube_on_a_plate_marked_the_wrong_way_is_closed_14983() {
    let (wall, (half, thick, deep)) = (0.0004, PLATE);
    let bore = PI * (R - wall) * (R - wall);
    let volume = 4.0 * half * half * thick - bore * deep + (PI * R * R - bore) * H;
    for (wrong, quality) in [false, true].into_iter().flat_map(|wrong| QUALITIES.map(|quality| (wrong, quality))) {
        let name = format!("marked the wrong way: {wrong}, {quality:?}");
        let mesh = tessellate(&tube_on_a_plate(wall, wrong), 1.0, quality);
        let edges = EdgeLedger::build(&mesh, VertexKey::GridMul(1e5), Degenerate::Reject);
        assert!(!edges.rejected() && !edges.is_empty(), "{name}: no mesh or a collapsed edge");
        assert!(!edges.strictly_paired(), "{name}: the solid is to touch itself");
        assert!(edges.directed_closed(), "{name}: {} edges are not used as often each way", edges.unbalanced().count());
        let vol = signed_volume(&mesh);
        assert!((vol - volume).abs() < 0.02 * volume, "{name}: volume {vol}, exact {volume}");
    }
}
