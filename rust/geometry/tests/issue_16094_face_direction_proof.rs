// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16094: what it takes to turn a plane face of an `IfcAdvancedBrep` that is drawn from
//! behind. Its whole rim has to run the wrong way beside its neighbours. Once it is turned,
//! all flat faces that it hangs together with in the file have to agree with their loops, and
//! have to look out of the box round the solid. Everything else stays as it is drawn.
//! `issue_16094_face_direction_box.rs` is about that box.

#[path = "fixtures/advanced_solid.rs"]
#[allow(dead_code)] // Several test files share it, and none uses all of it.
mod solid;
#[path = "fixtures/advanced_plate.rs"]
#[allow(dead_code)]
mod plate;
use plate::{assert_cut, assert_drawn, back, looks, one_recess, open_and_volume, parts, rect, top, up_in, Corners, Place, Plate, BESIDE, DEEP, LEVELS, LID, PLATE};
use solid::{reversed, Bound, Round, Senses, Solid, NO_FACE};

/// A plate with a recess and `outline` on the rim of its top, and the sense of both sides.
fn plate_on(outline: &Corners, [over, under]: [bool; 2]) -> Plate {
    let mut plate = Plate::new(outline, &[]);
    plate.solid.faces.remove(plate.drum);
    let down = plate.solid.level(0., false);
    let edges = plate.solid.polygon(&back(outline.iter().map(|&[x, y, _]| [x, y, 0.]).collect()));
    plate.solid.filled(down, &edges, under);
    let edges = plate.solid.polygon(outline);
    plate.solid.filled(plate.top, &edges, over);
    plate.recess(LID, &[]);
    plate
}

/// Leaves out the floor of the recess that was added last: no face on an offset surface is
/// drawn. The solid is open then, and turning it outward as a whole would hide nothing.
fn without_floor(plate: &mut Plate, place: Place) {
    // A recess adds four walls, its floor and its lid.
    let floor = plate.solid.faces.len() - 2;
    plate.solid.faces.remove(floor);
    let ground = plate.solid.level(0., true);
    let surface = plate.solid.add(&format!("IFCOFFSETSURFACE(#{ground},0.5,.F.)"));
    plate.face(surface, &rect(place, DEEP));
}

/// Joining an opening to its outline, the triangulation drops a point of the outline that
/// lies on a straight line, or not, as the loops run one way or the other. Here the top
/// fills as it is drawn and not with its loops turned, and it keeps its opening. With a
/// larger outline beside it that is marked `.F.`, its own mark does not matter. That one has
/// no opening and is turned as well.
#[test]
fn issue_16094_turning_a_face_costs_it_no_opening() {
    const LARGER: Place = [0., 4., 4., 8.];
    let mut outline = rect(PLATE, 1.);
    outline.insert(1, [3., 0., 1.]);
    for start in [0, 2, 3, 4] {
        let mut outline = outline.clone();
        outline.rotate_left(start);
        let (what, plate) = (format!("an outline from point {start}"), plate_on(&outline, [false, true]));
        assert_cut(&what, plate.clone(), 10., 11.);
        assert_drawn(&what, plate, [10., -12.]);
        let (what, mut plate) = (format!("{what} beside a larger one"), plate_on(&outline, [true, true]));
        plate.block_under(LARGER);
        let edges = plate.solid.polygon(&rect(LARGER, 1.));
        plate.solid.filled(plate.top, &edges, false);
        assert_cut(&what, plate.clone(), 26., 27.);
        assert_drawn(&what, plate, [26., -28.]);
    }
}

/// Whether the top and the underside are right.
const SENSES: [[bool; 2]; 4] = [[false, true], [true, false], [false, false], [true, true]];

#[test]
fn issue_16094_both_sides_look_outward() {
    for senses in SENSES {
        assert_drawn(&format!("senses {senses:?}"), plate_on(&rect(PLATE, 1.), senses), [10., -12.]);
    }
}

/// In a copy that is mirrored all triangles are turned once more, so that it looks the same
/// way.
#[test]
fn issue_16094_a_mirrored_copy_looks_outward_too() {
    for senses in SENSES {
        let mesh = plate_on(&rect(PLATE, 1.), senses).bare().solid.drawn_mirrored();
        assert!(parts(&mesh).flatten().all(|p| p[0] <= 0.), "senses {senses:?}: the copy is not mirrored");
        let ([above, below], (open, volume)) = (looks(&mesh), open_and_volume(&mesh, false));
        assert!((above - 10.).abs() < 1e-5 && (below + 12.).abs() < 1e-5, "senses {senses:?}, mirrored: {above} and {below} m2 up");
        assert!(open == 0 && (volume - 11.).abs() < 1e-3, "senses {senses:?}, mirrored: {open} edges without a partner, {volume} m3");
    }
}

/// The underside and the wall beside it are both drawn from behind, so the edge between them
/// fits. Each of them clashes along its other three. Turning the two together would be right,
/// but neither clashes all round, and both stay.
#[test]
fn issue_16094_a_face_with_an_edge_that_fits_stays() {
    let outline = rect(PLATE, 1.);
    let mut plate = Plate::new(&outline, &[0]);
    plate.solid.faces.remove(plate.drum);
    let under = plate.solid.level(0., false);
    let edges = plate.solid.polygon(&back(rect(PLATE, 0.)));
    plate.solid.filled(under, &edges, false);
    let wall = plate.solid.plane([0., 0., 0.], [0., -1., 0.]);
    let edges = plate.solid.polygon(&[[0., 0., 0.], [4., 0., 0.], [4., 0., 1.], [0., 0., 1.]]);
    plate.solid.filled(wall, &edges, false);
    plate.face(plate.top, &outline);
    plate.recess(LID, &[]);
    assert_drawn("two faces beside each other", plate.clone(), [10., 12.]);
    for (kind, plate) in plate.both() {
        let drum = plate.drum > 0;
        let (open, _) = open_and_volume(&plate.solid.drawn(), drum);
        assert_eq!(open, 6, "{kind}: edges that run the same way");
    }
}

/// The underside is right and its plane is wrong, and it stands among walls that are drawn
/// from behind. Their seams fit, so none of them clashes all round, but the underside does.
/// Turned, it would fit them, and the top would not. Whatever the planes of the walls say,
/// it stays.
fn assert_an_underside_among_reversed_walls_stays(trimmed: bool) {
    for case in 0..8 {
        let [outward, same_sense, floor] = [1, 2, 4].map(|bit| case & bit != 0);
        let what = format!("axes outward: {outward}, same_sense: {same_sense}, trimmed planes: {trimmed}, a floor: {floor}");
        let outline = rect(PLATE, 1.);
        let mut plate = Plate::new(&outline, &[0, 1, 2, 3]);
        plate.solid.faces.remove(plate.drum);
        let under = plate.solid.level(0., true);
        plate.face(under, &back(rect(PLATE, 0.)));
        plate.solid.same_sense = same_sense;
        plate.reversed_walls(&outline, outward, trimmed);
        plate.solid.same_sense = true;
        plate.face(plate.top, &outline);
        plate.recess(LID, &[]);
        if !floor {
            without_floor(&mut plate, LID);
            let [above, below] = looks(&plate.clone().bare().solid.mesh());
            assert!((above - 10.).abs() < 1e-5 && (below + 12.).abs() < 1e-5, "{what}, turned outward: {above} and {below} m2 up");
        }
        assert_drawn(&what, plate, [10., -12.]);
    }
}

#[test]
fn issue_16094_a_right_face_among_reversed_walls_stays() {
    assert_an_underside_among_reversed_walls_stays(false);
}

/// The same with walls on a rectangle of their plane.
#[test]
fn issue_16094_a_right_face_among_reversed_trimmed_walls_stays() {
    assert_an_underside_among_reversed_walls_stays(true);
}

/// Everything but the underside is drawn from behind. Turned, the underside would fit all the
/// rest and the solid would be inside out. It stays.
#[test]
fn issue_16094_a_right_face_of_a_solid_inside_out_stays() {
    let outline = rect(PLATE, 1.);
    let mut plate = Plate::new(&outline, &[0, 1, 2, 3]);
    plate.solid.senses = Senses::Behind;
    plate.walls(&outline, 0., 1., &[]);
    plate.face(plate.top, &outline);
    plate.recess(LID, &[]);
    assert_drawn("all but the underside", plate, [-10., -12.]);
}

/// A round plate, and round walls whose `SameSense` is wrong. Its underside is right and
/// stays. Between right walls the underside is wrong and is turned. At the lowest level such
/// a plate gets no opening.
#[test]
fn issue_16094_an_underside_between_round_walls_looks_down() {
    const OPENING: Place = [1.5, 0.2, 3.5, 1.2];
    // No corner lies near an axis, where what is rounded off would part the rims.
    let corners = [(4.5, 0.7), (2.5, 2.7), (0.5, 0.7), (2.5, -1.3)];
    for (walls, under) in [(false, true), (true, false)] {
        for case in 2..10 {
            let (floor, quality) = (walls || case % 2 == 0, LEVELS[case / 2]);
            let what = format!("right walls: {walls}, a floor: {floor}, {quality:?}");
            let mut solid = Solid::new();
            solid.quality = quality;
            let [low, high] = [0., 1.].map(|z| solid.ring(z, &corners, vec![Some((2.5, 0.7, 2.)); 4]));
            solid.same_sense = walls;
            solid.walls(&low, &high, false, Round::Cylinder);
            solid.same_sense = true;
            let (down, top) = (solid.level(0., true), solid.level(1., true));
            solid.filled(down, &reversed(&low.edges), under);
            solid.filled(top, &high.edges, true);
            let mut plate = Plate { solid, top, drum: 0 };
            plate.recess(OPENING, &[]);
            if !floor {
                without_floor(&mut plate, OPENING);
            }
            let mesh = plate.solid.drawn();
            let [above, below] = looks(&mesh);
            assert!(above > 10. && (above + 2. + below).abs() < 1e-5, "{what}: {above} and {below} m2 up");
            let (open, _) = open_and_volume(&mesh, false);
            assert!(walls == (open == 0), "{what}: {open} edges without a partner");
        }
    }
}

/// A face that is missing may be the one that decides, so nothing is turned in its solid, not
/// even in another piece. No face on an offset surface is drawn.
#[test]
fn issue_16094_a_face_that_is_not_drawn_keeps_all_others() {
    let mut plate = plate_on(&rect(PLATE, 1.), [false, true]);
    plate.walls(&rect(BESIDE, 1.), 0., 1., &[]);
    let over = plate.solid.level(1., true);
    plate.face(over, &rect(BESIDE, 1.));
    let ground = plate.solid.level(0., false);
    let surface = plate.solid.add(&format!("IFCOFFSETSURFACE(#{ground},0.5,.F.)"));
    plate.face(surface, &back(rect(BESIDE, 0.)));
    assert_drawn("on an offset surface", plate, [-4., -12.]);
}

/// The corners of a face lie on one line. It is drawn without any area, which is no better
/// than a face that is missing.
#[test]
fn issue_16094_a_face_without_area_keeps_all_others() {
    let mut plate = plate_on(&rect(PLATE, 1.), [false, true]);
    let line = vec![[6., 0., 3.], [7., 0., 3.], [8., 0., 3.]];
    for line in [line.clone(), back(line)] {
        let plane = plate.solid.level(3., true);
        plate.face(plane, &line);
    }
    assert_drawn("on a line", plate, [-10., -12.]);
}

/// The list of faces has a gap (`$`).
#[test]
fn issue_16094_a_face_that_the_shell_leaves_out_keeps_all_others() {
    let mut plate = plate_on(&rect(PLATE, 1.), [false, true]);
    plate.solid.faces.push(NO_FACE);
    assert_drawn("a gap in the list", plate, [-10., -12.]);
}

/// An edge of another block ends at a vertex that its loops do not go on from, though it lies in
/// the same place. The loops prove nothing then.
#[test]
fn issue_16094_a_loop_with_a_gap_keeps_all_faces() {
    for torn in [false, true] {
        let mut plate = plate_on(&rect(PLATE, 1.), [false, true]);
        let corners = rect(BESIDE, 1.);
        plate.solid.another_edge([corners[0], corners[1]], torn);
        plate.block_under(BESIDE);
        let over = plate.solid.level(1., true);
        plate.face(over, &corners);
        // The block has 6 square metres on either side.
        assert_drawn(&format!("torn: {torn}"), plate, [if torn { -4. } else { 16. }, -18.]);
    }
}

/// The top or the underside has a loop that runs to and fro on a line, and once more the other
/// way round. It bounds nothing, and nobody knows what its edges hold together.
#[test]
fn issue_16094_a_loop_without_area_keeps_all_faces() {
    for (z, mark) in [(1., false), (0., true)] {
        let mut plate = plate_on(&rect(PLATE, 1.), [false, true]);
        // The underside is the first face of `plate_on` after the walls, and the top follows.
        plate.solid.faces.remove(plate.drum + if z == 1. { 5 } else { 4 });
        let outline = if z == 1. { rect(PLATE, 1.) } else { back(rect(PLATE, 0.)) };
        let line = vec![[0.25, 0.5, z], [0.5, 0.5, z], [0.75, 0.5, z]];
        let plane = if z == 1. { plate.top } else { plate.solid.level(0., false) };
        let loops = [(outline, Bound::Outline, mark), (line.clone(), Bound::Hole, true), (back(line), Bound::Hole, true)];
        let loops = loops.map(|(corners, bound, mark)| (plate.solid.polygon(&corners), bound, mark));
        plate.solid.marked(plane, &loops);
        for (kind, plate) in plate.both() {
            let [above, _] = looks(&plate.solid.drawn());
            assert!((above + 10.).abs() < 1e-5, "the line is at {z}, {kind}: {above} m2 up in the top");
        }
    }
}

/// The plate reaches the box only with two walls, as a larger block stands beside it. On planes
/// these say that its underside is wrong. Drawn flat on a surface that is not, they say nothing.
#[test]
fn issue_16094_a_face_on_a_curved_surface_is_no_witness() {
    const LARGE: Place = [-1., 5., 3.5, 8.];
    for curved in [false, true] {
        let mut plate = Plate::new(&rect(PLATE, 1.), &[0, 1]);
        plate.solid.faces.remove(plate.drum);
        let (under, edges) = (plate.solid.level(0., false), plate.solid.polygon(&back(rect(PLATE, 0.))));
        plate.solid.filled(under, &edges, false);
        for (from, to) in [([0., 0.], [4., 0.]), ([4., 0.], [4., 3.])] {
            let [[x0, y0], [x1, y1]] = [from, to];
            let plane = plate.solid.plane([x0, y0, 0.], [y1 - y0, x0 - x1, 0.]);
            let surface = if curved { plate.solid.add("IFCCONICALSURFACE(#7,1.,0.5)") } else { plane };
            plate.face(surface, &vec![[x0, y0, 0.], [x1, y1, 0.], [x1, y1, 1.], [x0, y0, 1.]]);
        }
        plate.face(plate.top, &rect(PLATE, 1.));
        plate.recess(LID, &[]);
        plate.walls(&rect(LARGE, 2.), -1., 2., &[]);
        let (low, high) = (plate.solid.level(-1., false), plate.solid.level(2., true));
        plate.face(low, &back(rect(LARGE, -1.)));
        plate.face(high, &rect(LARGE, 2.));
        let (what, [above, below]) = (format!("curved: {curved}"), looks(&plate.bare().solid.drawn()));
        let expected = if curved { 12. } else { -12. };
        assert!((above - 10.).abs() < 1e-5 && (below - expected).abs() < 1e-5, "{what}: {above} and {below} m2 up");
    }
}

/// One face on two blocks. Its larger region is drawn from behind. The smaller one is right,
/// and the walls below it are not. One direction for both would turn a right region.
#[test]
fn issue_16094_a_region_that_is_right_keeps_its_face() {
    const LARGE: Place = [0., 4., 2., 5.];
    const SMALL: Place = [3., 4., 4., 5.];
    for opening in [false, true] {
        let mut plate = one_recess();
        plate.walls(&rect(LARGE, 1.), 0., 1., &[]);
        let under = plate.solid.level(0., false);
        plate.face(under, &back(rect(LARGE, 0.)));
        if opening {
            let place = [0.5, 4.25, 1.5, 4.75];
            plate.walls(&back(rect(place, 0.)), 0., DEEP, &[]);
            let ceiling = plate.solid.level(DEEP, false);
            plate.face(ceiling, &back(rect(place, DEEP)));
            plate.face(under, &rect(place, 0.));
        }
        plate.reversed_walls(&rect(SMALL, 1.), true, false);
        let under = plate.solid.level(0., false);
        plate.face(under, &back(rect(SMALL, 0.)));
        let [large, small] = [LARGE, SMALL].map(|place| plate.solid.polygon(&rect(place, 1.)));
        let plane = plate.solid.level(1., true);
        plate.solid.marked(plane, &[(large, Bound::Outline, false), (small, Bound::Outline, true)]);
        for (kind, plate) in plate.both() {
            let mesh = plate.solid.drawn();
            let got = [(PLATE, 1.), (PLATE, 0.), (LARGE, 1.), (LARGE, 0.), (SMALL, 1.), (SMALL, 0.)].map(|(place, z)| up_in(&mesh, place, z));
            let expected = [10., -12., -2., if opening { -1.5 } else { -2. }, 1., -1.];
            let same = (0..6).all(|k| (got[k] - expected[k]).abs() < 1e-5);
            assert!(same, "an opening in the same piece: {opening}, {kind}: {got:?} m2 up, not {expected:?}");
        }
    }
}

/// Squares of a few micrometres beside the plate, where a triangle looks up whichever way
/// its outline runs. The plate keeps its opening, and the small top stays as it is: eight
/// triangles that look up, with its hole left empty.
#[test]
fn issue_16094_a_tiny_outline_costs_no_opening_and_is_not_turned() {
    let [out, hole] = [[0., 8.], [2., 6.]].map(|[low, high]: [f64; 2]| [low * 1e-6, 4. + low * 1e-6, high * 1e-6, 4. + high * 1e-6]);
    for lid in [true, false] {
        let mut plate = Plate::new(&rect(PLATE, 1.), &[]).bare();
        plate.face(plate.top, &rect(PLATE, 1.));
        plate.recess(LID, &[]);
        plate.block_under(out);
        let mut loops = vec![(plate.solid.polygon(&rect(out, 1.)), Bound::Outline, false)];
        if lid {
            plate.recess(hole, &[]);
        } else {
            // The same hole as a bound of its face, which is not cut then.
            plate.walls(&back(rect(hole, 1.)), DEEP, 1., &[]);
            let floor = plate.solid.level(DEEP, true);
            plate.face(floor, &rect(hole, DEEP));
            loops.push((plate.solid.polygon(&back(rect(hole, 1.))), Bound::Hole, true));
        }
        plate.solid.marked(plate.top, &loops);
        assert_drawn(&format!("a lid: {lid}"), plate.clone(), [10., -12.]);
        let mesh = plate.solid.drawn();
        let small: Vec<_> = parts(&mesh).filter(|t| t.iter().all(|p| p[1] > 3.5 && p[2] == 1.)).collect();
        let areas: Vec<f64> = small.iter().map(|[a, b, c]| 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]))).collect();
        assert!(areas.len() == 8 && areas.iter().all(|&area| area > 0.), "a lid: {lid}: small triangles {areas:?}");
        // 48 square micrometres, less what f32 rounds off.
        assert!((areas.iter().sum::<f64>() - 4.8e-11).abs() < 4e-12, "a lid: {lid}: small triangles {areas:?}");
        // All of them look up, so a point within one lies on the left of its three sides.
        let places = (1..4).flat_map(|i| (1..4).map(move |j| [hole[0] + 1e-6 * f64::from(i), hole[1] + 1e-6 * f64::from(j)]));
        for [x, y] in places {
            let left = |[a, b]: [[f64; 3]; 2]| (b[0] - a[0]) * (y - a[1]) - (b[1] - a[1]) * (x - a[0]) > 0.;
            let over = small.iter().filter(|[a, b, c]| left([*a, *b]) && left([*b, *c]) && left([*c, *a]));
            assert_eq!(over.count(), 0, "a lid: {lid}: triangles over the hole at {x}, {y}");
        }
    }
}

/// A box that stands on the edge of the plate. Four faces meet there, and the box is a
/// piece of its own.
fn beside_a_box(plate: &mut Plate, plane: usize, senses: Senses) {
    const BOX: Place = [4., 0., 4.5, 3.];
    plate.solid.group += 1;
    plate.solid.senses = senses;
    plate.walls(&rect(BOX, 2.), 1., 2., &[]);
    let over = plate.solid.level(2., true);
    plate.face(over, &rect(BOX, 2.));
    plate.face(plane, &back(rect(BOX, 1.)));
}

/// The box names the plane of the top, which says the wrong thing about its underside. That
/// one is drawn right, although the senses do not hold for the plate.
#[test]
fn issue_16094_a_right_face_of_another_piece_stays() {
    let mut plate = Plate::new(&rect(PLATE, 1.), &[]);
    plate.face(plate.top, &rect(PLATE, 1.));
    plate.walls(&back(rect(LID, 1.)), DEEP, 1., &[]);
    let floor = plate.solid.level(DEEP, true);
    plate.face(floor, &rect(LID, DEEP));
    let edges = plate.solid.polygon(&back(rect(LID, 1.)));
    plate.solid.filled(plate.top, &edges, false);
    let plane = plate.top;
    beside_a_box(&mut plate, plane, Senses::Backward);
    for (kind, plate) in plate.both() {
        let (up, down) = top(&plate.solid.drawn());
        assert!((up - 10.).abs() < 1e-5 && (down - 1.5).abs() < 1e-5, "{kind}: {up} m2 up and {down} m2 down, not 10 and 1.5");
    }
}

/// An edge that four triangles use does not say which of them belong together. The top stays
/// as it was drawn.
#[test]
fn issue_16094_an_edge_that_four_triangles_use_proves_nothing() {
    let mut four = plate_on(&rect(PLATE, 1.), [false, true]);
    let plane = four.solid.level(1., false);
    beside_a_box(&mut four, plane, Senses::Wrong);
    assert_drawn("an edge with four uses", four, [-11.5, -12.]);
}

/// The rim of a top between round walls has as many corners as the level of detail gives it.
#[test]
fn issue_16094_a_face_beside_round_walls_is_turned_at_every_level() {
    for round in [Round::Cylinder, Round::Revolution] {
        let mut fewer = 0;
        for quality in LEVELS {
            let mut solid = Solid::new();
            solid.quality = quality;
            let (low, high) = (solid.square(0., 2., 0.5), solid.square(1., 2., 0.5));
            solid.walls(&low, &high, false, round);
            let (under, top) = (solid.level(0., false), solid.level(1., true));
            solid.filled(under, &reversed(&low.edges), true);
            solid.filled(top, &high.edges, false);
            let mut plate = Plate { solid, top, drum: 0 };
            plate.recess([-1., -0.5, 1., 0.5], &[]);
            let mesh = plate.solid.drawn();
            let triangles = parts(&mesh).filter(|t| t.iter().all(|p| p[2] == 1.)).count();
            assert!(triangles > fewer, "{round:?}, {quality:?}: {triangles} triangles in the top after {fewer}");
            fewer = triangles;
            let ([above, below], (open, volume)) = (looks(&mesh), open_and_volume(&mesh, false));
            assert!(above > 13. && (above + 2. + below).abs() < 1e-5, "{round:?}, {quality:?}: {above} and {below} m2 up");
            assert_eq!(open, 0, "{round:?}, {quality:?}: edges that run the same way");
            assert!((volume - above - 1.).abs() < 1e-3, "{round:?}, {quality:?}: {volume} m3");
        }
    }
}

/// An octahedron beside the plate, every second face drawn from behind, so that all its edges
/// clash and all its faces do so all round. None lies in a side of the box. It stays as it is
/// drawn, whichever face comes first.
#[test]
fn issue_16094_a_piece_that_clashes_everywhere_stays() {
    let centre = [2., -3., 0.5];
    let mut faces = Vec::new();
    for (i, [ex, ey]) in [[1., 1.], [-1., 1.], [-1., -1.], [1., -1.]].into_iter().enumerate() {
        let [x, y, z] = centre;
        let round = [[x + 0.4, y, z], [x, y + 0.4, z], [x - 0.4, y, z], [x, y - 0.4, z]];
        let (from, to) = (round[i], round[(i + 1) % 4]);
        faces.push((vec![from, to, [x, y, z + 0.4]], [ex, ey, 1.], i % 2 == 0));
        faces.push((vec![to, from, [x, y, z - 0.4]], [ex, ey, -1.], i % 2 == 1));
    }
    for start in 0..8 {
        let mut plate = one_recess().bare();
        let mut others = std::mem::take(&mut plate.solid.faces);
        for k in 0..8 {
            let (ring, normal, behind) = &faces[(start + k) % 8];
            let (plane, edges) = (plate.solid.plane(ring[0], *normal), plate.solid.polygon(ring));
            plate.solid.filled(plane, &edges, !behind);
        }
        plate.solid.faces.append(&mut others);
        let mesh = plate.solid.drawn();
        assert_eq!(open_and_volume(&mesh, false).0, 12, "from face {start}: edges that run the same way");
        let mut seen = 0;
        for [a, b, c] in parts(&mesh).filter(|t| t.iter().all(|p| p[1] < -2.)) {
            let away = [0, 1, 2].map(|axis| (a[axis] + b[axis] + c[axis]) / 3. - centre[axis]);
            let [u, v] = [b, c].map(|p| [0, 1, 2].map(|axis| p[axis] - a[axis]));
            let normal = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
            let outward = (0..3).map(|axis| normal[axis] * away[axis]).sum::<f64>() > 0.;
            // Beside a face from behind each of its neighbours has one sign less or more.
            let behind = away.iter().product::<f64>() > 0.;
            assert!(outward != behind, "from face {start}: the face towards {away:?} is turned");
            seen += 1;
        }
        assert_eq!(seen, 8, "from face {start}: faces");
    }
}
