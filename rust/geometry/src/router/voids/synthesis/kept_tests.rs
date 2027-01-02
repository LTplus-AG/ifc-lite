// SPDX-License-Identifier: MPL-2.0

//! One opening of 1 x 1 m in walls 0.4 m thick, asked as the cut asks.

use super::*;

fn boxed(x: [f64; 2], y: [f64; 2], z: [f64; 2]) -> Bounds {
    (Point3::new(x[0], y[0], z[0]), Point3::new(x[1], y[1], z[1]))
}

fn cutter((min, max): Bounds) -> CutterKind {
    CutterKind::Rectangular(min, max, Some(Vector3::y()))
}

fn wall() -> Mesh {
    GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(4.0, 0.4, 3.0))
}

/// The opening from `near` to `far`.
fn opening(near: f64, far: f64) -> Bounds {
    boxed([1.0, 2.0], [near, far], [1.0, 2.0])
}

fn context(openings: Vec<CutterKind>) -> VoidContext {
    let merged_openings = GeometryRouter::merge_rectangular_openings(&openings);
    VoidContext { openings, merged_openings, param: None, bool2d: None }
}

/// How many of the openings of the file stay as drawn. It is asked with them in
/// both orders, and in a host with an origin of its own.
#[track_caller]
fn count(host: &Mesh, mut file: Vec<CutterKind>) -> usize {
    let mut moved = host.clone();
    let origin = [1.0_f32, 0.25, 0.5];
    moved.origin = origin.map(f64::from);
    for (k, v) in moved.positions.iter_mut().enumerate() {
        *v -= origin[k % 3];
    }
    let mut ask = |host: &Mesh| {
        file.reverse();
        let all = context(file.clone());
        let marked = Execution::new(Default::default()).keep_cavities(host, &all).unwrap_or(all);
        let kept = |list: &[CutterKind]| list.iter().filter(|o| o.cutter().kept()).count();
        assert_eq!(kept(&marked.openings), kept(&marked.merged_openings));
        kept(&marked.openings)
    };
    let answers = [ask(host), ask(host), ask(&moved), ask(&moved)];
    assert!(answers.iter().all(|n| *n == answers[0]), "{answers:?}");
    answers[0]
}

fn alone(host: &Mesh, drawn: Bounds) -> bool {
    count(host, vec![cutter(drawn)]) == 1
}

/// Whether the opening from 0.1 to 0.3 m stays beside `others`.
#[track_caller]
fn beside(others: &[CutterKind]) -> bool {
    count(&wall(), [&[cutter(opening(0.1, 0.3))][..], others].concat()) == 1
}

/// (a) One flat face on each side. A plinth stands out by 20 mm on both.
#[test]
fn a_step_of_the_wall_over_the_opening_lets_it_through() {
    let mut host = wall();
    let (min, max) = boxed([0.0, 4.0], [-0.02, 0.42], [-1.5, 0.0]);
    host.merge(&GeometryRouter::make_box_mesh(min, max));
    for (z, stays) in [([1.0, 2.0], true), ([0.0, 1.0], true), ([-1.2, -0.2], true), ([-0.5, 0.5], false), ([-0.01, 1.0], false)] {
        assert_eq!(alone(&host, boxed([1.0, 2.0], [0.1, 0.3], z)), stays, "{z:?}");
    }
}

/// (a) It goes more than 1 mm into the wall. This one is 0.1 m thinner over the
/// opening than elsewhere, so a box can stand in front of it in the air.
#[test]
fn a_box_in_front_of_the_wall_goes_through() {
    let mut host = wall();
    let (min, max) = boxed([5.0, 6.0], [-0.1, 0.5], [0.0, 3.0]);
    host.merge(&GeometryRouter::make_box_mesh(min, max));
    for (near, far, stays) in [
        (-0.09, -0.01, false),
        (-0.09, 0.0, false),
        (-0.09, 0.0005, false),
        (-0.09, 0.0015, true),
        (0.3985, 0.49, true),
        (0.3995, 0.49, false),
        (0.41, 0.49, false),
        // 1.5 mm of wall in front, and none of it behind.
        (0.0015, 0.0025, false),
        (0.0015, 0.0035, true),
    ] {
        assert_eq!(alone(&host, opening(near, far)), stays, "from {near} to {far}");
    }
}

/// (a) An end of the wall that leans by 0.18 mm over its thickness is a third
/// face. One that leans by rounding isn't.
#[test]
fn a_leaning_end_of_the_wall_under_the_opening_lets_it_through() {
    for (steps, stays) in [(0.0, true), (1.0, true), (12.0, false)] {
        let mut host = wall();
        for p in host.positions.chunks_exact_mut(3).filter(|p| p[0] == 4.0 && p[1] > 0.2) {
            p[0] -= steps / 65536.0;
        }
        assert_eq!(alone(&host, boxed([3.0, 4.125], [0.1, 0.3], [1.0, 2.0])), stays, "{steps}");
    }
}

/// (b) Every opening that touches it is a box through both faces.
#[test]
fn a_neighbour_that_isnt_a_plain_hole_lets_it_through() {
    let aside = |x: f64, y: [f64; 2]| boxed([x, 3.0], y, [0.0, 2.1]);
    for (y, stays) in [
        ([-0.1, 0.5], true),
        ([0.0, 0.4], true),
        // Rounding, and it is opened by itself.
        ([0.00004, 0.39996], true),
        // As little, but taken for a recess. The film stays.
        ([0.0, 0.39996], false),
        ([0.0001, 0.3999], false),
        ([0.0005, 0.3995], false),
        ([-0.1, 0.2], false),
    ] {
        // Over its side, at it, and half a millimetre and 2 mm beside it.
        for (x, near) in [(1.5, true), (2.0, true), (2.0005, true), (2.002, false)] {
            assert_eq!(beside(&[cutter(aside(x, y))]), stays || !near, "{y:?} from {x}");
        }
    }
    let shaped = |x: f64| {
        let (min, max) = aside(x, [-0.1, 0.5]);
        CutterKind::NonRectangular(GeometryRouter::make_box_mesh(min, max), min, max, Some(Vector3::y()))
    };
    assert!(!beside(&[shaped(1.5)]) && beside(&[shaped(2.002)]));
    // One bad neighbour is enough, and so is the same opening once more.
    let (hole, cavity) = (cutter(aside(1.5, [-0.1, 0.5])), cutter(aside(1.75, [0.1, 0.3])));
    assert_eq!(count(&wall(), vec![cutter(opening(0.1, 0.3)), hole, cavity]), 0);
    assert_eq!(count(&wall(), vec![cutter(opening(0.1, 0.3)); 2]), 0);
}

/// (c) Its own depth leaves more than 1 mm at one end.
#[test]
fn an_opening_at_most_a_millimetre_short_goes_through() {
    for (near, far, stays) in [
        (0.1, 0.3, true),
        (0.0012, 0.3988, true),
        (0.0005, 0.38, true),
        (0.001, 0.399, false),
        (0.0005, 0.3995, false),
        (0.0, 0.4, false),
    ] {
        assert_eq!(alone(&wall(), opening(near, far)), stays, "from {near} to {far}");
    }
}

/// Two halves touch, so neither stays, and they are still merged into one box.
#[test]
fn two_halves_of_a_cavity_go_through_together() {
    let half = |x: [f64; 2]| cutter(boxed(x, [0.1, 0.3], [1.0, 2.0]));
    let file = vec![half([1.0, 1.5]), half([1.5, 2.0])];
    assert_eq!(context(file.clone()).merged_openings.len(), 1);
    assert_eq!(count(&wall(), file), 0);
}

/// Every order of the `file`.
fn orders(file: &[CutterKind]) -> Vec<Vec<CutterKind>> {
    let Some(last) = file.len().checked_sub(1) else { return vec![Vec::new()] };
    let shorter = orders(&file[..last]);
    let with_last = |order: &Vec<CutterKind>, at: usize| {
        let mut order = order.clone();
        order.insert(at, file[last].clone());
        order
    };
    shorter.iter().flat_map(|order| (0..=last).map(move |at| with_last(order, at))).collect()
}

/// No other opening is cut differently because one is kept: the boxes to cut and
/// their order are those of main, in every order of the file. Only the mark is
/// new. A second try, also of what a first cut left over, gets them without it.
#[test]
fn the_boxes_to_cut_are_the_same_whether_one_is_kept_or_not() {
    let step = 1.0 / 65536.0;
    let (near, far) = (2.0 * step, 0.4 - 2.0 * step);
    let part = |x: [f64; 2], y: [f64; 2], z: [f64; 2]| cutter(boxed(x, y, z));
    let (row, upper) = ([1.0, 2.0], [1.875, 3.125]);
    // A window a few steps short of the faces, in parts, and a recess behind the
    // last of them. What lies ahead of the first part joins it, or its area is open
    // anyway. Held back from merging it would leave that part to the second one.
    let ahead = part([1.0, 2.0], [near, 0.3], row);
    let window = [
        part([1.0, 2.0], [2.0 * near, far], row),
        part([1.875, 3.0], [2.0 * near, far], row),
        part([1.0, 3.0], [2.0 * near, far], upper),
        part([2.875, 4.0], [2.0 * near, far], upper),
        part([2.875, 4.0], [0.25, 0.5], upper),
    ];
    let seam = [part([1.0, 2.0], [3.0 * step, far], row), part([2.0, 3.0], [near, far], row), part([3.5, 3.75], [-0.1, 0.5], row)];
    // At the side of the window, and away from it. Each of these stays.
    let beside = part([0.5, 1.0], [0.1, 0.3], [1.25, 1.75]);
    let aside = part([0.25, 0.75], [0.1, 0.3], row);
    for (file, stay) in [
        ([&[ahead.clone()][..], &window].concat(), 0),
        ([&[ahead.clone()][..], &seam].concat(), 0),
        ([&[beside][..], &window[..4]].concat(), 1),
        ([&[ahead, aside][..], &seam].concat(), 1),
    ] {
        for file in orders(&file) {
            let drawn = context(file);
            let marked = Execution::new(Default::default()).keep_cavities(&wall(), &drawn);
            let Some(marked) = marked else { assert_eq!(stay, 0); continue };
            let bounds = |ctx: &VoidContext| ctx.merged_openings.iter().map(|o| o.cutter().bounds()).collect::<Vec<_>>();
            let marks = |list: &[CutterKind]| list.iter().filter(|o| o.cutter().kept()).count();
            assert_eq!(bounds(&marked), bounds(&drawn));
            assert!(marks(&marked.merged_openings) >= stay);
            if marks(&marked.merged_openings) == 0 {
                assert!(unmarked(&marked).is_none(), "nothing differs from main");
                continue;
            }
            let all: Vec<_> = (0..drawn.merged_openings.len()).collect();
            let left = VoidContext::residual(&marked.merged_openings, &all).unwrap();
            for again in [&marked, &left].map(|ctx| unmarked(ctx).unwrap()) {
                assert_eq!((bounds(&again), marks(&again.merged_openings)), (bounds(&drawn), 0));
            }
        }
    }
    // A cavity by itself gets no second try.
    let alone = context(vec![cutter(opening(0.1, 0.3))]);
    let alone = Execution::new(Default::default()).keep_cavities(&wall(), &alone).unwrap();
    assert!(unmarked(&alone).is_none());
}

/// Merging never joins an opening that is kept with others while any of it still
/// has cover: two boxes through both faces, at every place on a grid that shares
/// the edges of the cavity. A change of the merging rule must not break this.
#[test]
fn a_cavity_is_never_joined_while_cover_is_left() {
    let (host, execution, step) = (wall(), Execution::new(Default::default()), 1.0 / 65536.0);
    let cavity = opening(0.1, 0.3);
    let spans = [[0.5, 1.0], [0.5, 1.5], [0.5, 2.0], [1.0, 1.5], [1.0, 2.0], [1.5, 2.0]];
    let mut holes = Vec::new();
    for x in spans {
        for z in spans {
            // As drawn, and after it is lengthened by itself.
            holes.extend([[-0.1, 0.5], [4.0 * step, 0.4 - 2.0 * step]].map(|y| boxed(x, y, z)));
        }
    }
    let (mut covered, mut joined) = (0, 0);
    for a in &holes {
        for b in &holes {
            let open = |x: f64, z: f64| [a, b].iter().any(|(lo, hi)| lo.x < x && x < hi.x && lo.z < z && z < hi.z);
            let cover = [[1.25, 1.25], [1.25, 1.75], [1.75, 1.25], [1.75, 1.75]].iter().any(|[x, z]| !open(*x, *z));
            for file in [[cavity, *a, *b], [*a, *b, cavity]] {
                let marked = execution.keep_cavities(&host, &context(file.map(cutter).to_vec())).unwrap();
                let stays = marked.merged_openings.iter().any(|o| o.cutter().kept() && o.cutter().bounds() == cavity);
                assert!(stays || !cover, "{file:?}");
                covered += usize::from(cover);
                joined += usize::from(!stays);
            }
        }
    }
    assert!(covered > 0 && joined > 0, "{covered} with cover, {joined} joined");
}

/// Neither end of a kept opening is moved, whichever corner the triangles of the
/// wall list first. The front of this wall slopes by 1 in 64, and 1 m beside the
/// opening it is level with its end. An opening that isn't kept is pulled back
/// by 1 mm for that, if the corner listed first lies there.
#[test]
fn both_ends_of_a_kept_opening_stay_where_they_are_drawn() {
    let mut host = GeometryRouter::make_box_mesh(Point3::origin(), Point3::new(4.0, 0.25, 3.0));
    for p in host.positions.chunks_exact_mut(3).filter(|p| p[0] == 4.0 && p[1] == 0.0) {
        p[1] = -0.0625;
    }
    let cavity = opening(0.0, 0.1875);
    let hole = boxed([1.75, 2.25], [-0.125, 0.375], [1.25, 1.75]);
    let drawn = GeometryRouter::make_box_mesh(cavity.0, cavity.1);
    for first in 0..3 {
        assert_eq!(count(&host, vec![cutter(cavity), cutter(hole)]), 1, "corner {first}");
        for along in [Vector3::y(), -Vector3::y()] {
            let cut = GeometryRouter::extend_or_keep_opening_mesh(&drawn, &host, along, true);
            assert_eq!(cut.positions, drawn.positions, "corner {first}, along {along:?}");
        }
        for triangle in host.indices.chunks_exact_mut(3) {
            triangle.rotate_left(1);
        }
    }
}

/// The opening itself carries the answer through every change of frame and into
/// what a cut leaves over. None of them asks the wall again.
#[test]
fn the_answer_goes_with_the_opening() {
    let execution = Execution::new(Default::default());
    let hole = cutter(boxed([3.0, 3.5], [-0.1, 0.5], [1.0, 2.0]));
    let all = execution.keep_cavities(&wall(), &context(vec![cutter(opening(0.1, 0.3)), hole])).unwrap();
    let answers = |ctx: &VoidContext| ctx.merged_openings.iter().map(|o| o.cutter().kept()).collect::<Vec<_>>();
    assert_eq!(answers(&all), [true, false]);
    assert_eq!(answers(&all.relativized_by([1.0, 2.0, 3.0])), [true, false]);
    assert_eq!(answers(&VoidContext::residual(&all.merged_openings, &[0]).unwrap()), [true]);
    assert_eq!(answers(&all.without(&[false, true])), [true]);
    assert_eq!(answers(&unmarked(&all).unwrap()), [false, false]);

    // A wall turned by 30 degrees, whose openings are boxes only in its frame.
    let (sin, cos) = 30_f64.to_radians().sin_cos();
    let turned = |mut mesh: Mesh| {
        for p in mesh.positions.chunks_exact_mut(3) {
            let (x, y) = (f64::from(p[0]), f64::from(p[1]));
            (p[0], p[1]) = ((x * cos - y * sin) as f32, (x * sin + y * cos) as f32);
        }
        mesh
    };
    let along = Vector3::new(-sin, cos, 0.0);
    let boxes = [opening(0.1, 0.3), boxed([3.0, 3.5], [-0.1, 0.5], [1.0, 2.0])].map(|(min, max)| {
        let mesh = turned(GeometryRouter::make_box_mesh(min, max));
        let frame = crate::router::voids::geom::infer_opening_frame(&mesh, Some(&along)).unwrap();
        CutterKind::DiagonalRectangular(mesh, frame)
    });
    let host = turned(wall());
    let all = execution.keep_cavities(&host, &context(boxes.to_vec())).unwrap();
    assert_eq!(answers(&all), [true, false]);
    let (axes, center, _) = execution.wall_frame(&host, &all).unwrap();
    let local = openings_in_frame(&all, &axes, center).unwrap();
    assert!(matches!(local.openings[..], [CutterKind::Cavity(..), CutterKind::Rectangular(..)]));
}
