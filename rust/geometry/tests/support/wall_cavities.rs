// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Walls and slabs with openings that end inside them (#16102), as IFC text in
//! metres, and the volume each of them has to keep. That comes from the drawn
//! dimensions alone.

#![allow(dead_code)] // no test uses all of it

use std::fmt::Write;

/// `[from, to]` along the wall, through it and up.
pub type Box3 = [[f64; 2]; 3];

/// Rounding to the 15 um cut grid moves each element by about 0.1 l.
pub const ROUNDING: f64 = 0.0003;
pub const TURNS: [f64; 3] = [0.0, 17.0, 90.0];

/// Passes both faces of a wall of 0.4 m and overlaps [`CAVITY`] by 50 mm.
pub const HOLE: Box3 = [[1.95, 2.95], [-0.05, 0.45], [0.0, 2.1]];
/// 1 x 2 m and 0.2 m deep, with 0.1 m of wall in front and behind.
pub const CAVITY: Box3 = [[1.0, 2.0], [0.1, 0.3], [0.02, 2.02]];

/// The direction a prism is extruded in, and the axes its outline is drawn in.
#[derive(Clone, Copy)]
enum Out {
    /// Through the wall. Outline as (up, along).
    Through,
    /// Upwards. Outline as (along, through).
    Up,
    /// Along the wall. Outline as (through, up).
    Along,
}

/// `#id+7` becomes the shape of a prism, `#id+5` its solid. The first ring is
/// the outline, the others are holes in it.
fn prism(ifc: &mut String, id: u32, out: Out, rings: &[&[[f64; 2]]], [low, high]: [f64; 2]) {
    let mut curves = Vec::new();
    for (k, ring) in rings.iter().enumerate() {
        let first = id + 10 + 15 * k as u32;
        let mut corners = String::new();
        for (i, [u, v]) in ring.iter().enumerate() {
            writeln!(ifc, "#{}=IFCCARTESIANPOINT(({u:?},{v:?}));", first + i as u32).unwrap();
            write!(corners, "#{},", first + i as u32).unwrap();
        }
        writeln!(ifc, "#{}=IFCPOLYLINE(({corners}#{first}));", first + 14).unwrap();
        curves.push(format!("#{}", first + 14));
    }
    let (kind, holes) = match &curves[1..] {
        [] => ("CLOSEDPROFILEDEF", String::new()),
        holes => ("PROFILEDEFWITHVOIDS", format!(",({})", holes.join(","))),
    };
    let (at, axes) = match out {
        Out::Through => (format!("0.,{low:?},0."), "#4,#2"),
        Out::Up => (format!("0.,0.,{low:?}"), "$,$"),
        Out::Along => (format!("{low:?},0.,0."), "#14,#4"),
    };
    let [profile, point, place, solid, body, shape] = [2, 3, 4, 5, 6, 7].map(|k| id + k);
    write!(
        ifc,
        "#{profile}=IFCARBITRARY{kind}(.AREA.,$,{outline}{holes});\n\
         #{point}=IFCCARTESIANPOINT(({at}));\n\
         #{place}=IFCAXIS2PLACEMENT3D(#{point},{axes});\n\
         #{solid}=IFCEXTRUDEDAREASOLID(#{profile},#{place},#2,{depth:?});\n\
         #{body}=IFCSHAPEREPRESENTATION(#6,'Body','SweptSolid',(#{solid}));\n\
         #{shape}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{body}));\n",
        outline = curves[0],
        depth = high - low,
    )
    .unwrap();
}

/// One element with its openings and what has to be left of it.
#[derive(Clone)]
pub struct Case {
    class: &'static str,
    /// The element as `#107`, its openings as `#207`, `#307` and so on.
    shapes: String,
    /// The ids of the openings, in the order the file lists them.
    openings: Vec<u32>,
    pub expected: f64,
    /// Less than the smallest sheet the case is about.
    pub within: f64,
    /// Turned in plan by these angles.
    pub turns: &'static [f64],
    /// Lines through the wall, and where each of them meets it.
    lines: Vec<Line>,
    /// Where an opening has a place of its own: along the wall, through it, and
    /// the degrees it is turned by there.
    places: Vec<[f64; 3]>,
}

/// How far a face may lie off its drawn plane. More than rounding needs, and far
/// less than the 1 mm by which an opening is shortened at the face of another.
const OFF_PLANE: f64 = 0.00015;

/// A line through a wall, as `[along, up]`, and the depths of its faces there.
type Line = ([f64; 2], Vec<f64>);

/// The id of the element in every [`Case`].
pub const HOST: u32 = 12;

impl Case {
    fn new(class: &'static str, host: String, openings: &[Box3], expected: f64) -> Self {
        let mut shapes = host;
        for (i, [[x0, x1], [y0, y1], [z0, z1]]) in openings.iter().enumerate() {
            let id = 200 + 100 * i as u32;
            if class == "IFCSLAB" {
                prism(&mut shapes, id, Out::Up, &[&[[*x0, *y0], [*x1, *y0], [*x1, *y1], [*x0, *y1]]], [*z0, *z1]);
            } else {
                prism(&mut shapes, id, Out::Through, &[&[[*z0, *x0], [*z0, *x1], [*z1, *x1], [*z1, *x0]]], [*y0, *y1]);
            }
        }
        Self { class, shapes, openings: (0..openings.len() as u32).map(|i| 220 + 100 * i).collect(), expected, within: ROUNDING, turns: &TURNS, lines: Vec::new(), places: Vec::new() }
    }

    fn within(self, within: f64) -> Self {
        Self { within, ..self }
    }

    /// For openings under 0.1 l, drawn on the cut grid. At other angles the
    /// rounding of the whole wall is larger than they are.
    fn within_millilitres(self) -> Self {
        Self { within: 5.0e-6, turns: &[0.0, 90.0], ..self }
    }

    /// The same openings with the same ids, listed from the last to the first.
    fn listed_backwards(mut self) -> Self {
        self.openings.reverse();
        self
    }

    /// Check one line in every field that the edges of `holes` and the `steps`
    /// of the wall divide it into, up to `top`. The wall lies between `faces`.
    fn lines(self, holes: &[Box3], steps: &[f64], top: f64, faces: impl Fn(f64) -> [f64; 2]) -> Self {
        let planes = |k: usize, others: &[f64]| {
            let mut planes: Vec<f64> = holes.iter().flat_map(|hole| hole[k]).chain(others.iter().copied()).collect();
            planes.sort_by(f64::total_cmp);
            planes
        };
        let mut lines = Vec::new();
        for x in planes(0, steps).windows(2).filter(|x| x[1] - x[0] > 0.002) {
            for z in planes(2, &[]).windows(2).filter(|z| z[1] - z[0] > 0.002) {
                let at = [x[0] + 0.47 * (x[1] - x[0]), z[0] + 0.53 * (z[1] - z[0])];
                if at[1] < top && at[0] > 0.0 && at[0] < 4.0 {
                    lines.push((at, left_at(at, faces(at[0]), holes)));
                }
            }
        }
        Self { lines, ..self }
    }

    /// Check a line through the middle of [`VENT`], which is open.
    fn line_at_the_vent(mut self) -> Self {
        self.lines.push(([3.0102, 1.0097], vec![]));
        self
    }

    pub fn openings(&self) -> Vec<u32> {
        self.openings.clone()
    }

    /// What is wrong with the element, given as triangles in the world.
    pub fn fault(&self, turn: f64, away: [f64; 2], triangles: &[[[f64; 3]; 3]]) -> Option<String> {
        let (sin, cos) = turn.to_radians().sin_cos();
        let own = |p: [f64; 3]| {
            let [x, y] = [p[0] - away[0], p[1] - away[1]];
            [x * cos + y * sin, y * cos - x * sin, p[2]]
        };
        let triangles: Vec<_> = triangles.iter().map(|t| t.map(own)).collect();
        let mut wrong = Vec::new();
        let six: f64 = triangles
            .iter()
            .map(|[a, b, c]| {
                a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2])
                    + a[2] * (b[0] * c[1] - b[1] * c[0])
            })
            .sum();
        let volume = (six / 6.0).abs();
        // Not a number is never near.
        let near = |a: f64, b: f64, most: f64| (a - b).abs() < most;
        if !near(volume, self.expected, self.within) {
            wrong.push(format!("body: {volume:.7} m3 instead of {:.7}", self.expected));
        }
        for (at, drawn) in &self.lines {
            let met = meets(&triangles, *at);
            if met.len() != drawn.len() || !met.iter().zip(drawn).all(|(a, b)| near(*a, *b, OFF_PLANE)) {
                wrong.push(format!("cut: at {at:.4?} faces at {met:.5?} instead of {drawn:.5?}"));
            }
        }
        (!wrong.is_empty()).then(|| wrong.join(", "))
    }

    /// The file, with the element turned in plan and moved `away` from the
    /// origin in plan.
    pub fn ifc(&self, turn: f64, away: [f64; 2]) -> String {
        let (sin, cos) = turn.to_radians().sin_cos();
        let mut ifc = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\n\
             FILE_NAME('','',(''),(''),'','','');\nFILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
             #1=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #2=IFCDIRECTION((0.,0.,1.));\n\
             #3=IFCDIRECTION(({cos:.16},{sin:.16},0.));\n\
             #4=IFCDIRECTION((0.,1.,0.));\n\
             #5=IFCAXIS2PLACEMENT3D(#1,$,$);\n\
             #6=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,0.000001,#5,$);\n\
             #7=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
             #8=IFCUNITASSIGNMENT((#7));\n\
             #9=IFCPROJECT('0000000000000000000009',$,'P',$,$,$,$,(#6),#8);\n\
             #13=IFCCARTESIANPOINT(({:?},{:?},0.));\n\
             #10=IFCAXIS2PLACEMENT3D(#13,#2,#3);\n\
             #11=IFCLOCALPLACEMENT($,#10);\n\
             #{HOST}={}('0000000000000000000012',$,'Host',$,$,#11,#107,$,$);\n\
             #14=IFCDIRECTION((1.,0.,0.));\n",
            away[0], away[1], self.class
        );
        ifc.push_str(&self.shapes);
        for o in self.openings() {
            let mut place = 11;
            if let Some([x, y, degrees]) = self.places.get((o as usize - 220) / 100) {
                let (sin, cos) = degrees.to_radians().sin_cos();
                let [point, along, axes] = [5, 6, 7].map(|k| o + k);
                place = o + 8;
                write!(
                    ifc,
                    "#{point}=IFCCARTESIANPOINT(({x:?},{y:?},0.));\n\
                     #{along}=IFCDIRECTION(({cos:.16},{sin:.16},0.));\n\
                     #{axes}=IFCAXIS2PLACEMENT3D(#{point},#2,#{along});\n\
                     #{place}=IFCLOCALPLACEMENT(#11,#{axes});\n",
                )
                .unwrap();
            }
            write!(
                ifc,
                "#{o}=IFCOPENINGELEMENT('{o:022}',$,$,$,$,#{place},#{shape},$,.OPENING.);\n\
                 #{r}=IFCRELVOIDSELEMENT('{r:022}',$,$,$,#{HOST},#{o});\n",
                shape = o - 13,
                r = o + 1,
            )
            .unwrap();
        }
        ifc.push_str("ENDSEC;\nEND-ISO-10303-21;\n");
        ifc
    }
}

/// Where a line through the wall meets it once the holes are cut.
fn left_at([x, up]: [f64; 2], faces: [f64; 2], holes: &[Box3]) -> Vec<f64> {
    let mut solid = vec![faces];
    for [along, through, height] in holes {
        if along[0] < x && x < along[1] && height[0] < up && up < height[1] {
            let parts = |[from, to]: [f64; 2]| [[from, to.min(through[0])], [from.max(through[1]), to]];
            solid = solid.into_iter().flat_map(parts).filter(|[from, to]| from < to).collect();
        }
    }
    solid.concat()
}

/// The depths at which a line through the wall meets its faces.
fn meets(triangles: &[[[f64; 3]; 3]], [x, up]: [f64; 2]) -> Vec<f64> {
    let mut depths: Vec<f64> = triangles
        .iter()
        .filter_map(|corners| {
            // Twice the areas the point forms with each side.
            let areas: [f64; 3] = std::array::from_fn(|i| {
                let [p, q] = [corners[(i + 1) % 3], corners[(i + 2) % 3]];
                (p[0] - x) * (q[2] - up) - (p[2] - up) * (q[0] - x)
            });
            let all: f64 = areas.iter().sum();
            let inside = areas.iter().all(|a| *a >= 0.0) || areas.iter().all(|a| *a <= 0.0);
            (inside && all.abs() > 1.0e-12).then(|| (0..3).map(|i| areas[i] * corners[i][1]).sum::<f64>() / all)
        })
        .collect();
    depths.sort_by(f64::total_cmp);
    // A line through the edge of two triangles meets both.
    depths.dedup_by(|a, b| (*a - *b).abs() < 1.0e-5);
    depths
}

/// What the boxes take away together between the two faces of a wall.
fn taken([near, far]: [f64; 2], boxes: &[Box3]) -> f64 {
    let boxes: Vec<Box3> = boxes.iter().map(|[x, y, z]| [*x, [y[0].max(near), y[1].min(far)], *z]).collect();
    let [xs, ys, zs]: [Vec<f64>; 3] = std::array::from_fn(|k| {
        let mut planes: Vec<f64> = boxes.iter().flat_map(|b| b[k]).collect();
        planes.sort_by(f64::total_cmp);
        planes
    });
    let mut volume = 0.0;
    for x in xs.windows(2) {
        for y in ys.windows(2) {
            for z in zs.windows(2) {
                let at = [x, y, z].map(|c| (c[0] + c[1]) / 2.0);
                if boxes.iter().any(|b| (0..3).all(|k| b[k][0] < at[k] && at[k] < b[k][1])) {
                    volume += [x, y, z].iter().map(|c| c[1] - c[0]).product::<f64>();
                }
            }
        }
    }
    volume
}

/// A wall 4 m long whose top falls from 3 m to `low_end`, and its volume.
fn gable(low_end: f64, thickness: f64) -> (String, f64) {
    let mut wall = String::new();
    prism(&mut wall, 100, Out::Through, &[&[[0.0, 0.0], [0.0, 4.0], [low_end, 4.0], [3.0, 0.0]]], [0.0, thickness]);
    (wall, 4.0 * thickness * (3.0 + low_end) / 2.0)
}

/// A wall with `openings`, which take away what `holes` would.
fn cut_as(low_end: f64, thickness: f64, openings: &[Box3], holes: &[Box3]) -> Case {
    let (wall, volume) = gable(low_end, thickness);
    Case::new("IFCWALL", wall, openings, volume - taken([0.0, thickness], holes))
        .lines(holes, &[], low_end, |_| [0.0, thickness])
}

fn as_drawn(low_end: f64, thickness: f64, openings: &[Box3]) -> Case {
    cut_as(low_end, thickness, openings, openings)
}

/// A 1 x 1.2 m window that ends `short` of both faces, overlapped by [`HOLE`].
pub fn window(short: f64, goes_through: bool) -> Case {
    let window = |short: f64| [[1.0, 2.0], [short, 0.4 - short], [0.8, 2.0]];
    cut_as(3.0, 0.4, &[window(short), HOLE], &[window(if goes_through { 0.0 } else { short }), HOLE])
}

/// The box cut through a wall of this `thickness`.
fn through([along, _, up]: Box3, thickness: f64) -> Box3 {
    [along, [0.0, thickness], up]
}

/// Openings that are all cut through both faces.
fn all_through(low_end: f64, thickness: f64, openings: &[Box3]) -> Case {
    let holes: Vec<_> = openings.iter().map(|o| through(*o, thickness)).collect();
    cut_as(low_end, thickness, openings, &holes)
}

// Openings that stay as drawn. They were cut through both faces, with a closed
// mesh and no report.

pub fn cavity_beside_a_hole() -> Case {
    as_drawn(3.0, 0.4, &[CAVITY, HOLE])
}

pub fn cavity_below_a_sloping_top() -> Case {
    as_drawn(2.6, 0.4, &[CAVITY])
}

/// A hole that passes both faces, and a cavity that ends at its side.
pub fn cavity_left_of_a_hole() -> Case {
    as_drawn(2.6, 0.4, &[[[1.5, 2.5], [-0.05, 0.45], [0.0, 2.2]], [[0.3, 1.5], [0.15, 0.25], [0.0, 2.1]]])
}

pub fn cavity_right_of_a_hole() -> Case {
    as_drawn(2.6, 0.4, &[[[1.5, 2.5], [-0.05, 0.45], [0.0, 2.2]], [[2.5, 3.7], [0.15, 0.25], [0.0, 2.1]]])
}

/// A door exactly as deep as its wall, over the side of a cavity.
pub fn cavity_beside_a_flush_door() -> Case {
    as_drawn(3.0, 0.25, &[DOOR_CAVITY, [DOOR[0], [0.0, 0.25], DOOR[2]]])
}

/// The door is short by 0.046 mm of rounding, and opened by itself.
pub fn cavity_beside_a_door_within_rounding() -> Case {
    let short = 3.0 / 65536.0;
    let door = [DOOR[0], [short, 0.25 - short], DOOR[2]];
    cut_as(3.0, 0.25, &[DOOR_CAVITY, door], &[DOOR_CAVITY, through(door, 0.25)])
}

/// Two cavities whose near ends lie one step of the cut grid apart. Kept, they
/// send the wall to another route, and that one leaves out openings under 0.1 l
/// below high detail (#16101). The two holes of 0.06 l are still cut.
pub fn small_holes_in_a_wall_whose_cavities_change_its_route() -> Case {
    let side = 1.0 / 64.0;
    let small = |x: f64| [[x, x + side], [-0.0625, 0.3125], [1.0, 1.0 + side]];
    let other = [[0.25, 0.75], [0.0625 + 1.0 / 65536.0, 0.1875], [1.0, 2.0]];
    as_drawn(3.0, 0.25, &[DOOR_CAVITY, DOOR, other, small(3.25), small(3.5)])
}

/// 1 x 1 m, with 62.5 mm of a wall 0.25 m thick in front and behind.
const DOOR_CAVITY: Box3 = [[1.0, 2.0], [0.0625, 0.1875], [1.0, 2.0]];

/// The cavity fills the middle one of three layers and touches both others.
/// In no list below: only the program cuts each layer by itself.
pub fn cavity_as_deep_as_its_layer() -> Case {
    let mut wall = String::new();
    for (id, depth) in [(100, [0.0, 0.1]), (130, [0.1, 0.3]), (160, [0.3, 0.4])] {
        prism(&mut wall, id, Out::Through, &[&[[0.0, 0.0], [0.0, 4.0], [3.0, 4.0], [3.0, 0.0]]], depth);
    }
    let wall = wall.replace("'SweptSolid',(#105)", "'SweptSolid',(#105,#135,#165)");
    let openings = [CAVITY, HOLE];
    Case::new("IFCWALL", wall, &openings, 4.8 - taken([0.0, 0.4], &openings)).within(2.0 * ROUNDING)
}

/// Each keeps 1.5 mm of wall on both faces, 3.4 l in all.
pub fn window_one_and_a_half_millimetres_short() -> Case {
    window(0.0015, false)
}

/// Half a millimetre on one face doesn't open the other, nor that one, in a
/// window that is open at the top of the wall.
pub fn window_past_the_top_short_by_half_and_twenty_millimetres() -> Case {
    let within = [[1.0, 2.0], [0.0005, 0.28], [2.0, 3.0]];
    cut_as(3.0, 0.3, &[[within[0], within[1], [2.0, 3.2]]], &[within])
}

/// 1 x 1.2 m, and half a millimetre short of the far face.
fn passage(from: f64) -> Box3 {
    [[1.0, 2.0], [from, 0.3995], [0.8, 2.0]]
}

const NICHE: Box3 = [[0.9, 2.1], [-0.05, 0.1], [0.7, 2.1]];

/// 125 mm of wall up to x = 1, 250 mm from there on.
fn stepped(openings: &[Box3], holes: &[Box3], expected: f64) -> Case {
    let mut wall = String::new();
    let plan = [[0.0, 0.0], [4.0, 0.0], [4.0, 0.25], [1.0, 0.25], [1.0, 0.125], [0.0, 0.125]];
    prism(&mut wall, 100, Out::Up, &[&plan], [0.0, 3.0]);
    // A sheet across the opening adds 0.52 l.
    Case::new("IFCWALL", wall, openings, expected)
        .within(0.0001)
        .lines(holes, &[1.0], 3.0, |x| [0.0, if x < 1.0 { 0.125 } else { 0.25 }])
}

/// The middle of a stepped window, between its rebates on both faces.
const MIDDLE: Box3 = [[1.00048828125, 2.00048828125], [0.0625, 0.124267578125], [1.0, 2.0]];
const FRONT: Box3 = [[1.0, 2.125], [-0.03125, 0.078125], [0.9375, 2.0625]];
/// It overlaps the middle by 0.49 mm, near the face of the thinner wall.
const BACK: Box3 = [[1.0, 2.125], [0.123779296875, 0.28125], [0.9375, 2.0625]];

/// A cavity in a wall 0.1 m thick that isn't a plain box, and 2 m beside it a
/// vent of 20 x 20 mm. The vent passes the wall along its extrusion, so the cut
/// of the outline takes it, however small, with the cavity as without.
pub fn vent_far_from_a_cavity() -> Case {
    as_drawn(2.6, 0.1, &[THIN_CAVITY, VENT]).line_at_the_vent()
}

/// In a plain wall whose openings overlap, every opening is cut, however small.
pub fn vent_far_from_a_cavity_beside_a_hole() -> Case {
    let hole = [[1.25, 2.0], [-0.05, 0.15], [0.0, 2.1]];
    as_drawn(3.0, 0.1, &[THIN_CAVITY, hole, VENT]).line_at_the_vent()
}

const THIN_CAVITY: Box3 = [[0.5, 1.5], [0.03, 0.07], [0.5, 1.5]];
const VENT: Box3 = [[3.0, 3.02], [0.0, 0.1], [1.0, 1.02]];

/// The wall extruded upwards instead of through its depth, so that no cut in the
/// plane of its outline takes it.
fn extruded_upwards(mut case: Case, thickness: f64) -> Case {
    let openings = case.shapes.find("#210=").expect("an opening after the wall");
    let mut wall = String::new();
    prism(&mut wall, 100, Out::Up, &[&[[0.0, 0.0], [4.0, 0.0], [4.0, thickness], [0.0, thickness]]], [0.0, 3.0]);
    case.shapes.replace_range(..openings, &wall);
    case
}

/// What is left in front of the faces of a wall 0.25 m thick: half a millimetre.
const COVER: f64 = 1.0 / 2048.0;

/// The openings listed in every order, and with their ids running backwards.
fn in_every_order(openings: &[Box3], holes: &[Box3]) -> Vec<Case> {
    fn orders(all: &[Box3]) -> Vec<Vec<Box3>> {
        if all.is_empty() {
            return vec![Vec::new()];
        }
        let with = |i: usize| {
            let mut rest = all.to_vec();
            let first = rest.remove(i);
            orders(&rest).into_iter().map(move |rest| [vec![first], rest].concat())
        };
        (0..all.len()).flat_map(with).collect()
    }
    let both = |order: Vec<Box3>| {
        let case = || Case { turns: &[0.0, 17.0], ..cut_as(3.0, 0.25, &order, holes) };
        [case(), case().listed_backwards()]
    };
    orders(openings).into_iter().flat_map(both).collect()
}

/// Passes both faces of a wall 0.25 m thick.
const DOOR: Box3 = [[1.875, 2.875], [-0.0625, 0.3125], [0.0, 2.125]];

/// A cavity partly in a hole that passes both faces, and another one 31 mm from
/// the first.
pub fn a_cavity_beside_a_door_in_every_order() -> Vec<Case> {
    let openings = [DOOR_CAVITY, [[0.5, 0.96875], [0.0625, 0.125], [1.0, 2.5]], DOOR];
    in_every_order(&openings, &openings)
}

/// The second one touches the first. Neither is asked for the other's depth, so
/// both are cut through, as they always were.
pub fn cavities_that_touch_beside_a_door_in_every_order() -> Vec<Case> {
    let openings = [DOOR_CAVITY, [[0.5, 1.0], [0.0625, 0.125], [1.0, 2.5]], DOOR];
    in_every_order(&openings, &openings.map(|o| through(o, 0.25)))
}

/// Four boxes, one of them open at the back. Main joins two of them, and which
/// two depends on the order. The wall is open over all of it in any order.
pub fn a_passage_of_four_boxes_in_every_order() -> Vec<Case> {
    let boxes = [
        [[1.0, 2.0], [0.0625, 0.15625], [1.0, 2.0]],
        [[1.0, 2.0], [0.140625, 0.3125], [1.0, 2.0]],
        [[1.5, 3.0], [0.0625, 0.15625], [1.0, 2.0]],
        [[1.0, 1.5], [COVER, 0.078125], [1.0, 2.0]],
    ];
    in_every_order(&boxes, &boxes.map(|o| through(o, 0.25)))
}

/// Two openings that reach past the top of the wall: a cavity, and a window 1 mm
/// short of both faces. The cavity must not send the window another way, where it
/// would keep both skins.
pub fn a_cavity_and_a_window_past_the_top_in_every_order() -> Vec<Case> {
    let gap = 1.0 / 1024.0;
    let cavity = |top: f64| [[0.5, 1.5], [0.0625, 0.1875], [2.0, top]];
    let window = |top: f64, short: f64| [[2.5, 3.5], [short, 0.25 - short], [2.0, top]];
    in_every_order(&[cavity(3.125), window(3.125, gap)], &[cavity(3.0), window(3.0, 0.0)])
}

/// The same with a second cavity one step of the grid less deep, or with one that
/// starts a step behind the face. That is too close for the cut that opens the
/// window. So all of them go through, because main opens the window.
pub fn cavities_a_step_apart_and_a_window_past_the_top_in_every_order() -> Vec<Case> {
    let step = 1.0 / 65536.0;
    let past = |x: [f64; 2], from: f64, to: f64| [x, [from, to], [2.0, 3.125]];
    let window = past([2.5, 3.5], 1.0 / 1024.0, 0.25 - 1.0 / 1024.0);
    let two = [past([0.5, 1.5], 0.0625, 0.1875), past([1.75, 2.25], 0.0625 + step, 0.1875), window];
    let one = [past([0.5, 1.5], step, 0.1875), window];
    let holes = |all: &[Box3]| all.iter().map(|o| [o[0], [0.0, 0.25], [2.0, 3.0]]).collect::<Vec<_>>();
    [in_every_order(&two, &holes(&two)), in_every_order(&one, &holes(&one))].concat()
}

/// The case, and with its openings listed backwards.
fn both_ways(case: Case) -> Vec<Case> {
    vec![case.clone(), case.listed_backwards()]
}

/// A window half a millimetre short of both faces where the wall is thin, a
/// recess from behind that reaches it only in the air, and a door.
pub fn a_window_beside_a_step_of_the_wall_both_ways() -> Vec<Case> {
    let window = |short: f64| [[0.25, 0.875], [short, 0.125 - short], [1.0, 2.0]];
    let recess = [[0.125, 1.5], [0.1875, 0.3125], [0.875, 2.125]];
    let door = [[0.75, 1.25], [-0.0625, 0.3125], [0.0, 2.25]];
    both_ways(stepped(&[window(COVER), recess, door], &[window(0.0), recess, door], 2.33203125))
}

/// Behind a window that leaves half a millimetre in front lies one leg of an
/// L-shaped recess. Its other leg goes through the wall beside the window.
pub fn a_window_before_an_l_shaped_recess_both_ways() -> Vec<Case> {
    let window = [[1.0, 2.0], [COVER, 0.15625], [1.0, 2.0]];
    let up = [0.875, 2.125];
    let legs = [[[0.875, 2.5], [0.140625, 0.3125], up], [[2.125, 2.5], [-0.0625, 0.3125], up]];
    let mut case = cut_as(3.0, 0.25, &[window], &[through(window, 0.25), legs[0], legs[1]]);
    let plan = [[0.875, 0.140625], [2.125, 0.140625], [2.125, -0.0625], [2.5, -0.0625], [2.5, 0.3125], [0.875, 0.3125]];
    prism(&mut case.shapes, 300, Out::Up, &[&plan], up);
    case.openings.push(320);
    both_ways(case)
}

/// A window half a millimetre short of both faces, in two bodies one behind the
/// other, and with the front one in two halves. It is open in both walls.
pub fn a_window_in_several_bodies_in_every_order() -> Vec<Case> {
    let (front, back) = ([COVER, 0.09375], [[1.0, 2.0], [0.078125, 0.25 - COVER], [1.0, 2.0]]);
    let holes = [[[1.0, 2.0], [0.0, 0.25], [1.0, 2.0]], DOOR];
    let one = [[[1.0, 2.0], front, [1.0, 2.0]], back, DOOR];
    let two = [[[1.0, 1.5], front, [1.0, 2.0]], [[1.5, 2.0], front, [1.0, 2.0]], back, DOOR];
    [in_every_order(&one, &holes), in_every_order(&two, &holes)].concat()
}

/// A recess from the far side, and in front of it openings that leave half a
/// millimetre before the near face. Only lengthening takes that away, so each of
/// them goes through in full, as it always did: one inside another, one drawn
/// twice, and one drawn twice but for a tenth of a millimetre.
pub fn openings_before_a_recess_in_every_order() -> Vec<Case> {
    let recess = [[0.875, 2.125], [0.140625, 0.3125], [0.875, 2.625]];
    let depth = [COVER, 0.15625];
    let wide = [[1.0, 3.0], depth, [1.0, 2.0]];
    let (narrow, low) = ([[1.0, 2.0], depth, [1.0, 2.0]], [[1.0, 2.0], depth, [1.875, 2.5]]);
    let almost = [[1.0, 2.99], [COVER + 0.0001, 0.156], [1.01, 2.0]];
    let through = |o| through(o, 0.25);
    [
        in_every_order(&[narrow, wide, low, recess], &[through(wide), through(low), recess]),
        in_every_order(&[wide, wide, recess], &[through(wide), recess]),
        in_every_order(&[wide, almost, recess], &[through(wide), recess]),
    ]
    .concat()
}

/// Two bodies of one window, one behind the other, and a cavity beside the first
/// one that overlaps it by 125 mm. The cavity is cut through with the window, in
/// every order and as it always was: wall that the file draws is lost there.
pub fn a_window_in_two_bodies_beside_a_cavity_in_every_order() -> Vec<Case> {
    let window = [[1.0, 2.0], [COVER, 0.12890625], [1.0, 2.0]];
    let behind = [[1.0, 2.0], [0.12109375, 0.25 - COVER], [1.0, 2.0]];
    let beside = [[1.875, 3.0], [COVER, 0.12890625], [1.0, 2.0]];
    let openings = [window, beside, behind];
    in_every_order(&openings, &openings.map(|o| through(o, 0.25)))
}

/// A window 1.22 mm short of both faces of a wall 0.25 m thick, beside a hole
/// that overlaps it. It stays closed, wherever the wall stands.
pub fn window_a_little_more_than_a_millimetre_short() -> Case {
    let gap = 5.0 / 4096.0;
    as_drawn(3.0, 0.25, &[
        [[1.0, 2.0], [gap, 0.25 - gap], [1.0, 2.0]],
        DOOR,
    ])
}

/// A wall whose far face slopes by 1 in 50. Over the window it is half a
/// millimetre away at one side and 20 mm at the other. The least cover counts.
pub fn window_behind_a_sloping_face() -> Case {
    let mut wall = String::new();
    prism(&mut wall, 100, Out::Up, &[&[[0.0, 0.0], [4.0, 0.0], [4.0, 0.46], [0.0, 0.38]]], [0.0, 3.0]);
    let window = [[1.0, 2.0], [0.0005, 0.3995], [1.0, 2.0]];
    let hole = [[1.95, 2.95], [-0.05, 0.55], [0.0, 2.1]];
    // The hole takes 1 x 2.1 m of a wall 0.429 m thick there.
    let left = 4.0 * 0.42 * 3.0 - 2.1 * 0.429 - 0.95 * 0.4095;
    Case::new("IFCWALL", wall, &[window, hole], left).lines(&[[window[0], [0.0, 0.5], window[2]], hole], &[], 3.0, |x| [0.0, 0.38 + 0.02 * x])
}

/// A cavity 16 to 31 mm behind a face that slopes by 1 in 64, and a hole through
/// both faces beside it. The cavity starts level with the near end of that face,
/// a metre away from it along the wall. The wall comes three times, with each
/// corner of its triangles listed first. That must not change the cut.
pub fn a_cavity_behind_a_sloping_face_whichever_corner_is_first() -> Vec<Case> {
    let cavity = [[1.0, 2.0], [0.0, 0.1875], [1.0, 2.0]];
    let hole = [[1.75, 2.25], [-0.125, 0.375], [1.25, 1.75]];
    let points = "(0.,0.,0.),(4.,-0.0625,0.),(4.,-0.0625,3.),(0.,0.,3.),\
                  (0.,0.25,0.),(4.,0.25,0.),(4.,0.25,3.),(0.,0.25,3.)";
    let triangles = [
        [1, 2, 3], [1, 3, 4], [5, 8, 7], [5, 7, 6], [1, 5, 6], [1, 6, 2],
        [4, 3, 7], [4, 7, 8], [1, 4, 8], [1, 8, 5], [2, 6, 7], [2, 7, 3],
    ];
    let case = |first: usize| {
        let corners = triangles.map(|t| format!("({},{},{})", t[first], t[(first + 1) % 3], t[(first + 2) % 3]));
        let wall = format!(
            "#103=IFCCARTESIANPOINTLIST3D(({points}));\n\
             #105=IFCTRIANGULATEDFACESET(#103,$,.T.,({}),$);\n\
             #106=IFCSHAPEREPRESENTATION(#6,'Body','Tessellation',(#105));\n\
             #107=IFCPRODUCTDEFINITIONSHAPE($,$,(#106));\n",
            corners.join(","),
        );
        // The hole is 0.28125 m deep in its middle, and shares 0.1875 m with the cavity.
        let left = 4.0 * 0.28125 * 3.0 - 0.1875 - 0.5 * 0.5 * 0.28125 + 0.25 * 0.5 * 0.1875;
        Case::new("IFCWALL", wall, &[cavity, hole], left).lines(&[cavity, hole], &[], 3.0, |x| [-x / 64.0, 0.25])
    };
    (0..3).map(case).collect()
}

/// A wall 0.3 m thick with a recess 1 m wide around `x = 1.2` that is open at the
/// near face, and a hole of that size around `x = 2.15`, each turned in plan. The
/// wall is cut in the frame of the recess, and its bounds reach past the recess
/// there. What is `left` is calculated from the plan.
fn turned_recess(depth: [f64; 2], recess: f64, hole: f64, left: f64) -> Case {
    let mut wall = String::new();
    prism(&mut wall, 100, Out::Through, &[&[[0.0, 0.0], [0.0, 4.0], [3.0, 4.0], [3.0, 0.0]]], [0.0, 0.3]);
    let boxed = |depth: [f64; 2]| [[-0.5, 0.5], depth, [1.0, 2.0]];
    let mut case = Case::new("IFCWALL", wall, &[boxed(depth), boxed([-0.3, 0.3])], left);
    case.places = vec![[1.2, 0.15, recess], [2.15, 0.15, hole]];
    // One line beside the middle of the recess, and one through the hole. Only a
    // recess turned with the hole keeps its depth, for only then is the hole a box
    // in the same frame. Any other is cut through, as it always was.
    let (sin, cos) = recess.to_radians().sin_cos();
    let floor = if recess == hole { vec![0.15 + (depth[1] + 0.013 * sin) / cos, 0.3] } else { vec![] };
    case.lines = vec![([1.213, 1.47], floor), ([2.163, 1.47], vec![])];
    case
}

pub fn recess_turned_with_a_hole() -> Case {
    turned_recess([-0.25, -0.03], 5.0, 5.0, 3.186965205)
}

pub fn recess_turned_against_a_hole() -> Case {
    turned_recess([-0.25, -0.03], 5.0, -5.0, 3.013854049)
}

pub fn shallow_recess_turned_with_a_hole() -> Case {
    turned_recess([-0.2, -0.1], 5.0, 5.0, 3.253212153)
}

pub fn shallow_recess_turned_against_a_hole() -> Case {
    turned_recess([-0.2, -0.1], 5.0, -5.0, 3.013854049)
}

pub fn shallow_recess_turned_almost_with_a_hole() -> Case {
    turned_recess([-0.2, -0.1], 2.0, 3.0, 3.014702716)
}

// Openings that are cut as before. Many of them go through though a part of them
// is a cavity: what is open today is never closed.

/// It stands on the outer face, in the air, where the wall is 50 mm thinner than
/// at its end. More likely a window in the wrong place than a cavity.
pub fn box_in_front_of_a_wall() -> Case {
    let mut wall = String::new();
    let plan =
        [[0.0, 0.0], [4.0, 0.0], [4.0, 0.2], [3.0, 0.2], [3.0, 0.3], [0.5, 0.3], [0.5, 0.35], [0.0, 0.35]];
    prism(&mut wall, 100, Out::Up, &[&plan], [0.0, 3.0]);
    let opening = [[1.0, 2.25], [0.3, 0.34], [1.0, 2.0]];
    let left = (1.2 - 0.1 + 0.025) * 3.0 - 1.25 * 0.3;
    Case::new("IFCWALL", wall, &[opening], left).lines(&[through(opening, 0.3)], &[], 3.0, |_| [0.0, 0.3])
}

/// Two cavities that overlap each other, beside a window that goes through.
pub fn two_cavities_beside_a_window() -> Case {
    let window = [[2.0, 3.0], [-0.05, 0.45], [0.8, 2.0]];
    all_through(2.6, 0.4, &[window, [[1.0, 2.05], [0.1, 0.3], [0.1, 2.1]], [[0.4, 1.05], [0.1, 0.3], [0.3, 1.5]]])
}

pub fn cavity_within_a_deeper_one() -> Case {
    all_through(2.6, 0.4, &[CAVITY, [[0.9, 2.1], [0.1, 0.35], [0.01, 2.1]]])
}

pub fn overlapping_windows_five_millimetres_short() -> Case {
    let depth = [0.005, 0.295];
    all_through(3.0, 0.3, &[[[1.0, 2.0], depth, [1.0, 2.2]], [[1.9, 2.9], depth, [0.9, 2.0]]])
}

/// 2 mm of wall stay between a niche and the passage behind it.
pub fn passage_two_millimetres_behind_a_niche() -> Case {
    let passage = passage(0.102);
    cut_as(3.0, 0.4, &[passage, NICHE, HOLE], &[through(passage, 0.4), NICHE, HOLE])
}

/// A wall that gets thinner by 31 mm on both faces, 16 mm beside the edge of a
/// cavity. Those ends of the cavity lie on the faces of the thinner part. Across
/// the step it is cut through. The smaller one lies in the thin part alone, where
/// the first one passes both faces, and stays as drawn.
pub fn cavity_level_with_the_faces_beside_it() -> Case {
    const STEP: f64 = 1.0 + 1.0 / 64.0;
    let [near, far] = [1.0 / 32.0, 7.0 / 32.0];
    let mut wall = String::new();
    let plan = [
        [0.0, 0.0], [STEP, 0.0], [STEP, near], [3.0, near], [3.0, far], [STEP, far], [STEP, 0.25], [0.0, 0.25],
    ];
    prism(&mut wall, 100, Out::Up, &[&plan], [0.0, 3.0]);
    let (first, second) = ([[1.0, 2.0], [near, far], [1.0, 2.0]], [[1.75, 2.5], [near + COVER, 0.125], [1.25, 1.75]]);
    let holes = [through(first, 0.25), second];
    let gross = 3.0 * (STEP * 0.25 + (3.0 - STEP) * (far - near));
    let removed = (STEP - 1.0) * 0.25 + (2.0 - STEP) * (far - near) + 0.5 * 0.5 * (0.125 - near - COVER);
    Case::new("IFCWALL", wall, &[first, second], gross - removed)
        .lines(&holes, &[STEP], 3.0, |x| if x < STEP { [0.0, 0.25] } else { [near, far] })
}

/// The hole beside the cavity is half a millimetre short of both faces itself.
pub fn cavity_beside_a_window_half_a_millimetre_short() -> Case {
    all_through(3.0, 0.4, &[CAVITY, [HOLE[0], [0.0005, 0.3995], HOLE[2]]])
}

/// Two thin slots behind a skin of 0.73 mm, and a recess whose floor is another
/// 0.73 mm behind them over their last 16 mm.
pub fn slots_before_a_recess_in_a_sheet() -> Case {
    let (unit, thickness) = (1.0 / 4096.0, 1.0 / 32.0);
    let slot = |up: [f64; 2]| [[1.0, 1.125], [3.0 * unit, 8.0 * unit], up];
    let recess = [[1.109375, 1.375], [11.0 * unit, 0.0625], [0.875, 1.125]];
    let through = [[1.0, 1.125], [0.0, thickness], [1.0, 1.01953125]];
    cut_as(3.0, thickness, &[slot([1.0, 1.015625]), slot([1.00390625, 1.01953125]), recess], &[through, recess])
        .within_millilitres()
}

/// Two parts of a window a step or two short of the faces, an opening inside one of
/// them that ends in the wall, and a hole past the top. Main merges the first three
/// into one box. Were they kept apart, their common edge would lie one step beside
/// that of a vent of 0.06 l, which the fast cut refuses, and the next one leaves
/// out the vent. With the vent two steps further on nothing is refused. Listed in
/// two orders, because the first pair decides what main merges.
pub fn a_vent_beside_a_seam_that_a_cavity_keeps() -> Vec<Case> {
    let step = 1.0 / 65536.0;
    let (near, far, up) = (2.0 * step, 0.25 - 2.0 * step, [1.0, 2.0]);
    let left = [[1.0, 2.0], [3.0 * step, far], up];
    let right = [[2.0, 3.0], [near, far], up];
    let cavity = [[1.0, 2.0], [near, 0.1875], up];
    let hole = |top: f64| [[1.5, 2.5], [-0.0625, 0.3125], [1.25, top]];
    let case = |steps: f64, three: [Box3; 3]| {
        let from = 2.0 + steps * step;
        let vent = [[from, from + 1.0 / 64.0], [0.0, 0.25], [0.5, 0.5 + 1.0 / 64.0]];
        let openings = [&three[..], &[hole(3.125), vent]].concat();
        let holes = [through(left, 0.25), through(right, 0.25), hole(3.0), vent];
        let mut case = Case { turns: &[0.0], ..cut_as(3.0, 0.25, &openings, &holes) };
        // The vent is less than the rounding of the volume.
        case.lines.push(([2.007, 0.509], vec![]));
        [case.clone(), extruded_upwards(case, 0.25)]
    };
    [1.0, 3.0].into_iter().flat_map(|steps| [[cavity, left, right], [left, right, cavity]].map(|three| case(steps, three))).flatten().collect()
}

/// A window in four parts that end two and four steps before the faces, an opening
/// inside the first part that ends in the wall, and a recess behind the last one.
/// Main joins the first two, and the last part with the one beside it. Kept apart,
/// the first part would join others, and the last one the recess: then a film of
/// 0.06 mm stays over 0.8 m2, too thin for the volume. With the two upper parts
/// listed first that can't happen.
pub fn a_window_in_parts_whose_merging_a_cavity_could_change() -> Vec<Case> {
    let step = 1.0 / 65536.0;
    let (short, row) = ([4.0 * step, 0.25 - 2.0 * step], [1.0, 2.0]);
    let upper = |top: f64| [1.875, top];
    let ahead = [[1.0, 2.0], [2.0 * step, 0.1875], row];
    let parts = |top: f64| [
        [[1.0, 2.0], short, row],
        [[1.875, 3.0], short, row],
        [[1.0, 3.0], short, upper(top)],
        [[2.875, 3.75], short, upper(top)],
    ];
    let [first, second, third, last] = parts(3.125);
    let recess = [[2.875, 3.75], [0.140625, 0.3125], upper(3.125)];
    let holes = parts(3.0).map(|part| through(part, 0.25));
    [[ahead, first, second, third, last, recess], [third, last, ahead, first, second, recess]]
        .into_iter()
        .map(|openings| Case { turns: &[0.0], ..extruded_upwards(cut_as(3.0, 0.25, &openings, &holes), 0.25) })
        .collect()
}

/// A cavity 1.1 mm wide, and 0.2 mm beside it a slot that ends 45 um before both
/// faces. Both pass the top of the wall. The slot goes through, and the cavity
/// stays. A slot of half a millimetre isn't taken for a box, which needs a
/// millimetre between its faces: beside that one the cavity goes through, as
/// before. Both are far too thin for the volume, so a line through each counts.
pub fn a_slot_close_beside_a_cavity() -> Vec<Case> {
    let step = 1.0 / 65536.0;
    let up = [2.0, 3.125];
    let cavity = [[1.0, 1.0 + 72.0 * step], [0.0625, 0.1875], up];
    let beside = |width: f64, stays: bool| {
        let slot = [[1.0 + 85.0 * step, 1.0 + (85.0 + width) * step], [3.0 * step, 0.25 - 3.0 * step], up];
        let holes = [through(slot, 0.25), if stays { cavity } else { through(cavity, 0.25) }].map(|[x, y, _]| [x, y, [2.0, 3.0]]);
        let case = Case { turns: &[0.0], ..extruded_upwards(cut_as(3.0, 0.25, &[cavity, slot], &holes), 0.25) };
        let lines = vec![
            ([1.0 + 36.0 * step, 2.43], if stays { vec![0.0, 0.0625, 0.1875, 0.25] } else { vec![] }),
            ([1.0 + (85.0 + width / 2.0) * step, 2.43], vec![]),
        ];
        both_ways(Case { lines, ..case })
    };
    [beside(72.0, true), beside(32.0, false)].concat()
}

/// A window past the top of the wall that ends 45 um before both faces, whole or in
/// two halves, and an opening over just the same area that ends inside the wall.
/// Main joins them into one box, so nothing of the wall is left there to keep. A
/// second window overlaps the first, so that no opening is cut by itself.
pub fn a_cavity_as_wide_as_a_window_past_the_top_in_every_order() -> Vec<Case> {
    let short = 3.0 / 65536.0;
    let depth = [short, 0.25 - short];
    let window = |x: [f64; 2], top: f64| [x, depth, [2.0, top]];
    let beside = |top: f64| [[1.75, 2.75], depth, [2.25, top]];
    let cavity = [[1.0, 2.0], [0.0625, 0.1875], [2.0, 3.125]];
    let whole = [cavity, window([1.0, 2.0], 3.125), beside(3.125)];
    let halves = [cavity, window([1.0, 1.5], 3.125), window([1.5, 2.0], 3.125), beside(3.125)];
    let holes = [window([1.0, 2.0], 3.0), beside(3.0)].map(|o| through(o, 0.25));
    [in_every_order(&whole, &holes), in_every_order(&halves, &holes)]
        .concat()
        .into_iter()
        .map(|case| Case { turns: &[0.0], ..extruded_upwards(case, 0.25) })
        .collect()
}

/// The vent without the cavity.
pub fn vent_in_a_wall_without_a_cavity() -> Case {
    as_drawn(2.6, 0.1, &[VENT]).line_at_the_vent()
}

pub fn lone_cavity() -> Case {
    as_drawn(3.0, 0.4, &[CAVITY])
}

/// Half a millimetre of skin on both faces is an opening authored short.
pub fn window_half_a_millimetre_short() -> Case {
    window(0.0005, true)
}

/// Half a millimetre stays in front of each end: wall on one side, and a niche
/// on the other.
pub fn passage_half_a_millimetre_behind_a_niche() -> Case {
    let through = [[1.0, 2.0], [0.1, 0.4], [0.8, 2.0]];
    cut_as(3.0, 0.4, &[passage(0.1005), NICHE, HOLE], &[through, NICHE, HOLE])
}

/// Without an opening that overlaps it, it takes another route, which cuts each
/// opening as it is drawn. Both skins stay, as they always did.
pub fn lone_passage_half_a_millimetre_behind_a_niche() -> Case {
    as_drawn(3.0, 0.4, &[passage(0.1005), NICHE])
}

/// A wall of 0.2 m with a plinth that stands out by 20 mm on both sides. The
/// windows are as deep as the wall above it, or half a millimetre short of that.
fn above_a_plinth(short: f64) -> Case {
    let mut wall = String::new();
    let section = [
        [-0.02, 0.0], [0.22, 0.0], [0.22, 0.5], [0.2, 0.5], [0.2, 3.0], [0.0, 3.0], [0.0, 0.5], [-0.02, 0.5],
    ];
    prism(&mut wall, 100, Out::Along, &[&section], [0.0, 4.0]);
    let windows = |short: f64| {
        let depth = [short, 0.2 - short];
        [[[1.0, 2.0], depth, [1.0, 2.2]], [[1.9, 2.9], depth, [0.9, 2.0]]]
    };
    let gross = 4.0 * (0.24 * 0.5 + 0.2 * 2.5);
    Case::new("IFCWALL", wall, &windows(short), gross - taken([0.0, 0.2], &windows(0.0)))
        .lines(&windows(0.0), &[], 3.0, |_| [0.0, 0.2])
}

pub fn windows_above_a_plinth() -> Case {
    above_a_plinth(0.0)
}

pub fn windows_above_a_plinth_half_a_millimetre_short() -> Case {
    above_a_plinth(0.0005)
}

/// 0.73 mm between two recesses from either side, which overlap by 15.6 mm.
pub fn recesses_back_to_back() -> Case {
    let web = [1.0 / 16.0, 1.0 / 16.0 + 3.0 / 4096.0];
    let front = [[1.0, 2.0], [-0.03125, web[0]], [1.0, 2.0]];
    let back = [[2.0 - 1.0 / 64.0, 2.0 + 63.0 / 64.0], [web[1], 0.15625], [1.0, 2.0]];
    as_drawn(3.0, 0.125, &[front, back])
}

/// A recess that leaves 0.73 mm of the far face.
pub fn recess_almost_through() -> Case {
    as_drawn(3.0, 0.125, &[[[1.0, 2.0], [-0.03125, 0.125 - 3.0 / 4096.0], [1.0, 2.0]]])
}

/// The wall of #7920, 51 m from the origin: 250 mm thick, with a rebate of
/// 190 mm flush with one face. In 32 bits that face reads 51.479995728, 4.3 um
/// in front of the rebate. The 60 mm behind it, 37 l, have to stay. The opening
/// is extruded from the face into the wall, or `outwards`.
fn rebate_7920(outwards: bool) -> Case {
    let ([x0, x1], [near, far], [z0, z1]) = ([23.2479, 25.59], [51.48, 51.73], [10.84, 14.01]);
    let mut wall = String::new();
    prism(&mut wall, 100, Out::Through, &[&[[z0, x0], [z0, x1], [z1, x1], [z1, x0]]], [near, far]);
    let left = (x1 - x0) * ((far - near) * (z1 - z0) - 0.19 * (z1 - 13.75));
    let mut case = Case::new("IFCWALL", wall, &[[[23.24, 25.6068], [near, 51.67], [13.75, z1]]], left);
    if outwards {
        for (from, to) in [("#203=IFCCARTESIANPOINT((0.,51.48,0.));", "#203=IFCCARTESIANPOINT((0.,51.67,0.));"),
                           ("#205=IFCEXTRUDEDAREASOLID(#202,#204,#2,", "#205=IFCEXTRUDEDAREASOLID(#202,#204,#15,")] {
            assert_eq!(case.shapes.matches(from).count(), 1, "{from}");
            case.shapes = case.shapes.replace(from, to);
        }
        case.shapes.push_str("#15=IFCDIRECTION((0.,0.,-1.));\n");
    }
    Case { turns: &[0.0], ..case.within(0.001) }
}

pub fn rebate_far_from_the_origin_7920() -> Case {
    rebate_7920(false)
}

pub fn rebate_far_from_the_origin_extruded_outwards_7920() -> Case {
    rebate_7920(true)
}

/// The wall covers both ends of the middle, but the rebates take all of that.
pub fn stepped_window() -> Case {
    stepped(&[MIDDLE, FRONT, BACK], &[MIDDLE, FRONT, BACK], 2.320720673)
}

/// The same with the back rebate in two parts. Neither is as wide as the middle.
pub fn stepped_window_with_a_rebate_in_two() -> Case {
    let left = [[1.0, 1.59375], BACK[1], [0.9375, 2.0625]];
    let right = [[1.53125, 2.125], BACK[1], [0.9375, 2.0]];
    stepped(&[right, MIDDLE, left, FRONT], &[right, MIDDLE, left, FRONT], 2.324911594)
}

/// A plate 0.2 m thick with a beam below and a kerb on top, all in one body.
/// Two shafts that overlap are as deep as the plate, above the beam.
pub fn shafts_above_a_beam() -> Case {
    let mut slab = String::new();
    let section = [
        [0.3, 0.0], [0.3, 1.3], [0.0, 1.3], [0.0, 1.7], [0.3, 1.7],
        [0.3, 3.0], [0.6, 3.0], [0.6, 2.8], [0.5, 2.8], [0.5, 0.0],
    ];
    prism(&mut slab, 100, Out::Through, &[&section], [0.0, 2.0]);
    let depth = [0.3, 0.5];
    let shafts = [[[1.0, 2.0], [0.3, 1.3], depth], [[1.2, 1.8], [1.0, 1.8], depth]];
    let area = 1.0 * 1.0 + 0.6 * 0.8 - 0.6 * 0.3;
    Case::new("IFCSLAB", slab, &shafts, (3.0 * 0.2 + 0.4 * 0.3 + 0.2 * 0.1) * 2.0 - area * 0.2)
}

/// Two cavities of less than 0.1 l that overlap, in the middle of 62.5 mm. Left
/// out below high detail (#16101), as they always were.
pub fn small_cavities_in_a_wall() -> Case {
    let depth = [7.0 / 256.0, 9.0 / 256.0];
    let cavities = [
        [[1.9375, 2.03125], depth, [1.0 - 2.0 / 256.0, 1.0 + 1.0 / 256.0]],
        [[1.96875, 2.0625], depth, [1.0 - 1.0 / 256.0, 1.0 + 2.0 / 256.0]],
    ];
    cut_as(2.5, 0.0625, &cavities, &[]).within_millilitres()
}

/// A niche from either side, reaching into what lies between them.
const NICHES: [Box3; 2] = [
    [[2.0 - 5.0 / 32.0, 2.0 + 5.0 / 32.0], [-1.0 / 64.0, 31.0 / 512.0], [1.0 - 1.0 / 32.0, 1.0 + 1.0 / 32.0]],
    [[2.0 - 5.0 / 32.0, 2.0 + 63.0 / 512.0], [33.0 / 512.0, 9.0 / 64.0], [1.0 - 1.0 / 32.0, 1.0 + 1.0 / 32.0]],
];

/// The slot joins the niches through the 3.9 mm between them. It reaches 2 mm past
/// the back one, and goes through the wall there.
pub fn slot_between_two_niches() -> Case {
    let slot = [[1.875, 2.125], [15.0 / 256.0, 17.0 / 256.0], [1.0 - 1.0 / 64.0, 1.0 + 1.0 / 64.0]];
    let mut case = cut_as(2.5, 0.125, &[slot, NICHES[0], NICHES[1]], &[through(slot, 0.125), NICHES[0], NICHES[1]]);
    // The strip is too narrow for the lines above, and 3.6 ml.
    case.lines.push(([2.124, 1.003], vec![]));
    case.within_millilitres()
}

/// Runs `$check` on every case above, each in a test of its own, in
/// `was_cut_through` if it went wrong before #16102, else in `as_before`.
macro_rules! test_each_cavity {
    ($check:path) => {
        wall_cavities::tests_of! { $check, was_cut_through,
            cavity_beside_a_hole,
            cavity_below_a_sloping_top,
            cavity_left_of_a_hole,
            cavity_right_of_a_hole,
            cavity_beside_a_flush_door,
            cavity_beside_a_door_within_rounding,
            small_holes_in_a_wall_whose_cavities_change_its_route,
            window_one_and_a_half_millimetres_short,
            window_a_little_more_than_a_millimetre_short,
            window_past_the_top_short_by_half_and_twenty_millimetres,
            vent_far_from_a_cavity,
            recess_turned_with_a_hole,
            shallow_recess_turned_with_a_hole,
            cavity_level_with_the_faces_beside_it,
        }
        wall_cavities::tests_of! { $check, as_before,
            box_in_front_of_a_wall,
            two_cavities_beside_a_window,
            cavity_within_a_deeper_one,
            overlapping_windows_five_millimetres_short,
            passage_two_millimetres_behind_a_niche,
            window_behind_a_sloping_face,
            recess_turned_against_a_hole,
            shallow_recess_turned_against_a_hole,
            shallow_recess_turned_almost_with_a_hole,
            cavity_beside_a_window_half_a_millimetre_short,
            slots_before_a_recess_in_a_sheet,
            lone_cavity,
            window_half_a_millimetre_short,
            passage_half_a_millimetre_behind_a_niche,
            lone_passage_half_a_millimetre_behind_a_niche,
            windows_above_a_plinth,
            windows_above_a_plinth_half_a_millimetre_short,
            recesses_back_to_back,
            recess_almost_through,
            rebate_far_from_the_origin_7920,
            rebate_far_from_the_origin_extruded_outwards_7920,
            stepped_window,
            stepped_window_with_a_rebate_in_two,
            shafts_above_a_beam,
            small_cavities_in_a_wall,
            slot_between_two_niches,
            vent_in_a_wall_without_a_cavity,
            vent_far_from_a_cavity_beside_a_hole,
        }
        wall_cavities::tests_in_every_order! { $check,
            a_cavity_beside_a_door_in_every_order,
            a_cavity_and_a_window_past_the_top_in_every_order,
            cavities_a_step_apart_and_a_window_past_the_top_in_every_order,
            cavities_that_touch_beside_a_door_in_every_order,
            a_window_in_several_bodies_in_every_order,
            openings_before_a_recess_in_every_order,
            a_window_in_two_bodies_beside_a_cavity_in_every_order,
            a_passage_of_four_boxes_in_every_order,
            a_window_beside_a_step_of_the_wall_both_ways,
            a_window_before_an_l_shaped_recess_both_ways,
            a_vent_beside_a_seam_that_a_cavity_keeps,
            a_window_in_parts_whose_merging_a_cavity_could_change,
            a_slot_close_beside_a_cavity,
            a_cavity_as_wide_as_a_window_past_the_top_in_every_order,
            a_cavity_behind_a_sloping_face_whichever_corner_is_first,
        }
    };
}
pub(crate) use test_each_cavity;

macro_rules! tests_of {
    ($check:path, $group:ident, $($case:ident,)*) => {
        mod $group {
            $(#[test]
            fn $case() {
                $check(&crate::wall_cavities::$case());
            })*
        }
    };
}
pub(crate) use tests_of;

/// The order of the openings in the file does not matter, nor do their ids or the
/// corner a triangle of the wall starts with.
macro_rules! tests_in_every_order {
    ($check:path, $($cases:ident,)*) => {
        mod in_every_order {
            $(#[test]
            fn $cases() {
                crate::wall_cavities::$cases().iter().for_each($check);
            })*
        }
    };
}
pub(crate) use tests_in_every_order;
