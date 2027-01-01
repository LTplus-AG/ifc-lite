// SPDX-License-Identifier: MPL-2.0
use super::{turn_back, Faced, Facing};
use nalgebra::Vector3;

/// As in the file. The mesh has it in `f32`.
type Corner = [f64; 3];
/// The corners of a flat convex face as its loop runs, and whether it is drawn from behind,
/// which is the other way round.
type Face = (Vec<Corner>, bool);

/// The normal of a loop.
fn normal(corners: &[Corner]) -> Vector3<f64> {
    let from_first = |p: &Corner| Vector3::from(*p) - Vector3::from(corners[0]);
    corners.windows(2).map(|w| from_first(&w[0]).cross(&from_first(&w[1]))).sum()
}

/// The faces that are turned, by their place in `faces`. Each has corners of its own and is
/// divided from its first one. It is flat or not, and in a part of the shell, which has a number.
/// It is the outermost if it lies in a side of the box round all corners as they are given.
fn turned_of(faces: &[(Face, bool, u32)]) -> Vec<bool> {
    let (mut positions, mut indices, mut ranges): (Vec<f32>, Vec<u32>, Vec<_>) = Default::default();
    let mut facing = Facing::new();
    let all = || faces.iter().flat_map(|((corners, _), ..)| corners);
    let [low, high] = [f64::min, f64::max].map(|more| [0, 1, 2].map(|axis| all().map(|p| p[axis]).reduce(more).unwrap()));
    for ((corners, behind), flat, part) in faces {
        let (first, from) = (positions.len() as u32 / 3, indices.len());
        let mut drawn = corners.clone();
        if *behind {
            drawn.reverse();
        }
        positions.extend(drawn.iter().flatten().map(|&c| c as f32));
        indices.extend((1..drawn.len() as u32 - 1).flat_map(|k| [first, first + k, first + k + 1]));
        ranges.push(from..indices.len());
        let outermost = (0..3).any(|axis| [low, high].iter().any(|side| corners.iter().all(|p| p[axis] == side[axis])));
        facing.push(Faced { part: *part, normal: flat.then(|| normal(corners)), outermost });
    }
    let before = indices.clone();
    turn_back(&positions, &mut indices, &ranges, &facing);
    let turned = |range: &std::ops::Range<usize>| {
        let [before, after] = [&before, &indices].map(|all| &all[range.clone()]);
        let exchanged: Vec<u32> = before.chunks_exact(3).flat_map(|t| [t[0], t[2], t[1]]).collect();
        assert!(after == before || after == exchanged, "{before:?} became {after:?}");
        after != before
    };
    ranges.iter().map(turned).collect()
}

/// The same for parts of flat faces, one bit for each face. The faces come in every order
/// that starts elsewhere, forward and backward. The answer has to be one and the same.
fn turned(parts: &[Vec<Face>]) -> usize {
    let faces = parts.iter().zip(0..).flat_map(|(faces, part)| faces.iter().map(move |face| (face.clone(), true, part)));
    let faces: Vec<_> = faces.collect();
    let (n, expected) = (faces.len(), turned_of(&faces));
    for start in 0..n {
        for backward in [false, true] {
            let place = |k: usize| if backward { (start + n - k) % n } else { (start + k) % n };
            let order: Vec<_> = (0..n).map(|k| faces[place(k)].clone()).collect();
            let got = turned_of(&order);
            assert!((0..n).all(|k| got[k] == expected[place(k)]), "from face {start}, backward: {backward}");
        }
    }
    bits(&expected)
}

fn bits(turned: &[bool]) -> usize {
    turned.iter().enumerate().map(|(k, turned)| usize::from(*turned) << k).sum()
}

/// The loop runs the other way, and the face is drawn so.
fn back((mut corners, behind): Face) -> Face {
    corners.reverse();
    (corners, behind)
}

/// The faces whose bit is set in `behind` from behind.
fn with_behind(mut faces: Vec<Face>, behind: usize) -> Vec<Face> {
    faces.iter_mut().enumerate().for_each(|(k, face)| face.1 ^= (behind >> k) & 1 == 1);
    faces
}

const TOP: usize = 0;
const UNDER: usize = 1;
/// Four walls follow.
const EAST: usize = 2;
const WEST: usize = 3;
const NORTH: usize = 4;
const SOUTH: usize = 5;

/// A block. Its faces `k` and `k ^ 1` are opposite ones.
fn block([x0, y0, z0]: Corner, [x1, y1, z1]: Corner) -> Vec<Face> {
    let faces = [
        [[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]],
        [[x0, y1, z0], [x1, y1, z0], [x1, y0, z0], [x0, y0, z0]],
        [[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]],
        [[x0, y1, z0], [x0, y0, z0], [x0, y0, z1], [x0, y1, z1]],
        [[x1, y1, z0], [x0, y1, z0], [x0, y1, z1], [x1, y1, z1]],
        [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]],
    ];
    faces.map(|face| (face.to_vec(), false)).into()
}

fn unit() -> Vec<Face> {
    block([0., 0., 0.], [1., 1., 1.])
}

/// The loops of a solid may all run the wrong way.
fn all_back(faces: Vec<Face>) -> Vec<Face> {
    faces.into_iter().map(back).collect()
}

/// A plate of 3 by 3 by 1: its underside and walls, then its top in four round a hole of 1 by 1.
fn plate() -> Vec<Face> {
    let square = |r: f64| [[1.5 - r, 1.5 - r, 1.], [1.5 + r, 1.5 - r, 1.], [1.5 + r, 1.5 + r, 1.], [1.5 - r, 1.5 + r, 1.]];
    let (outer, inner) = (square(1.5), square(0.5));
    let mut faces = block([0., 0., 0.], [3., 3., 1.]).split_off(UNDER);
    faces.extend((0..4).map(|k| (vec![outer[k], outer[(k + 1) % 4], inner[(k + 1) % 4], inner[k]], false)));
    faces
}

/// The floor and the walls of a recess, which are those of a block seen from within.
fn recess(low: Corner, high: Corner) -> Vec<Face> {
    all_back(block(low, high).split_off(UNDER))
}

/// Which faces of a block with `behind` have to turn: one that is wrong among right ones,
/// or two such on opposite sides. Two beside each other fit, and then nothing is turned.
fn expected_of_block(behind: usize) -> usize {
    let single = behind.count_ones() == 1;
    let opposite = [0b000011, 0b001100, 0b110000].contains(&behind);
    if single || opposite { behind } else { 0 }
}

/// Every way to draw some faces of a block from behind. In the last ones a right face is
/// alone among wrong ones and clashes all round. Turning it would leave the block inside out.
/// It does not matter which way all loops run together.
#[test]
fn issue_16094_a_block_turns_its_wrong_faces_or_none() {
    for behind in 0..64 {
        let got = turned(&[with_behind(unit(), behind)]);
        assert_eq!(got, expected_of_block(behind), "faces from behind {behind:06b}: turned {got:06b}");
        let got = turned(&[all_back(with_behind(unit(), 63 ^ behind))]);
        assert_eq!(got, expected_of_block(behind), "the loops run backward, {behind:06b}: turned {got:06b}");
    }
}

/// Mirrored as it is written, a block is inside out, so that a face drawn from behind is now
/// the right one. Written for the mirrored block, its faces turn as before.
#[test]
fn issue_16094_a_mirrored_block_turns_the_same_faces() {
    let mirrored = |behind: usize| -> Vec<Face> {
        let mirror = |(face, behind): Face| (face.into_iter().map(|[x, y, z]| [-x, y, z]).collect(), behind);
        with_behind(unit(), behind).into_iter().map(mirror).collect()
    };
    for behind in 0..64 {
        let got = turned(&[mirrored(behind)]);
        assert_eq!(got, expected_of_block(63 - behind), "as written, {behind:06b}: turned {got:06b}");
        let got = turned(&[all_back(mirrored(behind))]);
        assert_eq!(got, expected_of_block(behind), "for the mirrored block, {behind:06b}: turned {got:06b}");
    }
}

/// The loop of one face runs against all others. Drawn like them, it does not fit its loop,
/// and nothing is turned, whether it is the wrong one or another.
#[test]
fn issue_16094_a_loop_that_runs_against_the_others_keeps_them() {
    for other in 0..6 {
        for behind in [0, 1 << TOP, 1 << UNDER, 1 << EAST] {
            let mut faces = with_behind(unit(), behind);
            let (corners, drawn) = back(faces[other].clone());
            faces[other] = (corners, !drawn);
            assert_eq!(turned(&[faces]), 0, "the loop of face {other}, faces from behind {behind:06b}");
        }
    }
}

/// So far from zero that the numbers of `f32` are wide apart for its size, a block turns the
/// same faces.
#[test]
fn issue_16094_a_block_far_from_zero_turns_the_same_faces() {
    for (at, size) in [(0.1, 1.3), (-1234.567, 1.3), (4_194_304., 2.)] {
        for behind in 0..64 {
            let got = turned(&[with_behind(block([at; 3], [at + size; 3]), behind)]);
            assert_eq!(got, expected_of_block(behind), "{size} at {at}, faces from behind {behind:06b}: turned {got:06b}");
        }
    }
}

/// The floor of a void lies over the underside of a block by less than `f32` can tell. It is
/// right among wrong faces, lies in the side of the box as well, and must not speak for its
/// part. The top of the block is turned.
#[test]
fn issue_16094_a_level_that_rounding_moves_into_a_side_does_not_count() {
    let (low, high) = ([512.5, 512.5, 512.00002], [513., 513., 513.]);
    assert_eq!(low[2] as f32, 512.);
    let outer = with_behind(block([512.; 3], [514.; 3]), 1 << TOP);
    let void = all_back(with_behind(block(low, high), 63 ^ (1 << UNDER)));
    let void_read_back = with_behind(block(low, high), 1 << UNDER);
    for void in [void, void_read_back] {
        assert_eq!(turned(&[outer.clone(), void]), 1 << TOP);
    }
}

/// A block inside another one that is larger by the smallest step on every side. It may be a
/// void as well. On a common side it is none.
#[test]
fn issue_16094_a_side_of_the_box_is_exact() {
    let inner = with_behind(block([1.; 3], [2.; 3]), 1 << TOP);
    let [below, above] = [1_f32.to_bits() - 1, 2_f32.to_bits() + 1].map(|bits| f64::from(f32::from_bits(bits)));
    assert_eq!(turned(&[inner.clone(), block([below; 3], [above; 3])]), 0, "inside");
    assert_eq!(turned(&[inner, block([below; 3], [2.; 3])]), 1 << TOP, "on three sides");
}

/// No face of an octahedron lies in a side of its box. Nothing is turned, whichever are wrong.
#[test]
fn issue_16094_a_part_in_no_side_of_the_box_stays() {
    let ring = [[1., 0., 0.], [0., 1., 0.], [-1., 0., 0.], [0., -1., 0.]];
    let faces = (0..8).map(|k| {
        let (from, to) = (ring[k % 4], ring[(k + 1) % 4]);
        (if k < 4 { vec![from, to, [0., 0., 1.]] } else { vec![to, from, [0., 0., -1.]] }, false)
    });
    let faces: Vec<Face> = faces.collect();
    for behind in 0..256 {
        let got = turned(&[with_behind(faces.clone(), behind)]);
        assert_eq!(got, 0, "faces from behind {behind:08b}: turned {got:08b}");
    }
}

/// The top of a block is curved, drawn outward, and the one face of it in a side of the box.
/// The walls are drawn from behind. Turned, the underside would fit them, and the top must not
/// speak for it.
#[test]
fn issue_16094_a_curved_face_does_not_say_which_way_is_outward() {
    let inner = with_behind(unit(), 0b111100).into_iter().enumerate().map(|(k, face)| (face, k != TOP, 0));
    let around = block([-1., -1., -1.], [2., 2., 1.]).split_off(UNDER);
    let faces: Vec<_> = inner.chain(around.into_iter().map(|face| (face, true, 1))).collect();
    assert_eq!(bits(&turned_of(&faces)), 0);
}

/// The walls and the floor of a recess, or the faces round a void, and all but one look out
/// of it, into the plate. That one is right, and turning it would make a body of the air. The
/// plate reaches the box, but it is another part. The loops run either way.
#[test]
fn issue_16094_a_right_face_of_a_recess_or_a_void_stays() {
    for (what, low, high) in [("wide", [1., 1., 0.25], [2., 2., 0.75]), ("deep", [1., 1., 0.05], [1.1, 1.1, 0.95])] {
        for right in 0..6 {
            for void in [with_behind(block(low, high), 1 << right), all_back(with_behind(block(low, high), 63 ^ (1 << right)))] {
                let outer = block([0., 0., 0.], [3., 3., 1.]);
                assert_eq!(turned(&[outer.clone(), void.clone()]), 0, "a {what} void, face {right} is right");
                if right != TOP {
                    // Nothing hangs together with it at its mouth.
                    assert_eq!(turned(&[outer, void[UNDER..].to_vec()]), 0, "a {what} recess, face {right} is right");
                }
            }
        }
    }
}

/// A square of 1 by 1 at height `z`, and a brim of this `width` round it on the ground with
/// the walls between them. All look up or away from what is below. It is open.
fn with_brim(width: f64, z: f64) -> Vec<Vec<Corner>> {
    let square = |r: f64, z: f64| [[-r, -r, z], [r, -r, z], [r, r, z], [-r, r, z]];
    let (inner, outer, level) = (square(0.5, 0.), square(0.5 + width, 0.), square(0.5, z));
    let mut faces = vec![level.to_vec()];
    for k in 0..4 {
        let next = (k + 1) % 4;
        faces.push(vec![inner[k], inner[next], level[next], level[k]]);
        faces.push(vec![outer[k], outer[next], inner[next], inner[k]]);
    }
    faces
}

/// A hat and a pit, both open below. The one end of each looks out of the box and the other
/// into it. Each also lies on its side and on its head.
#[test]
fn issue_16094_a_part_that_looks_out_and_in_stays() {
    let ways: [fn(Corner) -> Corner; 4] = [|p| p, |[x, y, z]| [x, -y, -z], |[x, y, z]| [z, x, y], |[x, y, z]| [-z, -x, y]];
    for (way, lay) in ways.into_iter().enumerate() {
        for (width, z) in [(1., 1.), (1., -1.), (0.25, 1.), (0.25, -1.)] {
            let faces = with_brim(width, z).into_iter().map(|face| (face.into_iter().map(lay).collect(), false)).collect();
            let got = turned(&[with_behind(faces, 1)]);
            assert_eq!(got, 0, "a brim of {width}, the level at {z}, way {way}: turned {got:b}");
        }
    }
}

/// A stem whose top spreads out into a brim without thickness. In that side of the box one
/// face looks out and four look in, so the underside of the stem stays as it is drawn.
#[test]
fn issue_16094_a_doubled_side_turns_nothing() {
    let mut faces = block([1., 1., 0.], [2., 2., 1.]).split_off(UNDER);
    faces.extend(all_back(plate().split_off(5)));
    faces.push(block([0., 0., 0.], [3., 3., 1.]).swap_remove(TOP));
    assert_eq!(turned(&[with_behind(faces, 1)]), 0);
}

/// A sheet without thickness in a side of the box: a face that looks up, and two halves that
/// look down. It stays whatever is wrong with it, alone, on top and at the bottom. On a
/// block it says nothing about the block.
#[test]
fn issue_16094_a_sheet_in_a_side_of_the_box_stays() {
    let up = block([0., 0., 0.], [3., 3., 1.]).swap_remove(TOP);
    let (down, _) = back(up.clone());
    let sheet = vec![up, (vec![down[0], down[1], down[2]], false), (vec![down[0], down[2], down[3]], false)];
    let bodies = [vec![], block([5., 5., 0.], [6., 6., 1.]), block([5., 5., 1.], [6., 6., 2.])];
    for (place, body) in bodies.into_iter().enumerate() {
        for behind in 0..8 {
            let got = turned(&[with_behind(sheet.clone(), behind), body.clone()]);
            assert_eq!(got, 0, "place {place}, faces from behind {behind:03b}: turned {got:b}");
        }
    }
    for behind in [0, 1] {
        let small = block([0.5, 0.5, 0.], [1.5, 1.5, 1.]).swap_remove(TOP);
        let wrong = with_behind(block([0., 0., 0.], [3., 3., 1.]), 1 << TOP);
        assert_eq!(turned(&[wrong, with_behind(vec![small], behind)]), 1 << TOP, "a sheet on a block");
    }
}

/// Two bodies meet in an upright edge, and each has a gap there, so that it is used exactly
/// twice. The smaller one is inside out but for its west wall, which is right and clashes
/// all round. A third body is higher, so that only the large one reaches a side of the box.
#[test]
fn issue_16094_a_part_ends_where_two_bodies_touch() {
    let mut large = unit();
    large.remove(NORTH);
    let mut small = with_behind(block([1., 1., 0.], [1.5, 1.5, 1.]), 0b111111 ^ (1 << WEST));
    small.remove(SOUTH);
    assert_eq!(turned(&[large, small, block([2., 2., -1.], [3., 3., 2.])]), 0);
}

/// A body stands over the mouth of a recess. Its underside has the rim of the mouth, and the
/// walls of both end a little beside it. The underside is right and clashes with the top of
/// the plate all round.
#[test]
fn issue_16094_the_underside_of_a_body_over_a_mouth_stays() {
    let mut below = plate();
    below.extend(recess([1.1, 1.1, 0.5], [1.9, 1.9, 1.]));
    let mut above = block([1.1, 1.1, 1.], [1.9, 1.9, 2.]);
    above[UNDER] = block([1., 1., 1.], [2., 2., 2.]).swap_remove(UNDER);
    assert_eq!(turned(&[below, above]), 0);
}

/// A plate with a recess is one part. Its wrong faces turn together, far apart as they are.
/// Two walls of the recess that are wrong beside each other keep the underside as it is.
#[test]
fn issue_16094_a_face_left_from_behind_keeps_the_whole_part() {
    let mut faces = plate();
    let floor = faces.len();
    faces.extend(recess([1., 1., 0.5], [2., 2., 1.]));
    // Bit 0 is the underside. The walls follow the floor: east, west, north, south.
    for (recess, expected) in [(0, true), (0b00001, true), (0b00010, true), (0b00110, true), (0b01010, false), (0b10010, false)] {
        let behind = 1 | (recess << floor);
        let got = turned(&[with_behind(faces.clone(), behind)]);
        assert_eq!(got, if expected { behind } else { 0 }, "in the recess from behind {recess:05b}: turned {got:b}");
    }
}

/// A block without its underside is open and turns its top. Without a wall the top has an
/// edge that nothing else uses, and stays.
#[test]
fn issue_16094_an_edge_that_one_face_uses_keeps_it() {
    for (missing, expected) in [(UNDER, 1), (EAST, 0)] {
        let mut faces = with_behind(unit(), 1 << TOP);
        faces.remove(missing);
        assert_eq!(turned(&[faces]), expected, "without face {missing}");
    }
}

/// One or two more faces stand on an edge of the top, which keeps it as it is, whichever of
/// them comes first.
#[test]
fn issue_16094_an_edge_that_more_than_two_faces_use_keeps_them() {
    let beside = block([1., 0., 1.], [2., 1., 2.]);
    for extra in [vec![beside[WEST].clone()], vec![beside[WEST].clone(), beside[UNDER].clone()]] {
        let n = extra.len();
        let got = turned(&[with_behind(unit(), 1 << TOP), extra]);
        assert_eq!(got, 0, "{n} more faces: turned {got:b}");
    }
}

/// Two more faces stand on an edge of the underside. Four triangles use it, and two bodies may
/// touch there. The top is not at that edge and stays all the same.
#[test]
fn issue_16094_an_edge_with_four_uses_keeps_its_whole_part() {
    let fin = vec![[0., 0., 0.], [1., 0., 0.], [1., -1., -1.], [0., -1., -1.]];
    let (fin, other) = ((fin.clone(), false), back((fin, false)));
    let above = block([2., 2., -1.], [3., 3., 1.]);
    for (fins, expected) in [(vec![], 1 << TOP), (vec![fin, other], 0)] {
        let body = [with_behind(unit(), 1 << TOP), fins].concat();
        assert_eq!(turned(&[body, above.clone()]), expected);
    }
}

/// The same with curved faces at that edge, as where the inside of a tube ends at the corners
/// of its outside (#14983). They do not keep the top. One flat face among them does, whichever
/// it is, and the other two may be of another part.
#[test]
fn issue_16094_an_edge_with_four_uses_by_curved_faces_keeps_nothing_14983() {
    let fin = (vec![[0., 0., 0.], [1., 0., 0.], [1., -1., -1.], [0., -1., -1.]], false);
    let body = [with_behind(unit(), 1 << TOP), vec![fin.clone(), back(fin)]].concat();
    let at_the_edge = [UNDER, SOUTH, 6, 7];
    for (flat, part) in [None, Some(UNDER), Some(SOUTH), Some(6), Some(7)].into_iter().flat_map(|flat| [0, 1].map(|part| (flat, part))) {
        let faces = body.iter().enumerate().map(|(k, face)| (face.clone(), !at_the_edge.contains(&k) || flat == Some(k), if k < 6 { 0 } else { part }));
        let above = block([2., 2., -1.], [3., 3., 1.]).into_iter().map(|face| (face, true, 2));
        let mut faces: Vec<_> = faces.chain(above).collect();
        let expected = if flat.is_none() { 1 << TOP } else { 0 };
        assert_eq!(bits(&turned_of(&faces)), expected, "flat at the edge: {flat:?}, the fins in part {part}");
        faces.reverse();
        let mut got = turned_of(&faces);
        got.reverse();
        assert_eq!(bits(&got), expected, "backward, flat at the edge: {flat:?}, the fins in part {part}");
    }
}

/// A curved face is never turned, and does not keep a flat one.
#[test]
fn issue_16094_only_flat_faces_are_turned() {
    for (flat, expected) in [(true, 0b11), (false, 0b10)] {
        let faces = with_behind(unit(), 0b11).into_iter().enumerate();
        let faces: Vec<_> = faces.map(|(k, face)| (face, k != TOP || flat, 0)).collect();
        assert_eq!(bits(&turned_of(&faces)), expected, "the top is flat: {flat}");
    }
}

/// Two parts are judged apart. What is wrong with one does not keep the other.
#[test]
fn issue_16094_each_part_is_judged_by_itself() {
    // Two walls beside each other from behind.
    let other = with_behind(block([5., 5., 5.], [7., 7., 7.]), 0b010100);
    assert_eq!(turned(&[with_behind(unit(), 1 << TOP), other]), 1 << TOP);
}

/// Zero has two signs and is one place. With what is no number there is no box, wherever
/// it stands, and nothing is turned.
#[test]
fn issue_16094_a_corner_is_a_place() {
    let mut faces = with_behind(unit(), 1 << TOP);
    faces[TOP].0.iter_mut().flatten().filter(|c| **c == 0.).for_each(|c| *c = -0.);
    assert_eq!(turned(&[faces.clone()]), 1 << TOP);
    for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let apart = vec![(vec![[3., 0., 0.], [4., 0., 0.], [4., 1., bad]], false)];
        assert_eq!(turned(&[faces.clone(), apart]), 0, "{bad} in another face");
        let mut faces = faces.clone();
        faces.iter_mut().flat_map(|(face, _)| face).filter(|p| p[2] == 0.).for_each(|p| p[2] = bad);
        assert_eq!(turned(&[faces]), 0, "{bad} in the underside");
    }
}

/// A face that is drawn without any area is as good as missing, curved or not, and nothing is
/// turned.
#[test]
fn issue_16094_a_face_without_area_keeps_all_others() {
    let line = (vec![[2., 0., 0.], [3., 0., 0.], [4., 0., 0.]], false);
    for (line, flat) in [(line.clone(), true), (back(line.clone()), true), (line, false)] {
        let others = with_behind(unit(), 1 << TOP).into_iter().map(|face| (face, true, 0));
        let faces: Vec<_> = others.chain([(line, flat, 1)]).collect();
        assert_eq!(bits(&turned_of(&faces)), 0, "flat: {flat}");
    }
}

/// The first triangle of the top has no area, lies in two sides of the box and looks nowhere.
#[test]
fn issue_16094_a_triangle_without_area_does_not_count() {
    let mut faces = unit();
    faces[TOP].0.insert(1, [0.5, 0., 1.]);
    faces[SOUTH].0 = vec![[1., 0., 0.], [1., 0., 1.], [0.5, 0., 1.], [0., 0., 1.], [0., 0., 0.]];
    for behind in 0..64 {
        let got = turned(&[with_behind(faces.clone(), behind)]);
        assert_eq!(got, expected_of_block(behind), "faces from behind {behind:06b}: turned {got:06b}");
    }
}
