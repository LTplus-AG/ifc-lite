// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

use super::*;
use crate::exact_topology::strict_closed_mesh;

const X: f32 = 1.0;
const Y: f32 = 0.045;
const Z: f32 = 0.145;
/// Two triangles in the plane of a face and its neighbour, seen from both sides.
const CUT_OFF_TWICE: [[u32; 3]; 2] = [[7, 5, 6], [5, 7, 6]];

/// A box at `at` with a corner `small` away from corner 4, and its triangles.
fn boxed(at: [f32; 2], small: f32, sixth: [[u32; 3]; 2]) -> Mesh {
    let (x, y) = (at[0], at[1]);
    let sixth_at = if sixth == CUT_OFF_TWICE { [x + X, y + small, Z - small] } else { [x + small, y, Z] };
    let positions = [
        [x, y, 0.], [x + X, y, 0.], [x + X, y + Y, 0.], [x, y + Y, 0.],
        [x, y, Z], [x + X, y, Z], sixth_at, [x + X, y + Y, Z], [x, y + Y, Z],
    ];
    let mut triangles = vec![
        [0, 3, 2], [0, 2, 1], [3, 8, 7], [3, 7, 2], [0, 4, 8], [0, 8, 3], [1, 2, 7], [1, 7, 5], [8, 5, 7], [0, 1, 5],
    ];
    if sixth == CUT_OFF_TWICE {
        triangles.extend([[8, 4, 5], [0, 5, 4]]);
    } else {
        triangles.extend([[8, 6, 5], [0, 5, 6]]);
    }
    triangles.extend(sixth);
    Mesh {
        positions: positions.concat(),
        normals: [0., 0., 1.].repeat(9),
        indices: triangles.concat(),
        ..Mesh::new()
    }
}

/// Closed with the corner, open without its two triangles. Too short for
/// needles that the backstop drops.
fn with_corner(at: [f32; 2]) -> Mesh {
    boxed(at, 4e-6, [[8, 4, 6], [0, 6, 4]])
}

/// Closed without the two triangles of the corner; they share a side with it.
fn cut_off_twice(at: [f32; 2]) -> Mesh {
    boxed(at, 6e-6, CUT_OFF_TWICE)
}

fn joined(meshes: &[Mesh]) -> Mesh {
    let mut all = Mesh::new();
    meshes.iter().for_each(|mesh| all.merge(mesh));
    all
}

fn tags() -> Vec<crate::mesh::PlaneTag> {
    vec![crate::mesh::PlaneTag { n: [0.; 3], d: 0. }; 14]
}

fn count(mesh: &Mesh) -> usize {
    mesh.indices.len() / 3
}

#[test]
fn an_open_face_elsewhere_does_not_cost_a_box_its_corner() {
    let mut face = Mesh::new();
    face.positions = vec![5., 0., 0., 6., 0., 0., 5., 1., 0.];
    face.normals = [0., 0., 1.].repeat(3);
    face.indices = vec![0, 1, 2];
    for order in [[with_corner([0., 0.]), face.clone()], [face, with_corner([0., 0.])]] {
        let mut mesh = joined(&order);
        assert_eq!(decide(&mesh, &[]).1, 0);
        assert!(mesh.clean_source_surface(&[]));
        assert_eq!(count(&mesh), 14 + 1);
    }
}

#[test]
fn only_the_part_that_would_open_loses_its_corners() {
    let (kept, dropped) = (with_corner([0., 0.]), cut_off_twice([5., 0.]));
    for (order, first) in [([kept.clone(), dropped.clone()], 12), ([dropped, kept], 14 + 12)] {
        let mut mesh = joined(&order);
        let (corners, fallbacks) = decide(&mesh, &[]);
        assert_eq!((corners, fallbacks), ([3 * first, 3 * first + 3].into_iter().collect(), 1));
        assert!(mesh.clean_source_surface(&[]));
        assert_eq!(count(&mesh), 14 + 12);
        assert!(strict_closed_mesh(&mesh));
    }
}

/// On the edge both solids share, four triangles are right.
#[test]
fn solids_that_touch_along_an_edge_are_judged_each_for_itself() {
    let mut mesh = joined(&[with_corner([0., 0.]), cut_off_twice([X, Y])]);
    assert_eq!(decide(&mesh, &[]).1, 1);
    mesh.clean_source_surface(&[]);
    let mut mesh = joined(&[with_corner([0., 0.]), boxed([X, Y], 0.01, [[8, 4, 6], [0, 6, 4]])]);
    assert_eq!(decide(&mesh, &[]).1, 0);
    assert!(mesh.clean_source_surface(&[]));
    assert_eq!(count(&mesh), 14 + 14);
}

/// A boolean item's half of the corner always goes, and the authored half
/// alone would leave its two free sides open.
#[test]
fn a_corner_shared_with_a_boolean_item_goes_with_it() {
    let whole = cut_off_twice([0., 0.]);
    for cut in [39..42, 36..39] {
        let mut mesh = whole.clone();
        assert_eq!(decide(&mesh, std::slice::from_ref(&cut)), (FxHashSet::default(), 1), "{cut:?}");
        assert!(!mesh.clean_source_surface(&[cut]));
        assert_eq!(count(&mesh), 12);
        assert!(strict_closed_mesh(&mesh));
    }
    // A boolean item before the authored one keeps nothing of its own.
    let mut mesh = joined(&[with_corner([0., 0.]), with_corner([5., 0.])]);
    let first = 0..42;
    let first = std::slice::from_ref(&first);
    assert_eq!(decide(&mesh, first), ([78, 81].into_iter().collect(), 0));
    assert!(mesh.clean_source_surface(first));
    assert_eq!(count(&mesh), 12 + 14);
}

#[test]
fn a_corner_without_a_neighbour_goes() {
    let mut mesh = with_corner([0., 0.]);
    mesh.indices = mesh.indices[36..39].to_vec();
    assert!(!mesh.clean_source_surface(&[]));
    assert!(mesh.indices.is_empty());
}

#[test]
fn a_corner_flattened_onto_a_line_closes_up() {
    let mut mesh = with_corner([0., 0.]);
    // Three different points on one line, one at a negative zero.
    mesh.positions[3 * 4..3 * 5].copy_from_slice(&[-0.0, 2e-6, Z]);
    mesh.positions[3 * 6..3 * 7].copy_from_slice(&[0.0, 4e-6, Z]);
    mesh.plane_tags = Some(tags());
    mesh.settle_corners();
    assert_eq!(count(&mesh), 12);
    assert!(mesh.plane_tags.is_none());
    assert!(strict_closed_mesh(&mesh));
}

#[test]
fn a_mesh_without_a_flat_corner_does_not_change() {
    let mut mesh = with_corner([0., 0.]);
    mesh.plane_tags = Some(tags());
    let before = mesh.clone();
    mesh.settle_corners();
    assert_eq!((mesh.positions, mesh.indices, mesh.plane_tags), (before.positions, before.indices, before.plane_tags));
}

/// The backstop drops needles this long from a mesh that is not exactly closed,
/// and withdraws the volume with them.
#[test]
fn needles_the_backstop_would_drop_go_at_placement() {
    let mut closed = boxed([0., 0.], 4e-7, [[8, 4, 6], [0, 6, 4]]);
    let mut open = closed.clone();
    open.positions.extend([0., Y, Z + 2e-6]);
    open.normals.extend([0., 0., 1.]);
    open.indices[14] = 9; // one side ends 2 µm off
    closed.settle_corners();
    open.settle_corners();
    assert_eq!((count(&closed), count(&open)), (14, 12));
    // Merged, not dropped: only the side that was open before is open.
    let mut odd = FxHashSet::default();
    for side in triangles(&open).flat_map(|(_, t)| edges(&open, t).map(undirected).collect::<Vec<_>>()) {
        if !odd.remove(&side) {
            odd.insert(side);
        }
    }
    assert_eq!(odd.len(), 4, "the sides of the gap that was there before");
}

/// Kept, they would lose their triangles to the backstop and leave a gap.
#[test]
fn needles_stay_only_in_an_exactly_closed_mesh() {
    let sealed = boxed([0., 0.], 4e-7, [[8, 4, 6], [0, 6, 4]]);
    assert_eq!(decide(&sealed, &[]).0.len(), 2);
    let mut turned = sealed.clone();
    turned.indices[..3].reverse();
    let mut face = Mesh::new();
    face.positions = vec![5., 0., 0., 6., 0., 0., 5., 1., 0.];
    face.normals = [0., 0., 1.].repeat(3);
    face.indices = vec![0, 1, 2];
    // Corners that are no needles stay beside them.
    for (mut mesh, corners) in [(turned, 0), (joined(&[sealed.clone(), face.clone()]), 0), (joined(&[sealed, face, with_corner([9., 0.])]), 2)] {
        assert_eq!(decide(&mesh, &[]).0.len(), corners);
        assert_eq!(mesh.clean_source_surface(&[]), corners > 0);
    }
}

#[test]
fn many_flat_corners_merge_in_few_rounds() {
    let line = |xs: Vec<f32>, triangles: Vec<[u32; 3]>| Mesh {
        positions: xs.iter().flat_map(|&x| [x, 0., 0.]).collect(),
        normals: [0., 0., 1.].repeat(xs.len()),
        indices: triangles.concat(),
        ..Mesh::new()
    };
    // Four hundred points next to one hub.
    let near = (1..=400).map(|i| i as f32 * 5e-8);
    let far = (0..400).map(|i| 1. + i as f32);
    let mut hub = line([0.].into_iter().chain(near).chain(far).collect(), (1..=400).map(|i| [i + 400, i, 0]).collect());
    assert_eq!(hub.merge_corners(false), 1);
    assert!(hub.positions[..3 * 401].iter().all(|&v| v == 0.));
    // Four hundred points, each next to the one before.
    let mut chain = line((0..400).map(|i| i as f32 * 1e-5).collect(), (0..398).map(|i| [i, i + 1, i + 2]).collect());
    assert!(chain.merge_corners(false) < 12);
}

#[test]
fn a_triangle_without_its_vertices_does_not_stop_settling() {
    let mut mesh = boxed([0., 0.], 4e-7, [[8, 4, 6], [0, 6, 4]]);
    mesh.indices.extend([0, 1, 99]);
    mesh.settle_corners();
    assert_eq!(mesh.indices[36..], [0, 1, 99], "the two needles are gone, the rest stays");
}

/// How far a point may move depends on where it is, not on the rest of the mesh.
#[test]
fn a_far_point_does_not_widen_the_reach() {
    for far in [1e3, 1e5] {
        // A flat triangle with a short side of 0.2 mm, no kept corner, and a
        // point of no triangle far away.
        let mut mesh = with_corner([0., 0.]);
        mesh.positions.extend([5., 5., 5., 5., 5.0002, 5., 5., 7., 5., far, 0., 0.]);
        mesh.normals.extend([0., 0., 1.].repeat(4));
        mesh.indices.extend([9, 10, 11]);
        let before = mesh.clone();
        mesh.settle_corners();
        assert_eq!((mesh.positions, mesh.indices), (before.positions, before.indices), "{far} m");
    }
}
