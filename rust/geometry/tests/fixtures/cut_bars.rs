// SPDX-License-Identifier: MPL-2.0
//! Round bars in two half faces with sloping ends (#14983), written in full as the
//! exporters do: every edge has its curve, each plane its own placement, and a sloping
//! edge is a spline, here the exact half ellipse. At such an end the bar goes on round a
//! corner, as the handles of a door do: a leg with the same radius, the bar's own mirror
//! image in the plane of the cut, ends level. The element is #26 and its solid #22.
#![allow(dead_code)] // Each test file uses some of the shapes.

use std::f64::consts::PI;
use std::fmt::Write;

type P = [f64; 3];

/// The thickness of a plate. Its sides are twice as long as a bar is wide.
pub const THICK: f64 = 0.02;

/// The surface at a level foot. Each holds the circle that the round faces end at.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Foot {
    Plane,
    Sphere,
    Cone,
    Torus,
    /// A spline surface that is flat.
    Patch,
}

/// A bar round the z axis, its foot at z = 0. Lengths are in metres.
#[derive(Clone, Copy, Debug)]
pub struct Bar {
    /// How far the lower and the upper end rise in the direction of x.
    pub slopes: [f64; 2],
    pub radius: f64,
    /// Between the ends, along the axis.
    pub length: f64,
    /// The sloping ends are plane faces, and there are no legs.
    pub flat: bool,
    /// Units a metre in the file, and where the bar stands.
    pub unit: f64,
    pub at: P,
    /// The upper edge of the half with y < 0 is two edges that meet at y = -R.
    pub split: bool,
    /// The round faces look towards the axis.
    pub bore: bool,
    /// The bound of the last plane face is `.F.` and its edges run backwards, as they then
    /// must.
    pub backward: bool,
    pub foot: Foot,
    /// A square pocket from a level foot nearly to the upper end, one of its corners this
    /// far under the round face.
    pub pocket: Option<f64>,
    /// A third round face with the radius -1, which cannot be drawn.
    pub ghost: bool,
    /// Edges without length in the loop of the foot.
    pub idle: usize,
    /// Pieces of a spline edge in each quarter turn. All of them are exact.
    pub pieces: usize,
    /// How much wider the round faces are than the edges they end at, in metres.
    pub beside: f64,
    /// Discs above the bar, each a plane face with one edge all round.
    pub discs: usize,
    /// If not 0, a plane face above the bar whose one edge runs this many times round a
    /// polygon with 257 corners.
    pub laps: usize,
    /// The bar stands on a square plate, and the place where it does is a filled face of
    /// its own on the top of the plate. For a level foot.
    pub plate: bool,
    /// A plane face whose loop runs along one straight edge and back.
    pub blank: bool,
}

impl Default for Bar {
    fn default() -> Self {
        Self {
            slopes: [0.0, 0.1],
            radius: 0.05,
            length: 0.25,
            flat: false,
            unit: 1.0,
            at: [1.0; 3],
            split: false,
            bore: false,
            backward: false,
            foot: Foot::Plane,
            pocket: None,
            ghost: false,
            idle: 0,
            pieces: 4,
            beside: 0.0,
            discs: 0,
            laps: 0,
            plate: false,
            blank: false,
        }
    }
}

/// The plane of a cut at the height `h` on the axis, which rises by `slope` along x.
#[derive(Clone, Copy)]
struct Cut {
    h: f64,
    slope: f64,
}

impl Cut {
    fn normal(self) -> P {
        let length = self.slope.hypot(1.0);
        [-self.slope / length, 0.0, 1.0 / length]
    }

    /// How far a point is above it.
    fn above(self, p: P) -> f64 {
        let n = self.normal();
        n[0] * p[0] + n[2] * (p[2] - self.h)
    }

    fn mirror(self, p: P) -> P {
        let (n, d) = (self.normal(), self.above(p));
        [0, 1, 2].map(|k| p[k] - 2.0 * d * n[k])
    }
}

struct Step {
    source: String,
    next: u32,
    at: P,
    /// Pieces of a spline in each quarter turn.
    pieces: usize,
}

type Corner = (u32, P);
type Edges = Vec<(u32, bool)>;

impl Step {
    fn add(&mut self, record: String) -> u32 {
        self.next += 1;
        writeln!(self.source, "#{}={record};", self.next).unwrap();
        self.next
    }

    fn point(&mut self, p: P) -> u32 {
        let [x, y, z] = [0, 1, 2].map(|i| p[i] + self.at[i]);
        self.add(format!("IFCCARTESIANPOINT(({x:.15},{y:.15},{z:.15}))"))
    }

    fn corner(&mut self, p: P) -> Corner {
        let at = self.point(p);
        (self.add(format!("IFCVERTEXPOINT(#{at})")), p)
    }

    fn direction(&mut self, d: P) -> u32 {
        let length = d.iter().map(|c| c * c).sum::<f64>().sqrt();
        let [x, y, z] = d.map(|c| c / length);
        self.add(format!("IFCDIRECTION(({x:.15},{y:.15},{z:.15}))"))
    }

    fn frame(&mut self, at: P, axis: P) -> u32 {
        let (at, axis) = (self.point(at), self.direction(axis));
        self.add(format!("IFCAXIS2PLACEMENT3D(#{at},#{axis},$)"))
    }

    fn line(&mut self, (start, from): Corner, (end, to): Corner) -> u32 {
        let along = if start == end { [1.0, 0.0, 0.0] } else { [0, 1, 2].map(|i| to[i] - from[i]) };
        let (at, along) = (self.point(from), self.direction(along));
        let vector = self.add(format!("IFCVECTOR(#{along},1.)"));
        let line = self.add(format!("IFCLINE(#{at},#{vector})"));
        self.add(format!("IFCEDGECURVE(#{start},#{end},#{line},.T.)"))
    }

    fn arc(&mut self, start: Corner, end: Corner, frame: u32, r: f64) -> u32 {
        let circle = self.add(format!("IFCCIRCLE(#{frame},{r:.15})"));
        self.add(format!("IFCEDGECURVE(#{},#{},#{circle},.T.)", start.0, end.0))
    }

    /// The edge over `quarters` quarter turns from the angle `from`, in exact
    /// pieces. `at` gives a point of its plane for a place in the section.
    fn ellipse(&mut self, start: Corner, end: Corner, (from, quarters): (f64, usize), at: &dyn Fn(f64, f64) -> P) -> u32 {
        let pieces = self.pieces * quarters;
        let half = PI / 4.0 / self.pieces as f64;
        let (mut points, mut weights) = (Vec::new(), Vec::new());
        for k in 0..=2 * pieces {
            let (sin, cos) = (from + k as f64 * half).sin_cos();
            // Every second one is a corner of the polygon round the circle.
            let weight = if k % 2 == 0 { 1.0 } else { half.cos() };
            points.push(format!("#{}", self.point(at(cos / weight, sin / weight))));
            weights.push(format!("{weight:.15}"));
        }
        let knots: Vec<_> = (0..=pieces).map(|k| format!("{k}.")).collect();
        let curve = self.add(format!(
            "IFCRATIONALBSPLINECURVEWITHKNOTS(2,({}),.ELLIPTIC_ARC.,.F.,.F.,(3,{}3),({}),.UNSPECIFIED.,({}))",
            points.join(","),
            "2,".repeat(pieces - 1),
            knots.join(","),
            weights.join(",")
        ));
        self.add(format!("IFCEDGECURVE(#{},#{},#{curve},.T.)", start.0, end.0))
    }

    fn bound(&mut self, edges: &[(u32, bool)], kind: &str, sense: bool) -> u32 {
        let flag = |on: bool| if on { ".T." } else { ".F." };
        let uses: Vec<_> = edges.iter().map(|&(edge, on)| format!("#{}", self.add(format!("IFCORIENTEDEDGE(*,*,#{edge},{})", flag(on))))).collect();
        let edges = self.add(format!("IFCEDGELOOP(({}))", uses.join(",")));
        self.add(format!("{kind}(#{edges},{})", flag(sense)))
    }

    fn face(&mut self, surface: u32, bounds: &[u32], same_sense: bool) -> u32 {
        let bounds: Vec<_> = bounds.iter().map(|id| format!("#{id}")).collect();
        self.add(format!("IFCADVANCEDFACE(({}),#{surface},.{}.)", bounds.join(","), if same_sense { "T" } else { "F" }))
    }

    fn flat(&mut self, (at, axis): (P, P), edges: &[(u32, bool)]) -> u32 {
        let frame = self.frame(at, axis);
        let plane = self.add(format!("IFCPLANE(#{frame})"));
        let bound = self.bound(edges, "IFCFACEOUTERBOUND", true);
        self.face(plane, &[bound], true)
    }
}

impl Bar {
    /// The cuts that a leg follows, the lower one first.
    fn cuts(&self) -> [Option<Cut>; 2] {
        [(0.0, self.slopes[0]), (self.length, self.slopes[1])].map(|(h, slope)| (slope != 0.0 && !self.flat).then_some(Cut { h, slope }))
    }

    /// How long a leg is along its axis.
    fn leg(&self) -> f64 {
        2.0 * self.radius
    }

    /// The volume of the bar with its legs and its plate and without its pocket, in cubic
    /// metres.
    pub fn volume(&self) -> f64 {
        let (r, legs) = (self.radius, self.cuts().iter().flatten().count() as f64);
        PI * r * r * (self.length + legs * self.leg()) + if self.plate { 16.0 * r * r * THICK } else { 0.0 }
    }

    /// How far a point, in metres from the middle of the foot, is outside the cylinder of
    /// the bar or of the leg that it is at.
    pub fn outside(&self, p: P) -> f64 {
        let [low, high] = self.cuts();
        let leg = low.filter(|cut| cut.above(p) < 0.0).or(high.filter(|cut| cut.above(p) > 0.0));
        let p = leg.map_or(p, |cut| cut.mirror(p));
        p[0].hypot(p[1]) - self.radius
    }

    /// The bar as an IFC file.
    pub fn source(&self) -> String {
        let &Self { slopes, length, unit, at, .. } = self;
        let mut s = Step { source: String::new(), next: 100, at: at.map(|c| c * unit), pieces: self.pieces };
        let r = self.radius * unit;
        let on = move |slope: f64, height: f64| move |x: f64, y: f64| [x * r, y * r, height * unit + slope * x * r];
        let (foot, top) = (on(slopes[0], 0.0), on(slopes[1], length));
        let [a0, b0, a1, b1, mid] = [foot(1.0, 0.0), foot(-1.0, 0.0), top(1.0, 0.0), top(-1.0, 0.0), top(0.0, -1.0)].map(|p| s.corner(p));
        let frame = s.frame([0.0; 3], [0.0, 0.0, 1.0]);
        let [low0, low1] = [(a0, b0, 0.0), (b0, a0, PI)].map(|(start, end, from)| {
            if slopes[0] == 0.0 { s.arc(start, end, frame, r) } else { s.ellipse(start, end, (from, 2), &foot) }
        });
        let top0 = s.ellipse(a1, b1, (0.0, 2), &top);
        // The upper edges of the other half, in the order of the angle.
        let top1 = if self.split {
            vec![s.ellipse(b1, mid, (PI, 1), &top), s.ellipse(mid, a1, (1.5 * PI, 1), &top)]
        } else {
            vec![s.ellipse(b1, a1, (PI, 2), &top)]
        };
        let (up_a, up_b) = (s.line(a0, a1), s.line(b0, b1));

        let mut sides = [vec![(low0, true), (up_b, true), (top0, false), (up_a, false)], vec![(low1, true), (up_a, true)]];
        sides[1].extend(top1.iter().rev().map(|&edge| (edge, false)));
        sides[1].push((up_b, false));
        let mut faces = Vec::new();
        self.round_faces(&mut s, frame, &sides, &mut faces);
        if self.ghost {
            let (none, bound) = (s.add(format!("IFCCYLINDRICALSURFACE(#{frame},-1.)")), s.bound(&sides[0], "IFCFACEOUTERBOUND", true));
            faces.push(s.face(none, &[bound], true));
        }

        let mut lid: Edges = vec![(top0, true)];
        lid.extend(top1.iter().map(|&edge| (edge, true)));
        let mut under: Edges = vec![(low1, false), (low0, false)];
        let [low, high] = self.cuts();
        let mut above = (top(0.0, 0.0), [-slopes[1], 0.0, 1.0]);
        if let Some(cut) = high {
            (lid, above) = self.leg_faces(&mut s, cut, [a1, b1], [vec![top0], top1], false, &mut faces);
        }
        let mut below = ([0.0; 3], [slopes[0], 0.0, -1.0]);
        if let Some(cut) = low {
            (under, below) = self.leg_faces(&mut s, cut, [a0, b0], [vec![low0], vec![low1]], true, &mut faces);
        }
        if self.backward {
            lid = lid.iter().rev().map(|&(edge, _)| (edge, false)).collect();
        }
        let (up, bound) = (s.frame(above.0, above.1), s.bound(&lid, "IFCFACEOUTERBOUND", !self.backward));
        let up = s.add(format!("IFCPLANE(#{up})"));
        faces.push(s.face(up, &[bound], true));

        let idle = s.line(a0, a0);
        under.extend(std::iter::repeat_n((idle, true), self.idle));
        let mut bounds = vec![s.bound(&under, "IFCFACEOUTERBOUND", true)];
        if let Some(deep) = self.pocket {
            let hole = self.pocket_faces(&mut s, deep, &mut faces);
            bounds.push(s.bound(&hole, "IFCFACEBOUND", true));
        }
        let down = if self.plate { self.plate_faces(&mut s, &mut faces) } else { self.foot_surface(&mut s, below) };
        faces.push(s.face(down, &bounds, true));
        for k in 0..self.discs {
            self.disc(&mut s, 2.0 + k as f64, &mut faces);
        }
        if self.laps > 0 {
            self.laps(&mut s, &mut faces);
        }
        if self.blank {
            let edge = s.line(a0, a1);
            faces.push(s.flat(([0.0; 3], [0.0, 1.0, 0.0]), &[(edge, true), (edge, false)]));
        }
        element(s, &faces)
    }

    /// The two halves round the axis of `frame`.
    fn round_faces(&self, s: &mut Step, frame: u32, sides: &[Edges; 2], faces: &mut Vec<u32>) {
        let round = s.add(format!("IFCCYLINDRICALSURFACE(#{frame},{:.15})", (self.radius + self.beside) * self.unit));
        for side in sides {
            let bound = s.bound(side, "IFCFACEOUTERBOUND", true);
            faces.push(s.face(round, &[bound], !self.bore));
        }
    }

    /// The round faces of the leg at a cut, `down` if it is the lower one. `halves` are the
    /// edges at the cut from one of its `corners` to the other and back. Gives the edges
    /// of its level end, as the face there uses them, and the place of that.
    fn leg_faces(&self, s: &mut Step, cut: Cut, corners: [Corner; 2], halves: [Vec<u32>; 2], down: bool, faces: &mut Vec<u32>) -> (Edges, (P, P)) {
        // The far end is the mirror image of a level section of the bar.
        let z = if down { self.leg() } else { cut.h - self.leg() };
        let image = |x: f64, y: f64| cut.mirror([x * self.radius, y * self.radius, z]).map(|c| c * self.unit);
        // Seen from above this, angles in the image run as in the bar.
        let n = cut.normal();
        let axis = [2.0 * n[2] * n[0], 0.0, 2.0 * n[2] * n[2] - 1.0];
        let frame = s.frame(image(0.0, 0.0), axis);
        let ends = [1.0, -1.0].map(|x| s.corner(image(x, 0.0)));
        let arcs = [0, 1].map(|k| s.arc(ends[k], ends[1 - k], frame, self.radius * self.unit));
        let along = [0, 1].map(|k| s.line(corners[k], ends[k]));
        let sides = [0, 1].map(|k| {
            let mut side: Edges = halves[k].iter().map(|&edge| (edge, !down)).collect();
            if down {
                side.extend([(along[k], true), (arcs[k], true), (along[1 - k], false)]);
            } else {
                side.extend([(along[1 - k], true), (arcs[k], false), (along[k], false)]);
            }
            side
        });
        self.round_faces(s, frame, &sides, faces);
        let out = axis.map(|c| if down { -c } else { c });
        let edges = if down { vec![(arcs[1], false), (arcs[0], false)] } else { vec![(arcs[0], true), (arcs[1], true)] };
        (edges, (image(0.0, 0.0), out))
    }

    /// The surface of the lowest face, on the plane `below` if it has no other.
    fn foot_surface(&self, s: &mut Step, below: (P, P)) -> u32 {
        let (r, up) = (self.radius * self.unit, [0.0, 0.0, 1.0]);
        let level = s.frame([0.0; 3], up);
        match self.foot {
            Foot::Plane => {
                let down = s.frame(below.0, below.1);
                s.add(format!("IFCPLANE(#{down})"))
            }
            Foot::Sphere => s.add(format!("IFCSPHERICALSURFACE(#{level},{r:.15})")),
            Foot::Cone => s.add(format!("IFCCONICALSURFACE(#{level},{r:.15},0.5)")),
            Foot::Torus => {
                let ring = s.frame([0.0, 0.0, -0.2 * r], up);
                s.add(format!("IFCTOROIDALSURFACE(#{ring},{r:.15},{:.15})", 0.2 * r))
            }
            Foot::Patch => {
                let [a, b, c, d] = [[-2.0, -2.0], [2.0, -2.0], [-2.0, 2.0], [2.0, 2.0]].map(|[x, y]| s.point([x * r, y * r, 0.0]));
                s.add(format!(
                    "IFCBSPLINESURFACEWITHKNOTS(1,1,((#{a},#{b}),(#{c},#{d})),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)"
                ))
            }
        }
    }

    fn disc(&self, s: &mut Step, height: f64, faces: &mut Vec<u32>) {
        let (r, z, up) = (self.radius * self.unit, height * self.unit, [0.0, 0.0, 1.0]);
        let (start, frame) = (s.corner([r, 0.0, z]), s.frame([0.0, 0.0, z], up));
        let edge = s.arc(start, start, frame, r);
        faces.push(s.flat(([0.0, 0.0, z], up), &[(edge, true)]));
    }

    fn laps(&self, s: &mut Step, faces: &mut Vec<u32>) {
        let corner = |k: usize| {
            let (sin, cos) = (k as f64 * 2.0 * PI / 257.0).sin_cos();
            [cos, sin, 2.0].map(|c| c * self.unit)
        };
        let corners: Vec<_> = (0..257).map(|k| format!("#{}", s.point(corner(k)))).collect();
        let lap = s.add(format!("IFCPOLYLINE(({},{}))", corners.join(","), corners[0]));
        let lap = s.add(format!("IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#{lap})"));
        let curve = s.add(format!("IFCCOMPOSITECURVE(({}),.F.)", vec![format!("#{lap}"); self.laps].join(",")));
        let (start, _) = s.corner(corner(0));
        let edge = s.add(format!("IFCEDGECURVE(#{start},#{start},#{curve},.T.)"));
        faces.push(s.flat(([0.0, 0.0, 2.0 * self.unit], [0.0, 0.0, 1.0]), &[(edge, true)]));
    }

    /// The faces of the plate, its top without an opening, and the plane of that.
    fn plate_faces(&self, s: &mut Step, faces: &mut Vec<u32>) -> u32 {
        let square = [[1.0, 1.0], [-1.0, 1.0], [-1.0, -1.0], [1.0, -1.0]].map(|q| q.map(|c| 2.0 * self.radius * c));
        let [low, high] = [-THICK, 0.0].map(|z| square.map(|[x, y]| s.corner([x, y, z].map(|c| c * self.unit))));
        let [under, rim] = [low, high].map(|ring| [0, 1, 2, 3].map(|k| s.line(ring[k], ring[(k + 1) % 4])));
        let rise = [0, 1, 2, 3].map(|k| s.line(low[k], high[k]));
        for k in 0..4 {
            let next = (k + 1) % 4;
            let (from, to) = (low[k].1, low[next].1);
            let wall = (from, [to[1] - from[1], from[0] - to[0], 0.0]);
            faces.push(s.flat(wall, &[(under[k], true), (rise[next], true), (rim[k], false), (rise[k], false)]));
        }
        faces.push(s.flat((low[0].1, [0.0, 0.0, -1.0]), &[3, 2, 1, 0].map(|k| (under[k], false))));
        let frame = s.frame([0.0; 3], [0.0, 0.0, 1.0]);
        let (top, bound) = (s.add(format!("IFCPLANE(#{frame})")), s.bound(&rim.map(|edge| (edge, true)), "IFCFACEOUTERBOUND", true));
        faces.push(s.face(top, &[bound], true));
        top
    }

    /// The pocket's walls and its end, and its edges in the foot. The corner under the
    /// round face stands at a step of main's rims.
    fn pocket_faces(&self, s: &mut Step, deep: f64, faces: &mut Vec<u32>) -> Edges {
        let (sin, cos) = (9.0 * PI / 19.0).sin_cos();
        let (x, y, side, end) = ((self.radius - deep) * cos, (self.radius - deep) * sin, 0.005, 0.95 * self.length);
        let square = [[x, y], [x - side, y], [x - side, y - side], [x, y - side]];
        let [low, high] = [0.0, end].map(|z| square.map(|[x, y]| s.corner([x, y, z].map(|c| c * self.unit))));
        let [rim, inner] = [low, high].map(|ring| [0, 1, 2, 3].map(|k| s.line(ring[k], ring[(k + 1) % 4])));
        let rise = [0, 1, 2, 3].map(|k| s.line(low[k], high[k]));
        for k in 0..4 {
            let next = (k + 1) % 4;
            let (from, to) = (low[k].1, low[next].1);
            let wall = (from, [from[1] - to[1], to[0] - from[0], 0.0]);
            faces.push(s.flat(wall, &[(rim[k], false), (rise[k], true), (inner[k], true), (rise[next], false)]));
        }
        faces.push(s.flat((high[0].1, [0.0, 0.0, -1.0]), &[3, 2, 1, 0].map(|k| (inner[k], false))));
        rim.map(|edge| (edge, true)).to_vec()
    }
}

fn element(mut s: Step, faces: &[u32]) -> String {
    let faces: Vec<_> = faces.iter().map(|id| format!("#{id}")).collect();
    writeln!(
        s.source,
        "#4=IFCCARTESIANPOINT((0.,0.,0.));#5=IFCDIRECTION((0.,0.,1.));#6=IFCDIRECTION((1.,0.,0.));\n\
         #7=IFCAXIS2PLACEMENT3D(#4,#5,#6);#8=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#7,$);\n\
         #21=IFCCLOSEDSHELL(({}));#22=IFCADVANCEDBREP(#21);\n\
         #23=IFCSHAPEREPRESENTATION(#8,'Body','AdvancedBrep',(#22));#24=IFCPRODUCTDEFINITIONSHAPE($,$,(#23));\n\
         #25=IFCLOCALPLACEMENT($,#7);#26=IFCMEMBER('0000000000000000000002',$,'bar',$,$,#25,#24,$,$);",
        faces.join(",")
    )
    .unwrap();
    s.source
}
