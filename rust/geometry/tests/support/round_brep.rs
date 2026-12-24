// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Advanced breps with curved faces, written edge by edge, and what is measured
//! on their meshes.
#![allow(dead_code)] // Each test crate uses its own part of it.

use std::collections::HashMap;

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh, TessellationQuality};

pub const QUALITIES: [TessellationQuality; 5] = [
    TessellationQuality::Lowest,
    TessellationQuality::Low,
    TessellationQuality::Medium,
    TessellationQuality::High,
    TessellationQuality::Highest,
];

pub type P = [f64; 3];

/// An `IfcAdvancedBrep` written face by face.
#[derive(Default)]
pub struct Brep {
    data: String,
    records: usize,
    faces: Vec<usize>,
}

pub fn real(value: f64) -> String {
    let text = format!("{value:?}");
    if text.contains('e') { text.replace('e', "E") } else { text }
}

pub fn triple(p: P) -> String {
    format!("({},{},{})", real(p[0]), real(p[1]), real(p[2]))
}

pub fn polar(radius: f64, angle: f64, z: f64) -> P {
    [radius * angle.cos(), radius * angle.sin(), z]
}

impl Brep {
    pub fn add(&mut self, record: String) -> usize {
        self.records += 1;
        let id = 100 + self.records;
        self.data.push_str(&format!("#{id}={record};\n"));
        id
    }
    pub fn point(&mut self, p: P) -> usize {
        self.add(format!("IFCCARTESIANPOINT({})", triple(p)))
    }
    pub fn vertex(&mut self, p: P) -> usize {
        let point = self.point(p);
        self.add(format!("IFCVERTEXPOINT(#{point})"))
    }
    pub fn direction(&mut self, d: P) -> usize {
        self.add(format!("IFCDIRECTION({})", triple(d)))
    }
    pub fn placement(&mut self, origin: P, axis: P, x: P) -> usize {
        let (origin, axis, x) = (self.point(origin), self.direction(axis), self.direction(x));
        self.add(format!("IFCAXIS2PLACEMENT3D(#{origin},#{axis},#{x})"))
    }
    pub fn edge(&mut self, from: usize, to: usize, curve: usize) -> usize {
        self.add(format!("IFCEDGECURVE(#{from},#{to},#{curve},.T.)"))
    }
    pub fn line(&mut self, from: (usize, P), to: (usize, P)) -> usize {
        let origin = self.point(from.1);
        let along = self.direction([0, 1, 2].map(|k| to.1[k] - from.1[k]));
        let vector = self.add(format!("IFCVECTOR(#{along},1.)"));
        let line = self.add(format!("IFCLINE(#{origin},#{vector})"));
        self.edge(from.0, to.0, line)
    }
    pub fn circle(&mut self, centre: P, axis: P, x: P, radius: f64) -> usize {
        let at = self.placement(centre, axis, x);
        self.add(format!("IFCCIRCLE(#{at},{})", real(radius)))
    }
    /// The arc round the vertical through `centre` from one vertex to another.
    pub fn arc(&mut self, from: usize, to: usize, centre: P, radius: f64) -> usize {
        let circle = self.circle(centre, [0., 0., 1.], [1., 0., 0.], radius);
        self.edge(from, to, circle)
    }
    pub fn plane(&mut self, origin: P, normal: P, x: P) -> usize {
        let at = self.placement(origin, normal, x);
        self.add(format!("IFCPLANE(#{at})"))
    }
    pub fn cylinder(&mut self, radius: f64) -> usize {
        let at = self.placement([0.; 3], [0., 0., 1.], [1., 0., 0.]);
        self.add(format!("IFCCYLINDRICALSURFACE(#{at},{})", real(radius)))
    }
    /// `curve` turned round the vertical through the origin.
    pub fn revolved(&mut self, curve: usize) -> usize {
        let profile = self.add(format!("IFCARBITRARYOPENPROFILEDEF(.CURVE.,$,#{curve})"));
        let (origin, up) = (self.point([0.; 3]), self.direction([0., 0., 1.]));
        let axis = self.add(format!("IFCAXIS1PLACEMENT(#{origin},#{up})"));
        self.add(format!("IFCSURFACEOFREVOLUTION(#{profile},$,#{axis})"))
    }
    /// A face bounded by `loops` of edges, each walked along or against.
    pub fn face(&mut self, surface: usize, same_sense: bool, loops: &[&[(usize, bool)]]) {
        let flag = |on: bool| if on { ".T." } else { ".F." };
        let mut bounds = Vec::new();
        for (k, edges) in loops.iter().enumerate() {
            let edges: Vec<String> = edges
                .iter()
                .map(|&(edge, along)| {
                    format!("#{}", self.add(format!("IFCORIENTEDEDGE(*,*,#{edge},{})", flag(along))))
                })
                .collect();
            let ring = self.add(format!("IFCEDGELOOP(({}))", edges.join(",")));
            let kind = if k == 0 { "IFCFACEOUTERBOUND" } else { "IFCFACEBOUND" };
            bounds.push(format!("#{}", self.add(format!("{kind}(#{ring},.T.)"))));
        }
        let face = self.add(format!("IFCADVANCEDFACE(({}),#{surface},{})", bounds.join(","), flag(same_sense)));
        self.faces.push(face);
    }
    pub fn mesh(&self, quality: TessellationQuality) -> Mesh {
        let faces: Vec<String> = self.faces.iter().map(|id| format!("#{id}")).collect();
        let content = format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
             FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n#1=IFCADVANCEDBREP(#2);\n#2=IFCCLOSEDSHELL(({}));\n{}ENDSEC;\n\
             END-ISO-10303-21;\n",
            faces.join(","),
            self.data
        );
        let mut decoder = EntityDecoder::with_index(&content, build_entity_index(&content));
        let router = GeometryRouter::with_quality(quality);
        let entity = decoder.decode_by_id(1).expect("decode");
        let mesh = router.process_representation_item(&entity, &mut decoder).expect("mesh");
        assert!(router.take_unsupported_items().is_empty(), "every face is read");
        mesh
    }
}

pub fn corner(mesh: &Mesh, index: u32) -> P {
    [0, 1, 2].map(|axis| f64::from(mesh.positions[index as usize * 3 + axis]))
}

/// Edges, by the exact coordinates of their ends, that are not walked once in
/// each direction.
pub fn open_edges(mesh: &Mesh) -> usize {
    let key = |index: u32| corner(mesh, index).map(|c| (c + 0.0).to_bits());
    let mut walked: HashMap<_, i64> = HashMap::new();
    let mut uses: HashMap<_, i64> = HashMap::new();
    for t in mesh.indices.chunks_exact(3) {
        for (a, b) in [(t[0], t[1]), (t[1], t[2]), (t[2], t[0])] {
            let (a, b) = (key(a), key(b));
            let (edge, sign) = if a <= b { ((a, b), 1) } else { ((b, a), -1) };
            *walked.entry(edge).or_default() += sign;
            *uses.entry(edge).or_default() += 1;
        }
    }
    uses.iter().filter(|(edge, &n)| n != 2 || walked[*edge] != 0).count()
}

pub fn volume(mesh: &Mesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            let [a, b, c] = [0, 1, 2].map(|k| corner(mesh, t[k]));
            (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
                + a[2] * (b[0] * c[1] - b[1] * c[0]))
                / 6.0
        })
        .sum()
}
