// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

//! Openings that are a box to within a degree but not to within a millimetre.
//!
//! The box tests compare directions, so a door whose head stands 38 mm to the
//! side of its foot passed as a box and was cut as the upright box around it:
//! 1.038 m wide instead of 1 m, 23 litres too much. The same happened to an
//! opening that tapers, and to a box turned a little against its wall. Seen in
//! `841_house_stack_overflow.ifc` (slab #13928, a recess that leans by 3 mm) and
//! `S_Office_Integrated Design Archi.ifc` (slab #496628, a shaft 5 mm wider at
//! one end). Volumes and corners are those of the authored outline.

mod voids_common;

use ifc_lite_geometry::kernel::mesh_volume::mesh_volume;
use ifc_lite_geometry::Mesh;
use voids_common::production::{build_void_index_like_production, process_host_like_production};

/// Length, thickness and height of the wall. It starts at the origin.
const WALL: [f64; 3] = [5.0, 0.3, 3.0];
/// The middle of the opening along the wall.
const MIDDLE: f64 = 2.5;

type Outline = [(f64, f64); 4];

/// How the opening's outline is written. A polyline of four points reaches the
/// parametric cut, a composite curve only the classification by mesh.
#[derive(Clone, Copy, Debug)]
enum Curve {
    Polyline,
    Composite,
}

/// The wall with openings through it, side by side in `outlines`. An outline is
/// in the wall's plane, x along the wall from its middle and z up. `yaw` turns
/// each opening in plan about the centre of the wall, `wall_yaw` the wall with
/// its openings about the origin, both in radians.
fn wall_with_openings(outlines: &[Outline], curve: Curve, yaw: f64, wall_yaw: f64) -> String {
    let [length, thickness, height] = WALL;
    let (sin, cos) = wall_yaw.sin_cos();
    let openings: String = outlines.iter().enumerate().map(|(i, outline)| opening(outline, curve, yaw, 1000 * (i + 1))).collect();
    format!(
        r#"ISO-10303-21;
HEADER;
FILE_DESCRIPTION((''),'2;1');
FILE_NAME('','',(''),(''),'','','');
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('0000000000000000000001',$,'p',$,$,$,$,(#4),#2);
#2=IFCUNITASSIGNMENT((#3));
#3=IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.);
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-05,#5,$);
#5=IFCAXIS2PLACEMENT3D(#6,$,$);
#6=IFCCARTESIANPOINT((0.,0.,0.));
#7=IFCDIRECTION((0.,0.,1.));
#8=IFCDIRECTION((1.,0.,0.));
#9=IFCDIRECTION((0.,-1.,0.));
#10=IFCLOCALPLACEMENT($,#11);
#11=IFCAXIS2PLACEMENT3D(#6,#7,#12);
#12=IFCDIRECTION(({cos:?},{sin:?},0.));
#20=IFCRECTANGLEPROFILEDEF(.AREA.,$,#21,{length:?},{thickness:?});
#21=IFCAXIS2PLACEMENT2D(#22,$);
#22=IFCCARTESIANPOINT(({middle_x:?},{middle_y:?}));
#23=IFCEXTRUDEDAREASOLID(#20,#5,#7,{height:?});
#24=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#23));
#25=IFCPRODUCTDEFINITIONSHAPE($,$,(#24));
#100=IFCWALL('0000000000000000000002',$,'w',$,$,#10,#25,$,$);
{openings}ENDSEC;
END-ISO-10303-21;
"#,
        middle_x = length / 2.0,
        middle_y = thickness / 2.0,
    )
}

/// The records of one opening, numbered from `base`.
fn opening(outline: &Outline, curve: Curve, yaw: f64, base: usize) -> String {
    let id = |n: usize| base + n;
    let point = |i: usize| format!("#{}=IFCCARTESIANPOINT(({:?},{:?}));\n", id(61 + i), outline[i].0, outline[i].1);
    let points: String = (0..4).map(point).collect();
    let ring = match curve {
        Curve::Polyline => {
            format!("#{}=IFCPOLYLINE((#{},#{},#{},#{},#{}));", id(60), id(61), id(62), id(63), id(64), id(61))
        }
        Curve::Composite => (0..4)
            .map(|i| {
                format!(
                    "#{line}=IFCPOLYLINE((#{from},#{to}));\n#{segment}=IFCCOMPOSITECURVESEGMENT(.CONTINUOUS.,.T.,#{line});\n",
                    line = id(70 + i),
                    from = id(61 + i),
                    to = id(61 + (i + 1) % 4),
                    segment = id(80 + i),
                )
            })
            .collect::<String>()
            + &format!("#{}=IFCCOMPOSITECURVE((#{},#{},#{},#{}),.F.);", id(60), id(80), id(81), id(82), id(83)),
    };
    let (sin, cos) = yaw.sin_cos();
    format!(
        "{points}{ring}
#{place}=IFCLOCALPLACEMENT(#10,#{axes});
#{axes}=IFCAXIS2PLACEMENT3D(#{at},#7,#{along});
#{at}=IFCCARTESIANPOINT(({MIDDLE:?},{middle_y:?},0.));
#{along}=IFCDIRECTION(({cos:?},{sin:?},0.));
#{profile}=IFCARBITRARYCLOSEDPROFILEDEF(.AREA.,$,#{ring_id});
#{solid}=IFCEXTRUDEDAREASOLID(#{profile},#{position},#7,1.);
#{position}=IFCAXIS2PLACEMENT3D(#{start},#9,#8);
#{start}=IFCCARTESIANPOINT((0.,0.5,0.));
#{body}=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#{solid}));
#{shape}=IFCPRODUCTDEFINITIONSHAPE($,$,(#{body}));
#{element}=IFCOPENINGELEMENT('{element:022}',$,'o',$,$,#{place},#{shape},$,$);
#{voids}=IFCRELVOIDSELEMENT('{voids:022}',$,$,$,#100,#{element});
",
        middle_y = WALL[1] / 2.0,
        place = id(30),
        axes = id(31),
        at = id(32),
        along = id(33),
        ring_id = id(60),
        profile = id(65),
        solid = id(66),
        position = id(67),
        start = id(68),
        body = id(90),
        shape = id(91),
        element = id(200),
        voids = id(300),
    )
}

fn cut(outlines: &[Outline], curve: Curve, yaw: f64, wall_yaw: f64) -> Mesh {
    let content = wall_with_openings(outlines, curve, yaw, wall_yaw);
    let voids = build_void_index_like_production(&content);
    process_host_like_production(&content, 100, &voids).expect("the wall meshes")
}

/// The area inside an outline.
fn area(outline: &Outline) -> f64 {
    let twice: f64 = (0..4)
        .map(|i| {
            let ((x0, z0), (x1, z1)) = (outline[i], outline[(i + 1) % 4]);
            x0 * z1 - x1 * z0
        })
        .sum();
    0.5 * twice.abs()
}

/// What the cut wall is off by: its volume in litres, and in millimetres the
/// farthest an authored corner of the opening, on either face of the wall, lies
/// from a vertex of the mesh.
fn errors(outline: Outline, curve: Curve, yaw: f64) -> (f64, f64) {
    let mesh = cut(&[outline], curve, yaw, 0.0);
    let [length, thickness, height] = WALL;
    // Turned in plan, the opening crosses the wall as a parallelogram.
    let expected = length * thickness * height - area(&outline) * thickness / yaw.cos();
    let farthest = outline
        .iter()
        .flat_map(|&(x, z)| [-0.5, 0.5].map(|side| (x, z, side * thickness)))
        .map(|(x, z, y)| {
            let corner = [MIDDLE + x / yaw.cos() - y * yaw.tan(), thickness / 2.0 + y, z];
            mesh.positions
                .chunks_exact(3)
                .map(|v| (0..3).map(|k| (f64::from(v[k]) - corner[k]).powi(2)).sum::<f64>().sqrt())
                .fold(f64::INFINITY, f64::min)
        })
        .fold(0.0, f64::max);
    ((mesh_volume(&mesh) - expected) * 1.0e3, farthest * 1.0e3)
}

/// An opening `width` wide from `sill` to 2 m above it, whose two head corners
/// are moved along the wall by `left` and `right`.
fn outline(width: f64, sill: f64, left: f64, right: f64) -> Outline {
    let half = width / 2.0;
    [(-half, sill), (half, sill), (half + right, sill + 2.0), (-half + left, sill + 2.0)]
}

#[test]
fn an_opening_that_is_no_box_to_a_millimetre_is_cut_as_drawn() {
    let mut wrong = Vec::new();
    for curve in [Curve::Polyline, Curve::Composite] {
        for sill in [0.0, 0.5] {
            for width in [1.0, 0.2] {
                // 42 mm was always cut as drawn: past both limits in degrees.
                for shift in [0.003, 0.010, 0.018, 0.038, 0.042] {
                    for (kind, left) in [("leans", shift), ("tapers", 0.0)] {
                        let (litres, mm) = errors(outline(width, sill, left, shift), curve, 0.0);
                        if litres.abs() > 0.1 || mm > 0.1 {
                            wrong.push(format!(
                                "{curve:?}, {width} m wide, sill {sill}, {kind} by {shift} m: {litres:+.2} litres, corner {mm:.2} mm off"
                            ));
                        }
                    }
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{} of 80 openings are not cut as drawn:\n{}", wrong.len(), wrong.join("\n"));
}

/// The same limit for a true box that is turned a little against its wall.
#[test]
fn an_opening_turned_against_its_wall_is_cut_as_drawn() {
    let mut wrong = Vec::new();
    for sill in [0.0, 0.5] {
        for degrees in [0.2_f64, 0.5, 0.9] {
            let (litres, mm) = errors(outline(1.0, sill, 0.0, 0.0), Curve::Composite, degrees.to_radians());
            if litres.abs() > 0.1 || mm > 0.1 {
                wrong.push(format!("sill {sill}, turned {degrees} degrees: {litres:+.2} litres, corner {mm:.2} mm off"));
            }
        }
    }
    assert!(wrong.is_empty(), "not cut as drawn:\n{}", wrong.join("\n"));
}

/// A wall turned in plan is cut in its own frame, where its openings are
/// classified again. Two that touch were cut as the upright boxes around them:
/// 1220.4 litres instead of 1200.
#[test]
fn openings_that_lean_in_a_turned_wall_are_cut_as_drawn() {
    let [length, thickness, height] = WALL;
    let mut wrong = Vec::new();
    for curve in [Curve::Polyline, Curve::Composite] {
        for sill in [0.0, 0.5] {
            for shift in [0.003, 0.018, 0.034] {
                let door = outline(1.0, sill, shift, shift);
                let beside = |by: f64| door.map(|(x, z)| (x + by, z));
                for outlines in [vec![door], vec![beside(-0.5), beside(0.5)]] {
                    let mesh = cut(&outlines, curve, 0.0, 30.0_f64.to_radians());
                    let expected = length * thickness * height - outlines.iter().map(area).sum::<f64>() * thickness;
                    let litres = (mesh_volume(&mesh) - expected) * 1.0e3;
                    if litres.abs() > 0.1 {
                        wrong.push(format!("{curve:?}, sill {sill}, {} leaning by {shift} m: {litres:+.2} litres", outlines.len()));
                    }
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{} of 24 walls are not cut as drawn:\n{}", wrong.len(), wrong.join("\n"));
}

/// Below the limit the box is still cut, and stays within it.
#[test]
fn an_opening_within_half_a_millimetre_of_a_box_stays_within_it() {
    for curve in [Curve::Polyline, Curve::Composite] {
        for sill in [0.0, 0.5] {
            let (litres, mm) = errors(outline(1.0, sill, 0.0005, 0.0005), curve, 0.0);
            assert!(litres.abs() < 0.5 && mm < 1.0, "{curve:?}, sill {sill}: {litres:+.2} litres, corner {mm:.2} mm off");
        }
    }
}
