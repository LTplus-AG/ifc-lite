// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! What the face cut decides as a stage: it goes before the prism cut, takes a
//! host whole or leaves it, and gets the boxes ParamRect would have to
//! straighten.

use super::super::*;
use crate::exact_topology::strict_closed_mesh;
use crate::kernel::mesh_bridge::SNAP_GRID;
use nalgebra::Rotation3;

type P = [f64; 3];

const WALL: [P; 2] = [[0.0; 3], [4.0, 0.2, 3.0]];

fn block([lo, hi]: [P; 2]) -> Mesh {
    GeometryRouter::make_box_mesh(lo.into(), hi.into())
}

/// A box `half` along, across and up, turned about the vertical by `degrees`.
struct Turned {
    centre: P,
    half: P,
    degrees: f64,
}

impl Turned {
    fn turn(&self) -> Matrix3<f64> {
        *Rotation3::from_axis_angle(&Vector3::z_axis(), self.degrees.to_radians()).matrix()
    }

    fn cutter(&self) -> CutterKind {
        let mut mesh = block([self.half.map(|h| -h), self.half]);
        for c in mesh.positions.chunks_exact_mut(3) {
            let p = self.turn() * Vector3::new(c[0], c[1], c[2]).cast::<f64>();
            (0..3).for_each(|k| c[k] = (p[k] + self.centre[k]) as f32);
        }
        let (lo, hi) = mesh.bounds();
        CutterKind::NonRectangular(mesh, lo.cast(), hi.cast(), Some(self.turn() * Vector3::y()))
    }

    /// Extruded across the wall: the third axis is the opening's depth.
    fn param(&self) -> RectParam {
        let across = Matrix3::from_columns(&[Vector3::x(), -Vector3::z(), Vector3::y()]);
        let [x, y, z] = self.half;
        RectParam { r: self.turn() * across, center: self.centre.into(), half: [x, z, y] }
    }

    /// How far each corner inside the wall is off the plane of the box's floor.
    fn floor_error(&self, cut: &Mesh) -> f64 {
        let normal = self.turn() * Vector3::y();
        cut.positions
            .chunks_exact(3)
            .map(|p| Vector3::new(p[0], p[1], p[2]).cast::<f64>() + Vector3::from(cut.origin))
            .filter(|p| p.y > 0.02 && p.y < 0.18)
            .map(|p| p - Vector3::from(self.centre))
            .map(|p| (p.dot(&normal) + self.half[1]).abs())
            .fold(0.0, f64::max)
    }
}

/// 3 m wide, 1 m high, 0.05 m deep into the outer face.
fn wide_recess(degrees: f64) -> Turned {
    Turned { centre: [2.0, 0.2, 1.5], half: [1.5, 0.05, 0.5], degrees }
}

fn context(openings: Vec<CutterKind>) -> VoidContext {
    VoidContext { merged_openings: openings.clone(), openings, param: None, bool2d: None }
}

fn volume(mesh: &Mesh) -> f64 {
    mesh_signed_volume(mesh).abs()
}

/// ParamRect cuts straight boxes. It takes a turn that rounding hides and leaves
/// any other to the face cut. Either way the floor is within one grid step.
#[test]
fn a_box_cut_does_not_straighten_a_visible_turn() {
    if !prism_cut::enabled() {
        return;
    }
    let router = GeometryRouter::new();
    let turns = [0.0, 1.0e-4, 2.5e-4, 5.0e-4, 6.0e-4, 1.0e-3, 2.0e-3, 0.03, 0.057];
    for degrees in turns.into_iter().flat_map(|d| [d, -d]) {
        let recess = wide_recess(degrees);
        let mut ctx = context(vec![recess.cutter()]);
        let host = RectParam { r: Matrix3::identity(), center: Point3::new(2.0, 0.1, 1.5), half: [2.0, 0.1, 1.5] };
        ctx.param = Some(ParamRectCut { host, openings: vec![recess.param()] });
        let taken = router.try_param_rect_cut(&block(WALL), &ctx).is_some();
        assert_eq!(taken, degrees.abs() < 2.9e-4, "{degrees} degrees");
        let out = router.apply_void_context(block(WALL), &ctx, 1);
        assert!(strict_closed_mesh(&out));
        assert!(recess.floor_error(&out) <= SNAP_GRID, "{degrees} degrees: {}", recess.floor_error(&out));
        // The box cut puts every face of the wall on the grid, half a step at most.
        let allowed = if taken { 34.0 * 0.5 * SNAP_GRID } else { 1.0e-5 };
        let removed = 0.05 * 3.0 / degrees.to_radians().cos();
        assert!((volume(&out) - 2.4 + removed).abs() < allowed, "{degrees} degrees: {}", volume(&out));
    }
}

/// Faces before Prism: the prism cut gets a box turned by less than 1 degree as
/// its bounds along the axes, which is another cut.
#[test]
fn faces_is_tried_before_prism() {
    if !prism_cut::enabled() {
        return;
    }
    let router = GeometryRouter::new();
    let ctx = context(vec![wide_recess(0.5).cutter()]);
    let faces = router.try_face_cut(&block(WALL), &ctx).expect("the face cut takes this host");
    let prism = router.try_prism_cut(&block(WALL), &ctx).map(|(mesh, _)| mesh);
    assert!(prism.is_none_or(|mesh| mesh.positions != faces.positions), "both stages cut the same");
    let out = router.apply_void_context(block(WALL), &ctx, 1);
    assert_eq!((&out.positions, &out.indices), (&faces.positions, &faces.indices));
}

/// One opening the face cut cannot read leaves the host to the later stages
/// with every opening, not with a part of them cut.
#[test]
fn a_host_is_taken_whole_or_not_at_all() {
    if !prism_cut::enabled() {
        return;
    }
    let window = Turned { centre: [1.0, 0.1, 1.5], half: [0.5, 0.3, 0.5], degrees: 0.0 };
    let mut open = Turned { centre: [3.0, 0.1, 1.5], ..window }.cutter();
    let CutterKind::NonRectangular(mesh, ..) = &mut open else { unreachable!() };
    mesh.indices.truncate(mesh.indices.len() - 3);
    let router = GeometryRouter::new();
    let one = context(vec![window.cutter()]);
    assert!(router.try_face_cut(&block(WALL), &one).is_some());
    let both = context(vec![window.cutter(), open]);
    assert!(router.try_face_cut(&block(WALL), &both).is_none());
}

/// An opening that ends on the wall takes nothing out of it, however slightly
/// it is turned, and the wall comes back as it was.
#[test]
fn an_opening_flush_with_the_wall_leaves_it_unchanged() {
    if !prism_cut::enabled() {
        return;
    }
    let outside = CutterKind::Rectangular(Point3::new(1.0, 0.2, 1.0), Point3::new(2.0, 0.3, 2.0), Some(Vector3::y()));
    let out = GeometryRouter::new().apply_void_context(block(WALL), &context(vec![outside]), 1);
    assert_eq!((out.positions, out.indices), (block(WALL).positions, block(WALL).indices));
}

/// A file that writes the wall with its door and window already in its shape,
/// and lists both as openings all the same: there is nothing left to cut. An
/// opening that is not in the shape yet is cut beside them.
#[test]
fn openings_the_wall_already_has_leave_it_unchanged() {
    if !prism_cut::enabled() {
        return;
    }
    let opening = |x: f64, z: f64, height: f64| {
        Turned { centre: [x, 0.1, z + 0.5 * height], half: [0.5, 0.1, 0.5 * height], degrees: 0.0 }.cutter()
    };
    let (door, window) = (opening(1.0, 0.0, 2.1), opening(2.5, 1.0, 1.0));
    let router = GeometryRouter::new();
    let cut = |host: &Mesh, openings: Vec<CutterKind>| router.try_face_cut(host, &context(openings)).expect("taken");
    let wall = cut(&block(WALL), vec![door.clone(), window.clone()]);
    assert!((volume(&wall) - (2.4 - 0.42 - 0.2)).abs() < 1.0e-6);
    let again = cut(&wall, vec![door.clone(), window.clone()]);
    assert_eq!((&again.positions, &again.indices), (&wall.positions, &wall.indices));
    let more = cut(&wall, vec![door, window, opening(3.5, 2.0, 0.5)]);
    assert!(strict_closed_mesh(&more));
    assert!((volume(&more) - (volume(&wall) - 0.1)).abs() < 1.0e-6);
}

/// What is left of the wall inside an opening is material, however thin: a skin
/// across the window or along its side. Such an opening is not empty, and the
/// wall is cut or left to the later stages, never returned as it came.
#[test]
fn a_skin_inside_an_opening_is_not_empty() {
    if !prism_cut::enabled() {
        return;
    }
    let router = GeometryRouter::new();
    let window = Turned { centre: [2.5, 0.1, 1.5], half: [0.5, 0.1, 0.5], degrees: 0.0 }.cutter();
    let empty = |host: &Mesh| face_cut::run::all_empty(host, std::iter::once(&window));
    let holed = router.try_face_cut(&block(WALL), &context(vec![window.clone()])).expect("taken");
    assert!(empty(&holed));
    for thick in [2.0e-3, 1.0e-4, 1.0e-5, 2.0e-6] {
        for skin in [[[2.0, 0.1, 1.0], [3.0, 0.1 + thick, 2.0]], [[2.0, 0.0, 1.0], [2.0 + thick, 0.2, 2.0]]] {
            let mut host = holed.clone();
            host.merge(&block(skin));
            assert!(!empty(&host), "{thick} m of wall in the window");
            if let Some(cut) = router.try_face_cut(&host, &context(vec![window.clone()])) {
                let left = volume(&cut) - volume(&holed);
                assert!(left.abs() < 0.1 * (volume(&host) - volume(&holed)), "{left} m³ of {thick} m left");
            }
        }
    }
}

/// An opening that ends exactly on the wall's bottom, across its whole depth,
/// has nothing to take out: its outline alone must not count as a change.
#[test]
fn an_opening_that_ends_on_the_walls_bottom_leaves_it_unchanged() {
    if !prism_cut::enabled() {
        return;
    }
    let below = CutterKind::Rectangular(Point3::new(1.0, -0.1, -1.0), Point3::new(2.0, 0.3, 0.0), Some(Vector3::y()));
    let out = GeometryRouter::new().try_face_cut(&block(WALL), &context(vec![below])).expect("taken");
    assert_eq!((out.positions, out.indices), (block(WALL).positions, block(WALL).indices));
}

/// A window that ends short of both faces of its wall, straight or slightly
/// turned, as a box or as a mesh, is lengthened by the later stages. A niche, a
/// window as deep as the wall, and a duct along the wall are cut as drawn.
#[test]
fn a_window_short_of_both_faces_is_handed_on() {
    if !prism_cut::enabled() {
        return;
    }
    let router = GeometryRouter::new();
    let taken = |opening: CutterKind| router.try_face_cut(&block(WALL), &context(vec![opening])).is_some();
    let window = |centre: f64, half: f64, degrees: f64| {
        Turned { centre: [2.0, centre, 1.5], half: [0.5, half, 0.5], degrees }.cutter()
    };
    let boxed = |lo: P, hi: P, depth| CutterKind::Rectangular(lo.into(), hi.into(), Some(depth));
    for degrees in [0.0, 0.5] {
        assert!(!taken(window(0.1, 0.08, degrees)), "20 mm short on both sides, {degrees} degrees");
    }
    assert!(!taken(boxed([1.0, 0.005, 1.0], [2.0, 0.195, 2.0], Vector3::y())), "5 mm short on both sides");
    assert!(taken(window(0.1, 0.1, 0.0)), "as deep as the wall");
    assert!(taken(window(0.05, 0.05, 0.0)), "a niche");
    assert!(taken(boxed([1.0, 0.05, 0.5], [1.1, 0.15, 2.5], Vector3::z())), "a closed duct up the wall");
}
