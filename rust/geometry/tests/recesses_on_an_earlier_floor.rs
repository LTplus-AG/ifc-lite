// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings whose ends lie on the floor an earlier cut has left: the result has
//! to stay closed. An end like that is pulled back by 1 mm, or by 1/1000 of the
//! depth above 1 m. With a pull of 0.1 mm a wall of `rvt01.ifc` tore, and without
//! any pull a recess 10 m deep did. Both had been closed (#16102).
//!
//! Only gaps are counted. The pull leaves the floor of the later recess a little
//! too high, which is known and not asked here.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use rustc_hash::FxHashMap;
use std::fmt::Write;

/// `[from, to]` along each axis, in metres, in the axes of the wall.
type Box3 = [[f64; 2]; 3];

struct Wall {
    bodies: Vec<Box3>,
    /// Taken from the first body in the file itself, as a boolean.
    notches: Vec<Box3>,
    openings: Vec<Box3>,
}

#[derive(Clone, Copy, Debug)]
struct Place {
    /// Degrees about the vertical.
    turn: f64,
    /// Written in feet, not in millimetres.
    feet: bool,
    /// 300 m from the origin, not at it.
    far: bool,
}

impl Place {
    fn all(turns: &[f64]) -> Vec<Self> {
        let units = [false, true];
        turns
            .iter()
            .flat_map(|&turn| units.map(|feet| units.map(|far| Self { turn, feet, far })).concat())
            .collect()
    }

    /// The unit of length of the file, in metres.
    fn unit(self) -> f64 {
        if self.feet { 0.3048 } else { 0.001 }
    }

    fn origin(self) -> [f64; 3] {
        if self.far { [300.346, 180.128, 1.044] } else { [0.0; 3] }
    }
}

struct Writer {
    text: String,
    next: u32,
    unit: f64,
}

impl Writer {
    fn add(&mut self, entity: String) -> u32 {
        self.next += 1;
        writeln!(self.text, "#{}={entity};", self.next).unwrap();
        self.next
    }

    fn length(&self, metres: f64) -> String {
        format!("{:?}", (metres / self.unit * 1.0e10).round() / 1.0e10)
    }

    fn placement(&mut self, at: [f64; 3], z: [f64; 3], x: [f64; 3]) -> u32 {
        let [a, b, c] = at.map(|v| self.length(v));
        let at = self.add(format!("IFCCARTESIANPOINT(({a},{b},{c}))"));
        let [z, x] = [z, x].map(|d| self.add(format!("IFCDIRECTION(({:.18},{:.18},{:.18}))", d[0], d[1], d[2])));
        self.add(format!("IFCAXIS2PLACEMENT3D(#{at},#{z},#{x})"))
    }

    /// `solid` extruded along the axis `along`, as `(placement, solid at its origin)`.
    fn extrusion(&mut self, solid: &Box3, along: usize) -> (u32, [f64; 2], f64) {
        let size = solid.map(|[from, to]| to - from);
        let mut at = solid.map(|[from, to]| (from + to) / 2.0);
        at[along] = solid[along][0];
        let mut z = [0.0; 3];
        z[along] = 1.0;
        (self.placement(at, z, [1.0, 0.0, 0.0]), [size[0], size[3 - along]], size[along])
    }

    fn solid(&mut self, place: u32, [x, y]: [f64; 2], depth: f64) -> u32 {
        let [x, y, depth] = [x, y, depth].map(|v| self.length(v));
        let centre = self.add("IFCCARTESIANPOINT((0.,0.))".into());
        let centre = self.add(format!("IFCAXIS2PLACEMENT2D(#{centre},$)"));
        let profile = self.add(format!("IFCRECTANGLEPROFILEDEF(.AREA.,$,#{centre},{x},{y})"));
        let up = self.add("IFCDIRECTION((0.,0.,1.))".into());
        self.add(format!("IFCEXTRUDEDAREASOLID(#{profile},#{place},#{up},{depth})"))
    }

    fn shape(&mut self, context: u32, items: &[u32]) -> u32 {
        let items: Vec<String> = items.iter().map(|i| format!("#{i}")).collect();
        let shape = self.add(format!("IFCSHAPEREPRESENTATION(#{context},'Body','SweptSolid',({}))", items.join(",")));
        self.add(format!("IFCPRODUCTDEFINITIONSHAPE($,$,(#{shape}))"))
    }

    fn guid(&self) -> String {
        format!("{:022}", self.next)
    }
}

impl Wall {
    /// The file, and the ids of the wall and its openings.
    fn ifc(&self, place: Place) -> (String, u32, Vec<u32>) {
        let header = "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
                      FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n";
        let mut w = Writer { text: header.into(), next: 0, unit: place.unit() };
        let (x, z) = ([1.0, 0.0, 0.0], [0.0, 0.0, 1.0]);
        let unit = if place.feet {
            let metre = w.add("IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)".into());
            let measure = w.add(format!("IFCMEASUREWITHUNIT(IFCLENGTHMEASURE(0.3048),#{metre})"));
            let exponents = w.add("IFCDIMENSIONALEXPONENTS(1,0,0,0,0,0,0)".into());
            w.add(format!("IFCCONVERSIONBASEDUNIT(#{exponents},.LENGTHUNIT.,'FOOT',#{measure})"))
        } else {
            w.add("IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.)".into())
        };
        let units = w.add(format!("IFCUNITASSIGNMENT((#{unit}))"));
        let zero = w.placement([0.0; 3], z, x);
        let context = w.add(format!("IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#{zero},$)"));
        let guid = w.guid();
        w.add(format!("IFCPROJECT('{guid}',$,'P',$,$,$,$,(#{context}),#{units})"));
        let (sin, cos) = place.turn.to_radians().sin_cos();
        let at = w.placement(place.origin(), z, [cos, sin, 0.0]);
        let at = w.add(format!("IFCLOCALPLACEMENT($,#{at})"));

        let mut items = Vec::new();
        for (k, body) in self.bodies.iter().enumerate() {
            let (own, size, depth) = w.extrusion(body, 2);
            let mut solid = w.solid(own, size, depth);
            for notch in self.notches.iter().filter(|_| k == 0) {
                let (own, size, depth) = w.extrusion(notch, 1);
                let notch = w.solid(own, size, depth);
                solid = w.add(format!("IFCBOOLEANRESULT(.DIFFERENCE.,#{solid},#{notch})"));
            }
            items.push(solid);
        }
        let shape = w.shape(context, &items);
        let guid = w.guid();
        let host = w.add(format!("IFCWALL('{guid}',$,'Host',$,$,#{at},#{shape},$,$)"));
        let mut openings = Vec::new();
        for opening in &self.openings {
            let (own, size, depth) = w.extrusion(opening, 1);
            let own = w.add(format!("IFCLOCALPLACEMENT(#{at},#{own})"));
            let start = w.placement([0.0; 3], z, x);
            let solid = w.solid(start, size, depth);
            let (shape, guid) = (w.shape(context, &[solid]), w.guid());
            let opening = w.add(format!("IFCOPENINGELEMENT('{guid}',$,'Opening',$,$,#{own},#{shape},$,$)"));
            let guid = w.guid();
            w.add(format!("IFCRELVOIDSELEMENT('{guid}',$,$,$,#{host},#{opening})"));
            openings.push(opening);
        }
        (w.text + "ENDSEC;\nEND-ISO-10303-21;\n", host, openings)
    }
}

/// Edges used more often in one direction than in the other: something is missing
/// there. Two closed bodies that touch along an edge use it twice each way, which
/// is no gap.
fn gaps(mesh: &Mesh) -> usize {
    EdgeLedger::build(mesh, VertexKey::BitsZeroFolded, Degenerate::SkipEdge).unbalanced().count()
}

/// Every place where the cut wall has gaps or a cut has failed.
fn torn(wall: &Wall, places: &[Place]) -> Vec<String> {
    let mut torn = Vec::new();
    for &place in places {
        let (ifc, host, openings) = wall.ifc(place);
        for local in [false, true] {
            let mut decoder = EntityDecoder::with_index(&ifc, build_entity_index(&ifc));
            let router = GeometryRouter::with_scale_and_local_frame(place.unit(), local);
            let entity = decoder.decode_by_id(host).expect("decode the wall");
            let voids = FxHashMap::from_iter([(host, openings.clone())]);
            let mesh = router.process_element_with_voids(&entity, &mut decoder, &voids).expect("cut the wall");
            let gaps = gaps(&mesh);
            let failures: usize = router.take_csg_failures().values().map(Vec::len).sum();
            if gaps + failures != 0 || mesh.indices.is_empty() {
                torn.push(format!("{place:?}, local {local}: {gaps} gaps, {failures} failed cuts"));
            }
        }
    }
    torn
}

/// The plaster of #26300 in `rvt01.ifc`, before the other two layers. It has two
/// crossing grooves of 20 mm, 11 mm deep in 12 mm, and two openings take the same
/// away once more. At 227.98 degrees the wall stands as in its model.
#[test]
fn grooves_that_are_cut_twice_stay_closed() {
    let (length, height, y) = (0.363407908525, 3.3, [0.0, 0.011]);
    let grooves = vec![[[0.026058604, 0.046058604], y, [0.0, height]], [[0.0, length], y, [3.28, height]]];
    let wall = Wall {
        bodies: [[0.0, 0.012], [0.012, 0.112], [0.112, 0.124]].map(|y| [[0.0, length], y, [0.0, height]]).to_vec(),
        notches: grooves.clone(),
        openings: grooves,
    };
    let torn = torn(&wall, &Place::all(&[0.0, 0.5, 227.980833]));
    assert!(torn.is_empty(), "{}", torn.join("\n"));
}

/// Three recesses 10 m deep that overlap, one of them in the solid itself, 300 m
/// from the origin: there rounding moves their floors apart.
#[test]
fn deep_recesses_far_from_the_origin_stay_closed() {
    let y = [5.0, 15.0];
    let wall = Wall {
        bodies: vec![[[0.0, 3.0], [0.0, 15.0], [0.0, 3.0]]],
        notches: vec![[[0.8, 1.4], y, [0.5, 0.7]]],
        openings: vec![[[0.2, 1.9], y, [0.4, 1.5]], [[0.3, 1.9], y, [0.5, 1.2]]],
    };
    let far: Vec<_> = Place::all(&[0.01, 0.5]).into_iter().filter(|place| place.far).collect();
    let torn = torn(&wall, &far);
    assert!(torn.is_empty(), "{}", torn.join("\n"));
}
