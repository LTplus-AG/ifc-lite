// SPDX-License-Identifier: MPL-2.0
use super::{is_sealed_up_to, Degenerate, EdgeLedger, VertexKey};
use crate::Mesh;

type Point = [f32; 3];

/// A solid with four corners and no two alike on any axis.
const CORNERS: [Point; 4] = [[0.0, 0.0, 0.0], [3.0, 1.0, 2.0], [-1.0, 4.0, 0.5], [0.5, -1.0, 5.0]];
const SIDES: [[u32; 3]; 4] = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]];

fn mesh(positions: &[f32], indices: &[u32]) -> Mesh {
    Mesh { positions: positions.to_vec(), indices: indices.to_vec(), ..Mesh::new() }
}

/// Whether it is sealed. If it is, its triangles enclose more than nothing afterwards.
fn is_sealed(positions: &[f32], indices: &[u32]) -> bool {
    let mut mesh = mesh(positions, indices);
    let sealed = super::is_sealed(&mut mesh);
    assert!(!sealed || crate::mesh_check::signed_volume(&mesh) > 0.0, "it faces outwards");
    sealed
}

fn sealed(points: &[Point], triangles: &[[u32; 3]]) -> bool {
    let whole = is_sealed(points.as_flattened(), triangles.as_flattened());
    // The same triangles with corners of their own.
    let own: Vec<Point> = triangles.iter().flatten().map(|&i| points[i as usize]).collect();
    let indices: Vec<u32> = (0..own.len() as u32).collect();
    assert_eq!(is_sealed(own.as_flattened(), &indices), whole, "shared corners and own ones agree");
    whole
}

/// The solid and a second one, its corners moved and scaled from the first.
fn with_second(move_by: Point, scale: f32) -> (Vec<Point>, Vec<[u32; 3]>) {
    let second = CORNERS.map(|p| [0, 1, 2].map(|k| p[k] * scale + move_by[k]));
    ([CORNERS, second].concat(), [SIDES, SIDES.map(|t| t.map(|i| i + 4))].concat())
}

#[test]
fn a_solid_is_sealed_whichever_way_its_triangles_run_14983() {
    for turned in 0..16 {
        let mut triangles = SIDES;
        for (k, t) in triangles.iter_mut().enumerate() {
            if (turned >> k) & 1 == 1 {
                t.swap(0, 1);
            }
        }
        assert!(sealed(&CORNERS, &triangles), "turned {turned:04b}");
    }
}

#[test]
fn an_edge_of_one_or_of_more_than_two_triangles_is_not_sealed_14983() {
    for left_out in 0..4 {
        let rest: Vec<_> = (0..4).filter(|&k| k != left_out).map(|k| SIDES[k]).collect();
        assert!(!sealed(&CORNERS, &rest), "without side {left_out}");
    }
    assert!(!sealed(&CORNERS, &[&SIDES[..], &SIDES[..1]].concat()), "a side listed twice");
    assert!(!sealed(&CORNERS, &[SIDES, SIDES].concat()), "every side listed twice");
}

/// A corner that is off by the smallest step there is leaves a gap. The sign of zero is none.
#[test]
fn corners_are_one_only_if_their_bits_are_14983() {
    let mut points: Vec<Point> = SIDES.iter().flatten().map(|&i| CORNERS[i as usize]).collect();
    let triangles = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [9, 10, 11]];
    points[0] = [-0.0, 0.0, -0.0];
    assert!(sealed(&points, &triangles));
    points[2][0] = f32::from_bits(points[2][0].to_bits() + 1);
    assert!(!sealed(&points, &triangles));
}

/// Two shells, apart, one in the other, or joined at a corner or an edge only.
#[test]
fn more_than_one_shell_is_not_sealed_14983() {
    for (what, move_by, scale) in [("apart", [9.0, 0.0, 0.0], 1.0), ("a hollow inside", [0.4, 0.7, 1.2], 0.1), ("at one corner", [0.0; 3], -1.0)] {
        let (points, triangles) = with_second(move_by, scale);
        assert!(!sealed(&points, &triangles), "{what}");
    }
    let points = [&CORNERS[..], &[[9.0, 1.0, 0.0], [7.0, 2.0, -3.0]]].concat();
    let beside = SIDES.map(|t| t.map(|i| if i < 2 { i } else { i + 2 }));
    assert!(sealed(&points, &beside));
    assert!(!sealed(&points, &[SIDES, beside].concat()), "at one edge");
}

/// Six corners and ten triangles with two at every edge that have no common side to face.
#[test]
fn triangles_that_cannot_all_face_one_side_are_not_sealed_14983() {
    let points = [[0.0, 0.0, 0.0], [3.0, 1.0, 2.0], [-1.0, 4.0, 0.5], [0.5, -1.0, 5.0], [2.0, 2.5, -1.0], [-2.0, 0.25, 1.5]];
    let triangles = [
        [0, 1, 4], [0, 1, 5], [0, 2, 3], [0, 2, 5], [0, 3, 4], [1, 2, 3], [1, 2, 4], [1, 3, 5], [2, 4, 5], [3, 4, 5],
    ];
    let edges = EdgeLedger::build_raw(&[], triangles.as_flattened(), VertexKey::Index, Degenerate::Reject);
    assert_eq!(edges.undirected_defects(), 0, "two triangles at every edge");
    assert!(!sealed(&points, &triangles));
}

/// A fifth corner on an edge, and a triangle along that edge that fills nothing: each edge
/// still has two triangles. With that corner beside the edge the triangle has area.
#[test]
fn a_triangle_without_area_is_not_sealed_14983() {
    let triangles = [[0, 2, 4], [4, 2, 1], [0, 4, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]];
    for (middle, holds) in [([1.5, 0.5, 1.0], false), ([1.5, 0.5, 1.000_001], true)] {
        let points = [&CORNERS[..], &[middle]].concat();
        assert_eq!(sealed(&points, &triangles), holds, "{middle:?}");
    }
}

#[test]
fn what_is_no_solid_at_all_is_not_sealed_14983() {
    for bad in [f32::NAN, f32::INFINITY] {
        let mut points = CORNERS;
        points[3][1] = bad;
        assert!(!sealed(&points, &SIDES), "{bad}");
    }
    let (points, sides) = (CORNERS.as_flattened(), SIDES.as_flattened());
    assert!(!is_sealed(points, &[]), "no triangle");
    assert!(!is_sealed(points, &sides[..11]), "a part of a triangle");
    assert!(!is_sealed(&points[..9], sides), "an index without a corner");
}

#[test]
fn more_triangles_than_the_limit_are_not_looked_at_14983() {
    let mut all = mesh(CORNERS.as_flattened(), SIDES.as_flattened());
    assert!(!is_sealed_up_to(3, &mut all));
    assert!(is_sealed_up_to(4, &mut all));
}
