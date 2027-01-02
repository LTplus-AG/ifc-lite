// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! A small part of an element is drawn although each of its triangles is lower
//! than the 15.3 um grid of the kernel (#14344). The report has a 1 mm disc of
//! 256 triangles beside a 10 mm square, and lost the whole disc.

use ifc_lite_processing::process_geometry;
use std::collections::HashMap;
use std::f64::consts::TAU;
use std::fmt::Write;

type P = [f64; 3];

/// One element in millimetres whose only item is an open shell of triangles.
fn model(triangles: &[[P; 3]]) -> String {
    let mut text = String::from(
        "ISO-10303-21;
HEADER;
FILE_DESCRIPTION(('ViewDefinition [ReferenceView]'),'2;1');
FILE_NAME('small-parts.ifc','2026-12-24T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCCARTESIANPOINT((0.,0.,0.));
#4=IFCAXIS2PLACEMENT3D(#1,$,$);
#5=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#4,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#7=IFCUNITASSIGNMENT((#6));
#8=IFCPROJECT('0YvctVUKr0kugbFTf53O9L',$,'Small parts',$,$,$,$,(#5),#7);
#9=IFCLOCALPLACEMENT($,#4);
#13=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',(#17));
#14=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#15=IFCBUILDINGELEMENTPROXY('3vB2YO$MX4xv5uCqZZG05x',$,'Plate',$,$,#9,#14,$,$);
#17=IFCSHELLBASEDSURFACEMODEL((#18));
",
    );
    let mut faces = Vec::new();
    for (k, triangle) in triangles.iter().enumerate() {
        let id = 100 + 10 * k;
        for (corner, [x, y, z]) in triangle.iter().enumerate() {
            writeln!(text, "#{}=IFCCARTESIANPOINT(({x:.9},{y:.9},{z:.9}));", id + corner).unwrap();
        }
        writeln!(text, "#{}=IFCPOLYLOOP((#{id},#{},#{}));", id + 3, id + 1, id + 2).unwrap();
        writeln!(text, "#{}=IFCFACEOUTERBOUND(#{},.T.);", id + 4, id + 3).unwrap();
        writeln!(text, "#{}=IFCFACE((#{}));", id + 5, id + 4).unwrap();
        faces.push(format!("#{}", id + 5));
    }
    writeln!(text, "#18=IFCOPENSHELL(({}));\nENDSEC;\nEND-ISO-10303-21;", faces.join(",")).unwrap();
    text
}

struct Drawn {
    triangles: usize,
    /// In mm2.
    area: f64,
    /// In mm3, positive when the faces point outwards.
    volume: f64,
    /// Edges, by exact position, that only one triangle has.
    open: usize,
}

fn draw(triangles: &[[P; 3]]) -> Drawn {
    draw_model(&model(triangles))
}

fn draw_model(text: &str) -> Drawn {
    let result = process_geometry(text);
    let mut drawn = Drawn { triangles: 0, area: 0.0, volume: 0.0, open: 0 };
    let mut uses: HashMap<_, usize> = HashMap::new();
    for mesh in result.meshes.iter().filter(|mesh| mesh.express_id == 15) {
        for t in mesh.indices.chunks_exact(3) {
            let raw = [t[0], t[1], t[2]].map(|i| [0, 1, 2].map(|axis| mesh.positions[3 * i as usize + axis] + 0.0));
            let [a, b, c] = raw.map(|p| nalgebra::Vector3::from(p.map(|v| f64::from(v) * 1000.0)));
            drawn.triangles += 1;
            drawn.area += 0.5 * (b - a).cross(&(c - a)).norm();
            drawn.volume += a.dot(&b.cross(&c)) / 6.0;
            let keys = raw.map(|p| p.map(f32::to_bits));
            for (from, to) in [(0, 1), (1, 2), (2, 0)] {
                *uses.entry((keys[from].min(keys[to]), keys[from].max(keys[to]))).or_default() += 1;
            }
        }
    }
    drawn.open = uses.values().filter(|&&n| n == 1).count();
    drawn
}

fn square() -> Vec<[P; 3]> {
    let [a, b, c, d] = [[0., 0., 0.], [10., 0., 0.], [10., 10., 0.], [0., 10., 0.]];
    vec![[a, b, c], [a, c, d]]
}

/// A fan of `n` triangles around `centre`, which can lie above its rim.
fn fan([x, y, z]: P, radius: f64, n: usize, rise: f64) -> Vec<[P; 3]> {
    let rim = |k: usize| {
        let angle = TAU * (k % n) as f64 / n as f64;
        [x + radius * angle.cos(), y + radius * angle.sin(), z]
    };
    (0..n).map(|k| [[x, y, z + rise], rim(k), rim(k + 1)]).collect()
}

fn assert_area(name: &str, found: f64, expected: f64) {
    assert!((found - expected).abs() < 1e-3, "{name}: {found} mm2, expected {expected}");
}

/// The disc of the report, and finer ones.
#[test]
fn issue_14344_a_small_disc_is_drawn() {
    for (radius, n) in [(0.5, 256), (0.5, 720), (0.1, 90), (0.05, 256)] {
        let mut triangles = square();
        triangles.extend(fan([15., 5., 0.], radius, n, 0.0));
        let drawn = draw(&triangles);
        let name = format!("disc of {n} triangles, radius {radius} mm");
        assert_eq!(drawn.triangles, n + 2, "{name}");
        assert_area(&name, drawn.area, 100.0 + 0.5 * n as f64 * radius * radius * (TAU / n as f64).sin());
        assert_eq!(drawn.open, 4 + n, "{name}: open along the square and the rim only");
    }
}

/// Also alone in its element, and where it touches the square in one point.
#[test]
fn issue_14344_a_small_disc_is_drawn_wherever_it_is() {
    assert_eq!(draw(&fan([15., 5., 0.], 0.5, 256, 0.0)).triangles, 256, "alone");
    let mut touching = square();
    touching.extend(fan([10.5, 10., 0.], 0.5, 256, 0.0));
    assert_eq!(draw(&touching).triangles, 258, "touching a corner of the square");
}

/// Two flat cones, base to base: a closed body, wound outwards.
fn double_cone(centre: P, radius: f64, n: usize) -> Vec<[P; 3]> {
    let mut triangles = fan(centre, radius, n, 0.4 * radius);
    triangles.extend(fan(centre, radius, n, -0.4 * radius).into_iter().map(|[a, b, c]| [a, c, b]));
    triangles
}

/// A closed part stays closed.
#[test]
fn issue_14344_a_small_closed_part_stays_closed() {
    let drawn = draw(&double_cone([15., 5., 0.], 0.5, 256));
    assert_eq!((drawn.triangles, drawn.open), (512, 0));
}

/// Also where the element is turned and kilometres away, and where the part is
/// so far from the origin of its element that some of its points become one.
#[test]
fn issue_14344_a_small_closed_part_stays_closed_far_away() {
    let near = model(&double_cone([15., 5., 0.], 0.5, 256));
    let away = near.replace(
        "#4=IFCAXIS2PLACEMENT3D(#1,$,$);",
        "#2=IFCCARTESIANPOINT((1300000.,-2100000.,37000.));\n#3=IFCDIRECTION((0.6,0.8,0.));\n#10=IFCDIRECTION((0.,0.,1.));\n#4=IFCAXIS2PLACEMENT3D(#1,$,$);\n#11=IFCAXIS2PLACEMENT3D(#2,#10,#3);",
    ).replace("#9=IFCLOCALPLACEMENT($,#4);", "#9=IFCLOCALPLACEMENT($,#11);");
    assert_ne!(near, away);
    let drawn = draw_model(&away);
    assert_eq!((drawn.triangles, drawn.open), (512, 0), "an element 2.5 km away");
    for x in [1_000., 20_000., 150_000.] {
        let drawn = draw(&double_cone([x, 5., 0.], 0.5, 256));
        assert!(drawn.triangles > 0, "{x} mm from the origin of the element: gone");
        assert_eq!(drawn.open, 0, "{x} mm from the origin of the element: open edges");
    }
}

/// A thin part keeps its volume beside a thick one: a wedge of 1 m by 1 m that
/// is 8 um thick at its back, beside a cube of 1 m.
#[test]
fn issue_14344_a_thin_wedge_beside_a_cube_keeps_its_volume() {
    let hull = |p: &[P], faces: &[[usize; 3]]| faces.iter().map(|f| f.map(|i| p[i])).collect::<Vec<_>>();
    let (from, to, back) = (-1100., -100., 0.008);
    let wedge = hull(
        &[[from, 0., 0.], [to, 0., 0.], [from, back, 0.], [from, 0., 1000.], [to, 0., 1000.], [from, back, 1000.]],
        &[[0, 2, 1], [3, 4, 5], [0, 1, 4], [0, 4, 3], [1, 2, 5], [1, 5, 4], [2, 0, 3], [2, 3, 5]],
    );
    let corner = |i: usize| [1000. * (i & 1) as f64, 1000. * (i >> 1 & 1) as f64 - 500., 1000. * (i >> 2) as f64];
    let cube = hull(
        &[0, 1, 2, 3, 4, 5, 6, 7].map(corner),
        &[[0, 2, 3], [0, 3, 1], [4, 5, 7], [4, 7, 6], [0, 1, 5], [0, 5, 4], [2, 6, 7], [2, 7, 3], [0, 4, 6], [0, 6, 2], [1, 3, 7], [1, 7, 5]],
    );
    let expected = 0.5 * back * 1000. * 1000.;
    for (name, triangles) in [("alone", wedge.clone()), ("beside the cube", [cube, wedge].concat())] {
        // Only the wedge lies at x < 0, which every output keeps as its first axis.
        let mut volume = 0.0;
        for mesh in process_geometry(&model(&triangles)).meshes.iter().filter(|mesh| mesh.express_id == 15) {
            for t in mesh.indices.chunks_exact(3) {
                let [a, b, c] = [t[0], t[1], t[2]].map(|i| {
                    nalgebra::Vector3::from([0, 1, 2].map(|axis| 1000.0 * (mesh.origin[axis] + f64::from(mesh.positions[3 * i as usize + axis]))))
                });
                if (a + b + c).x < -1.0 {
                    volume += a.dot(&b.cross(&c)) / 6.0;
                }
            }
        }
        assert!((volume / expected - 1.0).abs() < 0.01, "{name}: {volume} mm3, expected {expected}");
    }
}

/// Also in a mapped item, and beside a second item that is merged with it.
#[test]
fn issue_14344_a_small_part_stays_in_a_mapped_item_and_beside_another() {
    let alone = model(&double_cone([15., 5., 0.], 0.5, 256));
    let mapped = alone.replace(
        "#13=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',(#17));",
        "#20=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',(#17));\n#21=IFCREPRESENTATIONMAP(#4,#20);\n#22=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);\n#23=IFCMAPPEDITEM(#21,#22);\n#13=IFCSHAPEREPRESENTATION(#5,'Body','MappedRepresentation',(#23));",
    );
    let merged = alone.replace(
        "#13=IFCSHAPEREPRESENTATION(#5,'Body','SurfaceModel',(#17));",
        "#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10.,10.);\n#21=IFCDIRECTION((0.,0.,1.));\n#22=IFCEXTRUDEDAREASOLID(#20,#4,#21,10.);\n#13=IFCSHAPEREPRESENTATION(#5,'Body','SolidModel',(#17,#22));",
    );
    for (name, text, box_triangles) in [("mapped", mapped, 0), ("beside a box", merged, 12)] {
        assert_ne!(text, alone);
        let drawn = draw_model(&text);
        assert_eq!((drawn.triangles, drawn.open), (512 + box_triangles, 0), "{name}");
    }
}

/// A small body that the file winds inwards is turned outwards like any other.
/// With a radius of 0.3 mm its edges are 7 um long, under the 10 um at which
/// that step joins points, so there only the winding of the file is kept.
#[test]
fn issue_14344_a_small_body_points_outwards() {
    for (radius, windings) in [(0.5, 2), (0.3, 1)] {
        let outwards = double_cone([15., 5., 0.], radius, 256);
        let inwards: Vec<_> = outwards.iter().map(|&[a, b, c]| [a, c, b]).collect();
        let expected = 0.8 * radius * 256.0 * radius * radius * (TAU / 256.0).sin() / 6.0;
        for (name, triangles) in [("outwards", outwards), ("inwards", inwards)].into_iter().take(windings) {
            let solid = model(&triangles)
                .replace("'SurfaceModel'", "'Brep'")
                .replace("#17=IFCSHELLBASEDSURFACEMODEL((#18));", "#17=IFCFACETEDBREP(#18);")
                .replace("#18=IFCOPENSHELL", "#18=IFCCLOSEDSHELL");
            let drawn = draw_model(&solid);
            assert_eq!((drawn.triangles, drawn.open), (512, 0), "radius {radius} mm, wound {name}");
            assert!((drawn.volume / expected - 1.0).abs() < 0.01, "radius {radius} mm, wound {name}: {} mm3, expected {expected}", drawn.volume);
        }
    }
}

/// A cube of 1 mm whose faces are divided so finely that it has no other
/// triangles: 50 by 50 squares of 20 um each, cut in two.
#[test]
fn issue_14344_a_finely_divided_cube_stays_whole() {
    const N: usize = 50;
    let mut triangles = square();
    for axis in 0..3 {
        for (side, flip) in [(0, true), (N, false)] {
            let at = |u: usize, v: usize| {
                let mut p = [15., 5., 0.];
                for (offset, step) in [(axis, side), ((axis + 1) % 3, u), ((axis + 2) % 3, v)] {
                    p[offset] += step as f64 / N as f64;
                }
                p
            };
            for (u, v) in (0..N * N).map(|k| (k / N, k % N)) {
                let [a, b, c, d] = [at(u, v), at(u + 1, v), at(u + 1, v + 1), at(u, v + 1)];
                triangles.extend(if flip { [[a, c, b], [a, d, c]] } else { [[a, b, c], [a, c, d]] });
            }
        }
    }
    let drawn = draw(&triangles);
    assert_eq!(drawn.triangles, 2 + 6 * 2 * N * N);
    assert_eq!(drawn.open, 4, "open along the square only");
    assert_area("the square and the cube", drawn.area, 106.0);
}

/// What is no wider than the grid as a whole still goes, however many
/// triangles it has: a strip 10 mm long and 5 um wide.
#[test]
fn issue_14344_a_loose_thread_still_goes() {
    let mut triangles = square();
    for k in 0..10 {
        let (from, to) = (k as f64, k as f64 + 1.0);
        let [a, b, c, d] = [[from, 20., 0.], [to, 20., 0.], [to, 20.005, 0.], [from, 20.005, 0.]];
        triangles.extend([[a, b, c], [a, c, d]]);
    }
    let drawn = draw(&triangles);
    assert_eq!(drawn.triangles, 2);
    assert_area("the square alone", drawn.area, 100.0);
}

/// The 1 mm disc keeps all 256 triangles across millimetre, centimetre and
/// metre length-unit declarations.
#[test]
fn issue_14344_small_disc_across_length_units() {
    let mut triangles = square();
    triangles.extend(fan([15., 5., 0.], 0.5, 256, 0.0));
    let expected_area = 100.0 + 0.5 * 256.0 * 0.25 * (TAU / 256.0).sin();
    for (name, scale, unit) in [
        ("millimetre", 1.0_f64, "#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);"),
        ("centimetre", 0.1_f64, "#6=IFCSIUNIT(*,.LENGTHUNIT.,.CENTI.,.METRE.);"),
        ("metre", 0.001_f64, "#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);"),
    ] {
        let scaled: Vec<[P; 3]> =
            triangles.iter().map(|t| t.map(|p| p.map(|v| v * scale))).collect();
        let text = model(&scaled).replace("#6=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);", unit);
        let drawn = draw_model(&text);
        assert_eq!((drawn.triangles, drawn.open), (258, 260), "{name}");
        assert_area(name, drawn.area, expected_area);
    }
}

/// Beside a boolean socketed beam (#14444), both directly and inside a mixed
/// representation map, the beam stays closed and the 1 mm disc survives.
#[test]
fn issue_14344_small_disc_beside_socketed_beam() {
    use ifc_lite_geometry::mesh_check::{Degenerate, EdgeLedger, VertexKey};
    let beam_ifc = include_str!("fixtures/issue_14444_socketed_beam.ifc");
    let mut disc_lines = String::from("#17=IFCSHELLBASEDSURFACEMODEL((#18));
");
    let mut faces = Vec::new();
    for (k, triangle) in fan([-500., 0., 0.], 0.5, 256, 0.0).iter().enumerate() {
        let id = 1000 + 10 * k;
        for (corner, [x, y, z]) in triangle.iter().enumerate() {
            writeln!(disc_lines, "#{}=IFCCARTESIANPOINT(({x:.9},{y:.9},{z:.9}));", id + corner).unwrap();
        }
        writeln!(disc_lines, "#{}=IFCPOLYLOOP((#{id},#{},#{}));", id + 3, id + 1, id + 2).unwrap();
        writeln!(disc_lines, "#{}=IFCFACEOUTERBOUND(#{},.T.);", id + 4, id + 3).unwrap();
        writeln!(disc_lines, "#{}=IFCFACE((#{}));", id + 5, id + 4).unwrap();
        faces.push(format!("#{}", id + 5));
    }
    writeln!(disc_lines, "#18=IFCOPENSHELL(({}));", faces.join(",")).unwrap();
    let direct = beam_ifc
        .replace("#13=IFCSHAPEREPRESENTATION(#5,'Body','CSG',(#38));",
                 "#13=IFCSHAPEREPRESENTATION(#5,'Body','CSG',(#38,#17));")
        .replace("ENDSEC;
END-ISO-10303-21;", &format!("{disc_lines}ENDSEC;
END-ISO-10303-21;"));
    let mapped = direct.replace(
        "#13=IFCSHAPEREPRESENTATION(#5,'Body','CSG',(#38,#17));",
        "#101=IFCSHAPEREPRESENTATION(#5,'Body','CSG',(#38,#17));
         #102=IFCREPRESENTATIONMAP(#4,#101);
         #103=IFCCARTESIANTRANSFORMATIONOPERATOR3D($,$,#1,1.,$);
         #104=IFCMAPPEDITEM(#102,#103);
         #13=IFCSHAPEREPRESENTATION(#5,'Body','MappedRepresentation',(#104));",
    );
    assert_ne!(direct, beam_ifc);
    assert_ne!(mapped, direct);
    let expected_disc_area = 0.5 * 256.0 * 0.25 * (TAU / 256.0).sin();
    for (name, text) in [("direct", direct), ("mixed map", mapped)] {
        let result = process_geometry(&text);
        let beam = result.meshes.iter().find(|m| m.express_id == 15 && m.geometry_item_id == Some(38))
            .unwrap_or_else(|| panic!("{name}: missing beam mesh"));
        let disc = result.meshes.iter().find(|m| m.express_id == 15 && m.geometry_item_id == Some(17))
            .unwrap_or_else(|| panic!("{name}: missing disc mesh"));
        assert!(beam.indices.len() > 300 * 3, "{name}: beam sockets cut");
        assert!(
            EdgeLedger::build_raw(&beam.positions, &beam.indices, VertexKey::BitsZeroFolded, Degenerate::Reject).strictly_paired(),
            "{name}: beam stays closed at exact corners"
        );
        assert!(
            EdgeLedger::build_raw(&beam.positions, &beam.indices, VertexKey::GridMul(1.0e5), Degenerate::SkipEdge).strictly_paired(),
            "{name}: beam stays closed at 10 um merge"
        );
        assert_eq!(disc.indices.len() / 3, 256, "{name}: all 256 disc triangles survive");
        let disc_area: f64 = disc.indices.chunks_exact(3).map(|t| {
            let [a, b, c] = [t[0], t[1], t[2]].map(|i| {
                nalgebra::Vector3::from([0, 1, 2].map(|ax| f64::from(disc.positions[3 * i as usize + ax]) * 1000.0))
            });
            0.5 * (b - a).cross(&(c - a)).norm()
        }).sum();
        assert_area(&format!("{name} disc"), disc_area, expected_disc_area);
    }
}
