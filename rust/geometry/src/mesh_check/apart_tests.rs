// SPDX-License-Identifier: MPL-2.0
use super::{keep_apart as keep_apart_round, keep_apart_up_to};
use crate::Mesh;

type Triangle = [[f32; 3]; 3];

const FLAT: Triangle = [[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [0.0, 4.0, 0.0]];

fn mesh(triangles: &[Triangle]) -> Mesh {
    let mut mesh = Mesh::new();
    for corner in triangles.iter().flatten() {
        mesh.indices.push(mesh.positions.len() as u32 / 3);
        mesh.positions.extend(corner);
    }
    mesh
}

/// All faces are plane.
fn keep_apart_by(mesh: &Mesh, new: &[bool], faces: &[u32], distance: f64) -> bool {
    keep_apart_round(mesh, new, faces, &vec![false; faces.len()], distance)
}

/// All in one face, where triangles may come as near as they like.
fn keep_apart(mesh: &Mesh, new: &[bool]) -> bool {
    keep_apart_by(mesh, new, &vec![0; new.len()], 9.0)
}

/// Whether [`FLAT`] and `other` keep apart. Either may be the new one, and the corners
/// of each may begin anywhere.
fn apart(other: Triangle) -> bool {
    let answers: Vec<bool> = (0..3)
        .flat_map(|turn| {
            let (mut a, mut b) = (FLAT, other);
            a.rotate_left(turn);
            b.rotate_left((2 * turn) % 3);
            [keep_apart(&mesh(&[a, b]), &[true, false]), keep_apart(&mesh(&[b, a]), &[true, false])]
        })
        .collect();
    assert!(answers.iter().all(|&answer| answer == answers[0]), "{other:?}: {answers:?}");
    answers[0]
}

#[test]
fn triangles_without_a_common_corner_may_not_touch_14983() {
    assert!(apart([[0.0, 0.0, 0.5], [4.0, 0.0, 0.5], [0.0, 4.0, 0.5]]), "above it");
    assert!(!apart([[1.0, 1.0, -1.0], [1.0, 1.0, 1.0], [5.0, 5.0, 1.0]]), "through it");
    assert!(!apart([[1.0, 1.0, 0.0], [1.0, 1.0, 1.0], [2.0, 1.0, 1.0]]), "with a corner on it");
    assert!(!apart([[1.0, 1.0, 0.0], [5.0, 1.0, 0.0], [1.0, 5.0, 0.0]]), "in its plane");
}

#[test]
fn triangles_with_one_common_corner_may_have_no_more_14983() {
    assert!(apart([[0.0, 0.0, 0.0], [-1.0, 0.0, 0.0], [0.0, -1.0, 0.0]]), "opposite in its plane");
    assert!(apart([[-0.0, 0.0, 0.0], [1.0, 1.0, 1.0], [2.0, 1.0, 1.0]]), "above it");
    assert!(!apart([[0.0, 0.0, 0.0], [1.0, 1.0, -1.0], [1.0, 1.0, 1.0]]), "through it, and it ends inside");
    assert!(!apart([[0.0, 0.0, 0.0], [9.0, 9.0, -1.0], [9.0, 9.0, 1.0]]), "through it, and it goes on");
    assert!(!apart([[0.0, 0.0, 0.0], [1.0, 2.0, 0.0], [2.0, 1.0, 0.0]]), "on it");
    assert!(!apart([[0.0, 0.0, 0.0], [2.0, 0.0, 0.0], [2.0, 0.0, 1.0]]), "along its edge");
}

#[test]
fn triangles_with_a_common_edge_may_not_lie_on_each_other_14983() {
    assert!(apart([[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [0.0, -4.0, 0.0]]), "side by side");
    assert!(apart([[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [0.0, 4.0, 0.1]]), "folded, but not flat");
    assert!(!apart([[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [1.0, 1.0, 0.0]]), "folded flat");
    assert!(!apart(FLAT), "twice the same");
}

/// The edge runs from metres away to a hair beside zero, and the needle on it is so thin
/// that a rounded side of it is the wrong one. Seen along each axis in turn.
#[test]
fn the_side_of_a_common_edge_is_exact_14983() {
    let u = 2.0_f32.powi(-55);
    for turn in 0..3 {
        let [s, t, needle, beside, across] =
            [[1.0, 3.0, 0.0], [6.0 * u, 19.0 * u, 0.0], [-1.0, -3.0, 0.0], [1.0, 0.0, 0.0], [0.0, 3.0, 0.0]].map(|mut p: [f32; 3]| {
                p.rotate_left(turn);
                p
            });
        assert!(!keep_apart(&mesh(&[[s, t, needle], [s, t, beside]]), &[true, false]), "on one side, turn {turn}");
        assert!(keep_apart(&mesh(&[[s, t, needle], [s, t, across]]), &[true, false]), "on both sides, turn {turn}");
    }
}

#[test]
fn only_pairs_with_a_new_triangle_count_14983() {
    let through = [[1.0, 1.0, -1.0], [1.0, 1.0, 1.0], [5.0, 5.0, 1.0]];
    let far = [[90.0, 0.0, 0.0], [91.0, 0.0, 0.0], [90.0, 1.0, 0.0]];
    assert!(keep_apart(&mesh(&[FLAT, through, far]), &[false, false, true]));
    assert!(!keep_apart(&mesh(&[FLAT, through, far]), &[false, true, false]));
}

/// Strips that all run from one end to the other are six pairs along it. Across it
/// three of them are in one place, which are three pairs, and the last is far off.
#[test]
fn more_pairs_than_the_limit_are_not_looked_at_14983() {
    let strip = |y: f32, z: f32| [[0.0, y, z], [100.0, y, z], [0.0, y + 1.0, z + 1.0]];
    let all = mesh(&[strip(0.0, 0.0), strip(9.0, 0.0), strip(0.0, 0.25), strip(0.0, 0.5)]);
    let apart = |most: usize, new: [bool; 4]| keep_apart_up_to(most, &all, &new, &[0; 4], &[false; 4], 0.0);
    assert!(apart(3, [true; 4]) && !apart(2, [true; 4]));
    for new in [0, 2, 3] {
        assert!(apart(2, [0, 1, 2, 3].map(|k| k == new)), "the new one, {new}, with each of the others");
        assert!(!apart(1, [0, 1, 2, 3].map(|k| k == new)), "{new}");
    }
    assert!(apart(0, [false, true, false, false]), "the one far off");
}

/// Whether [`FLAT`] and `other`, each of a face of its own, are just as far apart as
/// `expected`: that distance is enough for a hair less, and not for a hair more. Either may be the new one.
fn assert_gap(expected: f64, other: Triangle, what: &str) {
    for turn in 0..3 {
        let (mut a, mut b) = (FLAT, other);
        a.rotate_left(turn);
        b.rotate_left((2 * turn) % 3);
        for (one, two) in [(a, b), (b, a)] {
            let apart = |faces: [u32; 2], distance: f64| keep_apart_by(&mesh(&[one, two]), &[true, false], &faces, distance);
            assert!(apart([0, 1], expected * 0.999_8), "{what}, turn {turn}: nearer than {expected}");
            assert!(!apart([0, 1], expected * 1.000_001), "{what}, turn {turn}: further than {expected}");
            assert!(apart([1, 1], expected * 1.000_001), "{what}, turn {turn}: in one face");
        }
    }
}

#[test]
fn triangles_of_two_faces_are_so_far_apart_14983() {
    assert_gap(0.5, [[1.0, 1.0, 0.5], [1.0, 1.0, 9.0], [2.0, 1.0, 9.0]], "a corner over the other triangle");
    assert_gap(0.5_f64.sqrt(), [[3.0, 2.0, 9.0], [3.0, 2.0, -9.0], [9.0, 9.0, 0.0]], "a side past a side");
    assert_gap(0.25, [[9.0, 0.0, 0.25], [-9.0, 0.0, 0.25], [0.0, -9.0, 9.0]], "a side over a side, along it");
}

/// What two faces share is no distance.
#[test]
fn a_common_corner_or_edge_is_left_out_of_the_distance_14983() {
    assert_gap(0.5, [[0.0, 0.0, 0.0], [1.0, 1.0, 0.5], [1.0, 1.0, 9.0]], "one corner, and a corner over the other triangle");
    let over = (8.0_f64 / 163.0).sqrt();
    assert_gap(over, [[0.0, 0.0, 0.0], [9.0, 9.0, 1.0], [9.0, 9.0, 9.0]], "one corner, and a side from it over a side");
    assert_gap(0.5, [[0.0, 0.0, 0.0], [4.0, 0.0, 0.0], [1.0, 1.0, 0.5]], "one edge, and a corner over the other triangle");
}

/// Two triangles on the edge from (0, 0, 0) to (0, 1, 0), and each leans over to the
/// other's side. Their third corners are far apart, but not the sides that lead there.
#[test]
fn sides_that_pass_each_other_beside_a_common_edge_count_14983() {
    let (one, two) = ([[0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [10.0, 10.5, 0.0]], [[0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [10.0, -9.5, 1.0]]);
    let apart = |distance: f64| keep_apart_by(&mesh(&[one, two]), &[true, false], &[0, 1], distance);
    let gap = 10.0 / (10.5_f64 * 10.5 + 100.0 + 210.0 * 210.0).sqrt();
    assert!(apart(0.999 * gap) && !apart(1.001 * gap), "{gap}");
}

/// Two fans on a bent edge of three pieces, each a tenth long. The first and the last piece
/// are sides of both faces. If these are round, the sides from between the pieces to the
/// tops count, and they start a tenth apart.
#[test]
fn sides_of_both_faces_are_not_near_each_other_14983() {
    let rim = [0.0_f32, 1.0, 2.0, 3.0].map(|k| [0.1 * k, 0.05 * k * (3.0 - k), 0.0]);
    let fan = |top: [f32; 3]| [0, 1, 2].map(|k| [rim[k], rim[k + 1], top]);
    let fans = mesh(&[fan([0.0, -9.0, 0.0]), fan([0.0, 0.0, 9.0])].concat());
    for round in [false, true] {
        let apart = |distance: f64| keep_apart_round(&fans, &[true, true, true, false, false, false], &[0, 0, 0, 1, 1, 1], &[round; 6], distance);
        assert!(apart(0.09) && apart(0.25) != round, "{round}");
    }
}

/// Two round faces pass across each other, `height` apart in millimetres. Their nearest
/// places are where their strips meet, far from every corner and from both outlines. The
/// same side in a plane face would be a diagonal.
#[test]
fn round_faces_across_each_other_are_near_14983() {
    for (height, round, clear) in [(0.1, true, false), (0.24, true, false), (0.26, true, true), (0.1, false, true)] {
        let lower = [[0.0, -10.0, 0.0], [0.0, 10.0, 0.0], [-10.0, 0.0, -2.0], [10.0, 0.0, -2.0]];
        let upper = lower.map(|[x, y, z]: [f32; 3]| [y, x, height - z]);
        let [one, two] = [lower, upper].map(|[a, b, c, d]| [[a, b, c], [b, a, d]]);
        let both = mesh(&[one, two].concat());
        for new in [[true, true, false, false], [false, false, true, true]] {
            assert_eq!(keep_apart_round(&both, &new, &[0, 0, 1, 1], &[round; 4], 0.25), clear, "{height}, round {round}");
        }
        // One of them is plane, and its side inside is a diagonal.
        assert!(keep_apart_round(&both, &[true; 4], &[0, 0, 1, 1], &[round, round, false, false], 0.25), "{height}, one plane");
    }
}

/// A level face with the outline p, q, r, s and the triangles p q r and p r s, where q is
/// 0.1 beside the side p r, and a wall that stands on p q.
fn on_an_outline(top: [f32; 3]) -> Mesh {
    let [p, q, r, s] = [[0.0, 0.0, 0.0], [4.0, -0.1, 0.0], [8.0, 0.0, 0.0], [4.0, 8.0, 0.0]];
    mesh(&[[p, q, top], [p, q, r], [p, r, s]])
}

/// Whether the wall is 0.2 apart from the level face.
fn is_clear(mesh: &Mesh) -> bool {
    keep_apart_by(mesh, &[true, false, false], &[0, 1, 1], 0.2)
}

/// The triangle p r s alone has no corner q, and is 0.1 from it.
#[test]
fn a_corner_of_both_faces_is_not_near_either_14983() {
    assert!(is_clear(&on_an_outline([0.0, 0.0, 9.0])));
    assert!(!is_clear(&on_an_outline([4.0, 1.0, 0.1])), "a corner of its own over the face");
}

/// The wall leans over the face, its own corner far past it. Only the corner s of the face
/// is under it, and near it if the wall is low.
#[test]
fn a_wall_that_leaves_a_face_at_a_flat_angle_passes_14983() {
    let leaning = |height: f32| is_clear(&on_an_outline([4.0, 20.0, height]));
    assert!(leaning(1.5) && leaning(0.55) && !leaning(0.45));
}

/// In millimetres, as the repair of a moved corner would leave it: the wall had been
/// 0.27 from the round face, and is 0.024 from it now. They share an edge.
#[test]
fn a_wall_that_folds_onto_a_round_face_is_near_it_14983() {
    let round = [[50.0, 0.0, 0.0], [48.0, 14.0, 0.0], [49.5, 0.0, 250.0]];
    for (x, clear) in [(49.554, false), (49.304, true)] {
        let wall = [[49.5, 0.0, 250.0], [x, 1.2, 125.0], [50.0, 0.0, 0.0]];
        for (one, two, new) in [(round, wall, [true, false]), (wall, round, [false, true])] {
            assert_eq!(keep_apart_by(&mesh(&[one, two]), &new, &[0, 1], 0.25), clear, "{x}, {new:?}");
        }
    }
}

/// In millimetres. The second stands with its tip 0.01 over a needle that is 10 m long and
/// 0.002 high, far from the corners of it.
#[test]
fn a_needle_hides_nothing_wherever_its_corners_begin_14983() {
    let needle = [[-5000.0, 0.0, 0.0], [5000.0, 0.0, 0.0], [0.0, 0.002, 0.0]];
    let tip = |height: f32| [[500.0, 0.0008, height], [499.0, 0.0008, 10.0], [501.0, 0.0008, 10.0]];
    for (one, other) in (0..9).map(|n| (n % 3, n / 3)) {
        let apart = |height: f32, distance: f64| {
            let (mut a, mut b) = (needle, tip(height));
            a.rotate_left(one);
            b.rotate_left(other);
            keep_apart_by(&mesh(&[a, b]), &[false, true], &[0, 1], distance)
        };
        assert!(!apart(0.01, 0.25) && !apart(0.01, 0.0101) && apart(0.01, 0.0099), "from corners {one} and {other}");
        assert!(apart(0.26, 0.25), "from corners {one} and {other}, higher up");
    }
}

/// In millimetres. Two sides 15 m and 12 m long pass each other 0.0643 apart, and run off
/// each other by a tenth at their ends. The third corners are on either side of them.
#[test]
fn long_sides_nearly_along_each_other_are_measured_right_14983() {
    let one = [[3590.8, 2842.23, -5939.52], [-3590.8, -2842.23, 5939.52], [2205.0, 962.0, 1793.0]];
    let two = [[2381.19, 1884.77, -3938.81], [-3043.24, -2408.77, 5033.67], [-2207.0, -956.0, -1792.0]];
    let apart = |distance: f64| keep_apart_by(&mesh(&[one, two]), &[true, false], &[0, 1], distance);
    assert!(apart(0.0642) && !apart(0.0644));
}

/// In millimetres. Two sides of 28 m come 0.000_000_1 nearer than a quarter, half-way along.
/// They run so nearly along each other that only their ends are measured, which are no
/// nearer than a quarter.
#[test]
fn long_sides_a_hair_too_near_are_refused_14983() {
    let one = [[-9999.0, -9999.0, 0.0], [9932.159, 9707.068, 3_708.537_4], [0.0, -1000.0, 1800.0]];
    let two = [[-9999.0, -9998.648, 0.032_451_09], [9932.159, 9707.42, 3_708.570_3], [0.0, 1000.0, 1800.0]];
    for (a, b) in [(one, two), (two, one)] {
        assert!(!keep_apart_by(&mesh(&[a, b]), &[true, false], &[0, 1], 0.25));
        assert!(keep_apart_by(&mesh(&[a, b]), &[true, false], &[0, 1], 0.2499));
    }
}

/// The corners p, q, r, s of a square, as they are stored near 8192. All are level but r.
fn square(rise: f64) -> [[f32; 3]; 4] {
    let z = |rise: f64| (8192.0 + rise) as f32;
    [[0.0, 0.0, z(0.0)], [10.0, 0.0, z(0.0004)], [10.0, 10.0, z(rise)], [0.0, 10.0, z(0.0004)]]
}

/// A level face is the same wherever its diagonal runs, and so is what comes near it. In
/// millimetres, `height` over the middle of a square and over a place behind a diagonal.
#[test]
fn the_diagonal_of_a_face_does_not_count_14983() {
    let [p, q, r, s] = [[0.0, 0.0, 0.0], [10.0, 0.0, 0.0], [10.0, 10.0, 0.0], [0.0, 10.0, 0.0]];
    for (x, y, height, clear) in [(5.0, 5.0, 0.26, true), (5.0, 5.0, 0.24, false), (8.0, 8.0, 0.26, true), (8.0, 8.0, 0.24, false)] {
        // One with a corner of the square, and one with none.
        for other in [[p, [x, y, height], [x, y, 9.0]], [[x, y, 9.0], [x, y, height], [x + 1.0, y, 9.0]]] {
            for [one, two] in [[[p, q, r], [p, r, s]], [[p, q, s], [q, r, s]]] {
                let apart = keep_apart_by(&mesh(&[one, two, other]), &[false, false, true], &[0, 0, 1], 0.25);
                assert_eq!(apart, clear, "{height} over {x}, {y}, split {one:?}");
            }
        }
    }
}

/// Two faces with the same outline but other diagonals, in millimetres. They have all
/// corners and sides in common, and alone they are closed: no third face can be in one
/// shell with them. The second and the third are needles 18 m long.
#[test]
fn two_faces_with_one_outline_have_all_in_common_14983() {
    let level = |y: f32, x: f32| [x, y, 8192.0 + (x + 9000.0) * 0.0005 / 18000.0];
    for [p, q, r, s] in [
        square(0.0008),
        [[-9000.0, 0.0, 512.0], [-8500.0, -0.00005, 512.0], [9000.0, 0.0, 512.00006], [8500.0, 0.00005, 512.0]],
        [level(0.0, -9000.0), level(-0.0000502, -8500.0), level(0.0, 9000.0), level(0.0004498, 8500.0)],
    ] {
        let both = mesh(&[[p, q, r], [p, r, s], [p, s, q], [q, s, r]]);
        assert!(keep_apart_by(&both, &[true, true, false, false], &[0, 0, 1, 1], 0.25), "{p:?}");
    }
}

/// The side p r is on the outline of the new face, and runs over the other one from corner
/// to corner. It leaves both at a very flat angle, which is not measured.
#[test]
fn a_side_over_a_face_between_two_of_its_corners_passes_14983() {
    for rise in [0.0008, 0.6] {
        let ([p, q, r, s], t, u) = (square(rise), [5.0, 5.0, 8292.0], [6.0, 3.0, 8222.0]);
        let faces = mesh(&[[p, q, s], [q, r, s], [p, r, t], [r, q, t], [p, t, s], [r, p, u]]);
        assert!(keep_apart_by(&faces, &[false, false, true, true, true, false], &[0, 0, 1, 1, 1, 2], 0.25), "{rise}");
    }
}

#[test]
fn lists_that_do_not_fit_the_triangles_are_refused_14983() {
    let far = [[90.0, 0.0, 0.0], [91.0, 0.0, 0.0], [90.0, 1.0, 0.0]];
    let good = mesh(&[FLAT, far]);
    let asked = |mesh: &Mesh, [new, faces, round]: [usize; 3], distance: f64| keep_apart_round(mesh, &vec![true; new], &vec![0; faces], &vec![false; round], distance);
    assert!(asked(&good, [2; 3], 1.0));
    for lengths in [[0, 2, 2], [1, 2, 2], [3, 2, 2], [2, 1, 2], [2, 3, 2], [2, 2, 1], [2, 2, 3]] {
        assert!(!asked(&good, lengths, 1.0), "lists of {lengths:?}");
    }
    for distance in [-1.0, f64::NAN, f64::INFINITY] {
        assert!(!asked(&good, [2; 3], distance), "a distance of {distance}");
    }
    let mut more = good.clone();
    more.indices.push(0);
    assert!(!asked(&more, [2; 3], 1.0), "an index too many");
    let mut past = good.clone();
    past.indices[5] = 6;
    assert!(!asked(&past, [2; 3], 1.0), "a corner that is not there");
    let mut none = good;
    none.positions[4] = f32::NAN;
    assert!(!asked(&none, [2; 3], 1.0), "a corner that is no number");
}
