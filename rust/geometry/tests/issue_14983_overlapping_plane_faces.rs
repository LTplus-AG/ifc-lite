// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14983: some exporters write a plane face with an opening as two filled
//! faces on top of each other. Were such a solid closed at its round seams,
//! the per-element pass would turn the two against each other and they would
//! flicker, so the solid keeps its even steps and its open seams.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{orient_mesh_outward, GeometryRouter, Mesh};
use std::f64::consts::{PI, TAU};
use std::fmt::Write;

/// Directed edges of one loop.
type Loop = Vec<(usize, bool)>;

fn reversed(ring: &[(usize, bool)]) -> Loop {
    ring.iter().rev().map(|&(edge, forward)| (edge, !forward)).collect()
}

/// A closed ring at one height, counter-clockwise seen from above.
struct Ring {
    z: f64,
    points: Vec<usize>,
    vertices: Vec<usize>,
    /// The centre and radius of each round edge.
    arcs: Vec<Option<(f64, f64, f64)>>,
    edges: Loop,
}

/// The surface that round walls lie on.
#[derive(Clone, Copy, Debug)]
enum Round {
    Cylinder,
    Revolution,
}

struct Solid {
    source: String,
    next: usize,
    faces: Vec<usize>,
}

impl Solid {
    fn new() -> Self {
        let source = "#4=IFCCARTESIANPOINT((0.,0.,0.));#5=IFCDIRECTION((0.,0.,1.));#6=IFCDIRECTION((1.,0.,0.));\n\
             #7=IFCAXIS2PLACEMENT3D(#4,#5,#6);#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#7,$);\n\
             #9=IFCPLANE(#7);\n";
        Self { source: source.into(), next: 100, faces: Vec::new() }
    }

    fn add(&mut self, record: &str) -> usize {
        self.next += 1;
        writeln!(self.source, "#{}={record};", self.next).unwrap();
        self.next
    }

    fn point(&mut self, x: f64, y: f64, z: f64) -> usize {
        self.add(&format!("IFCCARTESIANPOINT(({x:.15},{y:.15},{z:.15}))"))
    }

    fn frame(&mut self, x: f64, y: f64, z: f64) -> usize {
        let at = self.point(x, y, z);
        self.add(&format!("IFCAXIS2PLACEMENT3D(#{at},#5,#6)"))
    }

    fn ring(&mut self, z: f64, corners: &[(f64, f64)], arcs: Vec<Option<(f64, f64, f64)>>) -> Ring {
        let (mut points, mut vertices) = (Vec::new(), Vec::new());
        for &(x, y) in corners {
            let at = self.point(x, y, z);
            points.push(at);
            vertices.push(self.add(&format!("IFCVERTEXPOINT(#{at})")));
        }
        let mut edges = Vec::new();
        for (i, arc) in arcs.iter().enumerate() {
            let curve = match arc {
                Some((x, y, r)) => {
                    let frame = self.frame(*x, *y, z);
                    format!("#{}", self.add(&format!("IFCCIRCLE(#{frame},{r:.15})")))
                }
                None => "$".into(),
            };
            let (from, to) = (vertices[i], vertices[(i + 1) % vertices.len()]);
            edges.push((self.add(&format!("IFCEDGECURVE(#{from},#{to},{curve},.T.)")), true));
        }
        Ring { z, points, vertices, arcs, edges }
    }

    /// A square of half width `h` whose corners are rounded with radius `r`.
    fn square(&mut self, z: f64, h: f64, r: f64) -> Ring {
        let c = h - r;
        let corners = [(h, -c), (h, c), (c, h), (-c, h), (-h, c), (-h, -c), (-c, -h), (c, -h)];
        let turn = |x: f64, y: f64| Some((x * c, y * c, r));
        let arcs = vec![None, turn(1., 1.), None, turn(-1., 1.), None, turn(-1., -1.), None, turn(1., -1.)];
        self.ring(z, &corners, arcs)
    }

    /// A circle about `(x, 0)` in `parts` arcs.
    fn circle(&mut self, z: f64, x: f64, r: f64, parts: usize) -> Ring {
        let corner = |i: usize| (TAU * i as f64 / parts as f64).sin_cos();
        let corners: Vec<_> = (0..parts).map(corner).map(|(sin, cos)| (x + r * cos, r * sin)).collect();
        self.ring(z, &corners, vec![Some((x, 0., r)); parts])
    }

    /// `outer` says whether the bound is marked as the outer one. As the
    /// exporters do, any other bound names its edges backwards.
    fn bound(&mut self, ring: &[(usize, bool)], outer: bool) -> usize {
        let (kind, sense, ring) = if outer {
            ("IFCFACEOUTERBOUND", "T", ring.to_vec())
        } else {
            ("IFCFACEBOUND", "F", reversed(ring))
        };
        let mut list = Vec::new();
        for (edge, forward) in ring {
            let way = if forward { "T" } else { "F" };
            list.push(format!("#{}", self.add(&format!("IFCORIENTEDEDGE(*,*,#{edge},.{way}.)"))));
        }
        let edges = self.add(&format!("IFCEDGELOOP(({}))", list.join(",")));
        self.add(&format!("{kind}(#{edges},.{sense}.)"))
    }

    /// A plane face that covers all of `ring`.
    fn filled(&mut self, ring: &[(usize, bool)], outer: bool) {
        let bound = self.bound(ring, outer);
        let face = self.add(&format!("IFCADVANCEDFACE((#{bound}),#9,.T.)"));
        self.faces.push(face);
    }

    fn holed(&mut self, ring: &[(usize, bool)], hole: &[(usize, bool)]) {
        let (outer, inner) = (self.bound(ring, true), self.bound(hole, false));
        let face = self.add(&format!("IFCADVANCEDFACE((#{outer},#{inner}),#9,.T.)"));
        self.faces.push(face);
    }

    /// The walls between two rings, facing away from the middle or, for a
    /// recess, towards it.
    fn walls(&mut self, low: &Ring, high: &Ring, recess: bool, round: Round) {
        let n = low.vertices.len();
        let mut rise = Vec::new();
        for (a, b) in low.vertices.iter().zip(&high.vertices) {
            rise.push(self.add(&format!("IFCEDGECURVE(#{a},#{b},$,.T.)")));
        }
        for i in 0..n {
            let sides = vec![(low.edges[i].0, true), (rise[(i + 1) % n], true), (high.edges[i].0, false), (rise[i], false)];
            let sides = if recess { reversed(&sides) } else { sides };
            let Some((x, y, r)) = low.arcs[i] else {
                self.filled(&sides, true);
                continue;
            };
            let surface = match round {
                Round::Cylinder => {
                    let frame = self.frame(x, y, low.z);
                    self.add(&format!("IFCCYLINDRICALSURFACE(#{frame},{r:.15})"))
                }
                Round::Revolution => {
                    let (from, to, foot) = (self.point(x + r, y, low.z), self.point(x + r, y, high.z), self.point(x, y, 0.));
                    let line = self.add(&format!("IFCPOLYLINE((#{from},#{to}))"));
                    let profile = self.add(&format!("IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#{line})"));
                    let axis = self.add(&format!("IFCAXIS1PLACEMENT(#{foot},#5)"));
                    self.add(&format!("IFCSURFACEOFREVOLUTION(#{profile},$,#{axis})"))
                }
            };
            let (bound, sense) = (self.bound(&sides, true), if recess { "F" } else { "T" });
            let face = self.add(&format!("IFCADVANCEDFACE((#{bound}),#{surface},.{sense}.)"));
            self.faces.push(face);
        }
    }

    /// A polygon that is no advanced face.
    fn plain(&mut self, corners: [usize; 4]) -> usize {
        let polygon = self.add(&format!("IFCPOLYLOOP(({}))", corners.map(|id| format!("#{id}")).join(",")));
        let bound = self.add(&format!("IFCFACEOUTERBOUND(#{polygon},.T.)"));
        self.add(&format!("IFCFACE((#{bound}))"))
    }

    fn mesh(self) -> Mesh {
        self.mesh_as("IFCADVANCEDBREP(#21)", "AdvancedBrep")
    }

    /// The solid as the viewer gets it: read, then turned outward.
    fn mesh_as(mut self, item: &str, kind: &str) -> Mesh {
        let faces: Vec<_> = self.faces.iter().map(|id| format!("#{id}")).collect();
        writeln!(
            self.source,
            "#21=IFCCLOSEDSHELL(({}));#22={item};\n\
             #23=IFCSHAPEREPRESENTATION(#8,'Body','{kind}',(#22));#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n\
             #25=IFCLOCALPLACEMENT($,#7);#26=IFCMEMBER('0000000000000000000002',$,'solid',$,$,#25,#24,$,$);",
            faces.join(",")
        )
        .unwrap();
        let mut decoder = EntityDecoder::new(&self.source);
        decoder.seed_unit_scales(1.0, 1.0);
        let member = decoder.decode_by_id(26).unwrap();
        let mut mesh = GeometryRouter::new().process_element(&member, &mut decoder).expect("the solid meshes");
        orient_mesh_outward(&mut mesh);
        mesh
    }
}

fn triangles(mesh: &Mesh) -> impl Iterator<Item = [[f64; 3]; 3]> + '_ {
    mesh.indices.chunks_exact(3).map(|t| {
        [0, 1, 2].map(|k| {
            let at = 3 * t[k] as usize;
            [0, 1, 2].map(|axis| f64::from(mesh.positions[at + axis]) + mesh.origin[axis])
        })
    })
}

/// Upward and downward area of the faces at height `z`.
fn areas(mesh: &Mesh, z: f64) -> (f64, f64) {
    let (mut up, mut down) = (0.0, 0.0);
    for [a, b, c] in triangles(mesh).filter(|t| t.iter().all(|p| (p[2] - z).abs() < 2e-6)) {
        let area = 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]));
        if area > 0.0 {
            up += area;
        } else {
            down -= area;
        }
    }
    (up, down)
}

/// Triangles of the round wall of radius `r` about the middle.
fn wall(mesh: &Mesh, r: f64) -> usize {
    let on_wall = |p: &[f64; 3]| (p[0].hypot(p[1]) - r).abs() < 1e-5;
    triangles(mesh).filter(|t| t.iter().all(on_wall) && t.iter().any(|p| p[2] != t[0][2])).count()
}

/// A plate 0.1 m thick with a round recess 0.05 m deep. The top is one face
/// with a hole, or else two filled faces.
fn plate(hole: bool, round: Round) -> Mesh {
    let mut s = Solid::new();
    let (low, high) = (s.square(0.0, 0.2, 0.02), s.square(0.1, 0.2, 0.02));
    let (floor, rim) = (s.circle(0.05, 0.0, 0.1, 1), s.circle(0.1, 0.0, 0.1, 1));
    s.filled(&reversed(&low.edges), true);
    s.walls(&low, &high, false, Round::Cylinder);
    if hole {
        s.holed(&high.edges, &reversed(&rim.edges));
    } else {
        s.filled(&high.edges, true);
        s.filled(&rim.edges, false);
    }
    s.walls(&floor, &rim, true, round);
    s.filled(&floor.edges, true);
    s.mesh()
}

/// The parts of a wall socket, with the bounds and directions that its
/// exporter gives them: a front plate 62 mm wide on a body 64 mm wide, a round
/// recess through both and two pin holes in its floor. Where two parts meet,
/// each fills the common plane, and the recess and pins have lids.
fn socket() -> Mesh {
    let mut s = Solid::new();
    let (front, back) = (s.square(0.0, 0.031, 0.001), s.square(-0.001, 0.031, 0.001));
    let (body, far) = (s.square(-0.001, 0.032, 0.002), s.square(-0.011, 0.032, 0.002));
    let (mouth, step) = (s.circle(0.0, 0.0, 0.020, 2), s.circle(-0.001, 0.0, 0.020, 2));
    let (well, floor) = (s.circle(-0.001, 0.0, 0.018, 2), s.circle(-0.010, 0.0, 0.018, 2));
    s.holed(&front.edges, &reversed(&mouth.edges));
    s.walls(&back, &front, false, Round::Cylinder);
    s.filled(&reversed(&back.edges), true);
    s.filled(&reversed(&body.edges), false);
    s.walls(&far, &body, false, Round::Cylinder);
    s.filled(&far.edges, false);
    s.walls(&step, &mouth, true, Round::Cylinder);
    s.holed(&step.edges, &reversed(&well.edges));
    s.walls(&floor, &well, true, Round::Cylinder);
    s.filled(&reversed(&floor.edges), false);
    for (x, outer) in [(-0.0095, true), (0.0095, false)] {
        let (inner, end) = (s.circle(-0.010, x, 0.0025, 2), s.circle(-0.011, x, 0.0025, 2));
        s.walls(&end, &inner, true, Round::Cylinder);
        for (lid, up) in [(&inner, !outer), (&end, outer)] {
            let edges = if up { lid.edges.clone() } else { reversed(&lid.edges) };
            s.filled(&edges, outer);
        }
    }
    s.mesh()
}

#[test]
fn issue_14983_faces_filled_on_top_of_each_other_keep_their_facing() {
    for (round, count) in [(Round::Cylinder, 64), (Round::Revolution, 72)] {
        let mesh = plate(false, round);
        let (up, down) = areas(&mesh, 0.1);
        assert!(up > 0.19 && down < 1e-6, "{round:?}: {up} m2 up and {down} m2 down in the top plane");
        assert_eq!(wall(&mesh, 0.1), count, "{round:?}: the wall keeps its even steps");
    }
}

#[test]
fn issue_14983_the_parts_of_a_socket_keep_their_facing() {
    let mesh = socket();
    let square = |h: f64, r: f64| 4.0 * h * h - (4.0 - PI) * r * r;
    let (front, body) = (square(0.031, 0.001), square(0.032, 0.002));
    let ledge = PI * (0.020_f64.powi(2) - 0.018_f64.powi(2));
    let pin = PI * 0.0025_f64.powi(2);
    // Between front plate and body, only the ledge round the recess faces up.
    let (up, down) = areas(&mesh, -0.001);
    assert!(up < 1.2 * ledge, "{up} m2 up between the parts, the ledge has {ledge}");
    assert!((down - front - body).abs() < 0.01 * body, "{down} m2 down between the parts");
    // On the far side, only one of the pin lids faces the other way.
    let (up, down) = areas(&mesh, -0.011);
    assert!((up - body - pin).abs() < 0.01 * body && down < 1.01 * pin, "{up} m2 up and {down} m2 down on the far side");
}

/// A block with round corners as a surface model. Its four flat walls are
/// polygons, and one of them has an `opening` written as a filled polygon.
fn block(opening: bool) -> Mesh {
    let mut s = Solid::new();
    let (low, high) = (s.square(0.0, 0.2, 0.02), s.square(0.1, 0.2, 0.02));
    s.filled(&reversed(&low.edges), true);
    s.filled(&high.edges, true);
    let first = s.faces.len();
    s.walls(&low, &high, false, Round::Cylinder);
    for i in (0..8).step_by(2) {
        s.faces[first + i] = s.plain([low.points[i], low.points[i + 1], high.points[i + 1], high.points[i]]);
    }
    if opening {
        let corners = [(-0.05, 0.03), (0.05, 0.03), (0.05, 0.07), (-0.05, 0.07)].map(|(y, z)| s.point(0.2, y, z));
        let face = s.plain(corners);
        s.faces.push(face);
    }
    s.mesh_as("IFCSHELLBASEDSURFACEMODEL((#21))", "SurfaceModel")
}

#[test]
fn issue_14983_polygons_on_top_of_each_other_count_as_well() {
    let corner = |mesh: &Mesh| {
        let on_corner = |p: &[f64; 3]| p[0] > 0.1799 && p[1] > 0.1799 && ((p[0] - 0.18).hypot(p[1] - 0.18) - 0.02).abs() < 1e-5;
        triangles(mesh).filter(|t| t.iter().all(on_corner) && t.iter().any(|p| p[2] != t[0][2])).count()
    };
    assert_eq!(corner(&block(false)), 2 * 10, "a round corner steps with its edges");
    assert_eq!(corner(&block(true)), 2 * 9 * 3, "under a doubled wall it keeps its even steps");
}

#[test]
fn issue_14983_the_same_plate_with_a_real_hole_closes() {
    for round in [Round::Cylinder, Round::Revolution] {
        let mesh = plate(true, round);
        let edges = EdgeLedger::build(&mesh, VertexKey::GridMul(1e5), Degenerate::Reject);
        assert!(!edges.rejected() && !edges.is_empty() && edges.strictly_paired(), "{round:?}: the plate closes");
        let (up, down) = areas(&mesh, 0.1);
        assert!((0.12..0.13).contains(&up) && down < 1e-6, "{round:?}: {up} m2 up and {down} m2 down");
        assert_eq!(wall(&mesh, 0.1), 74, "{round:?}: the wall steps with its rims, 37 round a full turn");
    }
}
