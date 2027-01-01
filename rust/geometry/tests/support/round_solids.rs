// SPDX-License-Identifier: MPL-2.0
//! Made-up solids with a round face whose arcs end at corners that do not lie on
//! them (#14983), for `issue_14983_corners_off_their_face.rs`.

use std::fmt::Write;

pub(super) type P = [f64; 3];

struct Solid {
    source: String,
    next_id: u32,
    origin: P,
}

impl Solid {
    /// A solid whose every point and frame is moved by `origin`. The member that
    /// holds it is placed at zero.
    fn at(origin: P) -> Self {
        let [x, y, z] = origin;
        let source = format!(
            "#4=IFCCARTESIANPOINT(({x:.15},{y:.15},{z:.15}));\n\
             #5=IFCDIRECTION((0.,0.,1.));\n\
             #6=IFCDIRECTION((1.,0.,0.));\n\
             #7=IFCAXIS2PLACEMENT3D(#4,#5,#6);\n\
             #11=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #12=IFCAXIS2PLACEMENT3D(#11,#5,#6);\n\
             #8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#12,$);\n"
        );
        Self { source, next_id: 100, origin }
    }

    fn add(&mut self, record: String) -> u32 {
        self.next_id += 1;
        writeln!(self.source, "#{}={record};", self.next_id).unwrap();
        self.next_id
    }

    fn point(&mut self, at: P) -> u32 {
        let [x, y, z] = [0, 1, 2].map(|i| at[i] + self.origin[i]);
        self.add(format!("IFCCARTESIANPOINT(({x:.15},{y:.15},{z:.15}))"))
    }

    fn vertex(&mut self, at: P) -> u32 {
        let p = self.point(at);
        self.add(format!("IFCVERTEXPOINT(#{p})"))
    }

    fn line(&mut self, start: u32, end: u32) -> u32 {
        self.add(format!("IFCEDGECURVE(#{start},#{end},$,.T.)"))
    }

    /// An arc round the axis of `frame`, through its origin's plane.
    fn arc(&mut self, start: u32, end: u32, frame: u32, r: f64) -> u32 {
        let circle = self.add(format!("IFCCIRCLE(#{frame},{r:.15})"));
        self.add(format!("IFCEDGECURVE(#{start},#{end},#{circle},.T.)"))
    }

    fn bound(&mut self, edges: &[(u32, bool)]) -> u32 {
        self.bound_as(edges, "IFCFACEOUTERBOUND", ".T.")
    }

    fn bound_as(&mut self, edges: &[(u32, bool)], kind: &str, sense: &str) -> u32 {
        let oriented: Vec<String> = edges
            .iter()
            .map(|&(edge, forward)| format!("#{}", self.add(format!("IFCORIENTEDEDGE(*,*,#{edge},{})", if forward { ".T." } else { ".F." }))))
            .collect();
        let edge_loop = self.add(format!("IFCEDGELOOP(({}))", oriented.join(",")));
        self.add(format!("{kind}(#{edge_loop},{sense})"))
    }

    /// A plane through `at` that looks along `axis`.
    fn plane_at(&mut self, at: P, axis: P) -> u32 {
        let [x, y, z] = axis;
        let (at, axis) = (self.point(at), self.add(format!("IFCDIRECTION(({x:.15},{y:.15},{z:.15}))")));
        let frame = self.add(format!("IFCAXIS2PLACEMENT3D(#{at},#{axis},$)"));
        self.add(format!("IFCPLANE(#{frame})"))
    }

    /// A face on `plane`. With `wrong` its bound is marked `.F.`, though its edges
    /// already run the right way.
    fn face_on(&mut self, plane: u32, edges: &[(u32, bool)], wrong: bool) -> u32 {
        let bound = if wrong { self.bound_as(edges, "IFCFACEBOUND", ".F.") } else { self.bound(edges) };
        self.add(format!("IFCADVANCEDFACE((#{bound}),#{plane},.T.)"))
    }

    fn plane(&mut self, edges: &[(u32, bool)]) -> u32 {
        self.plane_in(edges, 7)
    }

    fn plane_in(&mut self, edges: &[(u32, bool)], frame: u32) -> u32 {
        let bound = self.bound(edges);
        let plane = self.add(format!("IFCPLANE(#{frame})"));
        self.add(format!("IFCADVANCEDFACE((#{bound}),#{plane},.T.)"))
    }

    fn cylinder(&mut self, edges: &[(u32, bool)], frame: u32, r: f64) -> u32 {
        let bound = self.bound(edges);
        let surface = self.add(format!("IFCCYLINDRICALSURFACE(#{frame},{r:.15})"));
        self.add(format!("IFCADVANCEDFACE((#{bound}),#{surface},.T.)"))
    }

    /// The side of a cylinder that faces its axis, as the inside of a tube.
    fn bore(&mut self, edges: &[(u32, bool)], frame: u32, r: f64) -> u32 {
        let bound = self.bound(edges);
        let surface = self.add(format!("IFCCYLINDRICALSURFACE(#{frame},{r:.15})"));
        self.add(format!("IFCADVANCEDFACE((#{bound}),#{surface},.F.)"))
    }

    /// The frame 7, moved up to `z`.
    fn frame_at(&mut self, z: f64) -> u32 {
        let centre = self.point([0.0, 0.0, z]);
        self.add(format!("IFCAXIS2PLACEMENT3D(#{centre},#5,#6)"))
    }

    /// The faces as the `IfcAdvancedBrep` 22 in the member 26.
    fn member(mut self, faces: &[u32]) -> String {
        let list: Vec<String> = faces.iter().map(|id| format!("#{id}")).collect();
        writeln!(
            self.source,
            "#21=IFCCLOSEDSHELL(({}));\n\
             #22=IFCADVANCEDBREP(#21);\n\
             #23=IFCSHAPEREPRESENTATION(#8,'Body','AdvancedBrep',(#22));\n\
             #24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n\
             #25=IFCLOCALPLACEMENT($,#12);\n\
             #26=IFCMEMBER('0000000000000000000002',$,'solid',$,$,#25,#24,$,$);",
            list.join(",")
        )
        .unwrap();
        self.source
    }
}

/// The radius and the length of the solids. A flat cap of a 10 mm tube loses a
/// triangle at the highest level, and these tests are not about it.
pub(super) const R: f64 = 0.05;
pub(super) const H: f64 = 0.25;

/// A bar of the length [`H`] whose section is the part of a circle of the
/// radius [`R`] above the line y = `level`, in a file with `unit` units a metre.
/// The two upper corners lie `off` the circle, in metres, outwards along that
/// line: its flat side stays flat. Also the four corners, in metres.
pub(super) fn bar_with_corners_off(level: f64, off: [f64; 2], unit: f64) -> (String, [P; 4]) {
    let mut s = Solid::at([0.0; 3]);
    let x = |r: f64| (r * r - level * level).sqrt();
    let corners = [[x(R), level, 0.0], [-x(R), level, 0.0], [x(R + off[0]), level, H], [-x(R + off[1]), level, H]];
    let [a0, b0, a1, b1] = corners.map(|at| s.vertex(at.map(|v| v * unit)));
    let (r, top) = (R * unit, s.frame_at(H * unit));
    let (arc0, arc1) = (s.arc(a0, b0, 7, r), s.arc(a1, b1, top, r));
    let (up_a, up_b, side0, side1) = (s.line(a0, a1), s.line(b0, b1), s.line(a0, b0), s.line(a1, b1));
    let down = s.add("IFCDIRECTION((0.,-1.,0.))".to_string());
    let on_side = s.point([0.0, level * unit, 0.0]);
    let side = s.add(format!("IFCAXIS2PLACEMENT3D(#{on_side},#{down},#6)"));
    let faces = [
        s.plane(&[(arc0, false), (side0, true)]),
        s.cylinder(&[(arc0, true), (up_b, true), (arc1, false), (up_a, false)], 7, r),
        s.plane_in(&[(side0, false), (up_a, true), (side1, true), (up_b, false)], side),
        s.plane_in(&[(arc1, true), (side1, false)], top),
    ];
    (s.member(&faces), corners)
}

/// Half a round bar of the length [`H`] with a recess in its flat side, and a lid
/// over the recess on the plane of that side, as the wall sockets are written. Its
/// two upper corners lie `off` the circle. With `wrong` the outline of the flat side
/// is marked `.F.`, though its edges run the right way: it is then drawn from behind.
/// It lies a metre from zero on each axis: a corner at y = 0 comes out of the sine of
/// half a turn as 6e-18, and a face is only turned if its corners are the same bits.
pub(super) fn bar_with_a_recess(off: [f64; 2], wrong: bool) -> String {
    let mut s = Solid::at([1.0; 3]);
    let [a0, b0, a1, b1] = [[R, 0.0, 0.0], [-R, 0.0, 0.0], [R + off[0], 0.0, H], [-R - off[1], 0.0, H]].map(|at| s.vertex(at));
    let upper = s.frame_at(H);
    let (arc0, arc1) = (s.arc(a0, b0, 7, R), s.arc(a1, b1, upper, R));
    let (up_a, up_b, side0, side1) = (s.line(a0, a1), s.line(b0, b1), s.line(a0, b0), s.line(a1, b1));
    let (foot, top) = (s.plane_at([0.0; 3], [0.0, 0.0, -1.0]), s.plane_at([0.0, 0.0, H], [0.0, 0.0, 1.0]));
    let side = s.plane_at([0.0; 3], [0.0, -1.0, 0.0]);
    // The corners of the recess, against the clock as one looks at the flat side.
    let (half, low, high, deep) = RECESS;
    let corners = [[-half, low], [half, low], [half, high], [-half, high]];
    let [front, back] = [0.0, deep].map(|y| corners.map(|[x, z]| s.vertex([x, y, z])));
    let [rim, floor] = [front, back].map(|ring| [0, 1, 2, 3].map(|k| s.line(ring[k], ring[(k + 1) % 4])));
    let into = [0, 1, 2, 3].map(|k| s.line(front[k], back[k]));
    let bottom = s.plane_at([0.0, deep, low], [0.0, -1.0, 0.0]);
    let mut faces = vec![
        s.face_on(foot, &[(arc0, false), (side0, true)], false),
        s.cylinder(&[(arc0, true), (up_b, true), (arc1, false), (up_a, false)], 7, R),
        s.face_on(side, &[(side0, false), (up_a, true), (side1, true), (up_b, false)], wrong),
        s.face_on(top, &[(arc1, true), (side1, false)], false),
        s.face_on(side, &[(rim[3], false), (rim[2], false), (rim[1], false), (rim[0], false)], false),
        s.face_on(bottom, &floor.map(|edge| (edge, true)), false),
    ];
    for (k, axis) in [[0.0, 0.0, 1.0], [-1.0, 0.0, 0.0], [0.0, 0.0, -1.0], [1.0, 0.0, 0.0]].into_iter().enumerate() {
        let wall = s.plane_at([corners[k][0], 0.0, corners[k][1]], axis);
        faces.push(s.face_on(wall, &[(rim[k], true), (into[(k + 1) % 4], true), (floor[k], false), (into[k], false)], false));
    }
    s.member(&faces)
}

/// The recess of [`bar_with_a_recess`]: half its width, its lower and upper end, and
/// how deep it is.
pub(super) const RECESS: (f64, f64, f64, f64) = (0.015, 0.1, 0.15, 0.01);

/// A tube of the radius [`R`] and the length [`H`] in two halves, its wall
/// `wall` thick. The arcs of its inside end at the corners of the arcs of its
/// outside, so the two halves are two crescents that meet at two straight
/// edges, each an edge of four faces.
pub(super) fn tube_of_crescents(wall: f64) -> String {
    let mut s = Solid::at([0.0; 3]);
    let top = s.frame_at(H);
    let [a0, b0, a1, b1] = [[R, 0.0, 0.0], [-R, 0.0, 0.0], [R, 0.0, H], [-R, 0.0, H]].map(|at| s.vertex(at));
    let (up_a, up_b) = (s.line(a0, a1), s.line(b0, b1));
    let mut faces = Vec::new();
    for (from, to) in [((a0, a1, up_a), (b0, b1, up_b)), ((b0, b1, up_b), (a0, a1, up_a))] {
        let (out0, in0) = (s.arc(from.0, to.0, 7, R), s.arc(from.0, to.0, 7, R - wall));
        let (out1, in1) = (s.arc(from.1, to.1, top, R), s.arc(from.1, to.1, top, R - wall));
        faces.extend([
            s.plane(&[(out0, false), (in0, true)]),
            s.cylinder(&[(out0, true), (to.2, true), (out1, false), (from.2, false)], 7, R),
            s.bore(&[(in0, false), (from.2, true), (in1, true), (to.2, false)], 7, R - wall),
            s.plane_in(&[(out1, true), (in1, false)], top),
        ]);
    }
    s.member(&faces)
}

/// The plate of [`tube_on_a_plate`]: half its width, its thickness, and how deep the
/// inside of the tube goes into it.
pub(super) const PLATE: (f64, f64, f64) = (0.1, 0.1, 0.05);

/// The tube of [`tube_of_crescents`] on a plate, its inside going on into the plate as a
/// blind hole, as in the solid 172368 of the file. Where the two halves meet, the inside
/// and the outside each have a straight edge of their own between the same two corners.
/// The top of the plate is one filled face and the foot of the tube another one on the
/// same plane. With `wrong` the top is drawn from behind, as in [`bar_with_a_recess`].
pub(super) fn tube_on_a_plate(wall: f64, wrong: bool) -> String {
    let mut s = Solid::at([1.0; 3]);
    let (half, thick, deep) = PLATE;
    let (inner, top, bottom) = (R - wall, s.frame_at(H), s.frame_at(-deep));
    let [a, b] = [1.0, -1.0].map(|side| [[side * inner, 0.0, -deep], [side * R, 0.0, 0.0], [side * R, 0.0, H]].map(|at| s.vertex(at)));
    // Of each side: the edge in the plate, then that of the outside and of the inside.
    let [up_a, up_b] = [a, b].map(|[low, foot, head]| [s.line(low, foot), s.line(foot, head), s.line(foot, head)]);
    let (mut faces, mut foot, mut floor) = (Vec::new(), Vec::new(), Vec::new());
    for (from, to, up_from, up_to) in [(a, b, up_a, up_b), (b, a, up_b, up_a)] {
        let low = s.arc(from[0], to[0], bottom, inner);
        let (out0, in0) = (s.arc(from[1], to[1], 7, R), s.arc(from[1], to[1], 7, inner));
        let (out1, in1) = (s.arc(from[2], to[2], top, R), s.arc(from[2], to[2], top, inner));
        faces.extend([
            s.bore(&[(low, false), (up_from[0], true), (in0, true), (up_to[0], false)], 7, inner),
            s.cylinder(&[(out0, true), (up_to[1], true), (out1, false), (up_from[1], false)], 7, R),
            s.bore(&[(in0, false), (up_from[2], true), (in1, true), (up_to[2], false)], 7, inner),
            s.plane_in(&[(out1, true), (in1, false)], top),
        ]);
        foot.insert(0, (out0, false));
        floor.push((low, true));
    }
    let corners = [[-half, -half], [half, -half], [half, half], [-half, half]];
    let [over, under] = [0.0, -thick].map(|z| corners.map(|[x, y]| s.vertex([x, y, z])));
    let [rim, sole] = [over, under].map(|ring| [0, 1, 2, 3].map(|k| s.line(ring[k], ring[(k + 1) % 4])));
    let rise = [0, 1, 2, 3].map(|k| s.line(under[k], over[k]));
    let level = s.plane_at([0.0; 3], [0.0, 0.0, 1.0]);
    let below = s.plane_at([0.0, 0.0, -thick], [0.0, 0.0, -1.0]);
    faces.extend([
        s.face_on(level, &rim.map(|edge| (edge, true)), wrong),
        s.face_on(level, &foot, false),
        s.plane_in(&floor, bottom),
        s.face_on(below, &[3, 2, 1, 0].map(|k| (sole[k], false)), false),
    ]);
    for (k, axis) in [[0.0, -1.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [-1.0, 0.0, 0.0]].into_iter().enumerate() {
        let side = s.plane_at([corners[k][0], corners[k][1], 0.0], axis);
        faces.push(s.face_on(side, &[(sole[k], true), (rise[(k + 1) % 4], true), (rim[k], false), (rise[k], false)], false));
    }
    s.member(&faces)
}
