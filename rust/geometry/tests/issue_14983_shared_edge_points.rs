// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14983: the round side of an `IfcAdvancedBrep` uses the points of its own
//! edges, so that the solid is closed. Upright prisms whose sides lie on
//! planes and cylinders, through the public router.

use ifc_lite_core::EntityDecoder;
use ifc_lite_geometry::{GeometryRouter, Mesh, TessellationQuality};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::fmt::Write;

type P2 = [f64; 2];
/// The arc from a corner to the next: its centre, counter-clockwise or not.
type Arc = Option<(P2, bool)>;
/// Corners and what follows them. The material lies on the left.
type Contour = Vec<(P2, Arc)>;

#[derive(Default)]
struct Step {
    text: String,
    last: u32,
}

impl Step {
    fn add(&mut self, record: String) -> u32 {
        self.last += 1;
        writeln!(self.text, "#{}={record};", self.last).unwrap();
        self.last
    }

    fn point(&mut self, [x, y]: P2, z: f64) -> u32 {
        self.add(format!("IFCCARTESIANPOINT(({x:.15},{y:.15},{z:.15}))"))
    }

    fn axis(&mut self, at: P2, z: f64, up: [f64; 3], x: P2) -> u32 {
        let at = self.point(at, z);
        let up = self.add(format!("IFCDIRECTION(({:.15},{:.15},{:.15}))", up[0], up[1], up[2]));
        let x = self.add(format!("IFCDIRECTION(({:.15},{:.15},0.))", x[0], x[1]));
        self.add(format!("IFCAXIS2PLACEMENT3D(#{at},#{up},#{x})"))
    }

    fn face(&mut self, surface: u32, same: bool, loops: &[Vec<(u32, bool)>]) -> u32 {
        let mut bounds = Vec::new();
        for (i, edges) in loops.iter().enumerate() {
            let edges: Vec<u32> = edges.iter().map(|&(e, along)| self.add(format!("IFCORIENTEDEDGE(*,*,#{e},{})", flag(along)))).collect();
            let ring = self.add(format!("IFCEDGELOOP(({}))", refs(&edges)));
            bounds.push(self.add(format!("IFCFACE{}BOUND(#{ring},.T.)", if i == 0 { "OUTER" } else { "" })));
        }
        self.add(format!("IFCADVANCEDFACE(({}),#{surface},{})", refs(&bounds), flag(same)))
    }
}

fn flag(on: bool) -> &'static str {
    if on { ".T." } else { ".F." }
}

fn refs(ids: &[u32]) -> String {
    ids.iter().map(|id| format!("#{id}")).collect::<Vec<_>>().join(",")
}

fn towards(a: P2, b: P2) -> (P2, f64) {
    let length = (b[0] - a[0]).hypot(b[1] - a[1]);
    ([(b[0] - a[0]) / length, (b[1] - a[1]) / length], length)
}

const UP: [f64; 3] = [0.0, 0.0, 1.0];
const X: P2 = [1.0, 0.0];

/// The prism of `height` inside the first contour and outside the others.
/// `other_way` writes every cylinder face's loop backwards.
fn prism(contours: &[Contour], height: f64, other_way: bool) -> (String, u32) {
    let mut s = Step::default();
    let world = s.axis([0.0; 2], 0.0, UP, X);
    let context = s.add(format!("IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#{world},$)"));
    let (mut faces, mut upper, mut lower) = (Vec::new(), Vec::new(), Vec::new());
    for contour in contours {
        let n = contour.len();
        let mut rims = Vec::new();
        for z in [0.0, height] {
            let corners: Vec<u32> = contour
                .iter()
                .map(|&(p, _)| {
                    let p = s.point(p, z);
                    s.add(format!("IFCVERTEXPOINT(#{p})"))
                })
                .collect();
            let edges: Vec<u32> = (0..n)
                .map(|i| {
                    let (from, to) = (corners[i], corners[(i + 1) % n]);
                    match contour[i].1 {
                        None => s.add(format!("IFCEDGECURVE(#{from},#{to},$,.T.)")),
                        Some((centre, ccw)) => {
                            let frame = s.axis(centre, z, UP, X);
                            let circle = s.add(format!("IFCCIRCLE(#{frame},{:.15})", towards(centre, contour[i].0).1));
                            s.add(format!("IFCEDGECURVE(#{from},#{to},#{circle},{})", flag(ccw)))
                        }
                    }
                })
                .collect();
            rims.push((corners, edges));
        }
        let posts: Vec<u32> = (0..n).map(|i| s.add(format!("IFCEDGECURVE(#{},#{},$,.T.)", rims[0].0[i], rims[1].0[i]))).collect();
        for (i, &(from, arc)) in contour.iter().enumerate() {
            let next = (i + 1) % n;
            let mut edges = vec![(rims[0].1[i], true), (posts[next], true), (rims[1].1[i], false), (posts[i], false)];
            let (surface, same) = match arc {
                None => {
                    let ([x, y], _) = towards(from, contour[next].0);
                    let frame = s.axis(from, 0.0, [y, -x, 0.0], [x, y]);
                    (s.add(format!("IFCPLANE(#{frame})")), true)
                }
                Some((centre, ccw)) => {
                    let frame = s.axis(centre, 0.0, UP, X);
                    if other_way {
                        edges = edges.iter().rev().map(|&(e, along)| (e, !along)).collect();
                    }
                    (s.add(format!("IFCCYLINDRICALSURFACE(#{frame},{:.15})", towards(centre, from).1)), ccw)
                }
            };
            faces.push(s.face(surface, same, &[edges]));
        }
        upper.push(rims[1].1.iter().map(|&e| (e, true)).collect());
        lower.push(rims[0].1.iter().rev().map(|&e| (e, false)).collect());
    }
    for (z, up, loops) in [(height, UP, upper), (0.0, [0.0, 0.0, -1.0], lower)] {
        let frame = s.axis([0.0; 2], z, up, X);
        let plane = s.add(format!("IFCPLANE(#{frame})"));
        faces.push(s.face(plane, true, &loops));
    }
    let shell = s.add(format!("IFCCLOSEDSHELL(({}))", refs(&faces)));
    let body = s.add(format!("IFCADVANCEDBREP(#{shell})"));
    let shape = s.add(format!("IFCSHAPEREPRESENTATION(#{context},'Body','AdvancedBrep',(#{body}))"));
    let shape = s.add(format!("IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}))"));
    let at = s.add(format!("IFCLOCALPLACEMENT($,#{world})"));
    let member = s.add(format!("IFCMEMBER('0000000000000000000002',$,'prism',$,$,#{at},#{shape},$,$)"));
    (s.text, member)
}

fn mesh((source, member): &(String, u32), quality: TessellationQuality) -> Mesh {
    let mut decoder = EntityDecoder::new(source);
    decoder.seed_unit_scales(1.0, 1.0);
    let member = decoder.decode_by_id(*member).unwrap();
    let mut router = GeometryRouter::new();
    router.set_tessellation_quality(quality);
    router.process_element(&member, &mut decoder).expect("the solid is drawn")
}

/// Every triangle side has exactly one other triangle on it, which runs along
/// it the other way, with corners at the same position to the last bit.
fn assert_closed(mesh: &Mesh, name: &str) {
    let at = |i: u32| {
        let p = &mesh.positions[i as usize * 3..];
        // -0 and 0 are one place.
        [p[0], p[1], p[2]].map(|c| (c + 0.0).to_bits())
    };
    let mut sides: HashMap<_, u32> = HashMap::new();
    for t in mesh.indices.chunks_exact(3) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            *sides.entry((at(a), at(b))).or_default() += 1;
        }
    }
    let open = sides.iter().filter(|(&(a, b), &n)| n != 1 || sides.get(&(b, a)) != Some(&1)).count();
    assert_eq!(open, 0, "{name}: {open} of {} triangle sides have no partner", sides.len());
}

fn volume(mesh: &Mesh) -> f64 {
    let at = |i: u32| {
        let p = &mesh.positions[i as usize * 3..];
        [p[0], p[1], p[2]].map(f64::from)
    };
    let six: f64 = mesh
        .indices
        .chunks_exact(3)
        .map(|t| {
            let [a, b, c] = [at(t[0]), at(t[1]), at(t[2])];
            a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])
        })
        .sum();
    six / 6.0
}

fn circle(r: f64, ccw: bool) -> Contour {
    vec![([r, 0.0], Some(([0.0; 2], ccw)))]
}

fn straight(corners: &[P2]) -> Contour {
    corners.iter().map(|&p| (p, None)).collect()
}

/// Name, contours, height, exact area of the section, and the area of its
/// round parts as whole discs: those of outer sides, those of holes.
fn shapes() -> Vec<(&'static str, Vec<Contour>, f64, f64, f64, f64)> {
    let arc = Some(([0.0; 2], true));
    let around = |x: f64, y: f64| Some(([x, y], true));
    let halves = vec![([0.5, 0.0], arc), ([-0.5, 0.0], arc)];
    let quarter = vec![([0.0; 2], None), ([0.8, 0.0], arc), ([0.0, 0.8], None)];
    let corners = vec![
        ([-0.2, -0.2], None),
        ([0.2, -0.2], around(0.2, -0.1)),
        ([0.3, -0.1], None),
        ([0.3, 0.1], around(0.2, 0.1)),
        ([0.2, 0.2], None),
        ([-0.2, 0.2], around(-0.2, 0.1)),
        ([-0.3, 0.1], None),
        ([-0.3, -0.1], around(-0.2, -0.1)),
    ];
    let plate = straight(&[[-0.5, -0.4], [0.5, -0.4], [0.5, 0.4], [-0.5, 0.4]]);
    let disc = |r: f64| PI * r * r;
    vec![
        ("cylinder, side of one face", vec![circle(0.5, true)], 1.0, disc(0.5), disc(0.5), 0.0),
        ("cylinder in two halves", vec![halves], 1.0, disc(0.5), disc(0.5), 0.0),
        ("quarter cylinder", vec![quarter], 0.4, disc(0.8) / 4.0, disc(0.8) / 4.0, 0.0),
        ("box with round corners", vec![corners], 0.5, 0.24 - 0.04 + disc(0.1), disc(0.1), 0.0),
        ("plate with a round hole", vec![plate, circle(0.2, false)], 0.1, 0.8 - disc(0.2), 0.0, disc(0.2)),
        ("tube", vec![circle(0.5, true), circle(0.4, false)], 1.0, disc(0.5) - disc(0.4), disc(0.5), disc(0.4)),
    ]
}

/// The caps and the round side divided their shared edge differently, and the
/// side its height too, which the flat side beside it does not.
#[test]
fn a_solid_with_round_sides_is_closed_14983() {
    use TessellationQuality::{High, Highest, Low, Lowest, Medium};
    for (name, contours, height, area, discs, holes) in shapes() {
        for (quality, steps) in [(Lowest, 6.0), (Low, 12.0), (Medium, 24.0), (High, 48.0), (Highest, 48.0)] {
            for other_way in [false, true] {
                let name = format!("{name}, {quality:?}, loops the other way: {other_way}");
                let mesh = mesh(&prism(&contours, height, other_way), quality);
                assert_closed(&mesh, &name);
                // What a polygon of so many sides leaves out of a disc.
                let lost = 1.0 - (2.0 * PI / steps).sin() * steps / (2.0 * PI);
                let (least, most) = ((area - discs * lost) * height, (area + holes * lost) * height);
                let got = volume(&mesh);
                assert!(least - 1e-6 <= got && got <= most + 1e-6, "{name}: {got} is not in {least}..{most}");
            }
        }
    }
}
