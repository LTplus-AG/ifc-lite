// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Writes an `IfcAdvancedBrep` of plates, walls and recesses, and meshes it.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{orient_mesh_outward, GeometryRouter, Mesh, TessellationQuality};
use std::collections::HashMap;
use std::f64::consts::TAU;
use std::fmt::Write;

/// Directed edges of one loop.
pub type Loop = Vec<(usize, bool)>;

pub fn reversed(ring: &[(usize, bool)]) -> Loop {
    ring.iter().rev().map(|&(edge, forward)| (edge, !forward)).collect()
}

/// A closed ring at one height, counter-clockwise seen from above.
pub struct Ring {
    pub z: f64,
    pub points: Vec<usize>,
    corners: Vec<(f64, f64)>,
    vertices: Vec<usize>,
    /// The centre and radius of each round edge.
    arcs: Vec<Option<(f64, f64, f64)>>,
    pub edges: Loop,
}

/// The surface that round walls lie on.
#[derive(Clone, Copy, Debug)]
pub enum Round {
    Cylinder,
    Revolution,
}

/// How the file marks the sense of its bounds.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Senses {
    /// As the exporters do: every bound but the outer one is `.F.`, and its
    /// edges still run the way the face needs them.
    Wrong,
    /// Every bound is `.F.` and its edges run backwards, as they then must.
    Backward,
    /// Every bound is `.T.`.
    Forward,
    /// Every bound is `.F.` and its edges run the right way all the same, so that every plane
    /// face is drawn from behind.
    Behind,
}

/// Stands for a gap in the list of faces (`$`).
pub const NO_FACE: usize = 0;

/// What a loop of `Solid::marked` bounds.
#[derive(Clone, Copy, Debug)]
pub enum Bound {
    Outline,
    Hole,
}

#[derive(Clone)]
pub struct Solid {
    source: String,
    next: usize,
    pub faces: Vec<usize>,
    pub senses: Senses,
    /// The `SameSense` of the faces that are added next. On a round wall it is the other way
    /// round in a recess.
    pub same_sense: bool,
    /// Corners and straight edges that polygons share, each `group` its own.
    corners: HashMap<(usize, [i64; 3]), usize>,
    lines: HashMap<(usize, usize), usize>,
    pub group: usize,
    pub quality: TessellationQuality,
    /// How far the whole solid lies from the origin on each axis.
    pub far: f64,
}

impl Solid {
    pub fn new() -> Self {
        let source = "#4=IFCCARTESIANPOINT((0.,0.,0.));#5=IFCDIRECTION((0.,0.,1.));#6=IFCDIRECTION((1.,0.,0.));\n\
             #7=IFCAXIS2PLACEMENT3D(#4,#5,#6);#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#7,$);\n";
        let (corners, lines) = (HashMap::new(), HashMap::new());
        Self { source: source.into(), next: 100, faces: Vec::new(), senses: Senses::Wrong, same_sense: true, corners, lines, group: 0, quality: TessellationQuality::Medium, far: 0. }
    }

    pub fn add(&mut self, record: &str) -> usize {
        self.next += 1;
        writeln!(self.source, "#{}={record};", self.next).unwrap();
        self.next
    }

    pub fn point(&mut self, x: f64, y: f64, z: f64) -> usize {
        let [x, y, z] = [x, y, z].map(|c| c + self.far);
        self.add(&format!("IFCCARTESIANPOINT(({x:.15},{y:.15},{z:.15}))"))
    }

    fn frame(&mut self, x: f64, y: f64, z: f64) -> usize {
        let at = self.point(x, y, z);
        self.add(&format!("IFCAXIS2PLACEMENT3D(#{at},#5,#6)"))
    }

    /// A new plane through `at`.
    pub fn plane(&mut self, at: [f64; 3], normal: [f64; 3]) -> usize {
        let at = self.point(at[0], at[1], at[2]);
        let normal = self.add(&format!("IFCDIRECTION(({:.15},{:.15},{:.15}))", normal[0], normal[1], normal[2]));
        let frame = self.add(&format!("IFCAXIS2PLACEMENT3D(#{at},#{normal},$)"));
        self.add(&format!("IFCPLANE(#{frame})"))
    }

    /// A level plane that looks up, under an id of the caller's choice.
    pub fn plane_as(&mut self, as_id: usize, at: [f64; 3]) {
        let frame = self.frame(at[0], at[1], at[2]);
        writeln!(self.source, "#{as_id}=IFCPLANE(#{frame});").unwrap();
    }

    /// A new level plane that looks up or down.
    pub fn level(&mut self, z: f64, up: bool) -> usize {
        self.plane([0., 0., z], [0., 0., if up { 1. } else { -1. }])
    }

    pub fn ring(&mut self, z: f64, corners: &[(f64, f64)], arcs: Vec<Option<(f64, f64, f64)>>) -> Ring {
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
        Ring { z, points, corners: corners.to_vec(), vertices, arcs, edges }
    }

    /// A square of half width `h` whose corners are rounded with radius `r`.
    pub fn square(&mut self, z: f64, h: f64, r: f64) -> Ring {
        let c = h - r;
        let corners = [(h, -c), (h, c), (c, h), (-c, h), (-h, c), (-h, -c), (-c, -h), (c, -h)];
        let turn = |x: f64, y: f64| Some((x * c, y * c, r));
        let arcs = vec![None, turn(1., 1.), None, turn(-1., 1.), None, turn(-1., -1.), None, turn(1., -1.)];
        self.ring(z, &corners, arcs)
    }

    /// A circle about `(x, 0)` in `parts` arcs.
    pub fn circle(&mut self, z: f64, x: f64, r: f64, parts: usize) -> Ring {
        let corner = |i: usize| (TAU * i as f64 / parts as f64).sin_cos();
        let corners: Vec<_> = (0..parts).map(corner).map(|(sin, cos)| (x + r * cos, r * sin)).collect();
        self.ring(z, &corners, vec![Some((x, 0., r)); parts])
    }

    /// A loop of straight edges. Polygons that meet use the same corners and edges.
    pub fn polygon(&mut self, points: &[[f64; 3]]) -> Loop {
        let mut ids = Vec::new();
        for &[x, y, z] in points {
            let key = (self.group, [x, y, z].map(|c| (c * 1e6).round() as i64));
            let id = self.corners.get(&key).copied().unwrap_or_else(|| {
                let at = self.point(x, y, z);
                self.add(&format!("IFCVERTEXPOINT(#{at})"))
            });
            self.corners.insert(key, id);
            ids.push(id);
        }
        let mut edges = Vec::new();
        for (i, &from) in ids.iter().enumerate() {
            let to = ids[(i + 1) % ids.len()];
            let (low, high) = (from.min(to), from.max(to));
            let edge = self.lines.get(&(low, high)).copied();
            let edge = edge.unwrap_or_else(|| self.add(&format!("IFCEDGECURVE(#{low},#{high},$,.T.)")));
            self.lines.insert((low, high), edge);
            edges.push((edge, from < to));
        }
        edges
    }

    /// Gives the polygons that follow an edge of their own between two corners. If it is `torn`,
    /// it ends at a second vertex in the same place.
    pub fn another_edge(&mut self, ends: [[f64; 3]; 2], torn: bool) {
        self.polygon(&ends);
        let [(from, _), (to, [x, y, z])] = ends.map(|p| (self.corners[&(self.group, p.map(|c| (c * 1e6).round() as i64))], p));
        let end = if torn {
            let at = self.point(x, y, z);
            self.add(&format!("IFCVERTEXPOINT(#{at})"))
        } else {
            to
        };
        assert!(from < to, "the corner that is older comes first");
        let edge = self.add(&format!("IFCEDGECURVE(#{from},#{end},$,.T.)"));
        self.lines.insert((from, to), edge);
    }

    /// `outer` says whether the bound is marked as the outer one.
    fn bound(&mut self, ring: &[(usize, bool)], outer: bool) -> usize {
        let kind = if outer { "IFCFACEOUTERBOUND" } else { "IFCFACEBOUND" };
        let (sense, ring) = match self.senses {
            Senses::Wrong => (if outer { "T" } else { "F" }, ring.to_vec()),
            Senses::Backward => ("F", reversed(ring)),
            Senses::Forward => ("T", ring.to_vec()),
            Senses::Behind => ("F", ring.to_vec()),
        };
        self.bound_as(&ring, kind, sense)
    }

    fn bound_as(&mut self, ring: &[(usize, bool)], kind: &str, sense: &str) -> usize {
        let mut list = Vec::new();
        for &(edge, forward) in ring {
            let way = if forward { "T" } else { "F" };
            list.push(format!("#{}", self.add(&format!("IFCORIENTEDEDGE(*,*,#{edge},.{way}.)"))));
        }
        let edges = self.add(&format!("IFCEDGELOOP(({}))", list.join(",")));
        self.add(&format!("{kind}(#{edges},.{sense}.)"))
    }

    /// A face on `plane` that covers all of `ring`.
    pub fn filled(&mut self, plane: usize, ring: &[(usize, bool)], outer: bool) {
        let bound = self.bound(ring, outer);
        self.plane_face(plane, &format!("#{bound}"));
    }

    fn plane_face(&mut self, plane: usize, bounds: &str) {
        let sense = if self.same_sense { "T" } else { "F" };
        let face = self.add(&format!("IFCADVANCEDFACE(({bounds}),#{plane},.{sense}.)"));
        self.faces.push(face);
    }

    /// One face of several loops, each an outline or a hole with a mark of its own. Their
    /// edges run the way they are given, whatever the mark says.
    pub fn marked(&mut self, plane: usize, loops: &[(Loop, Bound, bool)]) {
        let mut bounds = Vec::new();
        for (ring, bound, mark) in loops {
            let kind = match bound {
                Bound::Outline => "IFCFACEOUTERBOUND",
                Bound::Hole => "IFCFACEBOUND",
            };
            bounds.push(format!("#{}", self.bound_as(ring, kind, if *mark { "T" } else { "F" })));
        }
        self.plane_face(plane, &bounds.join(","));
    }

    pub fn holed(&mut self, plane: usize, ring: &[(usize, bool)], hole: &[(usize, bool)]) {
        let (outer, inner) = (self.bound(ring, true), self.bound(hole, false));
        let face = self.add(&format!("IFCADVANCEDFACE((#{outer},#{inner}),#{plane},.T.)"));
        self.faces.push(face);
    }

    /// The walls between two rings, facing away from the middle or, for a
    /// recess, towards it.
    pub fn walls(&mut self, low: &Ring, high: &Ring, recess: bool, round: Round) {
        let n = low.vertices.len();
        let mut rise = Vec::new();
        for (a, b) in low.vertices.iter().zip(&high.vertices) {
            rise.push(self.add(&format!("IFCEDGECURVE(#{a},#{b},$,.T.)")));
        }
        for i in 0..n {
            let sides = vec![(low.edges[i].0, true), (rise[(i + 1) % n], true), (high.edges[i].0, false), (rise[i], false)];
            let sides = if recess { reversed(&sides) } else { sides };
            let Some((x, y, r)) = low.arcs[i] else {
                let ((x0, y0), (x1, y1)) = (low.corners[i], low.corners[(i + 1) % n]);
                let out = if recess { -1.0 } else { 1.0 };
                let wall = self.plane([x0, y0, low.z], [out * (y1 - y0), out * (x0 - x1), 0.]);
                self.filled(wall, &sides, true);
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
            let (bound, sense) = (self.bound(&sides, true), if recess == self.same_sense { "F" } else { "T" });
            let face = self.add(&format!("IFCADVANCEDFACE((#{bound}),#{surface},.{sense}.)"));
            self.faces.push(face);
        }
    }

    /// A polygon that is no advanced face.
    pub fn plain(&mut self, corners: [usize; 4]) -> usize {
        let polygon = self.add(&format!("IFCPOLYLOOP(({}))", corners.map(|id| format!("#{id}")).join(",")));
        let bound = self.add(&format!("IFCFACEOUTERBOUND(#{polygon},.T.)"));
        self.add(&format!("IFCFACE((#{bound}))"))
    }

    /// The faces as they are read, before a closed solid is turned outward.
    pub fn drawn(self) -> Mesh {
        self.drawn_as("IFCADVANCEDBREP(#21)", "AdvancedBrep")
    }

    /// The same for a copy that is mirrored from east to west.
    pub fn drawn_mirrored(mut self) -> Mesh {
        let solid = self.add("IFCADVANCEDBREP(#21)");
        let shape = self.add(&format!("IFCSHAPEREPRESENTATION(#8,'Body','AdvancedBrep',(#{solid}))"));
        let map = self.add(&format!("IFCREPRESENTATIONMAP(#7,#{shape})"));
        let [west, north] = ["(-1.,0.,0.)", "(0.,1.,0.)"].map(|way| self.add(&format!("IFCDIRECTION({way})")));
        let mirror = self.add(&format!("IFCCARTESIANTRANSFORMATIONOPERATOR3D(#{west},#{north},#4,1.,#5)"));
        self.drawn_as(&format!("IFCMAPPEDITEM(#{map},#{mirror})"), "MappedRepresentation")
    }

    pub fn mesh(self) -> Mesh {
        self.mesh_as("IFCADVANCEDBREP(#21)", "AdvancedBrep")
    }

    /// The solid as the viewer gets it: read, then turned outward.
    pub fn mesh_as(self, item: &str, kind: &str) -> Mesh {
        let mut mesh = self.drawn_as(item, kind);
        orient_mesh_outward(&mut mesh);
        mesh
    }

    fn drawn_as(mut self, item: &str, kind: &str) -> Mesh {
        let faces: Vec<_> = self.faces.iter().map(|&id| if id == NO_FACE { "$".into() } else { format!("#{id}") }).collect();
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
        GeometryRouter::with_quality(self.quality).process_element(&member, &mut decoder).expect("the solid meshes")
    }
}
