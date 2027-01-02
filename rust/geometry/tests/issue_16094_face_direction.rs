// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #16094: which way the plane faces of an `IfcAdvancedBrep` look once its openings are
//! cut. Most tests look at the faces as they are drawn: a closed solid is turned outward
//! as a whole later on, which would hide a face that looks the wrong way.

#[path = "fixtures/advanced_solid.rs"]
#[allow(dead_code)] // Several test files share it, and none uses all of it.
mod solid;
#[path = "fixtures/advanced_plate.rs"]
#[allow(dead_code)]
mod plate;
use plate::{assert_cut, assert_drawn, assert_uncut, back, one_recess, parts, rect, Corners, Place, Plate, BESIDE, LID, PLATE};
use solid::{Bound, Senses};

/// How a file gives the two sides of a window frame.
#[derive(Clone, Copy, Debug)]
struct Sides {
    senses: Senses,
    /// The axes of their planes point into the frame.
    inward: bool,
    same_sense: bool,
    /// A post stands in the first opening, both its ends with this mark.
    post: Option<bool>,
}

/// As the exporter writes them: the outline of a side is a lone `IfcFaceBound` marked
/// `.F.`, though its edges already run the right way.
const SIDES: Sides = Sides { senses: Senses::Wrong, inward: false, same_sense: true, post: None };
const POST: Place = [0.8, 0.8, 1.2, 1.3];

/// A frame two panes wide. Both sides are filled, and each opening has a lid on either side.
fn frame(sides: Sides) -> Plate {
    let outline = &rect(PLATE, 1.);
    let mut frame = Plate::new(outline, &[]);
    frame.solid.faces.truncate(frame.drum);
    frame.solid.senses = sides.senses;
    frame.walls(outline, 0., 1., &[]);
    let (top, under) = (frame.solid.level(1., !sides.inward), frame.solid.level(0., sides.inward));
    let ends = |frame: &mut Plate, place: &Corners, opening: bool, mark: bool| {
        frame.solid.same_sense = sides.same_sense;
        for (plane, z) in [(top, 1.), (under, 0.)] {
            let ring: Corners = place.iter().map(|&[x, y, _]| [x, y, z]).collect();
            let ring = if opening == (plane == top) { back(ring) } else { ring };
            let edges = frame.solid.polygon(&ring);
            frame.solid.filled(plane, &edges, mark);
        }
        frame.solid.same_sense = true;
    };
    ends(&mut frame, outline, false, false);
    for place in [[0.5, 0.5, 1.5, 2.5], [2., 0.5, 3.5, 2.5]] {
        frame.walls(&back(rect(place, 1.)), 0., 1., &[]);
        ends(&mut frame, &rect(place, 1.), true, true);
    }
    if let Some(mark) = sides.post {
        frame.walls(&rect(POST, 1.), 0., 1., &[]);
        ends(&mut frame, &rect(POST, 1.), false, mark);
    }
    frame
}

/// An outline with a wrong sense is drawn from behind and is turned. A post that stands in
/// an opening is a piece of its own. It looks outward as well, however it was given.
#[test]
fn issue_16094_a_side_with_a_wrong_sense_faces_outward() {
    for (post, area) in [(None, 7.), (Some(false), 7.2), (Some(true), 7.2)] {
        let (what, plate) = (format!("the mark of a post: {post:?}"), frame(Sides { post, ..SIDES }));
        assert_drawn(&what, plate.clone(), [area, -area]);
        assert_cut(&what, plate, area, area);
    }
}

/// What the planes say about a direction does not matter, whether the sides are wrong or right.
#[test]
fn issue_16094_the_planes_have_no_say() {
    for senses in [Senses::Wrong, Senses::Forward, Senses::Backward] {
        for (inward, same_sense) in [(false, true), (true, true), (false, false), (true, false)] {
            let sides = Sides { senses, inward, same_sense, post: None };
            let plate = frame(sides);
            assert_drawn(&format!("{sides:?}"), plate.clone(), [7., -7.]);
            assert_cut(&format!("{sides:?}"), plate, 7., 7.);
        }
    }
}

/// Two blocks in one shell with their tops on one plane.
#[derive(Clone, Copy, Debug)]
struct Blocks {
    /// The marks of the two outlines, whose edges run the right way.
    marks: [bool; 2],
    one_face: bool,
    /// The second block has a recess as well.
    both_open: bool,
    same_sense: bool,
}

impl Blocks {
    fn plate(self) -> Plate {
        let mut plate = Plate::new(&rect(PLATE, 1.), &[]);
        plate.block_under(BESIDE);
        plate.solid.same_sense = self.same_sense;
        let places = [PLATE, BESIDE].map(|place| plate.solid.polygon(&rect(place, 1.)));
        let outlines: Vec<_> = places.into_iter().zip(self.marks).map(|(edges, mark)| (edges, Bound::Outline, mark)).collect();
        for face in outlines.chunks(if self.one_face { 2 } else { 1 }) {
            plate.solid.marked(plate.top, face);
        }
        plate.recess(LID, &[]);
        if self.both_open {
            plate.recess([1., 4.5, 2., 5.5], &[]);
        }
        plate
    }
}

/// Each block is judged by itself, and its top looks up, whether an opening was cut there or
/// not. One face for both is of two regions. It looks the way it was drawn.
#[test]
fn issue_16094_a_top_looks_up_unless_it_is_of_two_regions() {
    for case in 0..32 {
        let [first, second, one_face, both_open, same_sense] = [1, 2, 4, 8, 16].map(|bit| case & bit != 0);
        let blocks = Blocks { marks: [first, second], one_face, both_open, same_sense };
        let area = if both_open { 15. } else { 16. };
        let expected = if first || !one_face { area } else { -area };
        assert_drawn(&format!("{blocks:?}"), blocks.plate(), [expected, -18.]);
    }
}

/// A triangle seen from above, its corners in order.
type Flat = [[f64; 2]; 3];

/// The tops of `Blocks` as they were drawn before any face was turned (#16124): the plate with
/// its opening and the block without one, each drawn downward and upward.
const PLATE_TOP: [[Flat; 8]; 2] = [
    [
        [[0., 0.], [0., 3.], [1., 2.]],
        [[0., 0.], [1., 1.], [1., 2.]],
        [[0., 0.], [1., 1.], [4., 0.]],
        [[0., 3.], [1., 2.], [3., 2.]],
        [[0., 3.], [3., 2.], [4., 3.]],
        [[1., 1.], [3., 1.], [4., 0.]],
        [[3., 1.], [3., 2.], [4., 3.]],
        [[3., 1.], [4., 0.], [4., 3.]],
    ],
    [
        [[0., 0.], [0., 3.], [1., 1.]],
        [[0., 0.], [1., 1.], [3., 1.]],
        [[0., 0.], [3., 1.], [4., 0.]],
        [[0., 3.], [1., 1.], [1., 2.]],
        [[0., 3.], [1., 2.], [4., 3.]],
        [[1., 2.], [3., 2.], [4., 3.]],
        [[3., 1.], [3., 2.], [4., 0.]],
        [[3., 2.], [4., 0.], [4., 3.]],
    ],
];
const BLOCK_TOP: [[Flat; 2]; 2] = [
    [[[0., 4.], [0., 6.], [3., 4.]], [[0., 6.], [3., 4.], [3., 6.]]],
    [[[0., 4.], [0., 6.], [3., 6.]], [[0., 4.], [3., 4.], [3., 6.]]],
];

/// Turning has no say in how a face is divided: corners and diagonals are those that were
/// drawn when there was no turning.
#[test]
fn issue_16094_the_tops_are_divided_as_before() {
    for case in 0..16 {
        let [first, second, one_face, same_sense] = [1, 2, 4, 8].map(|bit| case & bit != 0);
        let blocks = Blocks { marks: [first, second], one_face, both_open: false, same_sense };
        let up = [first, if one_face { first } else { second }].map(usize::from);
        let mut stored: Vec<Flat> = PLATE_TOP[up[0]].iter().chain(&BLOCK_TOP[up[1]]).copied().collect();
        stored.sort_by(|a, b| a.partial_cmp(b).unwrap());
        for (kind, plate) in blocks.plate().both() {
            let mesh = plate.solid.drawn();
            let level = parts(&mesh).filter(|t| t.iter().all(|p| p[0] < 5. && p[2] == 1.));
            let mut drawn: Vec<Flat> = level.map(|t| t.map(|[x, y, _]| [x, y])).collect();
            drawn.iter_mut().for_each(|t| t.sort_by(|a, b| a.partial_cmp(b).unwrap()));
            drawn.sort_by(|a, b| a.partial_cmp(b).unwrap());
            assert_eq!(drawn, stored, "{blocks:?}, {kind}: other triangles");
        }
    }
}

/// The lid of a second recess lies on a plane of its own, so the faces would still cover
/// each other and nothing is cut. The top is marked `.F.` and stays as it was drawn too.
#[test]
fn issue_16094_a_solid_that_is_not_cut_turns_no_face() {
    let whole = rect(PLATE, 1.);
    let mut plate = Plate::new(&whole, &[]);
    let edges = plate.solid.polygon(&whole);
    plate.solid.filled(plate.top, &edges, false);
    plate.recess([0.5, 1., 1.5, 2.], &[]);
    plate.top = plate.solid.level(1., false);
    plate.recess([2., 1., 3., 2.], &[]);
    assert_drawn("one lid of two", plate, [-14., -12.]);
}

/// Two faces that name one plane in different senses lie on its two sides, and neither is
/// an opening in the other.
#[test]
fn issue_16094_faces_of_other_senses_are_not_on_one_side() {
    let whole = rect(PLATE, 1.);
    let mut lid = Plate::new(&whole, &[]);
    lid.face(lid.top, &whole);
    lid.solid.same_sense = false;
    lid.recess(LID, &[]);
    assert_uncut("a lid of the other sense", lid, 14.);
}

/// A block that stands on the height of the top, beside the plate, and names its plane in
/// the other sense. It says nothing about the lid, and the plate gets its opening.
#[test]
fn issue_16094_a_face_on_the_other_side_of_a_plane_costs_no_opening() {
    let mut plate = one_recess();
    let beside = [6., 0., 7., 1.];
    plate.walls(&rect(beside, 2.), 1., 2., &[]);
    let over = plate.solid.level(2., true);
    plate.face(over, &rect(beside, 2.));
    plate.solid.same_sense = false;
    plate.face(plate.top, &back(rect(beside, 1.)));
    assert_cut("a block beside it", plate, 10., 12.);
}
