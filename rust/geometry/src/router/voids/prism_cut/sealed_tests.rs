// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings that lie wholly inside the host (#14136). Every expected volume
//! is the authored box arithmetic, not a reading of another cut.

use super::super::tests::{axis_frame, ctx_of, framed_box_mesh, mesh_volume, rot_z_frame, watertight};
use crate::router::voids::{CutterKind, VoidContext};
use crate::router::GeometryRouter;
use crate::{Mesh, Vector3};

const FORMER: f64 = 0.5 * 0.5 * 0.212;

fn opening(mesh: Mesh, depth: Vector3<f64>) -> CutterKind {
    let (lo, hi) = mesh.bounds();
    CutterKind::NonRectangular(mesh, lo.cast(), hi.cast(), Some(depth))
}

fn vertical(mesh: Mesh) -> CutterKind {
    opening(mesh, Vector3::z())
}

fn slab(half: f64, frame: [[f64; 3]; 3]) -> Mesh {
    framed_box_mesh([0.0, 0.0, -0.2], frame, [half, half, 0.2])
}

/// A 400 mm slab turned by `degrees` in plan, with rows of 500 x 500 x 212 mm
/// void formers on a 700 mm grid. One opening carries one row as one mesh,
/// the way the model in #14136 is classified: turned in plan, the formers'
/// world bounding boxes overlap, although the formers are 200 mm apart.
fn slab_with_formers(n: usize, degrees: f64) -> (Mesh, VoidContext) {
    let frame = rot_z_frame(degrees.to_radians());
    let at = |i: usize| 0.7 * i as f64 - 0.35 * (n - 1) as f64;
    let row = |r: usize| {
        let mut mesh = Mesh::new();
        for c in 0..n {
            let [x, y] = [0, 1].map(|k| frame[0][k] * at(c) + frame[1][k] * at(r));
            mesh.merge(&framed_box_mesh([x, y, -0.194], frame, [0.25, 0.25, 0.106]));
        }
        vertical(mesh)
    };
    (slab(0.35 * n as f64 + 0.3, frame), ctx_of((0..n).map(row).collect()))
}

/// Before the fix the turned grid of 12 came back open, with most formers
/// missing.
#[test]
fn every_void_former_in_a_slab_is_cut_at_any_turn_14136() {
    const N: usize = 12;
    for degrees in [0.0, 48.0] {
        let router = GeometryRouter::new();
        let (host, ctx) = slab_with_formers(N, degrees);
        let cut = router.apply_void_context(host.clone(), &ctx, 1);
        assert!(router.take_csg_failures().is_empty(), "{degrees}: every cut succeeds");
        assert!(watertight(&cut), "{degrees}: the slab stays closed");
        assert_eq!(cut.triangle_count(), 12 + 12 * N * N, "{degrees}: six faces per former");
        let removed = mesh_volume(&host) - mesh_volume(&cut);
        let expected = (N * N) as f64 * FORMER;
        assert!((removed - expected).abs() < 1.0e-4 * expected, "{degrees}: removed {removed}, expected {expected}");
    }
}

/// One opening with an enclosed solid and one that goes through is no cavity:
/// the stages cut it whole.
#[test]
fn an_opening_with_a_solid_that_goes_through_is_not_split_14136() {
    let router = GeometryRouter::new();
    let host = slab(2.0, axis_frame());
    let mut solids = framed_box_mesh([-1.0, 0.0, -0.194], axis_frame(), [0.25, 0.25, 0.106]);
    solids.merge(&framed_box_mesh([1.0, 0.0, -0.2], axis_frame(), [0.25, 0.25, 0.4]));
    assert!(!splits(&host, vec![vertical(solids.clone())]));
    let cut = router.apply_void_context(host.clone(), &ctx_of(vec![vertical(solids)]), 1);
    assert!(watertight(&cut));
    let removed = mesh_volume(&host) - mesh_volume(&cut);
    assert!((removed - (FORMER + 0.25 * 0.4)).abs() < 1.0e-4, "removed {removed}");
}

/// Neither shell of a mixed opening can be taken out, but the enclosed
/// shell still blocks a different former even when it precedes that former.
#[test]
fn a_mixed_opening_blocks_contacts_in_either_order_14136() {
    let host = slab(2.0, axis_frame());
    let at = |x| framed_box_mesh([x, 0.0, -0.2], axis_frame(), [0.25, 0.25, 0.1]);
    let mut mixed = at(-1.0);
    mixed.merge(&framed_box_mesh([1.0, 0.0, -0.2], axis_frame(), [0.25, 0.25, 0.4]));
    for first in [true, false] {
        let pair = |x| {
            let mut openings = vec![vertical(mixed.clone()), vertical(at(x))];
            if !first {
                openings.reverse();
            }
            ctx_of(openings)
        };
        assert!(super::split(&host, &pair(-0.5), Default::default()).is_none(), "touching");
        let split = super::split(&host, &pair(0.0), Default::default()).expect("clear");
        assert_eq!(split.cavities.0.len(), 1);
        assert_eq!(split.rest.openings.len(), 1);
    }
}

/// The top face of `host` keeps an outline edge that the side face splits at a
/// point 5 um off the line, as the boolean-operand hygiene leaves it.
fn with_dropped_sliver(mut host: Mesh, outward: [f64; 3]) -> Mesh {
    let at = |m: &Mesh, i: u32| -> [f64; 3] { std::array::from_fn(|k| f64::from(m.positions[i as usize * 3 + k])) };
    let is_side_top = |t: &[u32]| {
        let normal: f64 = (0..3).map(|k| f64::from(host.normals[t[0] as usize * 3 + k]) * outward[k]).sum();
        let top = |i: u32| at(&host, i)[2].abs() < 1.0e-6;
        normal > 0.9 && t.iter().filter(|&&i| top(i)).count() == 2
    };
    let t = host.indices.chunks_exact(3).position(is_side_top).expect("a side triangle on the top edge");
    let mut tri = [0, 1, 2].map(|k| host.indices[t * 3 + k]);
    while at(&host, tri[2])[2].abs() < 1.0e-6 {
        tri.rotate_left(1);
    }
    let [a, b, c] = tri;
    let (pa, pb) = (at(&host, a), at(&host, b));
    let mid: [f64; 3] = std::array::from_fn(|k| pa[k] * 0.7 + pb[k] * 0.3 + 5.0e-6 * outward[k]);
    let m = (host.positions.len() / 3) as u32;
    host.add_vertex(mid.into(), outward.into());
    host.indices[t * 3..t * 3 + 3].copy_from_slice(&[a, m, c]);
    host.add_triangle(m, b, c);
    host
}

/// The reporter's slab has such seams once it is turned in plan. Left open,
/// the element's cavities were wound outward and their volume added.
#[test]
fn cavities_join_a_closed_host_where_hygiene_dropped_a_sliver_14136() {
    let router = GeometryRouter::new();
    let frame = rot_z_frame(48.0_f64.to_radians());
    let (host, ctx) = slab_with_formers(3, 48.0);
    let host = with_dropped_sliver(host, frame[0]);
    assert!(!watertight(&host), "premise: the seam is open");
    let mut cut = router.apply_void_context(host.clone(), &ctx, 1);
    assert!(watertight(&cut), "the seam is closed");
    crate::mesh_orient::orient_mesh_outward(&mut cut);
    let removed = mesh_volume(&host) - mesh_volume(&cut);
    assert!((removed - 9.0 * FORMER).abs() < 1.0e-3 * FORMER, "removed {removed}");
}

#[test]
fn idle_cut_reports_the_repaired_triangle_count_14136() {
    use super::contact_tests::{block, cells};
    let lines: &[f64] = &[-2.0, -0.5, 0.5, 2.0];
    let slab = cells([lines, lines, &[-0.4, 0.0]], |[x, y, _]| x != 1 || y != 1);
    let host = with_dropped_sliver(slab, [1.0, 0.0, 0.0]);
    let ctx = ctx_of(vec![vertical(block([-0.2, -0.2, -0.5], [0.2, 0.2, 0.1]))]);
    assert!(super::super::idle::all_idle(&host, &ctx), "the shaft already exists");
    let before = host.triangle_count();
    let router = GeometryRouter::new();
    let cut = router.apply_void_context(host, &ctx, 14136);
    assert_eq!(cut.triangle_count(), before + 1, "repair splits the other side of the seam");
    let diagnostics = router.take_host_opening_diagnostics();
    assert_eq!(diagnostics[&14136].tris_before, Some(before));
    assert_eq!(diagnostics[&14136].tris_after, Some(cut.triangle_count()));
}

fn splits(host: &Mesh, openings: Vec<CutterKind>) -> bool {
    super::split(host, &ctx_of(openings), Default::default()).is_some()
}

/// What is not certainly a separate cavity is left to the stages.
#[test]
fn contact_free_air_and_walls_are_left_to_the_stages() {
    let host = slab(2.0, axis_frame());
    let at = |x: f64, z: f64| framed_box_mesh([x, 0.0, z], axis_frame(), [0.25, 0.25, 0.1]);
    assert!(splits(&host, vec![vertical(at(0.0, -0.2))]), "the control is sealed");
    assert!(!splits(&host, vec![vertical(at(0.0, -0.1005))]), "0.5 mm of cover");
    assert!(!splits(&host, vec![vertical(at(0.0, -0.2)), vertical(at(0.5004, -0.2))]), "0.4 mm apart");

    // Inside the bounds of an L-shaped slab, but in the notch.
    let mut notched = framed_box_mesh([-1.0, 0.0, -0.2], axis_frame(), [1.0, 2.0, 0.2]);
    notched.merge(&framed_box_mesh([1.5, -1.5, -0.2], axis_frame(), [0.5, 0.5, 0.2]));
    assert!(!splits(&notched, vec![vertical(at(1.0, -0.2))]), "free air");

    // Only vertical cuts are sealed. A box across a wall goes on to its stages.
    let wall = framed_box_mesh([0.0; 3], axis_frame(), [2.0, 0.15, 1.5]);
    let window = framed_box_mesh([0.0; 3], axis_frame(), [0.5, 0.1, 0.5]);
    assert!(!splits(&wall, vec![opening(window, Vector3::y())]), "a horizontal opening");
}

/// #14540, #14997. The shortest side is the window height. A slot with more
/// than 1 mm of wall on both faces keeps them. With less, one whose depth was
/// inferred runs along the wall's normal and is cut through, and one authored
/// vertically still ends inside. The same slot fits a slab.
#[test]
fn inferred_vertical_slot_uses_the_turned_wall_normal_14540() {
    use crate::mesh_check::directed_closed;
    use crate::router::voids::geom::infer_opening_frame;

    let axes = rot_z_frame(33_f64.to_radians());
    let host = framed_box_mesh([0.0; 3], axes, [2.0, 0.15, 1.5]);
    let slot = |half: f64, depth: Option<Vector3<f64>>| {
        let mesh = framed_box_mesh([0.0; 3], axes, [0.5, half, 0.075]);
        let frame = infer_opening_frame(&mesh, depth.as_ref()).unwrap();
        assert!(frame.depth.z.abs() > 0.999);
        CutterKind::DiagonalRectangular(mesh, frame)
    };
    let check = |host: &Mesh, opening: CutterKind, expected: f64| {
        let router = GeometryRouter::new();
        let cut = router.apply_void_context(host.clone(), &ctx_of(vec![opening]), 1);
        let removed = mesh_volume(host) - mesh_volume(&cut);
        assert!(directed_closed(&cut));
        assert!(router.take_csg_failures().is_empty());
        assert!((removed - expected).abs() < 0.00025, "removed {removed}, expected {expected}");
        cut
    };

    let floor = framed_box_mesh([0.0; 3], axes, [2.0, 2.0, 0.2]);
    assert!(splits(&floor, vec![slot(0.1, None)]));
    check(&floor, slot(0.1, None), 0.2 * 0.15);
    check(&host, slot(0.1, Some(Vector3::z())), 0.2 * 0.15);
    check(&host, slot(0.1, None), 0.2 * 0.15);
    // 0.9 mm short of both faces. A skin is too thin for the volume, so look
    // where the corners lie: all on a face if it is cut through, and eight or
    // more on the ends of the slot if not.
    for (depth, removed, ends_inside) in [(None, 0.3 * 0.15, false), (Some(Vector3::z()), 0.2982 * 0.15, true)] {
        let cut = check(&host, slot(0.1491, depth), removed);
        let mut inside = 0;
        for p in cut.positions.chunks_exact(3) {
            let at = (Vector3::new(p[0], p[1], p[2]).cast::<f64>() + Vector3::from(cut.origin)).dot(&Vector3::from(axes[1]));
            let on = |half: f64| (at.abs() - half).abs() < 1.0e-4;
            assert!(on(0.15) || (ends_inside && on(0.1491)), "{depth:?}: corner {at} m from the middle of the wall");
            inside += usize::from(on(0.1491));
        }
        assert_eq!(inside >= 8, ends_inside, "{depth:?}: {inside} corners inside the wall");
    }
}
