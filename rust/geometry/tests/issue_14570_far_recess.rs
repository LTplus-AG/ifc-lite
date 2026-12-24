// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14570: a recess through the finish of a turned wall went through the core
//! as well when the wall was a few hundred metres from the origin. Core and
//! finish are two shells of one face set. Every generated wall here is
//! compared with its calculated volume; one cut through loses 176 l or more.

mod voids_common;

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::{GeometryRouter, RouterConfig};
use voids_common::production::build_void_index_like_production;

const WALLS: usize = 100;
const LEN: f64 = 4.0;
const HEIGHT: f64 = 3.0;

/// Where the file writes the distance.
#[derive(Clone, Copy, Debug, PartialEq)]
enum Far {
    /// The wall's `IfcLocalPlacement`.
    Wall,
    /// The placement of the `IfcSite` above it.
    Site,
    /// The wall's vertices and the opening's placement; the wall's own
    /// placement is the identity.
    Points,
}

/// A core with a finish over part of its length, and a 1 m by 1 m recess the
/// depth of the finish that overlaps the finish's end.
struct Wall {
    turn: f64,
    y: f64,
    core: f64,
    finish: f64,
    finish_len: f64,
    direction: f64,
    from_core: bool,
    mirrored: bool,
}

fn walls() -> Vec<Wall> {
    let mut seed = 0x14048_u64;
    let mut next = |lo: u64, hi: u64| {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1_442_695_040_888_963_407);
        (lo + (seed >> 33) % (hi - lo)) as f64
    };
    (0..WALLS)
        .map(|_| {
            let wall = Wall {
                turn: next(1, 45),
                y: next(1500, 3000) / 1000.0,
                core: next(150, 260) / 1000.0,
                finish: next(10, 25) / 1000.0,
                finish_len: next(11, 20) / 10.0,
                direction: next(300, 1270) / 1000.0,
                from_core: next(0, 2) == 1.0,
                mirrored: next(0, 2) == 1.0,
            };
            next(0, 2);
            wall
        })
        .collect()
}

fn point(p: [f64; 3]) -> String {
    format!("({:?},{:?},{:?})", p[0], p[1], p[2])
}

impl Wall {
    fn expected(&self) -> f64 {
        LEN * HEIGHT * self.core + (self.finish_len * HEIGHT - (self.finish_len - 1.0)) * self.finish
    }

    fn model(&self, distance: f64, far: Far) -> String {
        let (sin, cos) = self.turn.to_radians().sin_cos();
        let away = [(distance * self.direction.cos()).round(), (distance * self.direction.sin()).round(), 0.0];
        let near = [3.0, self.y, 0.5];
        let there = [near[0] + away[0], near[1] + away[1], near[2]];
        let baked = far == Far::Points;
        let (site, place) = if far == Far::Site { (away, near) } else { ([0.0; 3], there) };
        let world = |[x, y, z]: [f64; 3]| {
            if baked { [there[0] + cos * x - sin * y, there[1] + sin * x + cos * y, there[2] + z] } else { [x, y, z] }
        };
        let turned = |[x, y]: [f64; 2]| if baked { [cos * x - sin * y, sin * x + cos * y, 0.0] } else { [x, y, 0.0] };
        let span = |a: f64, b: f64| if self.mirrored { (LEN - b, LEN - a) } else { (a, b) };

        let (mut points, mut faces) = (Vec::new(), Vec::new());
        let front = self.core + self.finish;
        for ((x0, x1), y0, y1) in [(span(0.0, LEN), 0.0, self.core), (span(0.0, self.finish_len), self.core, front)] {
            let first = points.len();
            for z in [0.0, HEIGHT] {
                points.extend([[x0, y0, z], [x1, y0, z], [x1, y1, z], [x0, y1, z]].map(|p| point(world(p))));
            }
            faces.extend(
                [[1, 3, 2], [1, 4, 3], [5, 6, 7], [5, 7, 8], [1, 2, 6], [1, 6, 5],
                 [2, 3, 7], [2, 7, 6], [3, 4, 8], [3, 8, 7], [4, 1, 5], [4, 5, 8]]
                .map(|t: [usize; 3]| format!("({},{},{})", t[0] + first, t[1] + first, t[2] + first)),
            );
        }
        // Extruded across the wall: from the core outward, or from the face in.
        let (y, out) = if self.from_core { (self.core, 1.0) } else { (front, -1.0) };
        let at = world([span(1.0, 2.0).0, y, if self.from_core { 2.0 } else { 1.0 }]);
        format!(
            "ISO-10303-21;\nHEADER;\nFILE_DESCRIPTION((''),'2;1');\nFILE_NAME('','',(''),(''),'','','');\n\
             FILE_SCHEMA(('IFC4'));\nENDSEC;\nDATA;\n\
             #1=IFCPROJECT('0FarRecess000000000001',$,'P',$,$,$,$,(#10),#7);\n#7=IFCUNITASSIGNMENT((#8));\n\
             #8=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);\n\
             #10=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#11,$);\n\
             #11=IFCAXIS2PLACEMENT3D(#12,$,$);\n#12=IFCCARTESIANPOINT((0.,0.,0.));\n\
             #13=IFCGEOMETRICREPRESENTATIONSUBCONTEXT('Body','Model',*,*,*,*,#10,$,.MODEL_VIEW.,$);\n\
             #14=IFCDIRECTION((0.,0.,1.));\n\
             #20=IFCCARTESIANPOINT({site});\n#22=IFCAXIS2PLACEMENT3D(#20,$,$);\n#23=IFCLOCALPLACEMENT($,#22);\n\
             #24=IFCSITE('0FarRecess000000000002',$,'Site',$,$,#23,$,$,.ELEMENT.,$,$,$,$,$);\n\
             #30=IFCCARTESIANPOINT({place});\n#31=IFCDIRECTION(({cos:?},{sin:?},0.));\n\
             #32=IFCAXIS2PLACEMENT3D(#30,#14,#31);\n#33=IFCLOCALPLACEMENT(#23,#32);\n\
             #60=IFCCARTESIANPOINTLIST3D(({points}),$);\n#61=IFCTRIANGULATEDFACESET(#60,$,.T.,({faces}),$);\n\
             #50=IFCSHAPEREPRESENTATION(#13,'Body','Tessellation',(#61));\n#51=IFCPRODUCTDEFINITIONSHAPE($,$,(#50));\n\
             #100=IFCWALL('0FarRecess000000000003',$,'Wall',$,$,{host},#51,$,$);\n\
             #110=IFCCARTESIANPOINT({at});\n#113=IFCDIRECTION({across});\n#114=IFCDIRECTION({along});\n\
             #111=IFCAXIS2PLACEMENT3D(#110,#113,#114);\n#112=IFCLOCALPLACEMENT({host},#111);\n\
             #120=IFCCARTESIANPOINT((0.5,0.5));\n#121=IFCAXIS2PLACEMENT2D(#120,$);\n\
             #122=IFCRECTANGLEPROFILEDEF(.AREA.,$,#121,1.,1.);\n#123=IFCEXTRUDEDAREASOLID(#122,#11,#14,{depth:?});\n\
             #124=IFCSHAPEREPRESENTATION(#13,'Body','SweptSolid',(#123));\n#125=IFCPRODUCTDEFINITIONSHAPE($,$,(#124));\n\
             #200=IFCOPENINGELEMENT('0FarRecess000000000004',$,'Recess',$,$,#112,#125,$,.RECESS.);\n\
             #300=IFCRELVOIDSELEMENT('0FarRecess000000000005',$,$,$,#100,#200);\nENDSEC;\nEND-ISO-10303-21;\n",
            site = point(site), place = point(place), points = points.join(","), faces = faces.join(","),
            host = if baked { "#23" } else { "#33" }, at = point(at),
            across = point(turned([0.0, out])), along = point(turned([1.0, 0.0])), depth = self.finish,
        )
    }
}

/// Litres the cut wall is off its calculated volume.
fn litres_off(content: &str, local_frame: bool, expected: f64) -> f64 {
    let voids = build_void_index_like_production(content);
    let mut decoder = EntityDecoder::with_index(content, build_entity_index(content));
    let host = decoder.decode_by_id(100).unwrap();
    let router =
        GeometryRouter::from_config(RouterConfig { local_frame: Some(local_frame), ..RouterConfig::default() });
    let mesh = router.process_element_with_voids(&host, &mut decoder, &voids).expect("the wall meshes");
    (mesh_volume(&mesh) - expected) * 1000.0
}

/// Every wall in both vertex storages: absolute (server) and relative to the
/// element's own origin (browser). 1 l allows for storing 12 m² faces in
/// absolute f32 at 900 m.
fn walls_keep_their_core(far: Far, distances: &[f64]) {
    check(far, "at", distances, |_, distance| distance);
}

fn check(far: Far, label: &str, metres: &[f64], distance: impl Fn(&Wall, f64) -> f64) {
    let mut failures = Vec::new();
    for &m in metres {
        for local_frame in [false, true] {
            let (mut wrong, mut worst) = (Vec::new(), 0.0_f64);
            for (i, wall) in walls().iter().enumerate() {
                let content = wall.model(distance(wall, m), far);
                let litres = litres_off(&content, local_frame, wall.expected());
                worst = worst.max(litres.abs());
                if !litres.is_finite() || litres.abs() > 1.0 {
                    wrong.push(format!("#{i} {:.0}°: {litres:+.1} l", wall.turn));
                }
            }
            println!("{far:?} {label} {m} m local_frame={local_frame}: {} wrong, worst {worst:.3} l", wrong.len());
            if !wrong.is_empty() {
                failures.push(format!(
                    "{far:?} {label} {m} m local_frame={local_frame}: {} of {WALLS}: {}",
                    wrong.len(), wrong.join(", ")
                ));
            }
        }
    }
    assert!(failures.is_empty(), "{}", failures.join("\n"));
}

#[test]
fn a_wall_placed_far_away_keeps_its_core() {
    walls_keep_their_core(Far::Wall, &[0.0, 50.0, 100.0, 200.0, 500.0, 900.0]);
}

#[test]
fn a_wall_on_a_far_site_keeps_its_core() {
    walls_keep_their_core(Far::Site, &[200.0, 500.0, 900.0]);
}

#[test]
fn a_wall_written_in_far_coordinates_keeps_its_core() {
    walls_keep_their_core(Far::Points, &[0.0, 50.0, 100.0, 200.0, 500.0, 900.0]);
}

/// A host is cut in a frame moved to it from 64 m on along an axis. Up to there
/// its coordinates must be fine enough as they are, so the larger one of each
/// wall's position is put just below that limit, on it and just above it.
#[test]
fn a_wall_around_the_limit_of_the_moved_frame_keeps_its_core() {
    for far in [Far::Wall, Far::Site, Far::Points] {
        check(far, "coordinate", &[32.0, 48.0, 56.0, 60.0, 62.0, 63.0, 64.0, 66.0, 72.0], |wall, m| {
            (m - 3.0) / wall.direction.cos().max(wall.direction.sin())
        });
    }
}
