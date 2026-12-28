// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! #14933: a wall less a quarter disc whose arc is a fine polyline came back
//! open, because the merge after the cut dropped arc points on the flat faces
//! that the faces along the arc keep. The cut stays unmerged where merging
//! would open it.

use ifc_lite_core::{build_entity_index, EntityDecoder};
use ifc_lite_geometry::{GeometryRouter, Mesh};
use std::collections::HashMap;

const HEAD: &str = "ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('t','2026-12-24T00:00:00',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0$ScRe4drECQ4DMSqUjd6i',$,'P',$,$,$,$,(#2),#3);
#2=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.0E-5,#5,$);
#3=IFCUNITASSIGNMENT((#6));
#4=IFCCARTESIANPOINT((0.,0.,0.));
#5=IFCAXIS2PLACEMENT3D(#4,$,$);
#6=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#7=IFCDIRECTION((0.,0.,1.));
#10=IFCWALL('1Twin14149MissWall01',$,'W',$,$,#11,#12,$,$);
#11=IFCLOCALPLACEMENT($,#5);
#12=IFCPRODUCTDEFINITIONSHAPE($,$,(#13));
#13=IFCSHAPEREPRESENTATION(#2,'Body','CSG',(#30));
#30=IFCBOOLEANRESULT(.DIFFERENCE.,#40,#60);
";

/// How the arc's points are chosen.
#[derive(Clone, Copy, Debug)]
enum Arc {
    EqualAngles,
    /// Equal parameter steps on the quadratic NURBS quarter circle.
    Nurbs,
}

/// A 10 x 3 x 0.3 wall centred on the middle of the arc, less a quarter disc of
/// radius `r` that is 1 high and starts at `z`.
fn wall_less_quarter_disc(r: f64, segments: usize, arc: Arc, z: f64) -> String {
    let mut points = vec![[0., 0.], [r, 0.]];
    for i in 1..segments {
        let t = i as f64 / segments as f64;
        points.push(match arc {
            Arc::EqualAngles => {
                let angle = std::f64::consts::FRAC_PI_2 * t;
                [r * angle.cos(), r * angle.sin()]
            }
            Arc::Nurbs => {
                let (a, b, c) = ((1. - t) * (1. - t), 2. * t * (1. - t) * 0.707106781186548, t * t);
                [r * (a + b) / (a + b + c), r * (b + c) / (a + b + c)]
            }
        });
    }
    points.push([0., r]);
    let middle = r / 2f64.sqrt();
    let mut file = format!(
        "{HEAD}#40=IFCEXTRUDEDAREASOLID(#41,#43,#7,0.3);
#41=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,10.,3.);
#42=IFCCARTESIANPOINT(({middle:?},{middle:?},0.));
#43=IFCAXIS2PLACEMENT3D(#42,$,$);
#60=IFCEXTRUDEDAREASOLID(#62,#64,#7,1.);
#62=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#61);
#63=IFCCARTESIANPOINT((0.,0.,{z:?}));
#64=IFCAXIS2PLACEMENT3D(#63,$,$);
"
    );
    let mut refs = Vec::new();
    for (i, [x, y]) in points.iter().enumerate() {
        file += &format!("#{}=IFCCARTESIANPOINT(({x:?},{y:?}));\n", 1000 + i);
        refs.push(format!("#{}", 1000 + i));
    }
    file + &format!("#61=IFCPOLYLINE(({},#1000));\nENDSEC;\nEND-ISO-10303-21;\n", refs.join(","))
}

/// The wall's mesh and the number of cuts it reports as failed or open.
fn cut(source: &str) -> (Mesh, usize) {
    let mut decoder = EntityDecoder::with_index(source.as_bytes(), build_entity_index(source.as_bytes()));
    let router = GeometryRouter::with_units(source.as_bytes(), &mut decoder);
    let wall = decoder.decode_by_id(10).unwrap();
    let mesh = router.process_element(&wall, &mut decoder).unwrap();
    (mesh, router.take_csg_failures().values().flatten().count())
}

fn corner(mesh: &Mesh, index: u32) -> [f64; 3] {
    let at = index as usize * 3;
    [mesh.positions[at], mesh.positions[at + 1], mesh.positions[at + 2]].map(f64::from)
}

/// Edges without a partner the other way round, with points within 0.1 mm as one.
fn open_edges(mesh: &Mesh) -> i32 {
    let mut balance: HashMap<_, i32> = HashMap::new();
    for t in mesh.indices.chunks_exact(3) {
        let cells = [t[0], t[1], t[2]].map(|i| corner(mesh, i).map(|v| (v * 1.0e4).round() as i64));
        for (a, b) in [(cells[0], cells[1]), (cells[1], cells[2]), (cells[2], cells[0])] {
            if a < b {
                *balance.entry((a, b)).or_default() += 1;
            } else if b < a {
                *balance.entry((b, a)).or_default() -= 1;
            }
        }
    }
    balance.values().map(|n| n.abs()).sum()
}

fn volume(mesh: &Mesh) -> f64 {
    mesh.indices
        .chunks_exact(3)
        .map(|t| {
            let [a, b, c] = [t[0], t[1], t[2]].map(|i| corner(mesh, i));
            a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2])
                + a[2] * (b[0] * c[1] - b[1] * c[0])
        })
        .sum::<f64>()
        / 6.
}

/// Radius, segments, arc, z, volume and, where the faces must still be merged,
/// the number of triangles.
type Case = (f64, usize, Arc, f64, f64, Option<usize>);

/// Prints every case, then fails if one of them is open, reported or wrong.
fn assert_closed(cases: &[Case]) {
    let mut wrong = Vec::new();
    for &(r, segments, arc, z, expected, merged) in cases {
        let (mesh, reported) = cut(&wall_less_quarter_disc(r, segments, arc, z));
        let (triangles, open, volume) = (mesh.indices.len() / 3, open_edges(&mesh), volume(&mesh));
        let line = format!("r {r}, {segments} {arc:?}, z {z}: {triangles} triangles (merged {merged:?}), {open} open edges, {reported} reported, volume {volume:.6} (expected {expected})");
        println!("{line}");
        let right_volume = volume.is_finite() && (volume - expected).abs() < 1.0e-4;
        if open != 0 || reported != 0 || !right_volume || merged.is_some_and(|n| n != triangles) {
            wrong.push(line);
        }
    }
    assert!(wrong.is_empty(), "{}", wrong.join("\n"));
}

#[test]
fn a_cut_along_a_fine_arc_is_closed() {
    assert_closed(&[
        (3., 384, Arc::Nurbs, -0.25, 7.434595, None),
        (10., 384, Arc::EqualAngles, -0.25, 4.599774, None),
        (10., 768, Arc::EqualAngles, -0.25, 4.599760, None),
        (3., 192, Arc::Nurbs, -0.25, 7.434611, None),
        (3., 768, Arc::Nurbs, -0.25, 7.434591, None),
        (3., 768, Arc::EqualAngles, -0.25, 7.434591, None),
        (3., 768, Arc::EqualAngles, 0., 7.434591, None),
    ]);
}

/// Merging leaves these two closed, so they keep their merged faces: the
/// triangle counts are those from before #14933.
#[test]
fn a_cut_along_a_coarser_arc_stays_merged() {
    assert_closed(&[
        (3., 96, Arc::Nurbs, -0.25, 7.434674, Some(364)),
        (10., 192, Arc::EqualAngles, -0.25, 4.599829, Some(262)),
    ]);
}
